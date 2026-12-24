// Xero connector. Signs in with Xero (OAuth 2.0), keeps the tokens on this
// computer, and reads open invoices and bills, bank accounts and balances, and
// recent bank activity. Read-only scopes: nothing is ever written back.

import crypto from 'node:crypto';
import { addDays } from '../engine/dates.js';
import { brokerUrl } from './quickbooks.js';

const AUTH_URL = () => process.env.CFF_XERO_LOGIN || 'https://login.xero.com/identity/connect/authorize';
const TOKEN_URL = () => `${process.env.CFF_XERO_IDENTITY || 'https://identity.xero.com'}/connect/token`;
const REVOKE_URL = () => `${process.env.CFF_XERO_IDENTITY || 'https://identity.xero.com'}/connect/revocation`;
const API = () => process.env.CFF_XERO_API || 'https://api.xero.com';
// Granular, read-only scopes (Xero apps created from March 2026 use these).
export const SCOPES = 'offline_access accounting.settings.read accounting.invoices.read accounting.payments.read accounting.banktransactions.read accounting.reports.banksummary.read';
const HISTORY_DAYS = 120;

// Same two modes as QuickBooks: 'broker' (Scepter's connection service holds
// the secret; needs the free registration) or 'direct' (XERO_CLIENT_ID and
// XERO_CLIENT_SECRET in .env; the secret never leaves this computer).
let remote = null; let remoteAt = 0;
async function remoteConfig() {
  if (remote && Date.now() - remoteAt < 10 * 60 * 1000) return remote;
  const r = await fetch(`${brokerUrl()}/api/config`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('Scepter\'s connection service is not reachable. Try again later, or upload files instead.');
  remote = (await r.json()).xero; remoteAt = Date.now();
  if (!remote) throw new Error('Xero connections are not available yet. Upload your Xero exports instead.');
  return remote;
}
export function config() {
  const direct = !!(process.env.XERO_CLIENT_ID && process.env.XERO_CLIENT_SECRET);
  return { mode: direct ? 'direct' : 'broker', clientId: direct ? process.env.XERO_CLIENT_ID : remote?.clientId || '', clientSecret: direct ? process.env.XERO_CLIENT_SECRET : '' };
}
export const redirectUri = (port) => `http://localhost:${port}/connect/xero/callback`;
let failedAt = 0;
export async function available() {
  if (config().mode === 'direct') return true;
  if (Date.now() - failedAt < 2 * 60 * 1000) return false; // don't wait on every status call
  try { return !!(await remoteConfig()); } catch { failedAt = Date.now(); return false; }
}

const pending = new Map();
export async function authorizeUrl(port) {
  const direct = config().mode === 'direct';
  const rc = direct ? null : await remoteConfig();
  const nonce = crypto.randomBytes(24).toString('base64url');
  const state = `${Buffer.from(JSON.stringify({ p: port })).toString('base64url')}.${nonce}`;
  pending.set(state, Date.now() + 10 * 60 * 1000);
  const q = new URLSearchParams({ response_type: 'code', client_id: direct ? config().clientId : rc.clientId, redirect_uri: direct ? redirectUri(port) : rc.redirectUri, scope: SCOPES, state });
  return `${AUTH_URL()}?${q}`;
}
export function takeState(state) {
  const exp = pending.get(state);
  pending.delete(state);
  for (const [k, v] of pending) if (v < Date.now()) pending.delete(k);
  return !!exp && exp > Date.now();
}

let licenseOf = () => null;
export function useLicense(fn) { licenseOf = fn; }

const shape = (j) => { const now = Date.now(); return { access: j.access_token, refresh: j.refresh_token, expiresAt: now + ((j.expires_in ?? 1800) - 60) * 1000, refreshExpiresAt: now + 60 * 24 * 3600 * 1000 }; };
async function tokenRequest(body) {
  const c = config();
  const r = await fetch(TOKEN_URL(), {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body), signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || `Xero sign-in failed (${r.status})`);
  return shape(j);
}
async function brokerToken(body) {
  const r = await fetch(`${brokerUrl()}/api/xero/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, license: licenseOf() }), signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || `Connection service returned ${r.status}`);
  return shape(j);
}

function authEvent(jwt) {
  try { return JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString()).authentication_event_id || null; } catch { return null; }
}

// After sign-in: pick the organisation the user chose.
export async function exchangeCode(code, port) {
  const c = config();
  const t = c.mode === 'direct'
    ? await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(port) })
    : await brokerToken({ code });
  const r = await fetch(`${API()}/connections`, { headers: { Authorization: `Bearer ${t.access}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  const list = await r.json().catch(() => []);
  const all = (Array.isArray(list) ? list : []).filter((x) => (x.tenantType || 'ORGANISATION') === 'ORGANISATION')
    .sort((a, b) => String(b.createdDateUtc || '').localeCompare(String(a.createdDateUtc || '')));
  // Prefer the organisation(s) picked in this sign-in: they share its authentication event id.
  const ev = authEvent(t.access);
  const picked = ev ? all.filter((x) => x.authEventId === ev) : [];
  const orgs = picked.length ? picked : all;
  if (!orgs.length) throw new Error('No Xero organisation was shared. Connect again and pick your organisation.');
  return { ...t, tenantId: orgs[0].tenantId, tenantName: orgs[0].tenantName, connectionId: orgs[0].id, mode: c.mode, connectedAt: new Date().toISOString() };
}

// Refresh tokens rotate: every refresh returns a new one, which must be saved.
async function fresh(store) {
  const t = store.get();
  if (!t) throw new Error('Xero is not connected.');
  if ((t.mode || 'direct') !== config().mode) throw new Error('Xero was connected another way. Connect again.');
  if (t.mode === 'broker' && !remote) await remoteConfig().catch(() => {});
  if (Date.now() < t.expiresAt) return t;
  if (t.refreshExpiresAt && Date.now() > t.refreshExpiresAt) { store.set(null); throw new Error('The Xero connection expired after 60 days without a refresh. Connect again.'); }
  const n = config().mode === 'direct' ? await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh }) : await brokerToken({ refresh_token: t.refresh });
  const next = { ...t, ...n };
  store.set(next);
  return next;
}

