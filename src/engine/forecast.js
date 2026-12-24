// Rolling weekly cash flow forecast engine. Pure functions, no dependencies,
// runs the same in Node and in the browser.

import {
  parse, addDays, diffDays, addMonths, dayInMonth, lastDayOfMonth, buildWeeks, weekOf, dow,
} from './dates.js';
import { runChecks } from './checks.js';
import { autoPlan, summarizePlan } from './plan.js';

export const ROWS = [
  { key: 'ar', section: 'in', label: 'Customer payments on open invoices', help: 'Open invoices from your AR aging. Expected 30 days after the invoice date unless you moved them.' },
  { key: 'newSales', section: 'in', label: 'Payments from new sales', help: 'Sales not invoiced yet, collected after the collection lag you set.' },
  { key: 'otherIn', section: 'in', label: 'Other money in', help: 'One-time receipts you added, such as a refund or grant.' },
  { key: 'ap', section: 'out', label: 'Supplier bills', help: 'Open bills from your AP aging. Paid on the due date unless you moved them.' },
  { key: 'payroll', section: 'out', label: 'Payroll', help: 'Payroll runs found in your bank history.' },
  { key: 'recurring', section: 'out', label: 'Rent, software and other regular bills', help: 'Repeating payments found in your bank history.' },
  { key: 'oneTime', section: 'out', label: 'One-time and unplanned payments', help: 'Payments outside your aging report that you planned: restructuring, severance, fees and similar.' },
  { key: 'card', section: 'out', label: 'Credit card payments', help: 'Card statement balance paid on the due date.' },
  { key: 'tax', section: 'out', label: 'Sales tax remittances', help: 'GST, HST, VAT or sales tax paid on your filing schedule.' },
  { key: 'principal', section: 'out', label: 'Loan repayments', help: 'Principal paid back on loans.' },
  { key: 'interest', section: 'out', label: 'Interest', help: 'Interest on loans and lines of credit.' },
  { key: 'draw', section: 'in', label: 'Loan drawdowns', help: 'Money drawn from a line of credit.' },
  { key: 'transfers', section: 'fin', label: 'Transfers between your accounts', help: 'Moves between your own accounts, including payment processor payouts. These should net to zero.' },
  { key: 'fx', section: 'fin', label: 'Currency gain / (loss)', help: 'Change in the value of foreign-currency balances when exchange rates move.' },
];

export const PROCESSORS = {
  stripe: { name: 'Stripe', payoutLagDays: 2 },
  paypal: { name: 'PayPal', payoutLagDays: 1 },
  square: { name: 'Square', payoutLagDays: 1 },
  shopify: { name: 'Shopify Payments', payoutLagDays: 3 },
  adyen: { name: 'Adyen', payoutLagDays: 2 },
  braintree: { name: 'Braintree', payoutLagDays: 2 },
  moneris: { name: 'Moneris', payoutLagDays: 1 },
  helcim: { name: 'Helcim', payoutLagDays: 1 },
  other: { name: 'Other processor', payoutLagDays: 2 },
};

// Types offered for one-time and unplanned payments. 'other' takes the user's own title.
export const ONE_TIME_TYPES = {
  restructuring: 'Restructuring costs',
  severance: 'Severance',
  retention: 'Retention or stay bonuses',
  bonus: 'Bonus payout',
  legal: 'Legal settlement',
  professional: 'Professional fees (legal, accounting, advisory)',
  bankfees: 'Bank and financing fees',
  taxbill: 'Tax assessment or reassessment',
  fines: 'Fines and penalties',
  equipment: 'Equipment or capital purchase',
  lease: 'Lease termination',
  relocation: 'Office move or relocation',
  recruiting: 'Recruiting fees',
  implementation: 'Software or system implementation',
  insurance: 'Insurance deductible or claim',
  refund: 'Customer refund',
  other: 'Other (enter a name)',
};

