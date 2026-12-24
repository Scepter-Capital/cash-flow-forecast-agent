// Automatic timing plan. Keeps cash above the minimum buffer where it can:
//  1. Overdue customer invoices are spread across the forecast weeks, in the
//     order that best protects the buffer.
//  2. If cash would still dip, supplier bills are pushed later, never past
//     the delay limit (default 30 days past due) and never for suppliers marked
//     "pay on time". Which bills go first is the administrator's choice.
// Anything the user dated by hand is left alone.

import { addDays, weekOf } from './dates.js';

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

export const DELAY_ORDERS = {
  largest: 'Largest bills first (fewest suppliers affected)',
  smallest: 'Smallest bills first (smaller delays, more suppliers)',
  newest: 'Least overdue bills first (pay the oldest bills)',
};

export function planSettings(state) {
  const p = state.plan || {};
  return {
    enabled: p.enabled !== false,
    maxDelayDays: Number.isFinite(Number(p.maxDelayDays)) && p.maxDelayDays !== '' ? Number(p.maxDelayDays) : 30,
    delayOrder: DELAY_ORDERS[p.delayOrder] ? p.delayOrder : null,
    payOnTime: (p.payOnTime || []).map(norm),
  };
}

// base: a forecast result computed without the plan and without auto-draws
export function autoPlan(base, state) {
  const r = base;
  const W = r.weeks.length;
  const buffer = r.minBuffer;
  const ps = planSettings(state);
  const order = ps.delayOrder || 'largest';
  const onTime = new Set(ps.payOnTime);
  const fx = (c) => (!c || c === r.base ? 1 : Number(state.fxRates?.[c]) || 0);
  const end = [...r.ending];
  const ar = {};
  const ap = {};

  // 1. overdue invoices: evenly spaced slots, chosen to cover upcoming gaps
  const overdue = r.ar.filter((i) => i.status === 'needsDate').map((i) => ({ id: i.id, amt: Number(i.amount) * fx(i.currency) }));
  const n = overdue.length;
  if (n) {
    const slots = Array.from({ length: n }, (_, k) => Math.min(W - 1, Math.floor((k * W) / n)));
    const rem = [...overdue].sort((a, b) => a.amt - b.amt);
    for (let k = 0; k < n; k++) {
      const ws = slots[k];
      const until = k + 1 < n ? Math.max(ws, slots[k + 1] - 1) : W - 1;
      let lowest = Infinity;
      for (let i = ws; i <= until; i++) lowest = Math.min(lowest, end[i]);
      const need = buffer - lowest;
      // a gap before the next slot: the smallest invoice that closes it (or the largest);
      // no gap: the smallest, saving larger ones for later dips
      const pick = need > 0 ? (rem.find((x) => x.amt >= need) || rem[rem.length - 1]) : rem[0];
      rem.splice(rem.indexOf(pick), 1);
      ar[pick.id] = r.weeks[ws].end;
      for (let i = ws; i < W; i++) end[i] += pick.amt;
    }
  }

  // 2. delay bills where cash is still below the buffer
  const bills = r.ap
    .filter((b) => b.status !== 'moved' && !(Array.isArray(b.splits) && b.splits.length) && !onTime.has(norm(b.vendor)) && b.week >= 0 && b.week < W)
    .map((b) => {
      const latest = addDays(b.defaultDate, ps.maxDelayDays);
      return { id: b.id, amt: Number(b.amount) * fx(b.currency), week: b.week, due: b.defaultDate, latest: latest < r.start ? r.start : latest };
    });
  const sorters = {
    largest: (a, b) => b.amt - a.amt,
    smallest: (a, b) => a.amt - b.amt,
    newest: (a, b) => (a.due < b.due ? 1 : a.due > b.due ? -1 : b.amt - a.amt),
  };
  for (let w = 0; w < W; w++) {
    let guard = 0;
    while (end[w] < buffer - 0.5 && guard++ < 1000) {
      const cands = bills.filter((b) => b.week <= w && b.latest > r.weeks[w].end).sort(sorters[order]);
      if (!cands.length) break;
      const b = cands[0];
      // push one week past the gap; the loop pushes again if the next week is short too
      const t = w + 1;
      const date = t < W ? (b.latest < r.weeks[t].end ? b.latest : r.weeks[t].end) : b.latest;
      const newWeek = t < W ? weekOf(date, r.weeks) : W;
      for (let i = b.week; i < Math.min(newWeek, W); i++) end[i] += b.amt;
      b.week = newWeek;
      ap[b.id] = date;
      if (newWeek >= W) bills.splice(bills.indexOf(b), 1);
    }
  }
  return { ar, ap, settings: ps, order, orderChosen: !!ps.delayOrder };
}

// What the plan did and what is still short, from the final forecast.
export function summarizePlan(plan, r) {
  const placed = r.ar.filter((i) => i.status === 'planned');
  const delayed = r.ap.filter((b) => b.status === 'delayed');
  const shortfall = r.ending
    .map((v, w) => ({ week: w, amount: r.minBuffer - v }))
    .filter((x) => x.amount > 0.5);
  const max = shortfall.reduce((m, x) => Math.max(m, x.amount), 0);
  const first = shortfall[0];
  const unused = first ? r.undrawn[first.week] : 0;
  const draw = first ? Math.ceil(max / 1000) * 1000 : 0;
  return {
    enabled: true,
    orderChosen: plan.orderChosen,
    order: plan.order,
    maxDelayDays: plan.settings.maxDelayDays,
    placed: placed.map((i) => ({ id: i.id, customer: i.customer, number: i.number, amount: Number(i.amount), currency: i.currency, date: i.date, week: i.week })),
    delayed: delayed.map((b) => ({ id: b.id, vendor: b.vendor, number: b.number, amount: Number(b.amount), currency: b.currency, due: b.defaultDate, date: b.date, week: b.week, daysLate: b.daysLate })),
    shortfall,
    maxShortfall: max,
    firstShortWeek: first ? first.week : null,
    unusedCredit: unused,
    suggestedDraw: draw,
    drawBy: first ? r.weeks[first.week].start : null,
    creditCovers: first ? unused >= draw : true,
  };
}
