// NetSuite connector (beta). Uses token-based authentication: the founder's
// NetSuite admin creates an integration record and an access token for a
// read-only role, then pastes the five values into the app. They stay on this
// computer. Reads open invoices, open bills, bank balances and recent bank
// activity with SuiteQL. Nothing is ever changed in NetSuite.

import crypto from 'node:crypto';
import { addDays } from '../engine/dates.js';

const HISTORY_DAYS = 120;
const PAGE = 1000;
const MAX_ROWS = 100000;

// Account IDs look like 1234567 or 1234567_SB1 (sandbox). The host uses
// lower case with a dash: 1234567-sb1.suitetalk.api.netsuite.com
export const normAccount = (a) => String(a || '').trim().toUpperCase().replace(/-/g, '_');
const host = (account) => process.env.CFF_NETSUITE_HOST || `https://${normAccount(account).toLowerCase().replace(/_/g, '-')}.suitetalk.api.netsuite.com`;

export function checkCreds(c) {
  if (!/^[0-9]+(_SB[0-9]+|_RP[0-9]+)?$/.test(normAccount(c.account))) return 'The account ID looks like 1234567 (or 1234567_SB1 for a sandbox). Find it in NetSuite under Setup, Company, Company Information.';
  for (const [k, n] of [['consumerKey', 'consumer key'], ['consumerSecret', 'consumer secret'], ['tokenId', 'token ID'], ['tokenSecret', 'token secret']]) {
    if (!/^[A-Za-z0-9]{20,}$/.test(String(c[k] || '').trim())) return `The ${n} does not look right. Copy it again from NetSuite.`;
  }
  return '';
}

const pct = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);

// OAuth 1.0a signature (HMAC-SHA256), as NetSuite token-based auth requires.
export function authHeader(c, method, url, { nonce = crypto.randomBytes(16).toString('hex'), timestamp = Math.floor(Date.now() / 1000) } = {}) {
  const u = new URL(url);
  const oauth = {
    oauth_consumer_key: c.consumerKey, oauth_nonce: nonce, oauth_signature_method: 'HMAC-SHA256',
    oauth_timestamp: String(timestamp), oauth_token: c.tokenId, oauth_version: '1.0',
  };
  const params = [...u.searchParams.entries(), ...Object.entries(oauth)].map(([k, v]) => [pct(k), pct(v)]).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1));
  const base = [method.toUpperCase(), pct(`${u.protocol}//${u.host}${u.pathname}`), pct(params.map(([k, v]) => `${k}=${v}`).join('&'))].join('&');
  const sig = crypto.createHmac('sha256', `${pct(c.consumerSecret)}&${pct(c.tokenSecret)}`).update(base).digest('base64');
  const realm = normAccount(c.account);
  return `OAuth realm="${realm}",${Object.entries({ ...oauth, oauth_signature: sig }).map(([k, v]) => `${k}="${pct(v)}"`).join(',')}`;
}

async function suiteql(c, q) {
  const out = [];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
    const url = `${host(c.account)}/services/rest/query/v1/suiteql?limit=${PAGE}&offset=${offset}`;
    let r;
    try {
      r = await fetch(url, {
        method: 'POST',
        headers: { Authorization: authHeader(c, 'POST', url), 'Content-Type': 'application/json', Prefer: 'transient', Accept: 'application/json' },
        body: JSON.stringify({ q }), signal: AbortSignal.timeout(60000),
      });
    } catch { throw new Error('NetSuite is not reachable. Check the account ID and your internet connection.'); }
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) throw new Error('NetSuite did not accept the credentials. Check all five values, and that the token is for this account.');
    if (r.status === 403) throw new Error('The NetSuite role cannot run this query. It needs REST Web Services, Log in using Access Tokens, and view access to transactions and accounts.');
    if (!r.ok) throw new Error(j['o:errorDetails']?.[0]?.detail || j.title || `NetSuite returned ${r.status}`);
    out.push(...(j.items || []));
    if (!j.hasMore) break;
  }
  return out;
}