export const oneTimeName = (o) => (String(o.name || '').trim() || (o.kind && o.kind !== 'other' ? ONE_TIME_TYPES[o.kind] : '') || 'One-time payment');

// Dates of each payment for an item paid in one go or in equal instalments.
export function oneTimeSchedule(o) {
  const n = Math.max(1, Math.min(104, Math.floor(Number(o.installments?.count) || 1)));
  const every = o.installments?.every === 'month' ? 'month' : 'week';
  const anchor = Number(String(o.date).slice(8, 10));
  return Array.from({ length: n }, (_, k) => (every === 'month' ? addMonths(o.date, k, anchor) : addDays(o.date, 7 * k)));
}

const EPS = 0.005;

export function defaults(state) {
  const c = state.company || {};
  return {
    weeks: c.weeks || 13,
    weekEndDay: Number.isInteger(c.weekEndDay) ? c.weekEndDay : 5,
    arDays: Number.isFinite(c.arDays) ? c.arDays : 30,
    minBuffer: Number(c.minBuffer) || 0,
    base: c.baseCurrency || 'USD',
  };
}

export function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// ---------- item timing (shared by the engine and the timing board) ----------

// status: 'moved' = set by the user (locked), 'planned' / 'delayed' = set by the
// automatic plan, 'needsDate' = overdue with no plan, 'overdue', 'default'
export function arTiming(inv, start, arDays = 30, planned) {
  const defaultDate = addDays(inv.invoiceDate, arDays);
  const overdue = defaultDate < start;
  if (inv.expectedDate) {
    return { defaultDate, date: inv.expectedDate < start ? start : inv.expectedDate, status: 'moved', overdue };
  }
  if (planned) return { defaultDate, date: planned, status: 'planned', overdue };
  if (overdue) return { defaultDate, date: null, status: 'needsDate', overdue: true };
  return { defaultDate, date: defaultDate, status: 'default', overdue: false };
}

export function apTiming(bill, start, planned) {
  const defaultDate = bill.dueDate || addDays(bill.billDate, 30);
  const overdue = defaultDate < start;
  if (bill.payDate) {
    return { defaultDate, date: bill.payDate < start ? start : bill.payDate, status: 'moved', overdue };
  }
  if (planned) return { defaultDate, date: planned, status: 'delayed', overdue, daysLate: diffDays(defaultDate, planned) };
  if (overdue) return { defaultDate, date: start, status: 'overdue', overdue: true };
  return { defaultDate, date: defaultDate, status: 'default', overdue: false };
}

export const isRevolving = (l) => (l.revolving != null ? !!l.revolving : !(Number(l.monthlyPrincipal) > 0));

// ---------- recurring schedules ----------

export function occurrences(item, start, end) {
  const out = [];
  let d = item.nextDate;
  if (!d) return out;
  const cad = item.cadence || 'monthly';
  const anchorDay = Number(d.slice(8, 10));
  let n = 0;
  const step = (k) => {
    switch (cad) {
      case 'weekly': return addDays(item.nextDate, 7 * k);
      case 'biweekly': return addDays(item.nextDate, 14 * k);
      case 'monthly': return addMonths(item.nextDate, k, anchorDay);
      case 'quarterly': return addMonths(item.nextDate, 3 * k, anchorDay);
      case 'annual': return addMonths(item.nextDate, 12 * k, anchorDay);
      default: return null;
    }
  };
  if (cad === 'semimonthly') {
    // 15th and last day of each month
    let m = dayInMonth(d, 1);
    for (let i = 0; i < 40; i++) {
      for (const x of [dayInMonth(m, 15), lastDayOfMonth(m)]) {
        if (x >= item.nextDate && x >= start && x <= end) out.push(x);
      }
      m = addMonths(m, 1, 1);
      if (m > end) break;
    }
    return out;
  }
  while (n < 600) {
    d = step(n);
    if (!d || d > end) break;
    if (d >= start) out.push(d);
    n++;
  }
  return out;
}

