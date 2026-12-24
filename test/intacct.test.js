// Sage Intacct (beta) connector against a fake XML gateway.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkCreds, toImports } from '../src/connectors/intacct.js';
import { todayLocal, addDays } from '../src/engine/dates.js';

const CREDS = { senderId: 'scepter_test', senderPassword: 'sp&<x', companyId: 'acme-co', userId: 'ws_reader', userPassword: 'up', entityId: '' };
const us = (iso) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;

test('Intacct: credential checks', () => {
  assert.equal(checkCreds(CREDS), '');
  assert.match(checkCreds({ ...CREDS, senderId: '' }), /sender ID/);
  assert.match(checkCreds({ ...CREDS, companyId: 'a b' }), /company ID/);
});

test('Intacct records become import files; balance = reconciled + activity since', () => {
  const r = toImports({
    company: 'Acme', base: 'USD',
    invoices: [{ RECORDID: 'INV-9', CUSTOMERNAME: 'Big Co', WHENCREATED: '11/01/2026', WHENDUE: '12/01/2026', TOTALDUE: '1300', TRX_TOTALDUE: '1000', CURRENCY: 'CAD' }],
    bills: [{ RECORDNO: '77', VENDORNAME: 'AWS', WHENCREATED: '12/01/2026', WHENDUE: '12/31/2026', TOTALDUE: '-500', CURRENCY: 'USD' }],
    banks: [{ BANKACCOUNTID: 'OPS', BANKNAME: 'First Bank', GLACCOUNTNO: '1010', CURRENCY: 'USD', LASTRECONCILEDBALANCE: '10000', LASTRECONCILEDDATE: '11/30/2026' }],
    activity: [
      { ACCOUNTNO: '1010', ENTRY_DATE: '11/15/2026', AMOUNT: '400', TR_TYPE: '1', DESCRIPTION: 'Before recon' },
      { ACCOUNTNO: '1010', ENTRY_DATE: '12/05/2026', AMOUNT: '2000', TR_TYPE: '1', DESCRIPTION: 'Customer deposit' },
      { ACCOUNTNO: '1010', ENTRY_DATE: '12/06/2026', AMOUNT: '500', TR_TYPE: '-1', DESCRIPTION: 'AWS' },
      { ACCOUNTNO: '2000', ENTRY_DATE: '12/06/2026', AMOUNT: '99', TR_TYPE: '1' },
    ],
  });
  assert.deepEqual(r.files[0].items[0], { number: 'INV-9', name: 'Big Co', date: '2026-11-01', due: '2026-12-01', amount: 1000, currency: 'CAD' });
  assert.equal(r.files[1].items[0].number, '77');
  assert.equal(r.files[1].items[0].amount, 500);
  const bank = r.files[2];
  assert.equal(bank.newAccount.id, 'si-OPS');
  assert.equal(bank.newAccount.balance, 11500, '10,000 reconciled + 2,000 - 500 after the reconciliation');
  assert.equal(bank.items.length, 3, 'other GL accounts are left out');
});

