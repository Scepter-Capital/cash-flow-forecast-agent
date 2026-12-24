// Excel export of the 13-week forecast. The Forecast sheet is live: each line
// adds up the Detail sheet with SUMIFS, totals and cash balances are formulas,
// so a change made in Excel flows through. Negatives show in parentheses.

import { ROWS, oneTimeName } from './engine/forecast.js';
import { workbook, S, ref, col } from './xlsx.js';

const SOURCE = { sample: 'sample data', upload: 'uploaded files', quickbooks: 'QuickBooks Online', netsuite: 'NetSuite', xero: 'Xero', intacct: 'Sage Intacct' };
const r2 = (x) => Math.round(Number(x || 0) * 100) / 100;

export function buildWorkbook(state, r, { today } = {}) {
  const W = r.weeks.length;
  const base = r.base;
  const accName = Object.fromEntries((r.accounts || []).map((a) => [a.id, a.name]));
  const label = Object.fromEntries(ROWS.map((x) => [x.key, x.label]));

  // ---- Detail: every forecast item, one row each ----
  const events = r.events.filter((e) => e.week != null && e.week >= 0 && e.week < W);
  const detail = [
    [{ v: 'Every item in the forecast', s: S.title }],
    [{ v: `Amounts in ${base} use the forecast exchange rates. Edit or add rows here and the Forecast sheet updates.`, s: S.note }],
    [],
    ['Week', 'Date', 'Line', 'Item', 'Account', 'Currency', 'Amount', `Amount in ${base}`].map((v, i) => ({ v, s: i >= 6 ? S.headRight : S.head })),
  ];
  const D0 = detail.length; // first data row (0-based)
  for (const e of events) {
    const acc = (r.accounts || []).find((a) => a.id === e.accountId);
    detail.push([{ v: e.week + 1, s: S.int }, { date: e.date }, label[e.category] || e.category, e.label || '', accName[e.accountId] || '', acc?.currency || base, { v: r2(e.amount), s: S.money }, { v: r2(e.amountBase), s: S.money }]);
  }
  const D1 = Math.max(detail.length, D0 + 1); // one past the last data row
  const dRange = (c) => `Detail!$${c}$${D0 + 1}:$${c}$${D1 + 200}`; // room to add rows

  // ---- Forecast ----
  const rows = [];
  const C0 = 1; // week 1 column (B)
  const TOT = C0 + W;
  rows.push([{ v: `${state.company?.name || 'Your company'}: 13-week cash flow forecast`, s: S.title }]);
  rows.push([{ v: `In ${base}. Weeks start ${r.start}. Built ${today || r.start} from ${SOURCE[state.source] || 'your data'}. Educational tool, not accounting, lending, investment or tax advice.`, s: S.note }]);
  rows.push([]);
  rows.push([{ v: '', s: S.head }, ...r.weeks.map((w) => ({ v: `Week ${w.index + 1}`, s: S.headRight })), { v: '13 weeks', s: S.headRight }]);
  const HEAD = rows.length - 1;
  rows.push([{ v: 'Week ending', s: S.bold }, ...r.weeks.map((w) => ({ date: w.end }))]);
  const WEEK_END = rows.length - 1;

  const OPEN = rows.length;
  rows.push(null); // filled once the ending row is known
  const line = (key) => {
    const vals = r.rows[key];
    const rr = rows.length;
    // event lines are SUMIFS on Detail; currency moves are values
    const fromDetail = key !== 'fx';
    rows.push([label[key], ...vals.map((v, w) => (fromDetail
      ? { f: `SUMIFS(${dRange('H')},${dRange('C')},$A${rr + 1},${dRange('A')},${w + 1})`, v: r2(v), s: S.money }
      : { v: r2(v), s: S.money })), { f: `SUM(${ref(C0, rr)}:${ref(C0 + W - 1, rr)})`, v: r2(vals.reduce((a, b) => a + b, 0)), s: S.moneyBold }]);
    return rr;
  };
  const block = (title, keys, totalLabel, totals) => {
    rows.push([{ v: title, s: S.bold }]);
    const first = rows.length;
    for (const k of keys) line(k);
    const last = rows.length - 1;
    const rr = rows.length;
    rows.push([{ v: totalLabel, s: S.bold }, ...totals.map((v, w) => ({ f: last >= first ? `SUM(${ref(C0 + w, first)}:${ref(C0 + w, last)})` : '0', v: r2(v), s: S.moneyTotal })), { f: `SUM(${ref(C0, rr)}:${ref(C0 + W - 1, rr)})`, v: r2(totals.reduce((a, b) => a + b, 0)), s: S.moneyTotal }]);
    return rr;
  };
  const used = (k) => r.rows[k].some((v) => Math.abs(v) >= 0.5);
  const IN = block('Money in', ROWS.filter((x) => x.section === 'in' && used(x.key)).map((x) => x.key), 'Total money in', r.totals.in);
  rows.push([]);
  const OUT = block('Money out', ROWS.filter((x) => x.section === 'out' && used(x.key)).map((x) => x.key), 'Total money out', r.totals.out);
  rows.push([]);
  const finKeys = ROWS.filter((x) => x.section === 'fin' && used(x.key)).map((x) => x.key);
  let FIN = null;
  if (finKeys.length) { FIN = block('Transfers and currency', finKeys, 'Total transfers and currency', r.totals.fin); rows.push([]); }
  const NET = rows.length;
  rows.push([{ v: 'Net change in cash', s: S.bold }, ...r.net.map((v, w) => ({ f: `${ref(C0 + w, IN)}+${ref(C0 + w, OUT)}${FIN != null ? `+${ref(C0 + w, FIN)}` : ''}`, v: r2(v), s: S.moneyTotal })), { f: `SUM(${ref(C0, NET)}:${ref(C0 + W - 1, NET)})`, v: r2(r.net.reduce((a, b) => a + b, 0)), s: S.moneyTotal }]);
  const END = rows.length;
  rows.push([{ v: 'Cash at end of week', s: S.bold }, ...r.ending.map((v, w) => ({ f: `${ref(C0 + w, OPEN)}+${ref(C0 + w, NET)}`, v: r2(v), s: S.moneyKey }))]);
  rows[OPEN] = [{ v: 'Cash at start of week', s: S.bold }, { v: r2(r.opening[0]), s: S.moneyBold }, ...r.opening.slice(1).map((v, i) => ({ f: ref(C0 + i, END), v: r2(v), s: S.moneyBold }))];
  rows.push([]);
  const BUF = rows.length;
  rows.push(['Minimum cash you want to keep', { v: r2(r.minBuffer), s: S.money }, ...r.weeks.slice(1).map((_, i) => ({ f: ref(C0 + i, BUF), v: r2(r.minBuffer), s: S.money }))]);
  const HR = rows.length;
  rows.push(['Cash above / (below) your minimum', ...r.ending.map((v, w) => ({ f: `${ref(C0 + w, END)}-${ref(C0 + w, BUF)}`, v: r2(v - r.minBuffer), s: S.money }))]);
  if (r.undrawn.some((v) => v > 0.5)) {
    const UN = rows.length;
    rows.push(['Unused credit lines', ...r.undrawn.map((v) => ({ v: r2(v), s: S.money }))]);
    rows.push([{ v: 'Cash plus unused credit', s: S.bold }, ...r.undrawn.map((v, w) => ({ f: `${ref(C0 + w, END)}+${ref(C0 + w, UN)}`, v: r2(r.ending[w] + v), s: S.moneyBold }))]);
  }
  rows.push([]);
  rows.push([{ v: 'Shaded weeks: cash ends below your minimum. Each line adds up the Detail sheet. Customer invoices and supplier bills are listed on their own sheets.', s: S.note }]);
  const weekCols = `${ref(C0, END)}:${ref(C0 + W - 1, END)}`;

  const forecastSheet = {
    name: 'Forecast', rows, freeze: { row: HEAD + 2, col: 1 }, grid: false,
    widths: [36, ...r.weeks.map(() => 12), 13],
    cond: [{ sqref: weekCols, formula: `${col(C0)}${END + 1}<${col(C0)}$${BUF + 1}` }],
  };

  // ---- Open invoices and bills ----
  const arRows = [
    [{ v: 'Open customer invoices', s: S.title }],
    [{ v: 'Expected date is when the forecast counts the payment. Week is blank when it falls after the 13 weeks.', s: S.note }],
    [],
    ['Customer', 'Invoice', 'Invoice date', 'Due date', 'Expected', 'Week', 'Currency', 'Amount'].map((v, i) => ({ v, s: i >= 7 ? S.headRight : S.head })),
    ...(r.ar || []).map((x) => [x.customer || '', x.number || '', x.invoiceDate ? { date: x.invoiceDate } : '', x.dueDate ? { date: x.dueDate } : '', x.date ? { date: x.date } : 'Not expected', x.week != null && !x.beyond ? { v: x.week + 1, s: S.int } : '', x.currency || base, { v: r2(x.amount), s: S.money }]),
  ];
  const apRows = [
    [{ v: 'Open supplier bills', s: S.title }],
    [{ v: 'Pay date is when the forecast pays the bill, from your plan or the due date.', s: S.note }],
    [],
    ['Supplier', 'Bill', 'Bill date', 'Due date', 'Pay date', 'Week', 'Currency', 'Amount'].map((v, i) => ({ v, s: i >= 7 ? S.headRight : S.head })),
    ...(r.ap || []).map((x) => [x.vendor || '', x.number || '', x.billDate ? { date: x.billDate } : '', x.dueDate ? { date: x.dueDate } : '', x.date ? { date: x.date } : '', x.week != null && !x.beyond ? { v: x.week + 1, s: S.int } : '', x.currency || base, { v: r2(x.amount), s: S.money }]),
  ];
  const sumRow = (sheet, c) => { const n = sheet.length; if (n > 4) sheet.push([{ v: 'Total', s: S.bold }, '', '', '', '', '', '', { f: `SUM(${ref(c, 4)}:${ref(c, n - 1)})`, v: null, s: S.moneyTotal }]); };
  // totals only make sense in one currency
  if (new Set((r.ar || []).map((x) => x.currency || base)).size <= 1) sumRow(arRows, 7);
  if (new Set((r.ap || []).map((x) => x.currency || base)).size <= 1) sumRow(apRows, 7);

  // ---- Accounts ----
  const rate = (c) => (c === base ? 1 : Number(state.fxRates?.[c]) || 0);
  const accRows = [
    [{ v: 'Accounts today', s: S.title }],
    [{ v: `Exchange rate is ${base} per unit of the account's currency.`, s: S.note }],
    [],
    ['Account', 'Type', 'Currency', 'Balance today', 'Exchange rate', `Balance in ${base}`].map((v, i) => ({ v, s: i >= 3 ? S.headRight : S.head })),
  ];
  for (const a of r.accounts || []) {
    const n = accRows.length;
    accRows.push([a.name, a.type === 'processor' ? 'Payment processor' : 'Bank', a.currency, { v: r2(a.opening), s: S.money }, { v: rate(a.currency), s: S.pct }, { f: `${ref(3, n)}*${ref(4, n)}`, v: r2(a.opening * rate(a.currency)), s: S.money }]);
  }
  if (accRows.length > 4) accRows.push([{ v: 'Total', s: S.bold }, '', '', '', '', { f: `SUM(${ref(5, 4)}:${ref(5, accRows.length - 1)})`, v: null, s: S.moneyTotal }]);

  // ---- One-time items, as planned ----
  const ot = (state.oneTime || []).map((o) => [oneTimeName(o), o.date ? { date: o.date } : '', o.currency || base, { v: r2(o.amount), s: S.money }]);

  const sheets = [
    forecastSheet,
    { name: 'Detail', rows: detail, freeze: { row: D0 }, widths: [7, 11, 38, 36, 26, 9, 13, 15] },
    { name: 'Open invoices', rows: arRows, freeze: { row: 4 }, widths: [32, 14, 12, 12, 12, 7, 9, 13] },
    { name: 'Open bills', rows: apRows, freeze: { row: 4 }, widths: [32, 14, 12, 12, 12, 7, 9, 13] },
    { name: 'Accounts', rows: accRows, freeze: { row: 4 }, widths: [32, 18, 9, 14, 13, 16] },
  ];
  if (ot.length) sheets.push({ name: 'One-time items', rows: [[{ v: 'One-time and unplanned items', s: S.title }], [], ['Item', 'First date', 'Currency', 'Amount'].map((v, i) => ({ v, s: i >= 3 ? S.headRight : S.head })), ...ot], widths: [40, 12, 9, 13] });
  return workbook(sheets, { title: `${state.company?.name || 'Cash flow'} 13-week forecast` });
}