// ---------- main ----------

// With the automatic plan on (the default), a first pass without the plan and
// without auto-draws finds the gaps; the plan then places overdue invoices and
// delays bills; the final pass applies it.
export function forecast(state, opts = {}) {
  const planOn = state.plan?.enabled !== false && !opts.noPlan;
  if (!planOn) return core(state, opts, null);
  const first = core(state, { ...opts, noAutoDraw: true, skipChecks: true }, null);
  const plan = autoPlan(first, state);
  const r = core(state, opts, plan);
  r.plan = summarizePlan(plan, r);
  r.checks = runChecks(r, state);
  return r;
}

function core(state, opts, plan) {
  const cfg = defaults(state);
  const start = opts.today || state.company?.startDate;
  if (!start) throw new Error('forecast needs a start date (opts.today)');
  const weeks = buildWeeks(start, cfg.weekEndDay, cfg.weeks);
  const end = weeks[weeks.length - 1].end;
  const W = weeks.length;
  const base = cfg.base;

  // --- exchange rates: base units per 1 unit of currency, per week ---
  const spot = { ...(state.fxRates || {}) };
  spot[base] = 1;
  const missingRates = new Set();
  const rate = (ccy, w) => {
    if (!ccy || ccy === base) return 1;
    const sched = state.fxSchedule?.[ccy];
    const r = sched && Number.isFinite(sched[w]) ? sched[w] : spot[ccy];
    if (!Number.isFinite(r) || r <= 0) { missingRates.add(ccy); return 0; }
    return r;
  };
  const convert = (amt, from, to, w) => {
    if (from === to) return amt;
    const rf = rate(from, w); const rt = rate(to, w);
    return rt ? (amt * rf) / rt : 0;
  };

  // --- accounts ---
  const accounts = (state.accounts || []).filter((a) => a.include !== false);
  const accById = Object.fromEntries(accounts.map((a) => [a.id, a]));
  const banks = accounts.filter((a) => a.type !== 'processor');
  const defaultAccount = (ccy) =>
    banks.find((a) => a.currency === ccy && a.primary) ||
    banks.find((a) => a.currency === ccy) ||
    banks.find((a) => a.currency === base && a.primary) ||
    banks.find((a) => a.currency === base) ||
    banks[0] || accounts[0];
  const resolveAccount = (id, ccy) => accById[id] || defaultAccount(ccy);

  // --- events ---
  const byDate = new Map();
  const events = [];
  const push = (ev) => {
    if (!ev.amount || Math.abs(ev.amount) < EPS) return;
    if (ev.date > end) return;
    if (ev.date < start) ev.date = start;
    const acc = resolveAccount(ev.accountId, ev.currency);
    if (!acc) return;
    ev.accountId = acc.id;
    // amount arrives in item currency; book it in the account's currency
    ev.itemAmount = ev.amount;
    ev.itemCurrency = ev.currency || acc.currency;
    ev.week = weekOf(ev.date, weeks);
    ev.amount = convert(ev.amount, ev.itemCurrency, acc.currency, ev.week);
    if (!byDate.has(ev.date)) byDate.set(ev.date, []);
    byDate.get(ev.date).push(ev);
  };

  // AR
  const arItems = [];
  for (const inv of state.ar || []) {
    const t = arTiming(inv, start, cfg.arDays, plan?.ar[inv.id]);
    const week = t.date ? weekOf(t.date, weeks) : null;
    arItems.push({ ...inv, ...t, week, beyond: t.date && t.date > end });
    if (t.date && t.date <= end) {
      push({ date: t.date, amount: Number(inv.amount), currency: inv.currency || base, accountId: inv.accountId, category: 'ar', label: inv.customer, refType: 'ar', refId: inv.id });
    }
  }

  // AP (with optional split payments)
  const apItems = [];
  for (const bill of state.ap || []) {
    const t = apTiming(bill, start, plan?.ap[bill.id]);
    const week = weekOf(t.date, weeks);
    apItems.push({ ...bill, ...t, week, beyond: t.date > end });
    const parts = Array.isArray(bill.splits) && bill.splits.length
      ? bill.splits.map((s) => ({ date: s.date < start ? start : s.date, amount: Number(s.amount) }))
      : [{ date: t.date, amount: Number(bill.amount) }];
    for (const p of parts) {
      push({ date: p.date, amount: -Math.abs(p.amount), currency: bill.currency || base, accountId: bill.accountId, category: 'ap', label: bill.vendor, refType: 'ap', refId: bill.id });
    }
  }

  // Recurring (skip an occurrence when the same vendor already has an open AP bill near that date)
  const apOpen = apItems.map((b) => ({ v: norm(b.vendor), d: b.date }));
  for (const item of state.recurring || []) {
    if (item.enabled === false || item.confirmed === false) continue;
    const key = norm(item.vendor || item.name);
    for (const d of occurrences(item, start, end)) {
      const dup = key && apOpen.some((b) => (b.v.includes(key) || key.includes(b.v)) && Math.abs(diffDays(b.d, d)) <= 7);
      if (dup) continue;
      push({ date: d, amount: -Math.abs(Number(item.amount)), currency: item.currency || base, accountId: item.accountId, category: item.category === 'payroll' ? 'payroll' : 'recurring', label: item.name, refType: 'recurring', refId: item.id });
    }
  }

  // New sales not yet invoiced
  for (const s of state.newSales || []) {
    if (s.enabled === false) continue;
    const lag = Number.isFinite(Number(s.lagDays)) ? Number(s.lagDays) : 30;
    const g = Number(s.growthPctPerMonth) || 0;
    weeks.forEach((w, i) => {
      const amt = Number(s.weeklyAmount) * Math.pow(1 + g / 100, (i * 7) / 30.4375);
      push({ date: addDays(w.end, lag), amount: amt, currency: s.currency || base, accountId: s.accountId, category: 'newSales', label: s.name, refType: 'newSales', refId: s.id });
    });
  }

  // One-time items (negative = payment, positive = receipt)
  // (instalments split the total equally; the plan never moves these)
  const oneTimeItems = [];
  for (const o of state.oneTime || []) {
    if (o.enabled === false || !o.date) continue;
    const amt = Number(o.amount) || 0;
    const dates = oneTimeSchedule(o);
    const name = oneTimeName(o);
    const first = dates[0] < start ? start : dates[0];
    oneTimeItems.push({ ...o, displayName: name, payments: dates.length, firstDate: first, week: weekOf(first, weeks), lastDate: dates[dates.length - 1] });
    dates.forEach((d) => push({ date: d, amount: amt / dates.length, currency: o.currency || base, accountId: o.accountId, category: amt >= 0 ? 'otherIn' : 'oneTime', label: name, refType: 'oneTime', refId: o.id }));
  }

  // Sales tax
  for (const t of state.taxes || []) {
    if (t.enabled === false || !t.nextDueDate) continue;
    const months = { monthly: 1, quarterly: 3, annual: 12 }[t.frequency || 'quarterly'] || 3;
    const anchor = Number(t.nextDueDate.slice(8, 10));
    for (let k = 0; k < 40; k++) {
      const d = addMonths(t.nextDueDate, months * k, anchor);
      if (d > end) break;
      if (d < start) continue;
      const amt = k === 0 ? Number(t.liability) : Number(t.periodAmount ?? t.liability);
      push({ date: d, amount: -Math.abs(amt), currency: t.currency || base, accountId: t.accountId, category: 'tax', label: t.name, refType: 'tax', refId: t.id });
    }
  }

  // Manual transfers
  for (const tr of state.transfers || []) {
    if (!tr.date || !accById[tr.fromAccountId] || !accById[tr.toAccountId]) continue;
    const from = accById[tr.fromAccountId];
    const to = accById[tr.toAccountId];
    push({ date: tr.date, amount: -Math.abs(Number(tr.amount)), currency: from.currency, accountId: from.id, category: 'transfers', label: `To ${to.name}`, refType: 'transfer', refId: tr.id });
    push({ date: tr.date, amount: Math.abs(Number(tr.amount)), currency: from.currency, accountId: to.id, category: 'transfers', label: `From ${from.name}`, refType: 'transfer', refId: tr.id });
  }

  // Manual loan draws / repayments are processed in the daily loop

  // --- daily simulation ---
  const bal = Object.fromEntries(accounts.map((a) => [a.id, Number(a.balance) || 0]));
  const cards = (state.cards || []).filter((c) => c.enabled !== false).map((c) => ({
    ...c, bal: Number(c.balance) || 0, owed: Number(c.statementBalance) || 0, hist: [],
  }));
  const loans = (state.loans || []).filter((l) => l.enabled !== false).map((l) => ({
    ...l, drawn: Number(l.drawn) || 0, hist: [],
  }));
  const queues = Object.fromEntries(accounts.filter((a) => a.type === 'processor').map((a) => [a.id, []]));
  for (const a of accounts) {
    if (a.type === 'processor' && bal[a.id] > 0) {
      queues[a.id].push({ release: addDays(start, Number(a.payoutLagDays ?? 2)), amount: bal[a.id] });
    }
  }

  const rows = Object.fromEntries(ROWS.map((r) => [r.key, new Array(W).fill(0)]));
  const accEnd = Object.fromEntries(accounts.map((a) => [a.id, new Array(W).fill(0)]));
  const accEndBase = Object.fromEntries(accounts.map((a) => [a.id, new Array(W).fill(0)]));
  const processorCash = new Array(W).fill(0);
  const ending = new Array(W).fill(0);
  const opening = new Array(W).fill(0);
  const undrawn = new Array(W).fill(0);
  const all = [];

  const book = (ev, w) => {
    bal[ev.accountId] += ev.amount;
    const acc = accById[ev.accountId];
    ev.amountBase = ev.amount * rate(acc.currency, w);
    rows[ev.category][w] += ev.amountBase;
    all.push(ev);
    // money landing in a processor waits for payout
    if (acc.type === 'processor' && ev.amount > 0 && ev.category !== 'transfers') {
      queues[acc.id].push({ release: addDays(ev.date, Number(acc.payoutLagDays ?? 2)), amount: ev.amount });
    }
  };

  const openBase = accounts.reduce((s, a) => s + bal[a.id] * spotRateSafe(a.currency), 0);
  function spotRateSafe(ccy) {
    if (ccy === base) return 1;
    const r = spot[ccy];
    if (!Number.isFinite(r) || r <= 0) { missingRates.add(ccy); return 0; }
    return r;
  }

  let prevBase = openBase;
  let prevRates = Object.fromEntries(accounts.map((a) => [a.currency, spotRateSafe(a.currency)]));

  for (let w = 0; w < W; w++) {
    const wk = weeks[w];
    opening[w] = prevBase;
    // FX revaluation of balances carried into this week
    for (const a of accounts) {
      if (a.currency === base) continue;
      const fxGain = bal[a.id] * (rate(a.currency, w) - (prevRates[a.currency] || 0));
      if (Math.abs(fxGain) > EPS) rows.fx[w] += fxGain;
    }
    for (let d = wk.start; d <= wk.end; d = addDays(d, 1)) {
      const dom = Number(d.slice(8, 10));
      const isLast = d === lastDayOfMonth(d);
      const onDay = (day) => dom === Number(day) || (isLast && Number(day) > dom);

      for (const ev of byDate.get(d) || []) book(ev, w);

      // processor payouts
      for (const a of accounts) {
        if (a.type !== 'processor') continue;
        const q = queues[a.id];
        let out = 0;
        for (let i = q.length - 1; i >= 0; i--) {
          if (q[i].release <= d) { out += q[i].amount; q.splice(i, 1); }
        }
        if (out > EPS) {
          const to = accById[a.payoutAccountId] || defaultAccount(a.currency);
          if (!to || to.id === a.id) continue;
          book({ date: d, week: w, accountId: a.id, amount: -out, category: 'transfers', label: `${a.name} payout`, refType: 'payout', refId: a.id }, w);
          book({ date: d, week: w, accountId: to.id, amount: convert(out, a.currency, to.currency, w), category: 'transfers', label: `${a.name} payout`, refType: 'payout', refId: a.id }, w);
        }
      }

      // credit cards
      for (const c of cards) {
        c.bal += (Number(c.avgWeeklySpend) || 0) / 7;
        if (c.statementDay && onDay(c.statementDay)) c.owed = c.bal;
        if (c.dueDay && onDay(c.dueDay) && c.owed > EPS) {
          const pay = c.payMode === 'minimum' ? Math.max(Math.min(c.owed, 10), c.owed * 0.03) : Math.min(c.owed, Math.max(c.bal, 0));
          c.bal -= pay; c.owed = 0;
          const acc = resolveAccount(c.payFromAccountId, c.currency || base);
          book({ date: d, week: w, accountId: acc.id, amount: -convert(pay, c.currency || base, acc.currency, w), itemAmount: -pay, itemCurrency: c.currency || base, category: 'card', label: c.name, refType: 'card', refId: c.id }, w);
        }
      }

      // loans: manual draws, interest, principal
      for (const l of loans) {
        const acc = resolveAccount(l.accountId, l.currency || base);
        const lc = l.currency || base;
        for (const dr of l.draws || []) {
          const dd = dr.date < start ? start : dr.date;
          if (dd !== d) continue;
          const amt = Number(dr.amount) || 0;
          l.drawn += amt;
          book({ date: d, week: w, accountId: acc.id, amount: convert(amt, lc, acc.currency, w), itemAmount: amt, itemCurrency: lc, category: amt >= 0 ? 'draw' : 'principal', label: l.name, refType: 'loan', refId: l.id }, w);
        }
        if (l.interestDay && onDay(l.interestDay) && l.drawn > EPS && Number(l.annualRate) > 0) {
          const int = (l.drawn * Number(l.annualRate)) / 100 / 12;
          book({ date: d, week: w, accountId: acc.id, amount: -convert(int, lc, acc.currency, w), itemAmount: -int, itemCurrency: lc, category: 'interest', label: l.name, refType: 'loan', refId: l.id }, w);
        }
        if (l.principalDay && onDay(l.principalDay) && Number(l.monthlyPrincipal) > 0 && l.drawn > EPS) {
          const p = Math.min(Number(l.monthlyPrincipal), l.drawn);
          l.drawn -= p;
          book({ date: d, week: w, accountId: acc.id, amount: -convert(p, lc, acc.currency, w), itemAmount: -p, itemCurrency: lc, category: 'principal', label: l.name, refType: 'loan', refId: l.id }, w);
        }
      }
    }

    // week end: consolidated cash, optional auto-draw to protect the buffer
    let endBase = accounts.reduce((s, a) => s + bal[a.id] * rate(a.currency, w), 0);
    for (const l of loans) {
      if (opts.noAutoDraw || !l.autoDraw || !isRevolving(l) || endBase >= cfg.minBuffer) continue;
      const lc = l.currency || base;
      const room = Math.max(0, (Number(l.limit) || 0) - l.drawn);
      const needLc = rate(lc, w) ? (cfg.minBuffer - endBase) / rate(lc, w) : 0;
      const amt = Math.min(room, Math.ceil(needLc / 1000) * 1000);
      if (amt <= EPS) continue;
      l.drawn += amt;
      const acc = resolveAccount(l.accountId, lc);
      book({ date: wk.end, week: w, accountId: acc.id, amount: convert(amt, lc, acc.currency, w), itemAmount: amt, itemCurrency: lc, category: 'draw', label: `${l.name} (auto)`, refType: 'loan', refId: l.id }, w);
      endBase = accounts.reduce((s, a) => s + bal[a.id] * rate(a.currency, w), 0);
    }

    for (const a of accounts) {
      accEnd[a.id][w] = bal[a.id];
      accEndBase[a.id][w] = bal[a.id] * rate(a.currency, w);
      if (a.type === 'processor') processorCash[w] += accEndBase[a.id][w];
    }
    ending[w] = endBase;
    for (const c of cards) c.hist.push(c.bal);
    for (const l of loans) l.hist.push(l.drawn);
    undrawn[w] = loans.filter(isRevolving).reduce((s, l) => s + Math.max(0, (Number(l.limit) || 0) - l.drawn) * rate(l.currency || base, w), 0);
    prevBase = endBase;
    prevRates = Object.fromEntries(accounts.map((a) => [a.currency, rate(a.currency, w)]));
  }

  const sum = (keys, w) => keys.reduce((s, k) => s + rows[k][w], 0);
  const inKeys = ROWS.filter((r) => r.section === 'in').map((r) => r.key);
  const outKeys = ROWS.filter((r) => r.section === 'out').map((r) => r.key);
  const finKeys = ROWS.filter((r) => r.section === 'fin').map((r) => r.key);
  const totals = {
    in: weeks.map((_, w) => sum(inKeys, w)),
    out: weeks.map((_, w) => sum(outKeys, w)),
    fin: weeks.map((_, w) => sum(finKeys, w)),
  };
  const net = weeks.map((_, w) => totals.in[w] + totals.out[w] + totals.fin[w]);
  const liquidity = weeks.map((_, w) => ending[w] + undrawn[w]);
  const headroom = weeks.map((_, w) => ending[w] - cfg.minBuffer);

  let low = { week: 0, amount: ending[0] };
  ending.forEach((v, w) => { if (v < low.amount) low = { week: w, amount: v }; });

  const result = {
    start, end, base, weeks, cfg,
    openingCash: openBase,
    rows, totals, net, opening, ending, liquidity, undrawn, processorCash, headroom,
    minBuffer: cfg.minBuffer,
    low,
    weeksBelowBuffer: ending.map((v, w) => (v < cfg.minBuffer - EPS ? w : -1)).filter((w) => w >= 0),
    accounts: accounts.map((a) => ({ ...a, opening: Number(a.balance) || 0, ending: accEnd[a.id], endingBase: accEndBase[a.id] })),
    cards: cards.map((c) => ({ id: c.id, name: c.name, currency: c.currency || base, limit: Number(c.limit) || 0, balance: c.hist })),
    loans: loans.map((l) => ({ id: l.id, name: l.name, currency: l.currency || base, limit: Number(l.limit) || 0, drawn: l.hist, opening: Number(l.drawn) || 0, revolving: isRevolving(l) })),
    fxUsed: Object.fromEntries([...new Set(accounts.map((a) => a.currency))].filter((c) => c !== base).map((c) => [c, weeks.map((_, w) => rate(c, w))])),
    ar: arItems,
    ap: apItems,
    oneTime: oneTimeItems,
    events: all.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
    missingRates: [...missingRates],
  };
  if (!opts.skipChecks) result.checks = runChecks(result, state);
  return result;
}

// Group the events of one row by label for drill-down: [{label, weeks:[...]}]
export function rowDetail(result, key) {
  const map = new Map();
  for (const ev of result.events) {
    if (ev.category !== key) continue;
    if (!map.has(ev.label)) map.set(ev.label, new Array(result.weeks.length).fill(0));
    map.get(ev.label)[ev.week] += ev.amountBase;
  }
  return [...map.entries()]
    .map(([label, weeks]) => ({ label, weeks, total: weeks.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
}

export { dow, parse };
