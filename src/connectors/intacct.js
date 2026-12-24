// Sage Intacct connector (beta). Bring your own licence: the founder's company
// uses its own Web Services sender ID (from Sage) and a read-only Web Services
// user. The six values are pasted into the app and stay on this computer.
// Reads open AR invoices, open AP bills, bank accounts and recent bank activity
// through the Intacct XML API. Nothing is ever changed in Intacct.

import crypto from 'node:crypto';
import { addDays } from '../engine/dates.js';

const HISTORY_DAYS = 120;
const PAGE = 1000;
const MAX_PAGES = 100;
const endpoint = () => process.env.CFF_INTACCT_URL || 'https://api.intacct.com/ia/xml/xmlgw.phtml';

export function checkCreds(c) {
  if (!String(c.senderId || '').trim()) return 'Add the Web Services sender ID. It comes with your company\'s Sage Web Services licence.';
  if (!String(c.senderPassword || '')) return 'Add the sender password.';
  if (!/^[A-Za-z0-9_.-]{2,}$/.test(String(c.companyId || '').trim())) return 'The company ID is the one you type when you sign in to Intacct.';
  if (!String(c.userId || '').trim()) return 'Add the Web Services user ID.';
  if (!String(c.userPassword || '')) return 'Add the Web Services user\'s password.';
  return '';
}

