// Reads exported files (AR aging, AP aging, bank transactions) from any
// accounting system or bank: CSV, TSV, Excel (.xlsx) and OFX/QFX.
// Runs in the browser and in Node; the file never leaves the computer.

import { addDays } from './dates.js';
import { shortDate } from './format.js';
import { detectRecurring, trailingReceipts } from './recurring.js';

// ---------- low-level readers ----------

export function parseCSV(text) {
  text = String(text || '').replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/).slice(0, 20).join('\n');
  const count = (ch) => (first.match(new RegExp(ch === '\t' ? '\t' : `\\${ch}`, 'g')) || []).length;
  const delim = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some((x) => x !== ''));
}

async function inflate(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const out = new Response(new Blob([bytes]).stream().pipeThrough(ds));
  return new Uint8Array(await out.arrayBuffer());
}

// Minimal .xlsx reader: first worksheet, values only.
export async function readXlsx(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This Excel file could not be read. Save it again as .xlsx or CSV.');
  const n = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = {};
  const dec = new TextDecoder();
  for (let k = 0; k < n; k++) {
    const method = dv.getUint16(p + 10, true);
    const size = dv.getUint32(p + 20, true);
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nl));
    files[name] = { method, size, off };
    p += 46 + nl + el + cl;
  }
  const get = async (name) => {
    const f = files[name];
    if (!f) return null;
    const lnl = dv.getUint16(f.off + 26, true), lel = dv.getUint16(f.off + 28, true);
    const data = b.subarray(f.off + 30 + lnl + lel, f.off + 30 + lnl + lel + f.size);
    return dec.decode(f.method === 8 ? await inflate(data) : data);
  };
  const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(d)).replace(/&amp;/g, '&');
  const ssXml = await get('xl/sharedStrings.xml');
  const shared = ssXml ? [...ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => unxml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''))) : [];
  const wb = (await get('xl/workbook.xml')) || '';
  const rels = (await get('xl/_rels/workbook.xml.rels')) || '';
  const firstRid = /<sheet [^>]*r:id="([^"]+)"/.exec(wb)?.[1];
  let target = firstRid && new RegExp(`Id="${firstRid}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${firstRid}"`).exec(rels);
  let path = target ? (target[1] || target[2]).replace(/^\/?(xl\/)?/, 'xl/') : 'xl/worksheets/sheet1.xml';
  const sheet = (await get(path)) || (await get('xl/worksheets/sheet1.xml'));
  if (!sheet) throw new Error('No worksheet found in this Excel file.');
  // date-formatted styles, so serial numbers can be shown as dates
  const styles = (await get('xl/styles.xml')) || '';
  const custom = Object.fromEntries([...styles.matchAll(/<numFmt [^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  const xfs = (/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] || '').match(/<xf [^>]*>/g) || [];
  const dateStyle = xfs.map((x) => {
    const id = /numFmtId="(\d+)"/.exec(x)?.[1] || '0';
    const n = Number(id);
    return (n >= 14 && n <= 22) || (n >= 45 && n <= 47) || (custom[id] && /[dy]/i.test(custom[id].replace(/\[[^\]]*\]|"[^"]*"/g, '')));
  });
  const colIdx = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
  const rows = [];
  for (const rm of sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], inner = cm[2] || '';
      const ref = /r="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const t = /t="([^"]+)"/.exec(attrs)?.[1];
      const s = Number(/s="(\d+)"/.exec(attrs)?.[1] || 0);
      let v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      if (t === 's') v = shared[Number(v)];
      else if (t === 'inlineStr') v = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join('');
      else if (v != null && dateStyle[s] && /^\d+(\.\d+)?$/.test(v)) v = excelDate(Number(v));
      v = v == null ? '' : unxml(String(v)).trim();
      row[ref ? colIdx(ref) : row.length] = v;
    }
    for (let i = 0; i < row.length; i++) if (row[i] == null) row[i] = '';
    if (row.some((x) => x !== '')) rows.push(row);
  }
  return rows;
}

function excelDate(serial) {
  const ms = Math.round((serial - 25569) * 86400000);
  return new Date(ms).toISOString().slice(0, 10);
}

// OFX / QFX (SGML or XML). Returns one statement.
export function parseOFX(text) {
  const tag = (src, name) => new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(src)?.[1]?.trim() || '';
  const d = (s) => (s ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : '');
  const transactions = [];
  for (const m of String(text).matchAll(/<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi)) {
    const t = m[1];
    const amount = Number(tag(t, 'TRNAMT'));
    const date = d(tag(t, 'DTPOSTED'));
    if (!date || !Number.isFinite(amount)) continue;
    const name = tag(t, 'NAME'), memo = tag(t, 'MEMO');
    transactions.push({ date, amount, description: [name, memo && memo !== name ? memo : ''].filter(Boolean).join(' ') || tag(t, 'TRNTYPE'), fitid: tag(t, 'FITID') });
  }
  const ledger = /<LEDGERBAL>([\s\S]*?)(?:<\/LEDGERBAL>|<AVAILBAL>|$)/i.exec(text)?.[1] || '';
  const bal = Number(tag(ledger, 'BALAMT'));
  return {
    currency: tag(text, 'CURDEF').toUpperCase() || null,
    account: tag(text, 'ACCTID'),
    balance: ledger && Number.isFinite(bal) ? bal : null,
    balanceDate: d(tag(ledger, 'DTASOF')) || null,
    transactions,
  };
}

// ---------- values ----------

export function parseAmount(s) {
  if (typeof s === 'number') return s;
  let t = String(s || '').trim();
  if (!t) return null;
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  if (/-\s*$/.test(t) || /^-/.test(t.replace(/^[^\d-]+/, ''))) neg = true;
  if (/\b(cr|dr)\b/i.test(t) && /\bdr\b/i.test(t)) neg = true;
  t = t.replace(/[^\d.,]/g, '');
  if (!/\d/.test(t)) return null;
  // 1.234,56 (comma decimals) vs 1,234.56
  if (/,\d{1,2}$/.test(t) && (t.includes('.') || (t.match(/,/g) || []).length === 1)) t = t.replace(/\./g, '').replace(',', '.');
  else t = t.replace(/,/g, '');
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');
const year = (y) => { y = Number(y); return y < 100 ? 2000 + y : y; };
const valid = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= 31 && y > 1990 && y < 2100;

// order: 'mdy' or 'dmy' for numeric dates like 03/04/2026
export function parseDate(s, order = 'mdy') {
  const t = String(s || '').trim();
  if (!t) return null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(t);
  if (m) return valid(+m[1], +m[2], +m[3]) ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : null;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/.exec(t);
  if (m) {
    let [a, b] = [+m[1], +m[2]];
    if (a > 12) order = 'dmy'; else if (b > 12) order = 'mdy';
    const [mo, d] = order === 'dmy' ? [b, a] : [a, b];
    const y = year(m[3]);
    return valid(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
  }
  m = /^(\d{1,2})[\s-]([A-Za-z]{3,9})\.?[\s-,]+(\d{2,4})/.exec(t);
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) {
    const mo = MONTHS[m[2].slice(0, 3).toLowerCase()], y = year(m[3]);
    return valid(y, mo, +m[1]) ? `${y}-${pad(mo)}-${pad(m[1])}` : null;
  }
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(t);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) {
    const mo = MONTHS[m[1].slice(0, 3).toLowerCase()], y = +m[3];
    return valid(y, mo, +m[2]) ? `${y}-${pad(mo)}-${pad(m[2])}` : null;
  }
  if (/^\d{5}(\.\d+)?$/.test(t)) { const n = Number(t); if (n > 30000 && n < 80000) return excelDate(n); }
  return null;
}

// Decide day/month order from all numeric dates in a column.
export function dateOrder(values) {
  let dmy = false, mdy = false, seen = false;
  for (const v of values) {
    const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/.exec(String(v || '').trim());
    if (!m) continue;
    seen = true;
    if (+m[1] > 12) dmy = true;
    if (+m[2] > 12) mdy = true;
  }
  if (dmy && !mdy) return { order: 'dmy', ambiguous: false };
  if (mdy && !dmy) return { order: 'mdy', ambiguous: false };
  return { order: 'mdy', ambiguous: seen && !(dmy && mdy) };
}

// ---------- column matching ----------

const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9#<>]+/g, ' ').trim();
const FIELDS = {
  name: ['customer', 'customer name', 'customer full name', 'client', 'client name', 'name', 'contact', 'contact name', 'vendor', 'vendor name', 'vendor full name', 'supplier', 'supplier name', 'company', 'company name', 'entity', 'account name'],
  number: ['num', 'no', 'number', 'invoice', 'invoice number', 'invoice no', 'invoice #', 'invoice#', 'document number', 'document no', 'doc number', 'doc no', 'reference', 'ref', 'ref no', 'transaction', 'transaction number', 'bill', 'bill number', 'bill no', 'record no', 'record number', 'document'],
  txDate: ['date', 'invoice date', 'bill date', 'transaction date', 'trans date', 'doc date', 'document date', 'posting date', 'posted date', 'post date', 'value date', 'date posted', 'issue date'],
  due: ['due date', 'due', 'date due', 'payment due', 'payment due date', 'due on'],
  open: ['open balance', 'balance due', 'amount due', 'total due', 'outstanding', 'amount outstanding', 'outstanding amount', 'open amount', 'remaining', 'amount remaining', 'remaining balance', 'total outstanding', 'unpaid', 'unpaid amount', 'due amount', 'open'],
  foreignOpen: ['foreign open balance', 'open balance foreign', 'foreign amount due', 'balance due foreign', 'open balance fx'],
  total: ['total', 'amount', 'original amount', 'invoice amount', 'invoice total', 'total amount', 'gross', 'gross amount', 'bill amount'],
  currency: ['currency', 'curr', 'currency code', 'ccy', 'cur'],
  type: ['transaction type', 'type', 'doc type', 'document type', 'trans type'],
  desc: ['description', 'memo', 'details', 'narrative', 'payee', 'transaction description', 'merchant', 'particulars', 'memo description', 'transaction details', 'name'],
  debit: ['debit', 'debits', 'withdrawal', 'withdrawals', 'money out', 'paid out', 'amount debit', 'debit amount', 'withdrawal amount', 'spent', 'payments'],
  credit: ['credit', 'credits', 'deposit', 'deposits', 'money in', 'paid in', 'amount credit', 'credit amount', 'deposit amount', 'received'],
  amount: ['amount', 'transaction amount', 'net amount', 'value', 'amount cad', 'amount usd'],
  balance: ['balance', 'running balance', 'ledger balance', 'closing balance', 'available balance', 'account balance'],
};
const BUCKET = /^(current|not due|< ?1 month|\d+ months?|older|over \d+|> ?\d+|\d+ ?(-|to) ?\d+( days)?( past due)?|\d+ ?\+|91 and over|61 90|31 60|1 30)/;

function match(cell, field) {
  const k = key(cell);
  return FIELDS[field].includes(k);
}

function findHeader(rows) {
  let best = { i: -1, score: 0 };
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const hit = new Set();
    for (const c of rows[i]) for (const f of Object.keys(FIELDS)) if (match(c, f)) hit.add(f);
    const dateish = hit.has('txDate') || hit.has('due');
    const amountish = ['open', 'total', 'amount', 'debit', 'credit', 'foreignOpen'].some((f) => hit.has(f)) || rows[i].some((c) => BUCKET.test(key(c)));
    const score = hit.size + (dateish ? 1 : 0) + (amountish ? 1 : 0);
    if (dateish && amountish && score > best.score) best = { i, score };
  }
  return best.i;
}

function columns(header, kind) {
  const col = {};
  const used = new Set();
  const take = (field, pref = []) => {
    if (col[field] != null) return;
    for (const p of pref.length ? pref : FIELDS[field]) {
      const i = header.findIndex((h, j) => !used.has(j) && key(h) === p);
      if (i >= 0) { col[field] = i; used.add(i); return; }
    }
  };
  take('due'); take('foreignOpen'); take('open'); take('currency'); take('type');
  if (kind === 'bank') {
    take('debit'); take('credit'); take('balance'); take('amount'); take('txDate'); take('desc');
  } else {
    take('txDate'); take('number'); take('name'); take('total');
  }
  col.buckets = header.map((h, i) => (!used.has(i) && BUCKET.test(key(h)) ? i : -1)).filter((i) => i >= 0);
  return col;
}

// ---------- interpretation ----------

function guessKind(rows, h) {
  const top = rows.slice(0, Math.max(h, 0) + 1).flat().map(key).join(' | ');
  const header = (rows[h] || []).map(key);
  const has = (f) => header.some((c) => FIELDS[f].includes(c));
  if ((has('debit') || has('credit')) && !has('due')) return 'bank';
  if (/\b(payable|a p|ap aging|aged payables|bills?|vendor|supplier)\b/.test(top)) return 'ap';
  if (/\b(receivable|a r|ar aging|aged receivables|invoices?|customer|client)\b/.test(top)) return 'ar';
  if (has('balance') && has('amount') && !has('due')) return 'bank';
  if (has('desc') && has('amount') && !has('due') && !has('name')) return 'bank';
  return null;
}

const SKIPROW = /^(total|totals|grand total|subtotal|sub total|report total|balance forward|opening balance|closing balance)\b/;

// rows: array of arrays. Returns { kind, items, ... } ready for preview.
export function interpret(rows, opts = {}) {
  const h = findHeader(rows);
  if (h < 0) return { kind: null, items: [], error: 'Could not find column headings like Date, Due date or Amount in this file.' };
  const kind = opts.kind || guessKind(rows, h);
  if (!kind) return { kind: null, items: [], headerRow: h, error: 'Choose what this file is: customer invoices, supplier bills or bank transactions.' };
  const header = rows[h];
  const col = columns(header, kind);
  const body = rows.slice(h + 1);
  const dateCols = [col.txDate, col.due].filter((x) => x != null);
  const dOrder = opts.dateOrder ? { order: opts.dateOrder, ambiguous: false } : dateOrder(body.flatMap((r) => dateCols.map((c) => r[c])));
  const warnings = [];
  let skipped = 0;
  const cell = (r, c) => (c == null ? '' : r[c] ?? '');

  if (kind === 'bank') {
    const items = [];
    let lastBal = null;
    for (const r of body) {
      const date = parseDate(cell(r, col.txDate), dOrder.order);
      if (!date) { if (r.some((x) => x)) skipped++; continue; }
      let amount = null;
      if (col.debit != null || col.credit != null) {
        const dr = parseAmount(cell(r, col.debit)), cr = parseAmount(cell(r, col.credit));
        if (dr == null && cr == null) amount = parseAmount(cell(r, col.amount));
        else amount = (cr ? Math.abs(cr) : 0) - (dr ? Math.abs(dr) : 0);
      } else amount = parseAmount(cell(r, col.amount));
      if (amount == null) { skipped++; continue; }
      const bal = parseAmount(cell(r, col.balance));
      const it = { date, amount, description: cell(r, col.desc) || '', currency: (cell(r, col.currency) || '').toUpperCase() || null };
      if (bal != null) it.balance = bal;
      items.push(it);
    }
    // latest balance: the row with the latest date; ties keep file order
    if (items.some((x) => x.balance != null)) {
      const desc = items.length > 1 && items[0].date > items[items.length - 1].date;
      const withBal = items.filter((x) => x.balance != null);
      const maxDate = withBal.reduce((m, x) => (x.date > m ? x.date : m), '');
      const same = withBal.filter((x) => x.date === maxDate);
      lastBal = { balance: (desc ? same[0] : same[same.length - 1]).balance, date: maxDate };
    }
    if (!items.length) warnings.push('No transactions with a date and amount were found.');
    return { kind, items, balance: lastBal, dateOrder: dOrder.order, ambiguousDates: dOrder.ambiguous, skipped, warnings, headerRow: h };
  }

  // AR / AP aging
  const items = [];
  let group = '';
  const amountCol = col.foreignOpen != null && col.currency != null ? col.foreignOpen : col.open ?? null;
  for (const r of body) {
    const first = r.find((x) => x) || '';
    const k1 = key(first);
    const date = parseDate(cell(r, col.txDate), dOrder.order);
    const due = parseDate(cell(r, col.due), dOrder.order);
    if (SKIPROW.test(k1) || /^total\b/.test(key(cell(r, col.name)))) { skipped++; continue; }
    if (!date && !due) {
      // a heading row: a contact name in reports grouped by contact
      const filled = r.filter((x) => x).length;
      if (filled === 1 && !BUCKET.test(k1) && parseAmount(first) == null) group = first;
      continue;
    }
    let amount = amountCol != null ? parseAmount(cell(r, amountCol)) : null;
    if (amount == null && col.buckets.length) {
      const vals = col.buckets.map((c) => parseAmount(r[c])).filter((x) => x != null);
      if (vals.length) amount = vals.reduce((a, b) => a + b, 0);
    }
    if (amount == null) amount = parseAmount(cell(r, col.total));
    if (amount == null || Math.abs(amount) < 0.005) { skipped++; continue; }
    const name = cell(r, col.name) || group || 'Unknown';
    const number = cell(r, col.number) || '';
    const currency = (cell(r, col.currency) || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || null;
    items.push({ number, name, date, due, amount, currency, type: cell(r, col.type) || '' });
  }
  // Some systems export payables as negative numbers.
  const negs = items.filter((x) => x.amount < 0).length;
  if (items.length && negs / items.length > 0.6) for (const x of items) x.amount = -x.amount;
  const noDue = items.filter((x) => !x.due).length;
  if (noDue) warnings.push(`${noDue} ${kind === 'ar' ? 'invoices have' : 'bills have'} no due date. ${kind === 'ar' ? 'The invoice date plus your collection days is used.' : 'The bill date plus 30 days is used.'}`);
  if (!items.length) warnings.push(`No open ${kind === 'ar' ? 'invoices' : 'bills'} were found.`);
  return { kind, items, dateOrder: dOrder.order, ambiguousDates: dOrder.ambiguous, skipped, warnings, headerRow: h };
}

// Read any supported file. `data` is a string (text files) or bytes (xlsx).
export async function readFile(name, data, opts = {}) {
  const lower = String(name || '').toLowerCase();
  const bytes = typeof data === 'string' ? null : (data instanceof Uint8Array ? data : new Uint8Array(data));
  const isZip = bytes && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (lower.endsWith('.xls') && !isZip) return { kind: null, items: [], error: 'Old .xls files are not supported. Open it in Excel and save as .xlsx or CSV.' };
  if (isZip) return interpret(await readXlsx(bytes), opts);
  const text = typeof data === 'string' ? data : new TextDecoder().decode(bytes);
  if (/<OFX>|OFXHEADER/i.test(text.slice(0, 2000))) {
    const o = parseOFX(text);
    const items = o.transactions.map((t) => ({ date: t.date, amount: t.amount, description: t.description, currency: o.currency }));
    return {
      kind: 'bank', items, ofx: true, currency: o.currency, account: o.account,
      balance: o.balance != null ? { balance: o.balance, date: o.balanceDate } : null,
      skipped: 0, warnings: items.length ? [] : ['No transactions were found in this file.'], ambiguousDates: false,
    };
  }
  return interpret(parseCSV(text), opts);
}

// ---------- applying to the app state ----------

export function blankState(today, { name = 'Your company', baseCurrency = 'USD', minBuffer = 0 } = {}) {
  return {
    version: 1,
    source: 'upload',
    asOf: today,
    company: { name, baseCurrency, currencies: [baseCurrency], weekEndDay: 5, weeks: 13, arDays: 30, minBuffer },
    fxRates: {},
    plan: { enabled: true, maxDelayDays: 30, payOnTime: [] },
    alerts: { enabled: false, recipients: [], smtp: { host: '', port: 587, security: 'starttls', user: '', from: '' } },
    accounts: [], ar: [], ap: [], recurring: [], cards: [], loans: [], taxes: [], newSales: [], oneTime: [], transfers: [], transactions: [],
  };
}

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x';

// files: [{ kind, items, balance, currency, accountId, newAccount: {name, currency, balance} }]
// Returns { state, summary } and never changes the input state.
export function applyImports(state, files, { today }) {
  const s = JSON.parse(JSON.stringify(state));
  const base = s.company.baseCurrency;
  const summary = [];
  const ccys = new Set(s.company.currencies || [base]);
  let newProcessor = false;

  for (const f of files) {
    if (f.kind === 'ar' || f.kind === 'ap') {
      const ccy = f.currency || base;
      const seen = new Map();
      const list = f.items.map((x, i) => {
        const c = x.currency || ccy;
        ccys.add(c);
        let id = `${f.kind}-${slug(x.number || `${x.name}-${i}`)}`;
        if (seen.has(id)) { seen.set(id, seen.get(id) + 1); id += `-${seen.get(id)}`; } else seen.set(id, 1);
        if (f.kind === 'ar') {
          const invoiceDate = x.date || (x.due ? addDays(x.due, -(s.company.arDays || 30)) : today);
          return { id, number: x.number, customer: x.name, currency: c, invoiceDate, dueDate: x.due || addDays(invoiceDate, s.company.arDays || 30), amount: Math.round(x.amount * 100) / 100 };
        }
        const billDate = x.date || (x.due ? addDays(x.due, -30) : today);
        return { id, number: x.number, vendor: x.name, currency: c, billDate, dueDate: x.due || addDays(billDate, 30), amount: Math.round(x.amount * 100) / 100 };
      });
      // keep dates the user already set for the same invoice or bill
      const prev = Object.fromEntries((s[f.kind] || []).map((x) => [x.id, x]));
      for (const x of list) {
        const p = prev[x.id];
        if (p && f.kind === 'ar' && p.expectedDate) x.expectedDate = p.expectedDate;
        if (p && f.kind === 'ap') { if (p.payDate) x.payDate = p.payDate; if (p.splits) x.splits = p.splits; }
      }
      s[f.kind] = list;
      const total = list.reduce((a, x) => a + x.amount, 0);
      summary.push(`${list.length} ${f.kind === 'ar' ? 'customer invoices' : 'supplier bills'} loaded (${Math.round(total).toLocaleString('en-US')}).`);
    }
    if (f.kind === 'bank') {
      let acc = s.accounts.find((a) => a.id === f.accountId || (f.newAccount?.id && a.id === f.newAccount.id));
      if (!acc) {
        const na = f.newAccount || {};
        const currency = na.currency || f.currency || base;
        let id = na.id || `bank-${slug(na.name || 'account')}`;
        while (s.accounts.some((a) => a.id === id)) id += '-2';
        if (na.type === 'processor') {
          const to = s.accounts.find((a) => a.type !== 'processor' && a.currency === currency && a.primary) || s.accounts.find((a) => a.type !== 'processor' && a.currency === currency) || s.accounts.find((a) => a.type !== 'processor');
          acc = { id, name: na.name || 'Payment processor', type: 'processor', processor: na.processor || 'other', currency, balance: 0, include: true, payoutLagDays: na.payoutLagDays ?? 2, payoutAccountId: to?.id || null };
          newProcessor = true;
        } else {
          acc = { id, name: na.name || `Bank account (${currency})`, type: 'bank', currency, balance: 0, include: true, primary: !s.accounts.some((a) => a.type !== 'processor' && a.currency === currency) };
        }
        s.accounts.push(acc);
      }
      ccys.add(acc.currency);
      const have = new Set((s.transactions || []).filter((t) => t.accountId === acc.id).map((t) => `${t.date}|${t.amount}|${t.description}`));
      let added = 0;
      for (const t of f.items) {
        const k = `${t.date}|${t.amount}|${t.description}`;
        if (have.has(k)) continue;
        have.add(k);
        s.transactions.push({ date: t.date, amount: t.amount, description: t.description, accountId: acc.id, currency: acc.currency });
        added++;
      }
      const nb = f.newAccount && Number.isFinite(Number(f.newAccount.balance)) && f.newAccount.balance !== '' ? Number(f.newAccount.balance) : f.balance?.balance;
      if (nb != null && Number.isFinite(nb)) acc.balance = nb;
      summary.push(`${added} bank transactions added to ${acc.name}${nb != null ? `, balance ${Math.round(acc.balance).toLocaleString('en-US')}` : ''}.`);
    }
  }

  // Regular payments: re-detect from all bank history, keep the user's edits.
  if (files.some((f) => f.kind === 'bank')) {
    const found = detectRecurring(s.transactions, { start: today });
    const have = new Set((s.recurring || []).map((r) => r.id));
    // Clear matches go straight into the forecast (leaving payroll out would
    // make cash look better than it is); unclear ones wait for the user's OK.
    const fresh = found.filter((r) => !have.has(r.id)).map((r) => ({ ...r, confirmed: r.category !== 'other' }));
    s.recurring = [...(s.recurring || []), ...fresh];
    const inNow = fresh.filter((r) => r.confirmed).length, toCheck = fresh.length - inNow;
    if (inNow) summary.push(`${inNow} regular payment${inNow > 1 ? 's' : ''} found in your bank history and added to the forecast: ${fresh.filter((r) => r.confirmed).slice(0, 4).map((r) => r.name).join(', ')}${inNow > 4 ? ' and more' : ''}.`);
    if (toCheck) summary.push(`${toCheck} more repeating payment${toCheck > 1 ? 's need' : ' needs'} your OK in Setup before ${toCheck > 1 ? 'they count' : 'it counts'}.`);
    // New sales: typical weekly deposits, collected after the invoice terms
    // when open invoices are loaded, so the two are not counted twice.
    // Deposits named after a connected processor are its payouts, not sales.
    const procNames = [...new Set(s.accounts.filter((a) => a.type === 'processor' && a.processor && a.processor !== 'other').map((a) => a.processor))];
    const skip = {};
    if (procNames.length) for (const a of s.accounts) if (a.type !== 'processor') skip[a.id] = new RegExp(`\\b(${procNames.join('|')})\\b`, 'i');
    const firstTime = !(s.newSales || []).length;
    s.newSales ||= [];
    const avg = trailingReceipts(s.transactions, { start: today, skip });
    let addedSales = 0;
    for (const [accountId, weekly] of Object.entries(avg)) {
      const acc = s.accounts.find((a) => a.id === accountId);
      const weeklyAmount = Math.round(weekly / 100) * 100;
      if (!acc) continue;
      const have = s.newSales.find((n) => n.accountId === accountId);
      // a newly connected processor takes its sales out of the bank estimate
      if (have) { if (newProcessor && have.source === 'bank-average' && acc.type !== 'processor') have.weeklyAmount = weeklyAmount; continue; }
      if (!weeklyAmount || (!firstTime && acc.type !== 'processor')) continue;
      s.newSales.push({ id: `ns-${accountId}`, name: `New sales into ${acc.name}`, currency: acc.currency, weeklyAmount, lagDays: s.ar.length && acc.type !== 'processor' ? s.company.arDays || 30 : 0, growthPctPerMonth: 0, accountId, enabled: true, source: 'bank-average' });
      addedSales++;
    }
    if (addedSales) summary.push(firstTime ? 'New sales estimated from your average weekly deposits. Check them in Setup.' : 'New sales through your payment processor estimated from its recent activity. Check them in Setup.');
  }
  s.company.currencies = [...ccys];
  s.asOf = today;
  if (s.source === 'sample' || !s.source) s.source = 'upload';
  return { state: s, summary };
}

export function describe(imp, base = 'USD') {
  if (!imp || !imp.items) return '';
  if (imp.kind === 'bank') {
    const dates = imp.items.map((x) => x.date).sort();
    return `${imp.items.length} transactions${dates.length ? `, ${shortDate(dates[0])} to ${shortDate(dates[dates.length - 1])}` : ''}`;
  }
  const total = imp.items.reduce((a, x) => a + x.amount, 0);
  return `${imp.items.length} open ${imp.kind === 'ar' ? 'invoices' : 'bills'}, total ${Math.round(total).toLocaleString('en-US')}`;
}

