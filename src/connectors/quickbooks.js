// QuickBooks Online connector. Signs in with Intuit (OAuth 2.0), keeps the
// tokens on this computer, and reads open invoices, open bills, bank
// accounts and recent bank activity. Read-only: nothing is ever written back.

import crypto from 'node:crypto';
import { addDays } from '../engine/dates.js';

// Sign-in endpoints come from Intuit's discovery document (cached for a day),
// with the published defaults as a fallback if it cannot be reached.
const FALLBACK = {
  authorization_endpoint: 'https://appcenter.intuit.com/connect/oauth2',
  token_endpoint: 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
  revocation_endpoint: 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke',
};
const discovered = {};
export async function endpoints(env) {
  const key = env === 'production' ? 'production' : 'sandbox';
  const hit = discovered[key];
  if (hit && Date.now() - hit.at < 24 * 60 * 60 * 1000) return hit.doc;
  const url = key === 'production'
    ? 'https://developer.api.intuit.com/.well-known/openid_configuration'
    : 'https://developer.api.intuit.com/.well-known/openid_sandbox_configuration';
  try {
    const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    const j = r.ok ? await r.json() : {};
    const doc = { ...FALLBACK };
    for (const k of Object.keys(FALLBACK)) if (typeof j[k] === 'string' && j[k].startsWith('https://')) doc[k] = j[k];
    discovered[key] = { doc, at: Date.now() };
    return doc;
  } catch { return hit?.doc || FALLBACK; }
}
const SCOPE = 'com.intuit.quickbooks.accounting';
const MINOR = '75';
const HISTORY_DAYS = 120;

