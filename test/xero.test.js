// Xero connector: records mapping, and the full sign-in and refresh against fake Xero servers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toImports, xdate, SCOPES } from '../src/connectors/xero.js';
import { todayLocal, addDays } from '../src/engine/dates.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const JWT1 = `${b64({ alg: 'none' })}.${b64({ authentication_event_id: 'ev-new' })}.sig`;

const ms = (iso) => `/Date(${Date.parse(`${iso}T00:00:00Z`)}+0000)/`;

test('Xero dates and scopes', () => {
  assert.equal(xdate('/Date(1798675200000+0000)/'), '2026-12-31');
  assert.equal(xdate('2026-12-01T00:00:00'), '2026-12-01');
  for (const s of SCOPES.split(' ').filter((x) => x !== 'offline_access')) assert.match(s, /\.read$/);
});

test('Xero records become import files', () => {
  const r = toImports({
    org: { Name: 'Demo Company (NZ)', BaseCurrency: 'NZD' },
    invoices: [
      { Type: 'ACCREC', Status: 'AUTHORISED', InvoiceNumber: 'INV-1', Contact: { Name: 'Ridgeway' }, DateString: '2026-11-01T00:00:00', DueDateString: '2026-12-01T00:00:00', AmountDue: 1500, CurrencyCode: 'NZD' },
      { Type: 'ACCREC', Status: 'AUTHORISED', InvoiceNumber: 'INV-2', Contact: { Name: 'Paid Ltd' }, AmountDue: 0 },
      { Type: 'ACCPAY', Status: 'AUTHORISED', InvoiceNumber: '', InvoiceID: 'b-1', Contact: { Name: 'PowerDirect' }, Date: ms('2026-12-01'), DueDate: ms('2026-12-20'), AmountDue: 300, CurrencyCode: 'USD' },
    ],
    accounts: [
      { AccountID: 'A1', Name: 'Business Bank Account', Type: 'BANK', BankAccountType: 'BANK', CurrencyCode: 'NZD' },
      { AccountID: 'C1', Name: 'Company Card', Type: 'BANK', BankAccountType: 'CREDITCARD', CurrencyCode: 'NZD' },
    ],
    summary: { Reports: [{ Rows: [{ RowType: 'Header' }, { RowType: 'Section', Rows: [
      { RowType: 'Row', Cells: [{ Value: 'Business Bank Account', Attributes: [{ Id: 'accountID', Value: 'A1' }] }, { Value: '100' }, { Value: '50' }, { Value: '20' }, { Value: '8130.50' }] },
      { RowType: 'Row', Cells: [{ Value: 'Company Card', Attributes: [{ Id: 'accountID', Value: 'C1' }] }, { Value: '0' }, { Value: '0' }, { Value: '0' }, { Value: '-420' }] },
      { RowType: 'SummaryRow', Cells: [{ Value: 'Total' }, { Value: '7710.50' }] },
    ] }] }] },
    bankTx: [
      { Type: 'SPEND', Status: 'AUTHORISED', Date: ms('2026-12-02'), Total: 120, BankAccount: { AccountID: 'A1' }, Contact: { Name: 'Xero' } },
      { Type: 'RECEIVE', Status: 'AUTHORISED', DateString: '2026-12-03T00:00:00', Total: 900, BankAccount: { AccountID: 'A1' }, Contact: { Name: 'Cash sale' } },
      { Type: 'SPEND', Status: 'DELETED', Date: ms('2026-12-04'), Total: 5, BankAccount: { AccountID: 'A1' } },
      { Type: 'SPEND', Status: 'AUTHORISED', Date: ms('2026-12-04'), Total: 60, BankAccount: { AccountID: 'C1' }, Contact: { Name: 'Card spend' } },
    ],
    payments: [
      { PaymentType: 'ACCRECPAYMENT', Status: 'AUTHORISED', Date: ms('2026-12-05'), Amount: 400, Account: { AccountID: 'A1' }, Invoice: { Type: 'ACCREC', Contact: { Name: 'Ridgeway' } } },
      { PaymentType: 'ACCPAYPAYMENT', Status: 'AUTHORISED', Date: ms('2026-12-06'), Amount: 250, Account: { AccountID: 'A1' }, Invoice: { Type: 'ACCPAY', Contact: { Name: 'PowerDirect' } } },
    ],
  });
  assert.equal(r.companyName, 'Demo Company (NZ)');
  assert.equal(r.home, 'NZD');
  assert.deepEqual(r.files[0].items.map((x) => [x.number, x.amount, x.date, x.due]), [['INV-1', 1500, '2026-11-01', '2026-12-01']]);
  assert.deepEqual(r.files[1].items.map((x) => [x.number, x.amount, x.currency, x.due]), [['b-1', 300, 'USD', '2026-12-20']]);
  assert.equal(r.files.length, 3, 'card account is not a bank account');
  assert.equal(r.files[2].newAccount.balance, 8130.5);
  assert.deepEqual(r.files[2].items.map((t) => t.amount), [-120, 900, 400, -250]);
  assert.deepEqual(r.cards, [{ name: 'Company Card', balance: 420, currency: 'NZD' }]);
});

