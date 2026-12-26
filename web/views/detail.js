import { ROWS } from '/engine/forecast.js';
import { diffDays, addDays } from '/engine/dates.js';
import { payeeKey } from '/engine/recurring.js';
import { pal } from '../brand.js';
import { esc, money, shortDate, longDate } from '../util.js';

// Drill-down behind every figure on the dashboard charts.
// '#detail/row/payroll'      one forecast line, item by item
// '#detail/row/fin'          transfers and currency gain / (loss)
// '#detail/opening'          cash today, by account
// '#detail/ending'           cash today to cash in the last week
// '#detail/customer/<name>'  one customer's invoices ('*others' = everyone outside the top 5)
// '#detail/age/<0-4>'        open invoices in one age bucket
// '#detail/payee/<cat>|<label>'  every payment to one payee

export const AGE_BUCKETS = [
  { name: 'Not yet due', get color() { return pal.in; }, test: (d) => d <= 0, rule: 'due on or after' },
  { name: '1 to 30 days late', get color() { return pal.out; }, test: (d) => d >= 1 && d <= 30, rule: '1 to 30 days past due on' },
  { name: '31 to 60 days late', get color() { return pal.out; }, test: (d) => d >= 31 && d <= 60, rule: '31 to 60 days past due on' },
  { name: '61 to 90 days late', get color() { return pal.bad; }, test: (d) => d >= 61 && d <= 90, rule: '61 to 90 days past due on' },
  { name: 'Over 90 days late', get color() { return pal.bad; }, test: (d) => d > 90, rule: 'more than 90 days past due on' },
];
export const daysLate = (inv, r) => { const due = inv.dueDate || inv.defaultDate; return due ? diffDays(due, r.start) : 0; };
export const ageBucket = (inv, r) => AGE_BUCKETS.findIndex((b) => b.test(daysLate(inv, r)));
export const fxRate = (app, ccy) => (!ccy || ccy === app.result.base ? 1 : app.state.fxRates?.[ccy] || 0);
export const customerTotals = (r) => {
  const m = new Map();
  for (const e of r.events) if (e.category === 'ar' && e.amountBase > 0) m.set(e.label || 'Unnamed customer', (m.get(e.label || 'Unnamed customer') || 0) + e.amountBase);
  return [...m.entries()].map(([name, v]) => ({ name, v })).sort((a, b) => b.v - a.v);
};
export const href = (...parts) => `#detail/${parts.map((p) => encodeURIComponent(p)).join('/')}`;
export const itemHref = (e) => href('item', e.refType || '', e.refId || '', String(e.week));

const EVERY = { weekly: 'every week', biweekly: 'every two weeks', semimonthly: 'twice a month', monthly: 'every month', quarterly: 'every quarter', annual: 'every year' };
const ROW_SHORT = {
  ar: 'customer payments', newSales: 'new sales', otherIn: 'other money in', draw: 'loan drawdowns',
  ap: 'supplier bills', payroll: 'payroll', recurring: 'regular bills', oneTime: 'one-time payments',
  card: 'credit card payments', tax: 'sales tax', principal: 'loan repayments', interest: 'interest',
};

