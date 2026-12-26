// Local web server. Binds to 127.0.0.1 only; data is stored on this computer.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildSample } from './sample.js';
import { todayLocal } from './engine/dates.js';
import { forecast } from './engine/forecast.js';
import { sendMail } from './smtp.js';
import { alertFor, recipients, shouldSend } from './alerts.js';
import * as schedule from './schedule.js';
import * as qbo from './connectors/quickbooks.js';
import * as netsuite from './connectors/netsuite.js';
import * as stripe from './connectors/stripe.js';
import * as intacct from './connectors/intacct.js';
import * as xero from './connectors/xero.js';
import { applyImports, blankState } from './engine/imports.js';
import { buildWorkbook } from './export.js';
import { publicBrand, readLogo, saveBrand, resetBrand, fromDataUrl, MAX_LOGO } from './brandstore.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WEB = path.join(ROOT, 'web');
const ENGINE = path.join(ROOT, 'src', 'engine');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// Developer keys for the accounting connectors live in a local .env file
// (never committed) or in the environment.
(function loadEnv() {
  try {
    for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env */ }
})();

export function dataDir() {
  return process.env.CFF_HOME || path.join(os.homedir(), '.cash-flow-forecast');
}
const stateFile = () => path.join(dataDir(), 'state.json');

export function loadState() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return null; }
}

