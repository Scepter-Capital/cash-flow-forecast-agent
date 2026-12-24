// NetSuite (beta) and Stripe connectors, end to end against fake services.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { authHeader, checkCreds, toImports as nsImports } from '../src/connectors/netsuite.js';
import { checkKey, toImports as stripeImports } from '../src/connectors/stripe.js';
import { todayLocal, addDays } from '../src/engine/dates.js';
import { forecast } from '../src/engine/forecast.js';

const CREDS = { account: '1234567_SB1', consumerKey: 'ck'.repeat(16), consumerSecret: 'cs'.repeat(16), tokenId: 'ti'.repeat(16), tokenSecret: 'ts'.repeat(16) };

// Independent OAuth 1.0a check, written the long way round.
function verifyOAuth(req, url, creds) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('OAuth ')) return false;
  const kv = Object.fromEntries(h.slice(6).split(',').map((p) => { const i = p.indexOf('='); return [p.slice(0, i), decodeURIComponent(p.slice(i + 2, -1))]; }));
  if (kv.realm !== '1234567_SB1' || kv.oauth_signature_method !== 'HMAC-SHA256') return false;
  const u = new URL(url);
  const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  const pairs = [];
  u.searchParams.forEach((v, k) => pairs.push(`${enc(k)}=${enc(v)}`));
  for (const k of ['oauth_consumer_key', 'oauth_nonce', 'oauth_signature_method', 'oauth_timestamp', 'oauth_token', 'oauth_version']) pairs.push(`${k}=${enc(kv[k])}`);
  pairs.sort();
  const base = `POST&${enc(u.origin + u.pathname)}&${enc(pairs.join('&'))}`;
  const want = crypto.createHmac('sha256', `${creds.consumerSecret}&${creds.tokenSecret}`).update(base).digest('base64');
  return want === kv.oauth_signature;
}

function serve(handler) {
  return new Promise((res) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => res({ s, url: `http://127.0.0.1:${s.address().port}` })); });
}
const body = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)); });