export function render(app) {
  const r = app.result;
  const sym = { ccy: r.base, symbol: true };
  const parts = String(app.ui.detail || '').split('/').map((p) => decodeURIComponent(p));
  const [kind, ...rest] = parts;
  const key = rest.join('/');
  const arById = Object.fromEntries(r.ar.map((i) => [i.id, i]));
  const apById = Object.fromEntries(r.ap.map((b) => [b.id, b]));
  const N = r.weeks.length;

  const tag = (e) => {
    const i = e.refType === 'ar' ? arById[e.refId] : null;
    const b = e.refType === 'ap' ? apById[e.refId] : null;
    if (i?.status === 'planned') return ' <span class="flag plan">Overdue, placed by plan</span>';
    if (i?.status === 'moved' || b?.status === 'moved') return ' <span class="flag moved">Date set by you</span>';
    if (b?.status === 'delayed') return ` <span class="flag over">Delayed ${b.daysLate} days by plan</span>`;
    if (b?.status === 'overdue') return ' <span class="flag over">Overdue</span>';
    return '';
  };
  const ref = (e) => (e.refType === 'ar' ? arById[e.refId]?.number : e.refType === 'ap' ? apById[e.refId]?.number : '') || '';
  // original amount and the rate that turns it into the base currency figure
  const orig = (amt, ccy, base) => (ccy && ccy !== r.base ? `${money(amt)} ${esc(ccy)}${amt && base ? ` <span class="muted">× ${Math.abs(base / amt).toFixed(4)}</span>` : ''}` : '');

  // a table of forecast events, with the total that the chart shows
  const eventTable = (evs, { showCat = false } = {}) => {
    const total = evs.reduce((s, e) => s + e.amountBase, 0);
    if (!evs.length) return { total, html: '<p class="sub">Nothing in the forecast.</p>' };
    const sorted = [...evs].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    return {
      total,
      html: `<table class="wk-table dt-table"><thead><tr><th>Item</th>${showCat ? '<th>Line</th>' : ''}<th>Date</th><th>Week</th><th class="num">Original amount × rate</th><th class="num">${esc(r.base)}</th></tr></thead><tbody>
        ${sorted.map((e) => `<tr>
          <td><a href="${itemHref(e)}">${esc(e.label)}</a> <span class="muted">${esc(ref(e))}</span>${tag(e)}</td>
          ${showCat ? `<td>${esc(ROWS.find((x) => x.key === e.category)?.label || e.category)}</td>` : ''}
          <td>${shortDate(e.date)}</td>
          <td><a href="#week-${e.week + 1}">Week ${e.week + 1}</a></td>
          <td class="num">${orig(e.itemAmount, e.itemCurrency, e.amountBase)}</td>
          <td class="num">${money(e.amountBase, sym)}</td></tr>`).join('')}
        </tbody><tfoot><tr><th colspan="${showCat ? 5 : 4}">Total, ${sorted.length} item${sorted.length === 1 ? '' : 's'}</th><td class="num"><b>${money(total, sym)}</b></td></tr></tfoot></table>`,
    };
  };
  // the same total, week by week
  const weekStrip = (evs) => {
    const by = r.weeks.map((_, w) => evs.filter((e) => e.week === w).reduce((s, e) => s + e.amountBase, 0));
    return `<div class="dt-weeks">${by.map((v, w) => `<a href="#week-${w + 1}" class="${Math.abs(v) < 0.5 ? 'zero' : ''}"><span>Week ${w + 1}</span><b class="num">${money(v, sym)}</b></a>`).join('')}</div>`;
  };

  let title = ''; let how = ''; let body = ''; let total = null;

  if (kind === 'row') {
    const keys = key === 'fin' ? ['transfers', 'fx'] : [key];
    const row = ROWS.find((x) => x.key === key);
    title = key === 'fin' ? 'Transfers and currency gain / (loss)' : row?.label || key;
    const evs = r.events.filter((e) => keys.includes(e.category));
    const t = eventTable(evs);
    total = keys.reduce((s, k) => s + r.rows[k].reduce((a, b) => a + b, 0), 0);
    how = key === 'fin'
      ? `Transfers move money between your own accounts, so in total they should net to zero. Currency gain / (loss) is the change in value of your foreign-currency balances as exchange rates move week to week (${money(r.rows.fx.reduce((a, b) => a + b, 0), sym)} over ${N} weeks).`
      : `${esc(row?.help || '')} The figure on the dashboard is the total of every item below over the next ${N} weeks. Items in another currency are converted to ${esc(r.base)} at the rate for their week.`;
    body = `<section class="panel"><h3>By week</h3>${weekStrip(evs.concat(key === 'fin' ? r.rows.fx.map((v, w) => ({ week: w, amountBase: v })) : []))}</section>
      <section class="panel" style="margin-top:16px"><h3>Every item</h3>${t.html}${key === 'fin' && Math.abs(r.rows.fx.reduce((a, b) => a + b, 0)) >= 0.5 ? `<p class="sub" style="margin-top:8px">Plus currency gain / (loss) of ${money(r.rows.fx.reduce((a, b) => a + b, 0), sym)}, shown by week above.</p>` : ''}</section>`;
  } else if (kind === 'opening') {
    title = 'Cash today';
    total = r.openingCash;
    const rate = (c) => (c === r.base ? 1 : r.fxUsed[c]?.[0] || 0);
    how = `Cash today is the balance of every bank and payment account on ${longDate(r.start)}, added together. Balances in another currency are converted to ${esc(r.base)} at today's rate.`;
    body = `<section class="panel"><table class="wk-table dt-table"><thead><tr><th>Account</th><th>Currency</th><th class="num">Balance</th><th class="num">Rate</th><th class="num">${esc(r.base)}</th></tr></thead><tbody>
      ${r.accounts.map((a) => `<tr><td>${esc(a.name)}</td><td>${esc(a.currency)}</td><td class="num">${money(a.opening)}</td><td class="num">${a.currency === r.base ? '' : rate(a.currency).toFixed(4)}</td><td class="num">${money(a.opening * rate(a.currency), sym)}</td></tr>`).join('')}
      </tbody><tfoot><tr><th colspan="4">Total, ${r.accounts.length} account${r.accounts.length === 1 ? '' : 's'}</th><td class="num"><b>${money(total, sym)}</b></td></tr></tfoot></table>
      <p class="sub" style="margin-top:8px"><a href="#accounts">Accounts and credit</a></p></section>`;
  } else if (kind === 'ending') {
    title = `Cash at the end of week ${N}`;
    total = r.ending[N - 1];
    const lines = [['Cash today', r.openingCash, href('opening')]];
    for (const row of ROWS.filter((x) => x.section !== 'fin')) {
      const v = r.rows[row.key].reduce((a, b) => a + b, 0);
      if (Math.abs(v) >= 0.5) lines.push([row.label, v, href('row', row.key)]);
    }
    const fin = r.rows.transfers.reduce((a, b) => a + b, 0) + r.rows.fx.reduce((a, b) => a + b, 0);
    if (Math.abs(fin) >= 0.5) lines.push(['Transfers and currency gain / (loss)', fin, href('row', 'fin')]);
    how = `Cash today, plus all money in, less all money out over the next ${N} weeks. Click any line to see its items.`;
    body = `<section class="panel"><table class="wk-table dt-table"><tbody>
      ${lines.map(([l, v, h]) => `<tr><td><a href="${h}">${esc(l)}</a></td><td class="num">${money(v, sym)}</td></tr>`).join('')}
      </tbody><tfoot><tr><th>Cash at the end of week ${N}</th><td class="num"><b>${money(total, sym)}</b></td></tr></tfoot></table></section>`;
  } else if (kind === 'customer') {
    const all = customerTotals(r);
    const others = key === '*others';
    const names = others ? new Set(all.slice(5).map((x) => x.name)) : new Set([key]);
    title = others ? `${names.size} other customers` : key;
    const evs = r.events.filter((e) => e.category === 'ar' && e.amountBase > 0 && names.has(e.label || 'Unnamed customer'));
    const t = eventTable(evs);
    total = t.total;
    const custTotal = all.reduce((s, x) => s + x.v, 0);
    const later = r.ar.filter((i) => names.has(i.customer || 'Unnamed customer') && (i.beyond || i.status === 'needsDate'));
    how = `Open invoices${others ? ' from customers outside your top 5' : ` from ${esc(key)}`} that are expected to be paid in the next ${N} weeks, on the date shown. That is ${custTotal ? Math.round((total / custTotal) * 100) : 0}% of the ${money(custTotal, sym)} customers are expected to pay you in that time.`;
    body = `<section class="panel"><h3>Invoices collected in the forecast</h3>${t.html}</section>
      ${later.length ? `<section class="panel" style="margin-top:16px"><h3>Not counted</h3><p class="sub">These invoices are open but fall outside the ${N} weeks or are overdue with no date yet. <a href="#timing">Give them a date</a>.</p>
      <table class="wk-table dt-table"><thead><tr><th>Invoice</th><th>Due</th><th>Why</th><th class="num">Amount</th></tr></thead><tbody>${later.map((i) => `<tr><td>${esc(i.customer)} <span class="muted">${esc(i.number || '')}</span></td><td>${shortDate(i.dueDate)}</td><td>${i.status === 'needsDate' ? 'Overdue, no date' : `Expected ${shortDate(i.date)}`}</td><td class="num">${money(i.amount)} ${esc(i.currency || r.base)}</td></tr>`).join('')}</tbody></table></section>` : ''}`;
  } else if (kind === 'age') {
    const b = Math.max(0, Math.min(4, Number(key) || 0));
    const bucket = AGE_BUCKETS[b];
    title = `Receivables: ${bucket.name.toLowerCase()}`;
    const items = r.ar.filter((i) => ageBucket(i, r) === b).sort((x, y) => daysLate(y, r) - daysLate(x, r));
    total = items.reduce((s, i) => s + Number(i.amount) * fxRate(app, i.currency), 0);
    const owed = r.ar.reduce((s, i) => s + Number(i.amount) * fxRate(app, i.currency), 0);
    how = `Every open customer invoice ${bucket.rule} ${longDate(r.start)}. Days late = ${longDate(r.start)} minus the due date. Amounts in another currency are converted to ${esc(r.base)} at today's rate. This is ${owed ? Math.round((total / owed) * 100) : 0}% of the ${money(owed, sym)} you are owed.`;
    body = `<section class="panel">${items.length ? `<table class="wk-table dt-table"><thead><tr><th>Invoice</th><th>Due</th><th class="num">Days late</th><th>Expected payment</th><th class="num">Original amount × rate</th><th class="num">${esc(r.base)}</th></tr></thead><tbody>
      ${items.map((i) => { const d = daysLate(i, r); return `<tr><td>${esc(i.customer)} <span class="muted">${esc(i.number || '')}</span></td><td>${shortDate(i.dueDate || i.defaultDate)}</td><td class="num">${d > 0 ? d : '–'}</td><td>${i.status === 'needsDate' ? '<span class="flag over">Needs a date</span>' : i.beyond ? `${shortDate(i.date)}, after week ${N}` : `<a href="#week-${i.week + 1}">${shortDate(i.date)}, week ${i.week + 1}</a>${i.status === 'planned' ? ' <span class="flag plan">Placed by plan</span>' : i.status === 'moved' ? ' <span class="flag moved">Date set by you</span>' : ''}`}</td><td class="num">${orig(Number(i.amount), i.currency, Number(i.amount) * fxRate(app, i.currency))}</td><td class="num">${money(Number(i.amount) * fxRate(app, i.currency), sym)}</td></tr>`; }).join('')}
      </tbody><tfoot><tr><th colspan="5">Total, ${items.length} invoice${items.length === 1 ? '' : 's'}</th><td class="num"><b>${money(total, sym)}</b></td></tr></tfoot></table>` : '<p class="sub">No invoices in this group.</p>'}
      <p class="sub" style="margin-top:8px">To change when an invoice is expected, use the <a href="#timing">Timing board</a>.</p></section>`;
  } else if (kind === 'payee') {
    const [cat, ...lab] = key.split('|');
    const label = lab.join('|');
    title = label;
    const evs = r.events.filter((e) => e.category === cat && e.label === label);
    const t = eventTable(evs);
    total = t.total;
    how = `Every ${esc(ROW_SHORT[cat] || 'payment')} item for ${esc(label)} in the next ${N} weeks, added together.`;
    body = `<section class="panel"><h3>By week</h3>${weekStrip(evs)}</section><section class="panel" style="margin-top:16px"><h3>Every payment</h3>${t.html}</section>`;
  } else if (kind === 'item') {
    const [refType, refId, wk] = rest;
    const w = Number(wk) || 0;
    const evs = r.events.filter((e) => e.refType === refType && e.refId === refId && e.week === w);
    const e0 = evs[0];
    total = evs.reduce((s, e) => s + e.amountBase, 0);
    title = e0 ? e0.label : 'Item';
    const acc = (id) => r.accounts.find((a) => a.id === id);
    const st = app.state;
    const kv = (rows) => `<table class="wk-table dt-table dt-kv"><tbody>${rows.filter(Boolean).map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${v}</td></tr>`).join('')}</tbody></table>`;
    const conv = e0 && e0.itemCurrency !== r.base ? ['Converted to ' + esc(r.base), `${money(e0.itemAmount)} ${esc(e0.itemCurrency)} × ${Math.abs(e0.amountBase / (e0.itemAmount || 1)).toFixed(4)} = ${money(e0.amountBase, sym)}`] : null;
    const crumbWeek = `<a href="#week-${w + 1}">Week ${w + 1}</a>`;
    if (!e0) {
      body = '<p class="sub">This item is no longer in the forecast. <a href="#dashboard">Back to the dashboard</a>.</p>';
    } else if (refType === 'newSales') {
      const ns = (st.newSales || []).find((x) => x.id === refId) || {};
      const lag = Number.isFinite(Number(ns.lagDays)) ? Number(ns.lagDays) : 30;
      const g = Number(ns.growthPctPerMonth) || 0;
      // the sale happened `lag` days before collection: find that week
      let si = r.weeks.findIndex((wk2) => addDays(wk2.end, lag) === e0.date);
      if (si < 0) si = w;
      const factor = Math.pow(1 + g / 100, (si * 7) / 30.4375);
      const fromBank = ns.source === 'bank-average';
      how = `New sales are sales you have not invoiced yet, so no customer has paid them. The weekly amount ${fromBank ? 'is the average of the deposits into this account over the 13 weeks before the forecast started' : 'was set in <a href="#setup">Setup</a>'}${g ? `, grown by ${g}% a month` : ''}${lag ? `, and it is collected ${lag} day${lag === 1 ? '' : 's'} after the week of the sale` : ', and it is collected the same week'}.`;
      // who actually paid into this account over the 13 weeks the average is built from
      const from = addDays(r.start, -91);
      const procs = r.accounts.filter((a) => a.type === 'processor' && a.processor && a.processor !== 'other').map((a) => a.processor);
      const skipRe = procs.length && acc(ns.accountId)?.type !== 'processor' ? new RegExp(`\\b(${procs.join('|')})\\b`, 'i') : null;
      const tx = (st.transactions || []).filter((t) => t.accountId === ns.accountId && Number(t.amount) > 0 && t.date >= from && t.date < r.start
        && !/\b(transfer|xfer|payout|loan|advance|refund)\b/i.test(t.description || '') && !(skipRe && skipRe.test(t.description || '')));
      const txSum = tx.reduce((a, t) => a + Number(t.amount), 0);
      body = `<section class="panel"><h3>The calculation</h3>${kv([
        ['Weekly new sales', fromBank && tx.length ? `${money(txSum)} deposited over 13 weeks ÷ 13 = ${money(txSum / 13)}, rounded to ${money(ns.weeklyAmount)} ${esc(ns.currency || r.base)}` : `${money(ns.weeklyAmount)} ${esc(ns.currency || r.base)} <span class="muted">${fromBank ? 'average weekly deposits, last 13 weeks' : 'set in Setup'}</span>`],
        g ? ['Growth', `${g}% a month, so week ${si + 1} is ${money(ns.weeklyAmount)} × ${factor.toFixed(4)} = ${money(e0.itemAmount)}`] : null,
        ['Sale week', `Week ${si + 1}, ending ${shortDate(r.weeks[si].end)}`],
        ['Collected', `${lag ? `${lag} day${lag === 1 ? '' : 's'} later, ` : 'Same week, '}${shortDate(e0.date)}, in week ${w + 1}`],
        ['Into account', esc(acc(ns.accountId)?.name || '')],
        conv,
      ])}<p class="sub" style="margin-top:8px">Change the weekly amount, growth or collection days in <a href="#setup">Setup</a>.</p></section>`;
      if (tx.length) {
        const by = new Map();
        for (const t of tx) {
          const k = payeeKey(t.description) || String(t.description || 'Unnamed').toLowerCase();
          const g2 = by.get(k) || { name: String(t.description || 'Unnamed').trim(), n: 0, v: 0, last: '' };
          g2.n += 1; g2.v += Number(t.amount); if (t.date > g2.last) g2.last = t.date;
          by.set(k, g2);
        }
        const payers = [...by.values()].sort((a, b) => b.v - a.v);
        const sum = payers.reduce((a, x) => a + x.v, 0);
        body += `<section class="panel" style="margin-top:16px"><h3>Who paid you in the last 13 weeks</h3>
          <p class="sub">${tx.length} deposits worth ${money(sum)} ${esc(ns.currency || r.base)} from ${shortDate(from)} to ${shortDate(addDays(r.start, -1))}. The last column splits this week's ${money(e0.amountBase, sym)} by the same mix. It is an estimate, not money anyone owes you yet.</p>
          <table class="wk-table dt-table"><thead><tr><th>Payer</th><th class="num">Deposits</th><th>Last paid</th><th class="num">Received</th><th class="num">Share</th><th class="num">Est. this week</th></tr></thead><tbody>
          ${payers.map((x) => `<tr><td>${esc(x.name)}</td><td class="num">${x.n}</td><td>${shortDate(x.last)}</td><td class="num">${money(x.v)}</td><td class="num">${Math.round((x.v / sum) * 100)}%</td><td class="num">${money(e0.amountBase * (x.v / sum), sym)}</td></tr>`).join('')}
          </tbody><tfoot><tr><th colspan="3">Total</th><td class="num"><b>${money(sum)}</b></td><td class="num">100%</td><td class="num"><b>${money(e0.amountBase, sym)}</b></td></tr></tfoot></table></section>`;
      } else {
        body += `<section class="panel" style="margin-top:16px"><h3>Who paid you</h3><p class="sub">${fromBank ? 'The deposits this average came from are no longer stored.' : 'This amount was set in Setup, not taken from past deposits.'} Connect your accounting system or upload bank transactions to see who has been paying you.</p></section>`;
      }
    } else if (refType === 'ar' || refType === 'ap') {
      const it = (refType === 'ar' ? r.ar : r.ap).find((x) => x.id === refId) || {};
      const statusText = {
        default: refType === 'ar' ? 'Expected on the due date.' : 'Paid on the due date.',
        moved: 'Date set by you on the Timing board.',
        planned: 'Overdue. The automatic plan placed it in this week.',
        delayed: `Delayed ${it.daysLate} days by the automatic plan to protect your buffer.`,
        overdue: 'Overdue, so it is paid in the first week.',
      }[it.status] || '';
      how = refType === 'ar'
        ? `An open invoice from your accounting system. ${statusText}`
        : `An open bill from your accounting system. ${statusText}`;
      body = `<section class="panel"><h3>${refType === 'ar' ? 'Invoice' : 'Bill'}</h3>${kv([
        [refType === 'ar' ? 'Customer' : 'Supplier', esc(it.customer || it.vendor || '')],
        ['Number', esc(it.number || '')],
        it.invoiceDate ? ['Issued', shortDate(it.invoiceDate)] : null,
        ['Due', shortDate(it.dueDate || it.defaultDate)],
        [refType === 'ar' ? 'Expected payment' : 'Payment date', `${shortDate(e0.date)}, ${crumbWeek}`],
        ['Amount', `${money(it.amount)} ${esc(it.currency || r.base)}`],
        Array.isArray(it.splits) && it.splits.length ? ['Split payments', it.splits.map((x) => `${shortDate(x.date)}: ${money(x.amount)}`).join(', ')] : null,
        conv,
      ])}<p class="sub" style="margin-top:8px">To change the date, use the <a href="#timing">Timing board</a>.</p></section>`;
    } else if (refType === 'recurring') {
      const rec = (st.recurring || []).find((x) => x.id === refId) || {};
      how = `A repeating payment${rec.source === 'detected' ? ' found in your bank history' : ' you added in Setup'}. It is forecast at ${money(rec.amount)} ${esc(rec.currency || r.base)} ${esc(EVERY[rec.cadence] || 'on a schedule')}, from ${shortDate(rec.nextDate)}.`;
      const key = payeeKey(rec.vendor || rec.name);
      const past = (st.transactions || []).filter((t) => Number(t.amount) < 0 && t.accountId === rec.accountId && key && payeeKey(t.description) === key).sort((a, b) => (a.date < b.date ? 1 : -1));
      body = `<section class="panel"><h3>The payment</h3>${kv([
        ['How often', esc(rec.cadence || '')],
        ['Amount', `${money(rec.amount)} ${esc(rec.currency || r.base)}${rec.source === 'detected' ? ' <span class="muted">median of the last 3 payments</span>' : ''}`],
        ['This payment', `${shortDate(e0.date)}, ${crumbWeek}`],
        ['From account', esc(acc(rec.accountId)?.name || '')],
        conv,
      ])}<p class="sub" style="margin-top:8px">Change or turn it off in <a href="#setup">Setup</a>.</p></section>
      ${past.length ? `<section class="panel" style="margin-top:16px"><h3>Past payments it was found in</h3><table class="wk-table dt-table"><thead><tr><th>Bank description</th><th>Date</th><th class="num">Amount</th></tr></thead><tbody>${past.slice(0, 24).map((t) => `<tr><td>${esc(t.description)}</td><td>${shortDate(t.date)}</td><td class="num">${money(t.amount)}</td></tr>`).join('')}</tbody></table></section>` : ''}`;
    } else {
      const what = { oneTime: 'A one-time payment you planned in Setup.', tax: 'A sales tax remittance on the filing schedule in Setup.', card: 'The card statement balance, paid on its due date.', loan: 'A loan payment or draw from the terms in Setup.', transfer: 'A move between your own accounts. It does not change total cash.', payout: 'A payment processor paying out to your bank. It does not change total cash.' };
      how = what[refType] || 'An item in the forecast.';
      body = `<section class="panel">${kv([
        ['Date', `${shortDate(e0.date)}, ${crumbWeek}`],
        ['Account', esc(acc(e0.accountId)?.name || '')],
        ['Amount', `${money(e0.itemAmount)} ${esc(e0.itemCurrency || r.base)}`],
        conv,
      ])}<p class="sub" style="margin-top:8px">Change it in <a href="#setup">Setup</a>${refType === 'card' || refType === 'loan' ? ' or <a href="#accounts">Accounts and credit</a>' : ''}.</p></section>`;
    }
    if (e0) title = `${e0.label}, week ${w + 1}`;
  } else {
    title = 'Not found';
    body = '<p>This detail is not available. <a href="#dashboard">Back to the dashboard</a>.</p>';
  }

  return `<div class="section-head"><div><p class="crumb"><a href="#dashboard">Dashboard</a> / ${esc(title)}</p>
      <h2>${esc(title)}</h2></div>
      ${total != null ? `<div class="dt-total"><span>Total</span><b class="num">${money(total, sym)}</b></div>` : ''}
    </div>
    ${how ? `<div class="panel dt-how"><h3>How this is calculated</h3><p>${how}</p></div>` : ''}
    ${body}`;
}
