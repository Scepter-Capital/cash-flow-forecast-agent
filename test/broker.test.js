import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';

process.env.LICENSE_SECRET = 'test-secret-that-is-long-enough-1234567890';
process.env.MAIL_LOG = '1';
process.env.PUBLIC_URL = 'https://connect.example.com';
process.env.QBO_CLIENT_ID = 'cid';
process.env.QBO_CLIENT_SECRET = 'csecret';

const leads = [];
const crm = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => { b += c; });
  req.on('end', () => { leads.push({ key: req.headers['x-api-key'], body: JSON.parse(b) }); res.statusCode = 201; res.end('{}'); });
});
await new Promise((r) => crm.listen(0, '127.0.0.1', r));
process.env.CRM_URL = `http://127.0.0.1:${crm.address().port}/api/v1/leads`;
process.env.CRM_API_KEY = 'crm-key';

const { serve } = await import('../broker/dev-server.js');
const srv = await serve(0);
const base = `http://127.0.0.1:${srv.address().port}`;
const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };

// capture the code from the logged email
const mails = [];
const log = console.log;
console.log = (...a) => { const s = a.join(' '); if (s.startsWith('[mail to')) mails.push(s); else log(...a); };

test.after(() => { srv.close(); crm.close(); console.log = log; });

test('the service copy of the mail client matches the app', () => {
  assert.equal(readFileSync(new URL('../broker/lib/smtp.js', import.meta.url), 'utf8'), readFileSync(new URL('../src/smtp.js', import.meta.url), 'utf8'));
});

test('register, confirm the code, lead goes to the CRM', async () => {
  const bad = await post('/api/register', { name: 'Dana Lee', company: 'Acme', email: 'not-an-email' });
  assert.equal(bad.status, 400);
  const noConsent = await post('/api/register', { name: 'Dana Lee', company: 'Acme Software', email: 'dana@acme.com' });
  assert.equal(noConsent.status, 400);
  assert.match(noConsent.body.error, /Tick the box/);
  const r = await post('/api/register', { name: 'Dana Lee', company: 'Acme Software', email: 'Dana@Acme.com', consent: true });
  assert.equal(r.status, 200);
  const code = /code is (\d{6})/.exec(mails.at(-1))[1];
  assert.match(mails.at(-1), /^\[mail to dana@acme\.com\] Your Cash Flow Forecast code: \d{6}/);
  assert.ok(!/\u2014/.test(mails.at(-1)), 'no em dashes in the email');
  const wrong = await post('/api/verify', { challenge: r.body.challenge, code: code === '000000' ? '111111' : '000000' });
  assert.equal(wrong.status, 400);
  const ok = await post('/api/verify', { challenge: r.body.challenge, code, version: '0.1.0' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.company, 'Acme Software');
  assert.ok(ok.body.license.split('.').length === 2);
  assert.equal(leads.length, 1);
  assert.equal(leads[0].key, 'crm-key');
  assert.deepEqual({ ...leads[0].body, enrichment_data: undefined }, { email: 'dana@acme.com', first_name: 'Dana', last_name: 'Lee', company_name: 'Acme Software', source: 'Cash flow app', enrichment_data: undefined });
  assert.equal(leads[0].body.enrichment_data.consent_marketing, true);
  // a tampered challenge is refused
  const [body, sig] = r.body.challenge.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), email: 'x@y.com' })).toString('base64url');
  assert.equal((await post('/api/verify', { challenge: `${forged}.${sig}`, code })).status, 400);
});

test('QuickBooks token exchange needs a registration', async () => {
  const r = await post('/api/qbo/token', { code: 'abc' });
  assert.equal(r.status, 401);
  assert.match(r.body.error, /Register/);
  const fake = await post('/api/qbo/token', { code: 'abc', license: 'e30.bad' });
  assert.equal(fake.status, 401);
});

test('config publishes only public settings', async () => {
  const r = await fetch(`${base}/api/config`).then((x) => x.json());
  assert.deepEqual(r, { quickbooks: { clientId: 'cid', env: 'sandbox', redirectUri: 'https://connect.example.com/api/qbo/callback', authorizeUrl: 'https://appcenter.intuit.com/connect/oauth2' }, xero: null });
  assert.ok(!JSON.stringify(r).includes('csecret'));
});

test('Intuit callback returns the browser to the local app only', async () => {
  const state = `${Buffer.from(JSON.stringify({ p: 4813 })).toString('base64url')}.nonce`;
  const r = await fetch(`${base}/api/qbo/callback?code=C1&realmId=R1&state=${state}`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `http://localhost:4813/connect/quickbooks/callback?code=C1&state=${state}&realmId=R1`);
  const evil = `${Buffer.from(JSON.stringify({ p: 'evil.com' })).toString('base64url')}.n`;
  assert.equal((await fetch(`${base}/api/qbo/callback?code=C1&state=${evil}`, { redirect: 'manual' })).status, 400);
});