// Two ways to sign in:
// - 'broker' (normal): Scepter's connection service holds the Intuit secret and
//   needs a free registration. Settings come from the service.
// - 'direct' (developers): your own Intuit keys in .env (QBO_CLIENT_ID and
//   QBO_CLIENT_SECRET); the secret never leaves this computer.
export const brokerUrl = () => (process.env.CFF_BROKER_URL || 'https://connect.sceptercapital.net').replace(/\/$/, '');
let remote = null; let remoteAt = 0;
async function remoteConfig() {
  if (remote && Date.now() - remoteAt < 10 * 60 * 1000) return remote;
  const r = await fetch(`${brokerUrl()}/api/config`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('Scepter\'s connection service is not reachable. Try again later, or upload files instead.');
  remote = (await r.json()).quickbooks; remoteAt = Date.now();
  if (!remote) throw new Error('QuickBooks connections are not available yet. Upload files instead.');
  return remote;
}

export function config() {
  const direct = !!(process.env.QBO_CLIENT_ID && process.env.QBO_CLIENT_SECRET);
  const env = (direct ? (process.env.QBO_ENVIRONMENT || 'sandbox') : (remote?.env || 'production')).toLowerCase() === 'production' ? 'production' : 'sandbox';
  return {
    mode: direct ? 'direct' : 'broker',
    clientId: direct ? process.env.QBO_CLIENT_ID : remote?.clientId || '',
    clientSecret: direct ? process.env.QBO_CLIENT_SECRET : '',
    env,
    api: env === 'production' ? 'https://quickbooks.api.intuit.com' : 'https://sandbox-quickbooks.api.intuit.com',
  };
}
export const available = () => config().mode === 'direct' || !!brokerUrl();
export const redirectUri = (port) => `http://localhost:${port}/connect/quickbooks/callback`;

// One-time "state" values protect the sign-in round trip from forgery. In
// broker mode the state also tells the service which local port to return to.
const pending = new Map();
export async function authorizeUrl(port) {
  const direct = config().mode === 'direct';
  const rc = direct ? null : await remoteConfig();
  const nonce = crypto.randomBytes(24).toString('base64url');
  const state = `${Buffer.from(JSON.stringify({ p: port })).toString('base64url')}.${nonce}`;
  pending.set(state, Date.now() + 10 * 60 * 1000);
  const q = new URLSearchParams({ client_id: direct ? config().clientId : rc.clientId, response_type: 'code', scope: SCOPE, redirect_uri: direct ? redirectUri(port) : rc.redirectUri, state });
  const auth = rc?.authorizeUrl || (await endpoints(config().env)).authorization_endpoint;
  return `${auth}?${q}`;
}

// registration: () => license string or null
let licenseOf = () => null;
export function useLicense(fn) { licenseOf = fn; }

async function brokerToken(body) {
  const r = await fetch(`${brokerUrl()}/api/qbo/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, license: licenseOf() }), signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${j.error_description || j.error || `Connection service returned ${r.status}`}${j.intuit_tid ? ` (Intuit reference: ${j.intuit_tid})` : ''}`);
  const now = Date.now();
  return { access: j.access_token, refresh: j.refresh_token, expiresAt: now + (j.expires_in - 60) * 1000, refreshExpiresAt: now + (j.x_refresh_token_expires_in || 0) * 1000 };
}
export function takeState(state) {
  const exp = pending.get(state);
  pending.delete(state);
  for (const [k, v] of pending) if (v < Date.now()) pending.delete(k);
  return !!exp && exp > Date.now();
}

async function tokenRequest(body) {
  const c = config();
  const r = await fetch((await endpoints(c.env)).token_endpoint, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${j.error_description || j.error || `Intuit sign-in failed (${r.status})`}${tidNote(r)}`);
  const now = Date.now();
  return { access: j.access_token, refresh: j.refresh_token, expiresAt: now + (j.expires_in - 60) * 1000, refreshExpiresAt: now + (j.x_refresh_token_expires_in || 0) * 1000 };
}

export async function exchangeCode(code, realmId, port) {
  const c = config();
  const t = c.mode === 'direct'
    ? await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(port) })
    : await brokerToken({ code });
  return { ...t, realmId, env: c.env, mode: c.mode, connectedAt: new Date().toISOString() };
}

// store: { get(): tokens|null, set(tokens|null) }
async function fresh(store) {
  const t = store.get();
  if (!t) throw new Error('QuickBooks is not connected.');
  if ((t.mode || 'direct') !== config().mode) throw new Error('QuickBooks was connected another way. Connect again.');
  if (t.mode === 'broker' && !remote) await remoteConfig().catch(() => {});
  if (Date.now() < t.expiresAt) return t;
  if (t.refreshExpiresAt && Date.now() > t.refreshExpiresAt) { store.set(null); throw new Error('The QuickBooks connection expired. Connect again.'); }
  const n = config().mode === 'direct'
    ? await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh })
    : await brokerToken({ refresh_token: t.refresh });
  const next = { ...t, ...n };
  store.set(next);
  return next;
}

// Intuit tags every response with an intuit_tid. The latest one is kept and
// shown with any error, so Intuit support can trace the exact request.
export let lastIntuitTid = null;
function tidNote(r) {
  const tid = r.headers.get('intuit_tid');
  if (tid) lastIntuitTid = tid;
  return tid ? ` (Intuit reference: ${tid})` : '';
}

async function api(store, path, params = {}) {
  const t = await fresh(store);
  const q = new URLSearchParams({ minorversion: MINOR, ...params });
  const apiBase = t.env === 'production' ? 'https://quickbooks.api.intuit.com' : 'https://sandbox-quickbooks.api.intuit.com';
  const r = await fetch(`${apiBase}/v3/company/${encodeURIComponent(t.realmId)}${path}?${q}`, {
    headers: { Authorization: `Bearer ${t.access}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(30000),
  });
  const j = await r.json().catch(() => ({}));
  const ref = tidNote(r);
  if (r.status === 401) { store.set({ ...t, expiresAt: 0 }); throw new Error(`QuickBooks refused the request. Try Refresh again, or reconnect.${ref}`); }
  if (!r.ok) throw new Error(`${j.Fault?.Error?.[0]?.Detail || j.Fault?.Error?.[0]?.Message || `QuickBooks returned ${r.status}`}${ref}`);
  return j;
}