test('connect Sage Intacct through the app server', async () => {
  const today = todayLocal();
  const d = (n) => us(addDays(today, n));
  const bodies = [];
  const rec = (obj, rows) => rows.map((r) => `<${obj}>${Object.entries(r).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</${obj}>`).join('');
  const ok = (data) => `<?xml version="1.0"?><response><control><status>success</status></control><operation><authentication><status>success</status></authentication><result><status>success</status><function>readByQuery</function><controlid>f1</controlid>${data}</result></operation></response>`;
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      bodies.push(b);
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      if (!b.includes('<senderid>scepter_test</senderid>') || !b.includes('<password>sp&amp;&lt;x</password>')) return res.end('<response><control><status>failure</status></control><errormessage><error><description2>Invalid Web Services Authorization</description2></error></errormessage></response>');
      if (!b.includes('<userid>ws_reader</userid>')) return res.end('<response><control><status>success</status></control><operation><authentication><status>failure</status></authentication><errormessage><error><description2>Sign-in information is incorrect</description2></error></errormessage></operation></response>');
      if (b.includes('<readMore>')) return res.end(ok(`<data listtype="arinvoice" count="1" totalcount="2" numremaining="0">${rec('arinvoice', [{ RECORDID: 'INV-2', CUSTOMERNAME: 'Second Co', WHENCREATED: d(-10), WHENDUE: d(20), TOTALDUE: '700', CURRENCY: 'USD' }])}</data>`));
      if (b.includes('<object>CHECKINGACCOUNT</object>')) return res.end(ok(`<data listtype="checkingaccount" count="1" totalcount="1" numremaining="0">${rec('checkingaccount', [{ BANKACCOUNTID: 'OPS', BANKNAME: 'First Bank', GLACCOUNTNO: '1010', CURRENCY: 'USD', LASTRECONCILEDBALANCE: '50000', LASTRECONCILEDDATE: d(-3), STATUS: 'active' }])}</data>`));
      if (b.includes('<object>ARINVOICE</object>')) return res.end(ok(`<data listtype="arinvoice" count="1" totalcount="2" numremaining="1" resultId="R1">${rec('arinvoice', [{ RECORDID: 'INV-1', CUSTOMERNAME: 'Big &amp; Co', WHENCREATED: d(-20), WHENDUE: d(10), TOTALDUE: '1500', CURRENCY: 'USD' }])}</data>`));
      if (b.includes('<object>APBILL</object>')) return res.end(ok(`<data listtype="apbill" count="1" totalcount="1" numremaining="0">${rec('apbill', [{ RECORDID: 'B-1', VENDORNAME: 'AWS', WHENCREATED: d(-5), WHENDUE: d(25), TOTALDUE: '800', CURRENCY: 'USD' }])}</data>`));
      if (b.includes('<object>GLDETAIL</object>')) return res.end(ok(`<data listtype="gldetail" count="2" totalcount="2" numremaining="0">${rec('gldetail', [{ ACCOUNTNO: '1010', ENTRY_DATE: d(-30), AMOUNT: '3000', TR_TYPE: '1', DESCRIPTION: 'Deposit' }, { ACCOUNTNO: '1010', ENTRY_DATE: d(-1), AMOUNT: '1000', TR_TYPE: '-1', DESCRIPTION: 'Rent' }])}</data>`));
      if (b.includes('<getCompanyPrefs>')) return res.end(ok('<data><preference><preference>TITLE</preference><prefvalue>Acme Holdings</prefvalue></preference><preference><preference>BASECURR</preference><prefvalue>USD</prefvalue></preference></data>'));
      res.end(ok('<data count="0" numremaining="0"></data>'));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cff-si-'));
  process.env.CFF_HOME = dir;
  process.env.CFF_INTACCT_URL = `http://127.0.0.1:${srv.address().port}/ia/xml/xmlgw.phtml`;
  fs.writeFileSync(path.join(dir, 'secrets.json'), JSON.stringify({ registration: { license: 'x', name: 'T', company: 'T', email: 't@x.com' } }));
  const app = await import(`../src/server.js?si=${Date.now()}`);
  const { server, port } = await app.start({ port: 4950 });
  const call = (p, b) => fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` }, body: JSON.stringify(b || {}) }).then(async (r) => ({ status: r.status, j: await r.json() }));
  try {
    let r = await call('/api/connect/intacct/connect', { ...CREDS, senderPassword: 'wrong' });
    assert.equal(r.status, 400);
    assert.match(r.j.error, /sender ID or password.*Invalid Web Services Authorization/);
    r = await call('/api/connect/intacct/connect', { ...CREDS, userId: 'nobody' });
    assert.match(r.j.error, /Web Services user.*Sign-in information is incorrect/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'))).intacct, undefined, 'bad credentials are not kept');

    r = await call('/api/connect/intacct/connect', CREDS);
    assert.equal(r.status, 200, JSON.stringify(r.j));
    const s = r.j.state;
    assert.equal(s.source, 'intacct');
    assert.equal(s.company.name, 'Acme Holdings');
    assert.deepEqual(s.ar.map((x) => [x.customer, x.amount]), [['Big & Co', 1500], ['Second Co', 700]], 'pages through readMore and decodes &amp;');
    assert.equal(s.ap[0].amount, 800);
    assert.equal(s.accounts[0].balance, 49000, '50,000 reconciled 3 days ago, less 1,000 rent since');
    assert.ok(bodies.some((b) => /<query>ACCOUNTNO IN \('1010'\) AND ENTRY_DATE &gt;= '\d\d\/\d\d\/\d{4}'<\/query>/.test(b)));
    const st = await fetch(`http://127.0.0.1:${port}/api/connect/status`).then((x) => x.json());
    assert.equal(st.intacct.connected, true);
    assert.ok(!JSON.stringify(st).includes('sp&<x'), 'passwords never go to the browser');
  } finally {
    server.close(); srv.close();
    delete process.env.CFF_INTACCT_URL;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