export async function revoke(store) {
  const t = store.get();
  store.set(null);
  if (!t) return;
  if (t.connectionId) await fetch(`${API()}/connections/${encodeURIComponent(t.connectionId)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${t.access}` }, signal: AbortSignal.timeout(10000) }).catch(() => {});
  if (t.mode === 'broker') {
    await fetch(`${brokerUrl()}/api/xero/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t.refresh, license: licenseOf() }), signal: AbortSignal.timeout(10000) }).catch(() => {});
    return;
  }
  const c = config();
  await fetch(REVOKE_URL(), { method: 'POST', headers: { Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t.refresh }), signal: AbortSignal.timeout(10000) }).catch(() => {});
}

async function api(store, path, params = {}) {
  const t = await fresh(store);
  const q = new URLSearchParams(params);
  const r = await fetch(`${API()}/api.xro/2.0${path}${q.size ? `?${q}` : ''}`, {
    headers: { Authorization: `Bearer ${t.access}`, 'xero-tenant-id': t.tenantId, Accept: 'application/json' },
    signal: AbortSignal.timeout(30000),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { store.set({ ...t, expiresAt: 0 }); throw new Error('Xero refused the request. Try Refresh again, or reconnect.'); }
  if (r.status === 403) throw new Error('Xero did not allow this read. Reconnect Xero and approve every permission it asks for.');
  if (r.status === 429) throw new Error('Xero asked us to slow down. Wait a minute and refresh again.');
  if (!r.ok) throw new Error(j.Detail || j.Message || j.Title || `Xero returned ${r.status}`);
  return j;
}
async function pages(store, path, key, params) {
  const out = [];
  for (let page = 1; page <= 200; page++) {
    const j = await api(store, path, { ...params, page: String(page), pageSize: '500' });
    const rows = j[key] || [];
    out.push(...rows);
    if (rows.length < 500) break;
  }
  return out;
}

// Xero dates: "/Date(1735603200000+0000)/" or "2026-12-31T00:00:00"
export function xdate(v) {
  const s = String(v || '');
  const m = /\/Date\((-?\d+)/.exec(s);
  if (m) return new Date(Number(m[1])).toISOString().slice(0, 10);
  const d = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return d ? d[1] : null;
}
const n2 = (x) => Math.round(Number(x || 0) * 100) / 100;

// BankSummary report: one row per bank account; last cell is the closing balance.
function balances(report) {
  const out = {};
  const walk = (rows) => {
    for (const r of rows || []) {
      if (r.Rows) walk(r.Rows);
      if (r.RowType !== 'Row' || !r.Cells?.length) continue;
      const id = r.Cells[0].Attributes?.find((a) => /account/i.test(a.Id))?.Value;
      const last = r.Cells[r.Cells.length - 1]?.Value;
      if (id && last !== undefined && last !== '') out[id] = Number(last);
    }
  };
  walk(report?.Reports?.[0]?.Rows);
  return out;
}

export function toImports({ org, invoices, accounts, summary, bankTx, payments }) {
  const home = org?.BaseCurrency || 'USD';
  const open = (x) => ({ number: x.InvoiceNumber || x.Reference || x.InvoiceID, name: x.Contact?.Name || 'Unknown', date: xdate(x.DateString || x.Date), due: xdate(x.DueDateString || x.DueDate), amount: n2(x.AmountDue), currency: x.CurrencyCode || home });
  const live = invoices.filter((x) => x.Status === 'AUTHORISED' && Number(x.AmountDue) > 0.005);
  const ar = { kind: 'ar', items: live.filter((x) => x.Type === 'ACCREC').map(open) };
  const ap = { kind: 'ap', items: live.filter((x) => x.Type === 'ACCPAY').map(open) };
  const active = accounts.filter((a) => a.Type === 'BANK' && a.Status !== 'ARCHIVED');
  const banks = active.filter((a) => a.BankAccountType !== 'CREDITCARD');
  const bal = balances(summary);
  const tx = Object.fromEntries(banks.map((a) => [a.AccountID, []]));
  const add = (id, date, amount, description) => { if (tx[id] && date && amount) tx[id].push({ date, amount: n2(amount), description }); };
  for (const t of bankTx) {
    if (t.Status === 'DELETED' || t.Status === 'VOIDED') continue;
    const sign = /^RECEIVE/.test(t.Type) ? 1 : -1;
    add(t.BankAccount?.AccountID, xdate(t.DateString || t.Date), sign * Math.abs(Number(t.Total)), t.Contact?.Name || (/TRANSFER/.test(t.Type) ? 'Transfer' : t.Reference) || 'Bank activity');
  }
  for (const p of payments) {
    if (p.Status === 'DELETED') continue;
    const into = /^(ACCRECPAYMENT|APCREDITPAYMENT|APOVERPAYMENTPAYMENT|APPREPAYMENTPAYMENT)$/.test(p.PaymentType) || p.Invoice?.Type === 'ACCREC';
    add(p.Account?.AccountID, xdate(p.DateString || p.Date), (into ? 1 : -1) * Math.abs(Number(p.Amount)), p.Invoice?.Contact?.Name || 'Payment');
  }
  const bankFiles = banks.map((a) => ({
    kind: 'bank', items: tx[a.AccountID], currency: a.CurrencyCode || home,
    newAccount: { id: `xero-${a.AccountID}`, name: a.Name, currency: a.CurrencyCode || home, balance: n2(bal[a.AccountID] ?? 0) },
  }));
  const cards = active.filter((a) => a.BankAccountType === 'CREDITCARD').map((a) => ({ name: a.Name, balance: Math.abs(n2(bal[a.AccountID] ?? 0)), currency: a.CurrencyCode || home }));
  return { companyName: org?.Name || 'Your company', home, files: [ar, ap, ...bankFiles], cards };
}

export async function pull(store, today) {
  const since = addDays(today, -HISTORY_DAYS);
  const dt = `DateTime(${since.slice(0, 4)},${Number(since.slice(5, 7))},${Number(since.slice(8, 10))})`;
  const org = (await api(store, '/Organisation')).Organisations?.[0];
  const invoices = await pages(store, '/Invoices', 'Invoices', { Statuses: 'AUTHORISED', summaryOnly: 'true' });
  const accounts = (await api(store, '/Accounts', { where: 'Type=="BANK"' })).Accounts || [];
  const summary = await api(store, '/Reports/BankSummary', { fromDate: today, toDate: today });
  const bankTx = await pages(store, '/BankTransactions', 'BankTransactions', { where: `Date>=${dt}` });
  const payments = await pages(store, '/Payments', 'Payments', { where: `Date>=${dt}` });
  return toImports({ org, invoices, accounts, summary, bankTx, payments });
}