// NetSuite returns dates as M/D/YYYY by default; SuiteQL TO_CHAR makes them ISO.
const iso = (d) => (d ? String(d).slice(0, 10) : null);
const n2 = (x) => Math.round(Number(x || 0) * 100) / 100;

export function toImports({ company, base, invoices, bills, banks, activity }) {
  const ar = { kind: 'ar', items: invoices.map((x) => ({ number: x.tranid || x.id, name: x.entityname || 'Customer', date: iso(x.trandate), due: iso(x.duedate), amount: n2(Math.abs(x.unpaid)), currency: x.currency || base })).filter((x) => x.amount > 0.005) };
  const ap = { kind: 'ap', items: bills.map((x) => ({ number: x.tranid || x.id, name: x.entityname || 'Supplier', date: iso(x.trandate), due: iso(x.duedate), amount: n2(Math.abs(x.unpaid)), currency: x.currency || base })).filter((x) => x.amount > 0.005) };
  const tx = Object.fromEntries(banks.map((a) => [String(a.id), []]));
  for (const t of activity) {
    const k = String(t.account);
    if (tx[k] && t.amount) tx[k].push({ date: iso(t.trandate), amount: n2(t.amount), description: t.entityname || t.memo || t.trantype || 'Bank activity' });
  }
  const bankFiles = banks.map((a) => ({
    kind: 'bank', items: tx[String(a.id)], currency: base,
    newAccount: { id: `ns-${a.id}`, name: a.name, currency: base, balance: n2(a.balance) },
  }));
  return { companyName: company || 'Your company', home: base, files: [ar, ap, ...bankFiles] };
}

export async function pull(c, today) {
  const since = addDays(today, -HISTORY_DAYS);
  const [cur, sub] = await Promise.all([
    suiteql(c, "SELECT symbol FROM currency WHERE isbasecurrency = 'T'").catch(() => []),
    suiteql(c, 'SELECT name FROM subsidiary WHERE parent IS NULL').catch(() => []),
  ]);
  const base = String(cur[0]?.symbol || 'USD').toUpperCase();
  const open = (type) => `SELECT t.id, t.tranid, BUILTIN.DF(t.entity) AS entityname, TO_CHAR(t.trandate, 'YYYY-MM-DD') AS trandate, TO_CHAR(t.duedate, 'YYYY-MM-DD') AS duedate, t.foreignamountunpaid AS unpaid, BUILTIN.DF(t.currency) AS currency FROM transaction t WHERE t.type = '${type}' AND t.foreignamountunpaid <> 0`;
  // Bank balances and activity are in the base currency (beta: one currency).
  const [invoices, bills, banks, activity] = await Promise.all([
    suiteql(c, open('CustInvc')),
    suiteql(c, open('VendBill')),
    suiteql(c, "SELECT a.id, a.accountsearchdisplaynamecopy AS name, SUM(tal.amount) AS balance FROM account a LEFT JOIN transactionaccountingline tal ON tal.account = a.id AND tal.posting = 'T' WHERE a.accttype = 'Bank' AND a.isinactive = 'F' GROUP BY a.id, a.accountsearchdisplaynamecopy"),
    suiteql(c, `SELECT tal.account, TO_CHAR(t.trandate, 'YYYY-MM-DD') AS trandate, tal.amount, BUILTIN.DF(t.entity) AS entityname, t.memo, BUILTIN.DF(t.type) AS trantype FROM transactionaccountingline tal JOIN transaction t ON t.id = tal.transaction JOIN account a ON a.id = tal.account WHERE a.accttype = 'Bank' AND tal.posting = 'T' AND t.trandate >= TO_DATE('${since}', 'YYYY-MM-DD')`),
  ]);
  return toImports({ company: sub[0]?.name || `NetSuite ${normAccount(c.account)}`, base, invoices, bills, banks, activity });
}