export function saveState(state) {
  fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  const tmp = `${stateFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, stateFile());
}

const secretsFile = () => path.join(dataDir(), 'secrets.json');
const logFile = () => path.join(dataDir(), 'alerts-log.json');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writeJson(f, v) {
  fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(f, JSON.stringify(v, null, 1), { mode: 0o600 });
}
export const loadSecrets = () => readJson(secretsFile(), {});
export const loadLog = () => readJson(logFile(), []);
function appendLog(entry) {
  const log = loadLog();
  log.push({ at: new Date().toISOString(), ...entry });
  writeJson(logFile(), log.slice(-50));
}

async function deliver(state, { subject, text }) {
  const smtp = state.alerts?.smtp || {};
  return sendMail({ ...smtp, pass: loadSecrets().smtpPassword, to: recipients(state), subject, text });
}

// Runs after every save: emails the alert when a shortfall appears or changes.
export async function maybeAlert(state, appUrl) {
  if (!state?.alerts?.enabled || state.source === 'sample' || !state.alerts?.smtp?.host || !recipients(state).length) return null;
  const r = forecast(state, { today: todayLocal() });
  const alert = alertFor(r, state, appUrl);
  if (!shouldSend(alert, loadLog())) return null;
  try {
    const res = await deliver(state, alert);
    appendLog({ kind: 'alert', ok: true, sig: alert.sig, subject: alert.subject, to: res.accepted });
    return res;
  } catch (e) {
    appendLog({ kind: 'alert', ok: false, sig: alert.sig, subject: alert.subject, error: e.message });
    return null;
  }
}

// ---------- QuickBooks ----------
const qboStore = {
  get: () => loadSecrets().qbo || null,
  set: (t) => { const sec = loadSecrets(); if (t) sec.qbo = t; else delete sec.qbo; writeJson(secretsFile(), sec); },
};
let qboError = null;

// Free registration (name, company, email) unlocks the accounting
// connections. Kept with the other secrets on this computer.
const registration = () => loadSecrets().registration || null;
qbo.useLicense(() => registration()?.license || null);
xero.useLicense(() => registration()?.license || null);
const xeroStore = {
  get: () => loadSecrets().xero || null,
  set: (t) => { const sec = loadSecrets(); if (t) sec.xero = t; else delete sec.xero; writeJson(secretsFile(), sec); },
};
let xeroError = null;
let challenge = null;
async function broker(pathname, payload) {
  let r;
  try {
    r = await fetch(`${qbo.brokerUrl()}${pathname}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20000) });
  } catch { throw new Error('Scepter\'s connection service is not reachable. Check your internet connection and try again.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `The connection service returned ${r.status}.`);
  return j;
}

export async function syncQuickBooks(today = todayLocal()) {
  const data = await qbo.pull(qboStore, today);
  return applyPull('quickbooks', 'QuickBooks', data, today, { env: qbo.config().env });
}

// NetSuite (beta) and Stripe use credentials the founder pastes in. They are
// kept with the other secrets on this computer and never sent to Scepter.
const secretOf = (k) => loadSecrets()[k] || null;
const setSecret = (k, v) => { const sec = loadSecrets(); if (v) sec[k] = v; else delete sec[k]; writeJson(secretsFile(), sec); };
const connErrors = {};
export async function syncNetSuite(today = todayLocal()) {
  const c = secretOf('netsuite');
  if (!c) throw new Error('NetSuite is not connected.');
  return applyPull('netsuite', 'NetSuite', await netsuite.pull(c, today), today);
}
export async function syncXero(today = todayLocal()) {
  const data = await xero.pull(xeroStore, today);
  return applyPull('xero', 'Xero', data, today);
}
export async function syncIntacct(today = todayLocal()) {
  const c = secretOf('intacct');
  if (!c) throw new Error('Sage Intacct is not connected.');
  return applyPull('intacct', 'Sage Intacct', await intacct.pull(c, today), today);
}
export async function syncStripe(today = todayLocal()) {
  const key = secretOf('stripe')?.key;
  if (!key) throw new Error('Stripe is not connected.');
  const current = loadState();
  if (!current || current.source === 'sample') throw new Error('Connect your accounting system or upload files first. Stripe adds to an existing forecast.');
  const data = await stripe.pull(key, today);
  const { state, summary } = applyImports(current, data.files, { today });
  state.connections = { ...(state.connections || {}), stripe: { company: data.name || 'Stripe', lastSync: new Date().toISOString() } };
  if (!data.files.length) summary.push('Stripe has no balance or activity in the last four months.');
  else summary.unshift(`Stripe balance and payouts added${data.name ? ` for ${data.name}` : ''}.`);
  await fillFx(state, summary);
  state.updatedAt = new Date().toISOString();
  saveState(state);
  return { state, summary };
}

async function fillFx(state, summary) {
  const base = state.company.baseCurrency;
  const missing = state.company.currencies.filter((c) => c !== base && !Number(state.fxRates?.[c]));
  if (!missing.length) return;
  try {
    const fx = await fxRates(base, missing);
    state.fxRates = { ...(state.fxRates || {}), ...fx.rates };
    state.fxAsOf = fx.date;
    summary.push(`Exchange rates for ${missing.join(', ')} added from the European Central Bank.`);
  } catch { summary.push(`Add exchange rates for ${missing.join(', ')} in Setup.`); }
}

async function applyPull(source, label, data, today, extra = {}) {
  const current = loadState();
  // a different company from the one connected before starts clean, so names, currency and settings do not carry over
  const before = current?.connections?.[current?.source]?.company;
  const switched = !!current && current.source !== 'upload' && !!before && !!data.companyName && before !== data.companyName;
  const fresh = !current || current.source === 'sample' || switched;
  const start = fresh ? blankState(today, { name: data.companyName, baseCurrency: data.home }) : current;
  const { state, summary } = applyImports(start, data.files, { today });
  state.source = source;
  state.connections = { ...(state.connections || {}), [source]: { company: data.companyName, lastSync: new Date().toISOString(), ...extra } };
  await fillFx(state, summary);
  const newCards = (data.cards || []).filter((c) => !(state.cards || []).some((x) => x.name === c.name));
  if (newCards.length) summary.push(`${newCards.length} credit card${newCards.length > 1 ? 's' : ''} found (${newCards.map((c) => c.name).join(', ')}). Add the due date and limit in Setup, Credit cards, so payments show up.`);
  if (fresh) summary.unshift(`Connected to ${data.companyName} in ${label}.${switched ? ` This replaced the forecast for ${before}.` : ''}`);
  if (!Number(state.company.minBuffer)) summary.push('Set the minimum cash you want to keep on hand in Setup, Company.');
  state.updatedAt = new Date().toISOString();
  saveState(state);
  return { state, summary };
}

// The daily background check (`cff check`). Records what happened so the
// Setup page can show it.
const checkFile = () => path.join(dataDir(), 'last-check.json');
export const lastCheck = () => readJson(checkFile(), null);
export async function runCheck(appUrl = 'http://127.0.0.1:4813/') {
  // Refresh from QuickBooks first, so the check uses today's numbers.
  if (qboStore.get() && qbo.available() && loadState()?.source === 'quickbooks') {
    try { await syncQuickBooks(); } catch { /* check with the last data */ }
  }
  if (secretOf('netsuite') && loadState()?.source === 'netsuite') {
    try { await syncNetSuite(); } catch { /* check with the last data */ }
  }
  if (xeroStore.get() && loadState()?.source === 'xero') {
    try { await syncXero(); } catch { /* check with the last data */ }
  }
  if (secretOf('intacct') && loadState()?.source === 'intacct') {
    try { await syncIntacct(); } catch { /* check with the last data */ }
  }
  if (secretOf('stripe') && loadState()?.connections?.stripe) {
    try { await syncStripe(); } catch { /* check with the last data */ }
  }
  const state = loadState();
  let result;
  if (!state) result = { status: 'skipped', detail: 'No forecast yet.' };
  else if (state.source === 'sample') result = { status: 'skipped', detail: 'Sample data never sends alerts.' };
  else if (!state.alerts?.enabled || !state.alerts?.smtp?.host || !recipients(state).length) result = { status: 'skipped', detail: 'Email alerts are not set up.' };
  else {
    const alert = alertFor(forecast(state, { today: todayLocal() }), state, appUrl);
    if (!alert) result = { status: 'ok', detail: 'Cash stays above your buffer.' };
    else if (!shouldSend(alert, loadLog())) result = { status: 'ok', detail: 'Shortfall already emailed this week.' };
    else {
      const sent = await maybeAlert(state, appUrl);
      result = sent ? { status: 'sent', detail: `Alert emailed to ${sent.accepted.join(', ')}.` } : { status: 'error', detail: loadLog().slice(-1)[0]?.error || 'The email could not be sent.' };
    }
  }
  result.at = new Date().toISOString();
  writeJson(checkFile(), result);
  return result;
}

export function deleteState() {
  fs.rmSync(dataDir(), { recursive: true, force: true });
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'",
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function serveFile(res, dir, rel) {
  const p = path.normalize(path.join(dir, rel));
  if (!p.startsWith(dir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return send(res, 404, { error: 'not found' });
  send(res, 200, fs.readFileSync(p), TYPES[path.extname(p)] || 'application/octet-stream');
}

function readBody(req, limit = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function fxRates(baseCcy, symbols) {
  // Free ECB reference rates. Returns base units per 1 unit of each currency.
  const url = `https://api.frankfurter.app/latest?from=${encodeURIComponent(baseCcy)}&to=${symbols.map(encodeURIComponent).join(',')}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`rate service returned ${r.status}`);
  const j = await r.json();
  const out = {};
  for (const [k, v] of Object.entries(j.rates || {})) if (v > 0) out[k] = Math.round((1 / v) * 1e6) / 1e6;
  return { date: j.date, rates: out };
}

export function createServer({ port }) {
  const allowedHosts = () => [`127.0.0.1:${port}`, `localhost:${port}`];
  return http.createServer(async (req, res) => {
    try {
      // DNS-rebinding and cross-site protection
      if (!allowedHosts().includes(req.headers.host)) return send(res, 403, { error: 'forbidden host' });
      if (req.method !== 'GET') {
        const origin = req.headers.origin;
        if (!origin || !allowedHosts().map((h) => `http://${h}`).includes(origin)) return send(res, 403, { error: 'forbidden origin' });
      }
      const url = new URL(req.url, `http://${req.headers.host}`);
      const p = url.pathname;

      if (p === '/api/meta') return send(res, 200, { version: PKG.version, dataDir: dataDir(), today: todayLocal() });
      if (p === '/api/export.xlsx' && req.method === 'GET') {
        const st = loadState();
        if (!st) return send(res, 404, { error: 'No forecast yet.' });
        const today = todayLocal();
        const buf = buildWorkbook(st, forecast(st, { today }), { today });
        const name = `${String(st.company?.name || 'cash').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'cash'}-13-week-forecast-${today}.xlsx`;
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}"`, 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
        return res.end(buf);
      }
      if (p === '/api/state') {
        if (req.method === 'GET') return send(res, 200, { state: loadState() });
        if (req.method === 'PUT') {
          const state = JSON.parse(await readBody(req));
          if (!state || typeof state !== 'object' || !state.company) return send(res, 400, { error: 'invalid state' });
          state.updatedAt = new Date().toISOString();
          saveState(state);
          maybeAlert(state, `http://127.0.0.1:${port}/`).catch(() => {});
          return send(res, 200, { ok: true, updatedAt: state.updatedAt });
        }
        if (req.method === 'DELETE') { await qbo.revoke(qboStore).catch(() => {}); await xero.revoke(xeroStore).catch(() => {}); setSecret('netsuite', null); setSecret('intacct', null); setSecret('stripe', null); deleteState(); return send(res, 200, { ok: true }); }
      }
      if (p === '/api/brand') {
        if (req.method === 'GET') return send(res, 200, publicBrand(dataDir()));
        if (req.method === 'PUT') {
          const body = JSON.parse(await readBody(req, Math.ceil(MAX_LOGO * 1.4) + 64 * 1024));
          const patch = {};
          if (body.logo === null) patch.logo = null; else if (body.logo) patch.logo = fromDataUrl(body.logo);
          if (body.colors !== undefined) patch.colors = body.colors;
          if (body.autoColors !== undefined) patch.autoColors = body.autoColors;
          if (body.dismissed !== undefined) patch.dismissed = body.dismissed;
          try { saveBrand(dataDir(), patch); } catch (e) { return send(res, 400, { error: e.message }); }
          return send(res, 200, publicBrand(dataDir()));
        }
        if (req.method === 'DELETE') { resetBrand(dataDir()); return send(res, 200, publicBrand(dataDir())); }
      }
      if (p === '/api/brand/logo' && req.method === 'GET') {
        const logo = readLogo(dataDir());
        if (!logo) return send(res, 404, { error: 'No logo.' });
        // an SVG can carry script: shown only as an image, never as a page
        res.writeHead(200, { 'Content-Type': logo.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'Content-Disposition': 'inline; filename="logo"' });
        return res.end(logo.data);
      }
      if (p === '/api/alerts' && req.method === 'GET') {
        return send(res, 200, { passwordSet: !!loadSecrets().smtpPassword, log: loadLog().slice(-10).reverse() });
      }
      if (p === '/api/secrets' && req.method === 'PUT') {
        const body = JSON.parse(await readBody(req, 64 * 1024));
        const sec = loadSecrets();
        if (typeof body.smtpPassword === 'string') {
          if (body.smtpPassword) sec.smtpPassword = body.smtpPassword; else delete sec.smtpPassword;
        }
        writeJson(secretsFile(), sec);
        return send(res, 200, { ok: true, passwordSet: !!sec.smtpPassword });
      }
      if (p === '/api/alerts/test' && req.method === 'POST') {
        const state = loadState();
        if (!state) return send(res, 400, { error: 'Nothing to send yet' });
        const name = state.company?.name || 'your company';
        try {
          const r = await deliver(state, {
            subject: `Test: cash alerts for ${name} are set up`,
            text: `This is a test from Cash Flow Forecast.\n\nYou will get an email like this when ${name}'s forecast shows cash falling below its minimum buffer even after delaying bills, so you can plan a draw on the credit line in time.\n\nSent from the computer that runs the forecast.`,
          });
          appendLog({ kind: 'test', ok: true, to: r.accepted });
          return send(res, 200, { ok: true, accepted: r.accepted });
        } catch (e) {
          appendLog({ kind: 'test', ok: false, error: e.message });
          return send(res, 400, { error: e.message });
        }
      }
      if (p === '/api/register' && req.method === 'POST') {
        const b = JSON.parse((await readBody(req, 4096)) || '{}');
        try {
          const j = await broker('/api/register', { name: b.name, company: b.company, email: b.email, consent: b.consent === true });
          challenge = j.challenge;
          return send(res, 200, { ok: true });
        } catch (e) { return send(res, 400, { error: e.message }); }
      }
      if (p === '/api/register/verify' && req.method === 'POST') {
        const b = JSON.parse((await readBody(req, 1024)) || '{}');
        if (!challenge) return send(res, 400, { error: 'Ask for a new code first.' });
        try {
          const j = await broker('/api/verify', { challenge, code: String(b.code || ''), version: PKG.version });
          challenge = null;
          const sec = loadSecrets();
          sec.registration = { license: j.license, name: j.name, company: j.company, email: j.email, at: new Date().toISOString() };
          writeJson(secretsFile(), sec);
          return send(res, 200, { registered: true, name: j.name, company: j.company, email: j.email });
        } catch (e) { return send(res, 400, { error: e.message }); }
      }
      if (p === '/connect/quickbooks/start' && req.method === 'GET') {
        const home = (hash) => { res.writeHead(302, { Location: `http://127.0.0.1:${port}/#${hash}`, 'Cache-Control': 'no-store' }); res.end(); };
        if (!registration()) return home('register-quickbooks');
        qboError = null;
        try {
          res.writeHead(302, { Location: await qbo.authorizeUrl(port), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
          return res.end();
        } catch (e) { qboError = e.message; return home('qbo-error'); }
      }
      if (p === '/connect/quickbooks/callback' && req.method === 'GET') {
        const back = (hash) => { res.writeHead(302, { Location: `http://127.0.0.1:${port}/#${hash}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); res.end(); };
        const q = url.searchParams;
        if (!qbo.takeState(q.get('state') || '')) { qboError = 'The QuickBooks sign-in expired or did not start here. Try again.'; return back('qbo-error'); }
        if (q.get('error')) { qboError = q.get('error') === 'access_denied' ? 'QuickBooks access was not granted.' : `QuickBooks sign-in failed (${q.get('error')}).`; return back('qbo-error'); }
        try {
          qboStore.set(await qbo.exchangeCode(q.get('code'), q.get('realmId'), port));
          return back('qbo-connected');
        } catch (e) { qboError = e.message; return back('qbo-error'); }
      }
      if (p === '/connect/xero/start' && req.method === 'GET') {
        const home = (hash) => { res.writeHead(302, { Location: `http://127.0.0.1:${port}/#${hash}`, 'Cache-Control': 'no-store' }); res.end(); };
        if (!registration()) return home('register-xero');
        xeroError = null;
        try {
          res.writeHead(302, { Location: await xero.authorizeUrl(port), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
          return res.end();
        } catch (e) { xeroError = e.message; return home('xero-error'); }
      }
      if (p === '/connect/xero/callback' && req.method === 'GET') {
        const back = (hash) => { res.writeHead(302, { Location: `http://127.0.0.1:${port}/#${hash}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); res.end(); };
        const q = url.searchParams;
        if (!xero.takeState(q.get('state') || '')) { xeroError = 'The Xero sign-in expired or did not start here. Try again.'; return back('xero-error'); }
        if (q.get('error')) { xeroError = q.get('error') === 'access_denied' ? 'Xero access was not granted.' : `Xero sign-in failed (${q.get('error')}).`; return back('xero-error'); }
        try {
          xeroStore.set(await xero.exchangeCode(q.get('code'), port));
          return back('xero-connected');
        } catch (e) { xeroError = e.message; return back('xero-error'); }
      }
      if (p === '/api/connect/xero/sync' && req.method === 'POST') {
        try { return send(res, 200, await syncXero()); } catch (e) { xeroError = e.message; return send(res, 400, { error: e.message }); }
      }
      if (p === '/api/connect/xero/disconnect' && req.method === 'POST') {
        await xero.revoke(xeroStore);
        const st = loadState();
        if (st?.connections?.xero) { delete st.connections.xero; saveState(st); }
        return send(res, 200, { ok: true });
      }
      if (p === '/api/connect/status' && req.method === 'GET') {
        const t = qboStore.get();
        const reg = registration();
        const conn = loadState()?.connections || {};
        const other = (k) => ({ available: true, connected: !!secretOf(k), error: connErrors[k] || null, company: conn[k]?.company || null, lastSync: conn[k]?.lastSync || null });
        return send(res, 200, { registration: reg ? { name: reg.name, company: reg.company, email: reg.email } : null, quickbooks: { available: qbo.available(), mode: qbo.config().mode, connected: !!t, env: t?.env || qbo.config().env, error: qboError, company: conn.quickbooks?.company || null, lastSync: conn.quickbooks?.lastSync || null }, xero: { available: await xero.available(), mode: xero.config().mode, connected: !!xeroStore.get(), error: xeroError, company: conn.xero?.company || null, lastSync: conn.xero?.lastSync || null }, netsuite: other('netsuite'), intacct: other('intacct'), stripe: other('stripe') });
      }
      // NetSuite and Stripe: save credentials (after the free registration),
      // refresh, disconnect. Credentials are checked by a first refresh and
      // only kept if it works.
      const m = /^\/api\/connect\/(netsuite|intacct|stripe)\/(connect|sync|disconnect)$/.exec(p);
      if (m && req.method === 'POST') {
        const [, kind, action] = m;
        const run = { netsuite: syncNetSuite, intacct: syncIntacct, stripe: syncStripe }[kind];
        if (action === 'disconnect') {
          setSecret(kind, null);
          const st = loadState();
          if (st?.connections?.[kind]) { delete st.connections[kind]; saveState(st); }
          return send(res, 200, { ok: true });
        }
        if (action === 'connect') {
          if (!registration()) return send(res, 403, { error: 'Register (free) to connect.', register: true });
          const b = JSON.parse((await readBody(req, 8192)) || '{}');
          const creds = kind === 'netsuite'
            ? { account: netsuite.normAccount(b.account), consumerKey: String(b.consumerKey || '').trim(), consumerSecret: String(b.consumerSecret || '').trim(), tokenId: String(b.tokenId || '').trim(), tokenSecret: String(b.tokenSecret || '').trim() }
            : kind === 'intacct'
              ? { senderId: String(b.senderId || '').trim(), senderPassword: String(b.senderPassword || ''), companyId: String(b.companyId || '').trim(), userId: String(b.userId || '').trim(), userPassword: String(b.userPassword || ''), entityId: String(b.entityId || '').trim() }
              : { key: String(b.key || '').trim() };
          const bad = kind === 'netsuite' ? netsuite.checkCreds(creds) : kind === 'intacct' ? intacct.checkCreds(creds) : stripe.checkKey(creds.key);
          if (bad) return send(res, 400, { error: bad });
          const before = secretOf(kind);
          setSecret(kind, creds);
          try { connErrors[kind] = null; return send(res, 200, await run()); } catch (e) { setSecret(kind, before); return send(res, 400, { error: e.message }); }
        }
        try { connErrors[kind] = null; return send(res, 200, await run()); } catch (e) { connErrors[kind] = e.message; return send(res, 400, { error: e.message }); }
      }
      if (p === '/api/connect/quickbooks/sync' && req.method === 'POST') {
        try { return send(res, 200, await syncQuickBooks()); } catch (e) { return send(res, 400, { error: e.message }); }
      }
      if (p === '/api/connect/quickbooks/disconnect' && req.method === 'POST') {
        await qbo.revoke(qboStore);
        const st = loadState();
        if (st?.connections?.quickbooks) { delete st.connections.quickbooks; saveState(st); }
        return send(res, 200, { ok: true });
      }
      if (p === '/api/schedule') {
        if (req.method === 'PUT') {
          const body = JSON.parse((await readBody(req, 1024)) || '{}');
          try {
            if (body.on) await schedule.turnOn(dataDir()); else await schedule.turnOff(dataDir());
          } catch (e) { return send(res, 400, { error: e.message }); }
        }
        return send(res, 200, { on: await schedule.status(), hour: schedule.HOUR, lastCheck: lastCheck() });
      }
      if (p === '/api/sample' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        const state = buildSample(body.today || todayLocal());
        state.updatedAt = new Date().toISOString();
        saveState(state);
        return send(res, 200, { state });
      }
      if (p === '/api/fx' && req.method === 'GET') {
        const b = url.searchParams.get('base') || 'USD';
        const syms = (url.searchParams.get('symbols') || '').split(',').filter((s) => /^[A-Z]{3}$/.test(s) && s !== b);
        if (!/^[A-Z]{3}$/.test(b) || !syms.length) return send(res, 400, { error: 'bad currencies' });
        try { return send(res, 200, await fxRates(b, syms)); } catch (e) { return send(res, 502, { error: `Could not reach the exchange rate service (${e.message}). Enter rates by hand.` }); }
      }
      if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
      if (p === '/' || p === '/index.html') return serveFile(res, WEB, 'index.html');
      if (p.startsWith('/engine/')) return serveFile(res, ENGINE, p.slice('/engine/'.length));
      return serveFile(res, WEB, p.slice(1));
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  });
}

export function start({ port = 4813, tries = 20 } = {}) {
  return new Promise((resolve, reject) => {
    const attempt = (pt, left) => {
      const srv = createServer({ port: pt });
      srv.once('error', (e) => {
        if (e.code === 'EADDRINUSE' && left > 0) attempt(pt + 1, left - 1);
        else reject(e);
      });
      srv.listen(pt, '127.0.0.1', () => resolve({ server: srv, port: pt, url: `http://127.0.0.1:${pt}/` }));
    };
    attempt(port, tries);
  });
}