test('NetSuite: credential checks and signature format', () => {
  assert.equal(checkCreds(CREDS), '');
  assert.match(checkCreds({ ...CREDS, account: 'acme' }), /account ID/);
  assert.match(checkCreds({ ...CREDS, tokenSecret: 'short' }), /token secret/);
  const h = authHeader(CREDS, 'POST', 'https://x.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql?limit=1000&offset=0', { nonce: 'abc', timestamp: 1700000000 });
  assert.match(h, /^OAuth realm="1234567_SB1",oauth_consumer_key="ckck/);
  assert.match(h, /oauth_signature_method="HMAC-SHA256"/);
});

test('Stripe: only restricted keys are accepted', () => {
  assert.match(checkKey('sk_live_abcdefghijklmnop'), /secret key/);
  assert.match(checkKey('pk_live_abcdefghijklmnop'), /restricted key/);
  assert.equal(checkKey('rk_live_abcdefghijklmnop'), '');
});

test('Stripe records: balance per currency, sales after fees, payout delay', () => {
  const t = (type, amount, net, currency = 'usd', day = 1700000000) => ({ id: `txn_${Math.random()}`, type, amount, net, currency, created: day });
  const r = stripeImports({
    account: { settings: { payouts: { schedule: { delay_days: 7 } }, dashboard: { display_name: 'Acme' } } },
    balance: { available: [{ amount: 120000, currency: 'usd' }, { amount: 5000, currency: 'jpy' }], pending: [{ amount: 30050, currency: 'usd' }] },
    transactions: [t('charge', 10000, 9680), t('payout', -50000, -50000), t('refund', -2000, -2000), t('charge', 3000, 2900, 'jpy')],
  });
  assert.equal(r.name, 'Acme');
  const usd = r.files.find((f) => f.currency === 'USD');
  const jpy = r.files.find((f) => f.currency === 'JPY');
  assert.equal(usd.newAccount.balance, 1500.5);
  assert.equal(usd.newAccount.type, 'processor');
  assert.equal(usd.newAccount.payoutLagDays, 7);
  assert.equal(usd.newAccount.name, 'Stripe (USD)');
  assert.deepEqual(usd.items.map((x) => [x.amount, x.description]), [[96.8, 'Stripe sales (after fees)'], [-500, 'Stripe payout'], [-20, 'Stripe refund']]);
  assert.equal(jpy.newAccount.balance, 5000, 'yen has no cents');
  assert.equal(jpy.items[0].amount, 2900);
});

test('NetSuite records become import files', () => {
  const r = nsImports({
    company: 'Acme Inc', base: 'USD',
    invoices: [{ id: 1, tranid: 'INV-1', entityname: 'Big Co', trandate: '2026-11-01', duedate: '2026-12-01', unpaid: '1500.5', currency: 'USD' }, { id: 2, tranid: 'INV-2', entityname: 'Paid Co', unpaid: 0 }],
    bills: [{ id: 3, tranid: 'B-1', entityname: 'AWS', trandate: '2026-12-01', duedate: '2026-12-31', unpaid: '-800' }],
    banks: [{ id: 11, name: 'Operating', balance: '25000' }],
    activity: [{ account: 11, trandate: '2026-12-02', amount: '-800', entityname: 'AWS' }, { account: 99, trandate: '2026-12-02', amount: '5' }],
  });
  assert.equal(r.companyName, 'Acme Inc');
  assert.deepEqual(r.files[0].items.map((x) => [x.number, x.amount]), [['INV-1', 1500.5]]);
  assert.equal(r.files[1].items[0].amount, 800, 'bill amounts are positive');
  assert.equal(r.files[2].newAccount.id, 'ns-11');
  assert.equal(r.files[2].newAccount.balance, 25000);
  assert.equal(r.files[2].items.length, 1, 'activity in other accounts is left out');
});

test('connect NetSuite, then add Stripe, through the app server', async () => {
  const today = todayLocal();
  const d = (n) => addDays(today, n);
  const seen = [];
  const ns = await serve(async (req, res) => {
    const url = `${ns.url}${req.url}`;
    const q = JSON.parse(await body(req)).q;
    seen.push(q);
    if (!verifyOAuth(req, url, CREDS) || req.headers.prefer !== 'transient') { res.writeHead(401); return res.end('{}'); }
    let items = [];
    if (/FROM currency/.test(q)) items = [{ symbol: 'USD' }];
    else if (/FROM subsidiary/.test(q)) items = [{ name: 'Acme Inc' }];
    else if (/'CustInvc'/.test(q)) items = [{ id: 1, tranid: 'INV-1', entityname: 'Big Co', trandate: d(-20), duedate: d(10), unpaid: '1500', currency: 'USD' }];
    else if (/'VendBill'/.test(q)) items = [{ id: 2, tranid: 'B-1', entityname: 'AWS', trandate: d(-5), duedate: d(25), unpaid: '-800', currency: 'USD' }];
    else if (/GROUP BY/.test(q)) items = [{ id: 11, name: 'Operating', balance: '25000' }];
    else items = [7, 14, 21, 28, 35, 42].map((n) => ({ account: 11, trandate: d(-n), amount: '2000', entityname: 'STRIPE' })).concat([7, 14, 21, 28, 35, 42].map((n) => ({ account: 11, trandate: d(-n), amount: '1000', entityname: 'Customer deposit' })));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ items, hasMore: false }));
  });
  const st = await serve((req, res) => {
    if (req.headers.authorization !== 'Bearer rk_test_abcdefghijklmnop') { res.writeHead(401); return res.end('{}'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const ts = (n) => Math.floor(new Date(`${d(-n)}T12:00:00Z`).getTime() / 1000);
    if (req.url.startsWith('/v1/balance_transactions')) return res.end(JSON.stringify({ has_more: false, data: [7, 14, 21, 28, 35, 42].map((n) => ({ id: `t${n}`, type: 'charge', amount: 210000, net: 200000, currency: 'usd', created: ts(n) })) }));
    if (req.url.startsWith('/v1/balance')) return res.end(JSON.stringify({ available: [{ amount: 300000, currency: 'usd' }], pending: [] }));
    if (req.url.startsWith('/v1/account')) return res.end(JSON.stringify({ settings: { payouts: { schedule: { delay_days: 3 } } } }));
    res.end('{}');
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cff-conn-'));
  process.env.CFF_HOME = dir;
  process.env.CFF_NETSUITE_HOST = ns.url;
  process.env.CFF_STRIPE_API = st.url;
  const srv = await import(`../src/server.js?conn=${Date.now()}`);
  const { server, port } = await srv.start({ port: 4900 });
  const call = (p, b) => fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` }, body: JSON.stringify(b || {}) }).then(async (r) => ({ status: r.status, j: await r.json() }));
  try {
    // registration is required first
    let r = await call('/api/connect/netsuite/connect', CREDS);
    assert.equal(r.status, 403);
    assert.equal(r.j.register, true);
    fs.writeFileSync(path.join(dir, 'secrets.json'), JSON.stringify({ registration: { license: 'x', name: 'T', company: 'T', email: 't@x.com' } }));

    r = await call('/api/connect/netsuite/connect', { ...CREDS, tokenSecret: 'zz'.repeat(16) });
    assert.equal(r.status, 400);
    assert.match(r.j.error, /did not accept/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'))).netsuite, undefined, 'bad credentials are not kept');

    r = await call('/api/connect/netsuite/connect', { ...CREDS, account: '1234567-sb1' });
    assert.equal(r.status, 200, JSON.stringify(r.j));
    let s = r.j.state;
    assert.equal(s.source, 'netsuite');
    assert.equal(s.company.name, 'Acme Inc');
    assert.equal(s.ar[0].amount, 1500);
    assert.equal(s.ap[0].amount, 800);
    assert.equal(s.accounts[0].balance, 25000);
    assert.equal(s.newSales[0].weeklyAmount, Math.round((6 * 3000) / 13 / 100) * 100);
    assert.ok(seen.some((q) => /TO_DATE\('\d{4}-\d{2}-\d{2}'/.test(q)));

    // Stripe: secret keys refused, restricted key adds a processor account
    r = await call('/api/connect/stripe/connect', { key: 'sk_test_abcdefghijklmnop' });
    assert.equal(r.status, 400);
    r = await call('/api/connect/stripe/connect', { key: 'rk_test_abcdefghijklmnop' });
    assert.equal(r.status, 200, JSON.stringify(r.j));
    s = r.j.state;
    const stripeAcc = s.accounts.find((a) => a.id === 'stripe-usd');
    assert.equal(stripeAcc.type, 'processor');
    assert.equal(stripeAcc.balance, 3000);
    assert.equal(stripeAcc.payoutLagDays, 3);
    assert.equal(stripeAcc.payoutAccountId, 'ns-11');
    assert.equal(s.source, 'netsuite', 'Stripe adds to the forecast, it does not replace the source');
    const bankSales = s.newSales.find((n) => n.accountId === 'ns-11');
    const stripeSales = s.newSales.find((n) => n.accountId === 'stripe-usd');
    assert.equal(bankSales.weeklyAmount, Math.round((6 * 1000) / 13 / 100) * 100, 'Stripe payouts no longer count as bank sales');
    assert.equal(stripeSales.weeklyAmount, 900);
    assert.equal(stripeSales.lagDays, 0);
    assert.equal(forecast(s, { today }).weeks.length, 13);

    const status = await fetch(`http://127.0.0.1:${port}/api/connect/status`).then((x) => x.json());
    assert.equal(status.netsuite.connected, true);
    assert.equal(status.stripe.connected, true);
    assert.ok(!JSON.stringify(status).includes('tsts'), 'secrets never go to the browser');

    r = await call('/api/connect/stripe/disconnect');
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'))).stripe, undefined);
  } finally {
    server.close(); ns.s.close(); st.s.close();
    delete process.env.CFF_NETSUITE_HOST; delete process.env.CFF_STRIPE_API;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
