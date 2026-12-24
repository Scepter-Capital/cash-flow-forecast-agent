// Shared helpers for the connection service. Stateless: nothing is stored
// here except what the environment variables configure.
//
// Environment variables (set in Vercel, never committed):
//   LICENSE_SECRET        long random string; signs codes and registrations
//   QBO_CLIENT_ID, QBO_CLIENT_SECRET, QBO_ENVIRONMENT (sandbox | production)
//   PUBLIC_URL            e.g. https://connect.sceptercapital.net
//   CRM_URL, CRM_API_KEY  Scepter CRM leads endpoint and key
//   MAIL_FROM             e.g. Scepter Capital <info@sceptercapital.net>
//   RESEND_API_KEY        or SMTP_HOST, SMTP_PORT, SMTP_SECURITY, SMTP_USER, SMTP_PASS
//   NOTIFY_EMAIL          optional: gets a copy of a lead if the CRM is down

import crypto from 'node:crypto';
import { sendMail, isEmail } from './smtp.js';

export { isEmail };
const env = (k, d = '') => process.env[k] || d;

export function secret() {
  const s = env('LICENSE_SECRET');
  if (s.length < 32) throw new Error('LICENSE_SECRET is not set');
  return s;
}

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const unb64 = (s) => JSON.parse(Buffer.from(String(s), 'base64url').toString('utf8'));
const mac = (data) => crypto.createHmac('sha256', secret()).update(data).digest('base64url');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

export function sign(obj) { const body = b64(obj); return `${body}.${mac(body)}`; }
export function verify(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig || !same(sig, mac(body))) return null;
  try { const o = unb64(body); return o.exp && o.exp < Date.now() ? null : o; } catch { return null; }
}

// The code is never stored: the challenge carries an HMAC of it.
export function newChallenge(person) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const exp = Date.now() + 15 * 60 * 1000;
  const challenge = sign({ t: 'challenge', ...person, exp, h: mac(`${person.email.toLowerCase()}|${code}|${exp}`) });
  return { code, challenge };
}
export function checkCode(challenge, code) {
  const c = verify(challenge);
  if (!c || c.t !== 'challenge') return null;
  if (!same(c.h, mac(`${c.email.toLowerCase()}|${String(code).trim()}|${c.exp}`))) return null;
  return c;
}
export function license(person) {
  return sign({ t: 'license', name: person.name, company: person.company, email: person.email, iat: Date.now() });
}
export function checkLicense(token) {
  const l = verify(token);
  return l && l.t === 'license' ? l : null;
}

export async function mail({ to, subject, text }) {
  const from = env('MAIL_FROM', 'Scepter Capital <info@sceptercapital.net>');
  if (env('RESEND_API_KEY')) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, text }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`mail provider returned ${r.status}`);
    return;
  }
  if (env('SMTP_HOST')) {
    await sendMail({ host: env('SMTP_HOST'), port: Number(env('SMTP_PORT', '587')), security: env('SMTP_SECURITY', 'starttls'), user: env('SMTP_USER'), pass: env('SMTP_PASS'), from, to: [to], subject, text });
    return;
  }
  if (env('MAIL_LOG') === '1') { console.log(`[mail to ${to}] ${subject}\n${text}`); return; }
  throw new Error('No mail provider is configured');
}

export async function addLead(p, extra = {}) {
  const [first, ...rest] = String(p.name).trim().split(/\s+/);
  const lead = {
    email: p.email, first_name: first, last_name: rest.join(' ') || undefined, company_name: p.company,
    source: 'Cash flow app',
    enrichment_data: { consent_marketing: !!p.consent, registered_at: new Date().toISOString(), app_version: extra.version || null },
  };
  try {
    if (!env('CRM_URL') || !env('CRM_API_KEY')) throw new Error('CRM not configured');
    const r = await fetch(env('CRM_URL'), { method: 'POST', headers: { 'x-api-key': env('CRM_API_KEY'), 'Content-Type': 'application/json' }, body: JSON.stringify(lead), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`CRM returned ${r.status}`);
    return true;
  } catch (e) {
    console.error('lead not saved to CRM:', e.message);
    if (env('NOTIFY_EMAIL')) {
      await mail({ to: env('NOTIFY_EMAIL'), subject: `Cash flow app registration (CRM failed): ${p.company}`, text: `${p.name}\n${p.company}\n${p.email}\nMarketing consent: ${p.consent ? 'yes' : 'no'}\nCRM error: ${e.message}` }).catch(() => {});
    }
    return false;
  }
}

// ---- Intuit ----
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
export const qbo = () => ({
  clientId: env('QBO_CLIENT_ID'), clientSecret: env('QBO_CLIENT_SECRET'),
  env: env('QBO_ENVIRONMENT', 'sandbox') === 'production' ? 'production' : 'sandbox',
  redirectUri: `${env('PUBLIC_URL').replace(/\/$/, '')}/api/qbo/callback`,
});
export async function intuitToken(body) {
  const c = qbo();
  const r = await fetch((await endpoints(c.env)).token_endpoint, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body), signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  const tid = r.headers.get('intuit_tid');
  if (tid && r.status >= 400) j.intuit_tid = tid;
  return { status: r.status, body: j };
}
export async function intuitRevoke(token) {
  const c = qbo();
  await fetch((await endpoints(c.env)).revocation_endpoint, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }), signal: AbortSignal.timeout(10000),
  }).catch(() => {});
}

// ---- Xero ----
export const xero = () => ({
  clientId: env('XERO_CLIENT_ID'), clientSecret: env('XERO_CLIENT_SECRET'),
  redirectUri: `${env('PUBLIC_URL').replace(/\/$/, '')}/api/xero/callback`,
});
const XERO_TOKEN = () => process.env.XERO_IDENTITY_URL || 'https://identity.xero.com';
export async function xeroToken(body) {
  const c = xero();
  const r = await fetch(`${XERO_TOKEN()}/connect/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body), signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, body: j };
}
export async function xeroRevoke(token) {
  const c = xero();
  await fetch(`${XERO_TOKEN()}/connect/revocation`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10000),
  }).catch(() => {});
}

// ---- HTTP ----
export async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { return {}; } }
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 16384) throw new Error('too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}
export function json(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}
export const post = (fn) => async (req, res) => {
  if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
  try { return await fn(await body(req), req, res); } catch (e) { console.error(e); return json(res, 500, { error: 'Something went wrong. Try again.' }); }
};