test('connect Xero (direct keys), refresh rotates the token, disconnect revokes', async () => {
  const today = todayLocal();
  const seen = { token: [], revoked: [], deleted: [], api: [] };
  let n = 0;
  const idp = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      const p = new URLSearchParams(b);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/connect/token') {
        assert.equal(req.headers.authorization, `Basic ${Buffer.from('xid:xsecret').toString('base64')}`);
        seen.token.push(p.get('grant_type'));
        n++;
        return res.end(JSON.stringify({ access_token: n === 1 ? JWT1 : `acc${n}`, refresh_token: `ref${n}`, expires_in: p.get('grant_type') === 'authorization_code' ? 0 : 1800 }));
      }
      if (req.url === '/connect/revocation') { seen.revoked.push(p.get('token')); return res.end('{}'); }
      res.end('{}');
    });
  });
  const d = (k) => addDays(today, k);
  const api = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    seen.api.push(`${req.method} ${u.pathname}${u.search}`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (u.pathname === '/connections' && req.method === 'GET') return res.end(JSON.stringify([
      { id: 'conn-0', tenantId: 't-0', tenantType: 'ORGANISATION', tenantName: 'Older Org', authEventId: 'ev-old', createdDateUtc: '2027-01-01T00:00:00', updatedDateUtc: '2027-01-02T00:00:00' },
      { id: 'conn-1', tenantId: 't-1', tenantType: 'ORGANISATION', tenantName: 'Demo Company (Global)', authEventId: 'ev-new', createdDateUtc: '2026-12-01T00:00:00', updatedDateUtc: '2026-12-01T00:00:00' },
    ]));
    if (req.method === 'DELETE') { seen.deleted.push(u.pathname); return res.end(''); }
    if (req.headers['xero-tenant-id'] !== 't-1' || !/^Bearer acc/.test(req.headers.authorization)) { res.writeHead(401); return res.end('{}'); }
    const page = Number(u.searchParams.get('page') || 1);
    if (u.pathname.endsWith('/Organisation')) return res.end(JSON.stringify({ Organisations: [{ Name: 'Demo Company (Global)', BaseCurrency: 'USD' }] }));
    if (u.pathname.endsWith('/Invoices')) return res.end(JSON.stringify({ Invoices: page > 1 ? [] : [{ Type: 'ACCREC', Status: 'AUTHORISED', InvoiceNumber: 'INV-9', Contact: { Name: 'Basket Case' }, DateString: `${d(-20)}T00:00:00`, DueDateString: `${d(10)}T00:00:00`, AmountDue: 2500, CurrencyCode: 'USD' }, { Type: 'ACCPAY', Status: 'AUTHORISED', InvoiceNumber: 'B-9', Contact: { Name: 'PowerDirect' }, DateString: `${d(-3)}T00:00:00`, DueDateString: `${d(20)}T00:00:00`, AmountDue: 700, CurrencyCode: 'USD' }] }));
    if (u.pathname.endsWith('/Accounts')) return res.end(JSON.stringify({ Accounts: [{ AccountID: 'A1', Name: 'Business Bank Account', Type: 'BANK', BankAccountType: 'BANK', CurrencyCode: 'USD' }] }));
    if (u.pathname.endsWith('/Reports/BankSummary')) return res.end(JSON.stringify({ Reports: [{ Rows: [{ RowType: 'Section', Rows: [{ RowType: 'Row', Cells: [{ Value: 'Business Bank Account', Attributes: [{ Id: 'accountID', Value: 'A1' }] }, { Value: '0' }, { Value: '0' }, { Value: '0' }, { Value: '42000' }] }] }] }] }));
    if (u.pathname.endsWith('/BankTransactions')) return res.end(JSON.stringify({ BankTransactions: page > 1 ? [] : [7, 14, 21, 28].map((k) => ({ Type: 'RECEIVE', Status: 'AUTHORISED', DateString: `${d(-k)}T00:00:00`, Total: 3000, BankAccount: { AccountID: 'A1' }, Contact: { Name: 'Cash sales' } })) }));
    if (u.pathname.endsWith('/Payments')) return res.end(JSON.stringify({ Payments: [] }));
    res.end('{}');
  });
  await Promise.all([idp, api].map((s) => new Promise((r) => s.listen(0, '127.0.0.1', r))));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cff-xero-'));
  Object.assign(process.env, { CFF_HOME: dir, XERO_CLIENT_ID: 'xid', XERO_CLIENT_SECRET: 'xsecret', CFF_XERO_IDENTITY: `http://127.0.0.1:${idp.address().port}`, CFF_XERO_API: `http://127.0.0.1:${api.address().port}`, CFF_XERO_LOGIN: 'https://login.example/authorize' });
  fs.writeFileSync(path.join(dir, 'secrets.json'), JSON.stringify({ registration: { license: 'x', name: 'T', company: 'T', email: 't@x.com' } }));
  const app = await import(`../src/server.js?xero=${Date.now()}`);
  const { server, port } = await app.start({ port: 4960 });
  const base = `http://127.0.0.1:${port}`;
  const post = (p) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: '{}' }).then(async (r) => ({ status: r.status, j: await r.json() }));
  try {
    const start = await fetch(`${base}/connect/xero/start`, { redirect: 'manual', headers: { Host: `127.0.0.1:${port}` } });
    const loc = new URL(start.headers.get('location'));
    assert.equal(loc.origin + loc.pathname, 'https://login.example/authorize');
    assert.equal(loc.searchParams.get('redirect_uri'), `http://localhost:${port}/connect/xero/callback`);
    assert.match(loc.searchParams.get('scope'), /offline_access .*accounting\.invoices\.read/);
    const state = loc.searchParams.get('state');

    const bad = await fetch(`${base}/connect/xero/callback?code=c&state=forged`, { redirect: 'manual' });
    assert.match(bad.headers.get('location'), /#xero-error$/);
    const cb = await fetch(`${base}/connect/xero/callback?code=abc&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
    assert.match(cb.headers.get('location'), /#xero-connected$/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'))).xero.tenantId, 't-1');

    // the first access token is already expired, so the refresh path runs and the new refresh token is saved
    const r = await post('/api/connect/xero/sync');
    assert.equal(r.status, 200, JSON.stringify(r.j));
    assert.deepEqual(seen.token, ['authorization_code', 'refresh_token']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'))).xero.refresh, 'ref2', 'rotated refresh token is kept');
    const s = r.j.state;
    assert.equal(s.source, 'xero');
    assert.equal(s.company.name, 'Demo Company (Global)');
    assert.equal(s.ar[0].amount, 2500);
    assert.equal(s.ap[0].amount, 700);
    assert.equal(s.accounts[0].balance, 42000);
    assert.equal(s.newSales[0].weeklyAmount, Math.round((4 * 3000) / 13 / 100) * 100);
    assert.ok(seen.api.some((x) => /BankTransactions\?where=Date%3E%3DDateTime%28\d{4}%2C\d+%2C\d+%29/.test(x)));

    // switching to a different organisation starts a clean company instead of keeping the old name and currency
    const sf = path.join(dir, 'state.json');
    const old = JSON.parse(fs.readFileSync(sf));
    old.company.name = 'Old Org'; old.company.baseCurrency = 'CAD'; old.connections.xero.company = 'Old Org';
    fs.writeFileSync(sf, JSON.stringify(old));
    const r2 = await post('/api/connect/xero/sync');
    assert.equal(r2.j.state.company.name, 'Demo Company (Global)');
    assert.equal(r2.j.state.company.baseCurrency, 'USD');
    assert.ok(r2.j.summary.some((x) => /replaced the forecast for Old Org/.test(x)), JSON.stringify(r2.j.summary));

    const st = await fetch(`${base}/api/connect/status`).then((x) => x.json());
    assert.equal(st.xero.connected, true);
    assert.equal(st.xero.company, 'Demo Company (Global)');
    assert.ok(!JSON.stringify(st).includes('ref2'), 'tokens never go to the browser');

    await post('/api/connect/xero/disconnect');
    assert.deepEqual(seen.deleted, ['/connections/conn-1']);
    assert.deepEqual(seen.revoked, ['ref2']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'))).xero, undefined);
  } finally {
    server.close(); idp.close(); api.close();
    for (const k of ['XERO_CLIENT_ID', 'XERO_CLIENT_SECRET', 'CFF_XERO_IDENTITY', 'CFF_XERO_API', 'CFF_XERO_LOGIN']) delete process.env[k];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