async function query(store, entity, where = '') {
  const out = [];
  for (let start = 1; start < 100000; start += 1000) {
    const j = await api(store, '/query', { query: `select * from ${entity}${where ? ` where ${where}` : ''} startposition ${start} maxresults 1000` });
    const rows = j.QueryResponse?.[entity] || [];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

export async function revoke(store) {
  const t = store.get();
  store.set(null);
  if (!t) return;
  const c = config();
  if (t.mode === 'broker') {
    await fetch(`${brokerUrl()}/api/qbo/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t.refresh, license: licenseOf() }), signal: AbortSignal.timeout(10000) }).catch(() => {});
    return;
  }
  await fetch((await endpoints(c.env)).revocation_endpoint, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: t.refresh }),
    signal: AbortSignal.timeout(10000),
  }).catch(() => {});
}

const n2 = (x) => Math.round(Number(x || 0) * 100) / 100;

// Turns QuickBooks records into the same shape as uploaded files, so both
// paths share one set of rules (see engine/imports.js applyImports).
export function toImports({ company, prefs, invoices, bills, accounts, purchases, billPayments, deposits, payments }) {
  const home = prefs?.CurrencyPrefs?.HomeCurrency?.value || (company?.Country === 'CA' ? 'CAD' : 'USD');
  const ccy = (ref) => ref?.value || home;
  const ar = { kind: 'ar', items: invoices.filter((x) => Number(x.Balance) > 0.005).map((x) => ({ number: x.DocNumber || x.Id, name: x.CustomerRef?.name || 'Customer', date: x.TxnDate, due: x.DueDate || null, amount: n2(x.Balance), currency: ccy(x.CurrencyRef) })) };
  const ap = { kind: 'ap', items: bills.filter((x) => Number(x.Balance) > 0.005).map((x) => ({ number: x.DocNumber || x.Id, name: x.VendorRef?.name || 'Supplier', date: x.TxnDate, due: x.DueDate || null, amount: n2(x.Balance), currency: ccy(x.CurrencyRef) })) };

  const banks = accounts.filter((a) => a.AccountType === 'Bank' && a.Active !== false);
  const tx = Object.fromEntries(banks.map((a) => [a.Id, []]));
  const add = (accId, date, amount, description) => { if (tx[accId] && date && amount) tx[accId].push({ date, amount: n2(amount), description }); };
  for (const p of purchases) add(p.AccountRef?.value, p.TxnDate, -Math.abs(p.TotalAmt), p.EntityRef?.name || p.PrivateNote || p.PaymentType || 'Payment');
  for (const b of billPayments) add(b.CheckPayment?.BankAccountRef?.value, b.TxnDate, -Math.abs(b.TotalAmt), b.VendorRef?.name || 'Bill payment');
  for (const d of deposits) add(d.DepositToAccountRef?.value, d.TxnDate, Math.abs(d.TotalAmt), d.Line?.[0]?.DepositLineDetail?.Entity?.name || 'Deposit');
  for (const p of payments) add(p.DepositToAccountRef?.value, p.TxnDate, Math.abs(p.TotalAmt), p.CustomerRef?.name || 'Customer payment');
  const bankFiles = banks.map((a) => ({
    kind: 'bank', items: tx[a.Id], currency: ccy(a.CurrencyRef),
    newAccount: { id: `qbo-${a.Id}`, name: a.Name, currency: ccy(a.CurrencyRef), balance: n2(a.CurrentBalance) },
  }));
  const cards = accounts.filter((a) => a.AccountType === 'Credit Card' && a.Active !== false).map((a) => ({ name: a.Name, balance: Math.abs(n2(a.CurrentBalance)), currency: ccy(a.CurrencyRef) }));
  return { companyName: company?.CompanyName || 'Your company', home, files: [ar, ap, ...bankFiles], cards };
}

export async function pull(store, today) {
  const t = await fresh(store);
  const since = addDays(today, -HISTORY_DAYS);
  const [ci, pr] = await Promise.all([api(store, `/companyinfo/${encodeURIComponent(t.realmId)}`), api(store, '/preferences')]);
  const [invoices, bills, accounts, purchases, billPayments, deposits, payments] = await Promise.all([
    query(store, 'Invoice', "Balance > '0'"),
    query(store, 'Bill', "Balance > '0'"),
    query(store, 'Account'),
    query(store, 'Purchase', `TxnDate >= '${since}'`),
    query(store, 'BillPayment', `TxnDate >= '${since}'`),
    query(store, 'Deposit', `TxnDate >= '${since}'`),
    query(store, 'Payment', `TxnDate >= '${since}'`),
  ]);
  return toImports({ company: ci.CompanyInfo, prefs: pr.Preferences, invoices, bills, accounts, purchases, billPayments, deposits, payments });
}