// ---- XML ----
// element text only needs &, < and > escaped
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
const unesc = (s) => String(s ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (m, e) => {
  const k = e.toLowerCase();
  if (k === 'lt') return '<'; if (k === 'gt') return '>'; if (k === 'quot') return '"'; if (k === 'apos') return "'"; if (k === 'amp') return '&';
  return String.fromCodePoint(k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
});
const tag = (src, name) => { const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(src); return m ? m[1] : null; };
const attrs = (s) => Object.fromEntries([...String(s).matchAll(/([A-Za-z_]+)="([^"]*)"/g)].map((m) => [m[1], unesc(m[2])]));

// Records are flat: <arinvoice><FIELD>value</FIELD>...</arinvoice>
function records(data, obj) {
  const out = [];
  for (const m of data.matchAll(new RegExp(`<${obj}>([\\s\\S]*?)</${obj}>`, 'gi'))) {
    const rec = {};
    for (const f of m[1].matchAll(/<([A-Za-z0-9_.]+)>([\s\S]*?)<\/\1>/g)) rec[f[1].toUpperCase()] = unesc(f[2]).trim();
    for (const f of m[1].matchAll(/<([A-Za-z0-9_.]+)\s*\/>/g)) rec[f[1].toUpperCase()] = '';
    out.push(rec);
  }
  return out;
}

function errorText(xml) {
  const e = tag(xml, 'errormessage');
  if (!e) return null;
  const first = tag(e, 'error') || e;
  return [tag(first, 'description2'), tag(first, 'description'), tag(first, 'correction')].filter(Boolean).map(unesc).map((x) => x.trim()).filter(Boolean).join(' ') || 'Intacct returned an error.';
}

async function call(c, fn) {
  const login = `<login><userid>${esc(c.userId)}</userid><companyid>${esc(c.companyId)}</companyid><password>${esc(c.userPassword)}</password>${c.entityId ? `<locationid>${esc(c.entityId)}</locationid>` : ''}</login>`;
  const body = `<?xml version="1.0" encoding="UTF-8"?><request><control><senderid>${esc(c.senderId)}</senderid><password>${esc(c.senderPassword)}</password><controlid>${crypto.randomUUID()}</controlid><uniqueid>false</uniqueid><dtdversion>3.0</dtdversion><includewhitespace>false</includewhitespace></control><operation><authentication>${login}</authentication><content><function controlid="f1">${fn}</function></content></operation></request>`;
  let r;
  try {
    r = await fetch(endpoint(), { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body, signal: AbortSignal.timeout(60000) });
  } catch { throw new Error('Sage Intacct is not reachable. Check your internet connection and try again.'); }
  const xml = await r.text();
  const control = tag(xml, 'control') || '';
  if (/<status>failure<\/status>/i.test(control)) throw new Error(`Intacct refused the sender ID or password. ${errorText(xml) || ''} Check the sender ID is authorized in Intacct (Company, Setup, Company, Security, Web Services authorizations).`.trim());
  const auth = tag(xml, 'authentication') || '';
  if (/<status>failure<\/status>/i.test(auth)) throw new Error(`Intacct did not accept the Web Services user. ${errorText(xml) || ''}`.trim());
  const result = tag(xml, 'result') || '';
  if (!/<status>success<\/status>/i.test(result)) {
    const msg = errorText(result) || errorText(xml) || `Intacct returned ${r.status}`;
    if (/permission|not authorized|access/i.test(msg)) throw new Error(`The Web Services user cannot read this data: ${msg} Give it read access to Accounts Receivable, Accounts Payable, Cash Management and General Ledger.`);
    throw new Error(msg);
  }
  const dm = /<data([^>]*)>([\s\S]*?)<\/data>|<data([^>]*)\/>/i.exec(result);
  return { attrs: attrs(dm?.[1] || dm?.[3] || ''), data: dm?.[2] || '' };
}

async function readAll(c, obj, fields, query) {
  const out = [];
  let page = await call(c, `<readByQuery><object>${obj}</object><fields>${fields}</fields><query>${esc(query)}</query><pagesize>${PAGE}</pagesize></readByQuery>`);
  out.push(...records(page.data, obj.toLowerCase()));
  for (let i = 0; i < MAX_PAGES && Number(page.attrs.numremaining) > 0 && page.attrs.resultId; i++) {
    page = await call(c, `<readMore><resultId>${esc(page.attrs.resultId)}</resultId></readMore>`);
    out.push(...records(page.data, obj.toLowerCase()));
  }
  return out;
}

// Intacct dates come back as MM/DD/YYYY.
const iso = (d) => {
  const s = String(d || '').trim();
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};
const usDate = (isoDate) => `${isoDate.slice(5, 7)}/${isoDate.slice(8, 10)}/${isoDate.slice(0, 4)}`;
const n2 = (x) => Math.round(Number(x || 0) * 100) / 100;

export function toImports({ company, base, invoices, bills, banks, activity }) {
  const open = (x, kind) => ({
    number: x.RECORDID || x.RECORDNO, name: (kind === 'ar' ? x.CUSTOMERNAME : x.VENDORNAME) || (kind === 'ar' ? 'Customer' : 'Supplier'),
    date: iso(x.WHENCREATED), due: iso(x.WHENDUE),
    amount: n2(Math.abs(x.TRX_TOTALDUE !== undefined && x.TRX_TOTALDUE !== '' ? x.TRX_TOTALDUE : x.TOTALDUE)),
    currency: (x.CURRENCY || base || 'USD').toUpperCase(),
  });
  const ar = { kind: 'ar', items: invoices.map((x) => open(x, 'ar')).filter((x) => x.amount > 0.005) };
  const ap = { kind: 'ap', items: bills.map((x) => open(x, 'ap')).filter((x) => x.amount > 0.005) };
  const byGl = {};
  for (const b of banks) if (b.GLACCOUNTNO) byGl[b.GLACCOUNTNO] = b;
  const tx = Object.fromEntries(banks.map((b) => [b.BANKACCOUNTID, []]));
  const since = Object.fromEntries(banks.map((b) => [b.BANKACCOUNTID, iso(b.LASTRECONCILEDDATE)]));
  const after = Object.fromEntries(banks.map((b) => [b.BANKACCOUNTID, 0]));
  for (const t of activity) {
    const b = byGl[t.ACCOUNTNO];
    if (!b) continue;
    const date = iso(t.ENTRY_DATE);
    const amt = n2(Number(t.AMOUNT || 0) * (String(t.TR_TYPE) === '-1' ? -1 : 1));
    if (!date || !amt) continue;
    tx[b.BANKACCOUNTID].push({ date, amount: amt, description: t.DESCRIPTION || t.BATCH_TITLE || 'Bank activity' });
    if (!since[b.BANKACCOUNTID] || date > since[b.BANKACCOUNTID]) after[b.BANKACCOUNTID] += amt;
  }
  // Beta: balance = last reconciled balance plus ledger activity since then.
  const bankFiles = banks.map((b) => {
    const ccy = (b.CURRENCY || base || 'USD').toUpperCase();
    return {
      kind: 'bank', items: tx[b.BANKACCOUNTID], currency: ccy,
      newAccount: { id: `si-${b.BANKACCOUNTID}`, name: b.BANKNAME ? `${b.BANKNAME} (${b.BANKACCOUNTID})` : b.BANKACCOUNTID, currency: ccy, balance: n2(Number(b.LASTRECONCILEDBALANCE || 0) + after[b.BANKACCOUNTID]) },
    };
  });
  return { companyName: company || 'Your company', home: (base || 'USD').toUpperCase(), files: [ar, ap, ...bankFiles] };
}

export async function pull(c, today) {
  const banks = await readAll(c, 'CHECKINGACCOUNT', 'BANKACCOUNTID,BANKNAME,GLACCOUNTNO,CURRENCY,LASTRECONCILEDBALANCE,LASTRECONCILEDDATE,STATUS', "STATUS = 'active'");
  const recon = banks.map((b) => iso(b.LASTRECONCILEDDATE)).filter(Boolean).sort()[0];
  const histStart = addDays(today, -HISTORY_DAYS);
  const from = recon && recon < histStart ? recon : histStart;
  const gls = [...new Set(banks.map((b) => b.GLACCOUNTNO).filter(Boolean))];
  const [invoices, bills, activity, co] = await Promise.all([
    readAll(c, 'ARINVOICE', 'RECORDNO,RECORDID,CUSTOMERNAME,WHENCREATED,WHENDUE,TOTALDUE,TRX_TOTALDUE,CURRENCY', 'TOTALDUE <> 0'),
    readAll(c, 'APBILL', 'RECORDNO,RECORDID,VENDORNAME,WHENCREATED,WHENDUE,TOTALDUE,TRX_TOTALDUE,CURRENCY', 'TOTALDUE <> 0'),
    gls.length ? readAll(c, 'GLDETAIL', 'ACCOUNTNO,ENTRY_DATE,AMOUNT,TR_TYPE,DESCRIPTION,BATCH_TITLE', `ACCOUNTNO IN (${gls.map((g) => `'${String(g).replace(/'/g, '')}'`).join(',')}) AND ENTRY_DATE >= '${usDate(from)}'`) : Promise.resolve([]),
    call(c, '<getCompanyPrefs><application>COMPANY</application></getCompanyPrefs>').then((x) => x.data).catch(() => ''),
  ]);
  const pref = (name) => { const m = new RegExp(`<preference>\\s*<preference>${name}</preference>\\s*<prefvalue>([^<]*)</prefvalue>`, 'i').exec(co); return m ? unesc(m[1]) : null; };
  const base = pref('BASECURR') || banks.find((b) => b.CURRENCY)?.CURRENCY || 'USD';
  const out = toImports({ company: pref('TITLE') || pref('NAME') || `Intacct ${c.companyId}`, base, invoices, bills, banks, activity });
  // the 120-day history the forecast uses for patterns
  for (const f of out.files) if (f.kind === 'bank') f.items = f.items.filter((t) => t.date >= histStart);
  return out;
}
