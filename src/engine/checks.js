// Model checks, written for someone who is not a finance person.
// Mirrors the Cover tab checks of the Scepter weekly cash flow template.

import { money, shortDate } from './format.js';

const TOL = 1;

export function runChecks(r, state) {
  const checks = [];
  const wk = (w) => `week ${w + 1} (ending ${shortDate(r.weeks[w].end)})`;
  const weeksList = (ws) => (ws.length <= 3 ? ws.map((w) => w + 1).join(', ') : `${ws[0] + 1} to ${ws[ws.length - 1] + 1}`);
  const add = (c) => checks.push({ severity: 'critical', ...c });

  // 1. any bank account negative
  const negs = [];
  for (const a of r.accounts) {
    const ws = a.ending.map((v, w) => (v < -TOL ? w : -1)).filter((w) => w >= 0);
    if (ws.length) negs.push({ a, ws });
  }
  add({
    id: 'negative-account',
    title: 'No account goes below zero',
    ok: negs.length === 0,
    detail: negs.length
      ? negs.map(({ a, ws }) => `${a.name} goes below zero in week ${weeksList(ws)}, lowest ${money(Math.min(...a.ending), { ccy: a.currency, symbol: true })} ${a.currency}.`).join(' ')
      : 'Every account stays above zero for all weeks.',
    fix: negs.length ? 'Move cash between your accounts, delay a bill on the Timing board, or draw on a credit line.' : '',
    weeks: [...new Set(negs.flatMap((n) => n.ws))],
  });

  // 2. cash below minimum buffer
  const below = r.weeksBelowBuffer;
  const p = r.plan;
  const sym = { ccy: r.base, symbol: true };
  if (p && below.length) {
    const credit = p.unusedCredit > 0
      ? (p.creditCovers
        ? ` Your credit lines have ${money(p.unusedCredit, sym)} unused. Drawing ${money(p.suggestedDraw, sym)} by ${shortDate(p.drawBy)} keeps you above the buffer.`
        : ` Your credit lines have only ${money(p.unusedCredit, sym)} unused, short of the ${money(p.suggestedDraw, sym)} needed.`)
      : ' There is no unused credit line to draw on.';
    add({
      id: 'below-buffer',
      title: 'Cash stays above your minimum buffer',
      ok: false,
      detail: `Even after the automatic plan delays bills, total cash drops below your ${money(r.minBuffer, sym)} buffer in week ${weeksList(below)}, by up to ${money(p.maxShortfall, sym)}.${credit}`,
      fix: 'Plan a draw on your credit line, mark fewer suppliers "Pay on time", or move more bills on the Timing board.',
      weeks: below,
    });
  } else add({
    id: 'below-buffer',
    title: 'Cash stays above your minimum buffer',
    ok: below.length === 0,
    detail: below.length
      ? `Total cash drops below your ${money(r.minBuffer, { ccy: r.base, symbol: true })} buffer in week ${weeksList(below)}. The low point is ${money(r.low.amount, { ccy: r.base, symbol: true })} in ${wk(r.low.week)}.`
      : `Total cash stays above your ${money(r.minBuffer, { ccy: r.base, symbol: true })} buffer. The low point is ${money(r.low.amount, { ccy: r.base, symbol: true })} in ${wk(r.low.week)}.`,
    fix: below.length ? 'Look at the bills due just before the low point and move the ones that can wait. Chasing overdue customer invoices also helps.' : '',
    weeks: below,
  });

  // 3. credit card over limit
  const over = r.cards.filter((c) => c.limit > 0 && c.balance.some((b) => b > c.limit + TOL));
  add({
    id: 'card-limit',
    title: 'Credit cards stay under their limit',
    ok: over.length === 0,
    detail: over.length
      ? over.map((c) => `${c.name} goes over its ${money(c.limit, { ccy: c.currency, symbol: true })} limit in week ${weeksList(c.balance.map((b, w) => (b > c.limit + TOL ? w : -1)).filter((w) => w >= 0))}.`).join(' ')
      : 'All cards stay under their limits.',
    fix: over.length ? 'Pay the card down earlier, or lower the expected weekly card spend in Setup.' : '',
    weeks: [],
  });

  // 4. debt facility over limit or overpaid
  const bad = r.loans.filter((l) => l.drawn.some((d) => d < -TOL || (l.limit > 0 && d > l.limit + TOL)));
  add({
    id: 'loan-limit',
    title: 'Loans stay within their limits',
    ok: bad.length === 0,
    detail: bad.length
      ? bad.map((l) => (l.drawn.some((d) => d < -TOL) ? `${l.name} is repaid by more than you owe.` : `${l.name} is drawn past its ${money(l.limit, { ccy: l.currency, symbol: true })} limit.`)).join(' ')
      : 'No loan or line of credit is over its limit or overpaid.',
    fix: bad.length ? 'Check the drawdowns and repayments for this loan in Setup.' : '',
    weeks: [],
  });

  // 5. transfers net to zero
  const tr = r.rows.transfers.map((v, w) => (Math.abs(v) > TOL ? w : -1)).filter((w) => w >= 0);
  add({
    id: 'transfers-net',
    title: 'Transfers between your accounts net to zero',
    ok: tr.length === 0,
    detail: tr.length ? `Transfers do not net to zero in week ${weeksList(tr)}. Money is leaving one account without arriving in another.` : 'Every transfer leaves one account and arrives in another.',
    fix: tr.length ? 'Check that both accounts in each transfer are included in Setup.' : '',
    weeks: tr,
  });

  // 6. ending cash agrees to accounts
  let diff = 0;
  r.weeks.forEach((_, w) => {
    const s = r.accounts.reduce((a, acc) => a + acc.endingBase[w], 0);
    diff = Math.max(diff, Math.abs(s - r.ending[w]));
    const roll = r.opening[w] + r.net[w];
    diff = Math.max(diff, Math.abs(roll - r.ending[w]));
  });
  add({
    id: 'ties-out',
    title: 'Ending cash agrees to your accounts',
    ok: diff <= TOL,
    detail: diff <= TOL ? 'Opening cash plus the weekly flows equals the sum of your account balances every week.' : `The forecast is out by ${money(diff, { ccy: r.base, symbol: true })}. Please report this on GitHub.`,
    fix: '',
    weeks: [],
  });

  // 7. FX rate missing
  add({
    id: 'fx-missing',
    title: 'Every currency has an exchange rate',
    ok: r.missingRates.length === 0,
    detail: r.missingRates.length ? `No exchange rate for ${r.missingRates.join(', ')}. Those amounts are counted as zero.` : 'All currencies in use have a rate.',
    fix: r.missingRates.length ? 'Add the rate in Setup, or press "Get today\'s rates".' : '',
    weeks: [],
  });

  // 8. overdue customer invoices that need a date
  const needs = r.ar.filter((i) => i.status === 'needsDate');
  const needsTotal = needs.reduce((s, i) => s + Number(i.amount) * (i.currency === r.base ? 1 : (state.fxRates?.[i.currency] || 0)), 0);
  add({
    id: 'ar-needs-date',
    severity: 'warning',
    title: 'Overdue customer invoices have an expected date',
    ok: needs.length === 0,
    detail: needs.length
      ? `${needs.length} overdue invoice${needs.length > 1 ? 's' : ''} (${money(needsTotal, { ccy: r.base, symbol: true })}) are left out of the forecast until you say when you expect to be paid.`
      : 'Every overdue invoice has an expected payment date.',
    fix: needs.length ? 'Open the Timing board and drag each card from "Needs a date" to the week you expect the money.' : '',
    weeks: [],
  });

  // 9. overdue bills sitting in week 1
  const late = r.ap.filter((b) => b.status === 'overdue');
  const lateTotal = late.reduce((s, b) => s + Number(b.amount) * (b.currency === r.base ? 1 : (state.fxRates?.[b.currency] || 0)), 0);
  add({
    id: 'ap-overdue',
    severity: 'warning',
    title: 'Overdue supplier bills are scheduled',
    ok: late.length === 0,
    detail: late.length
      ? `${late.length} overdue bill${late.length > 1 ? 's' : ''} (${money(lateTotal, { ccy: r.base, symbol: true })}) are assumed paid in week 1.`
      : 'No overdue bills.',
    fix: late.length ? 'If any of these will be paid later, drag them to that week on the Timing board.' : '',
    weeks: late.length ? [0] : [],
  });

  // 10. recurring items to confirm
  const unconf = (state.recurring || []).filter((x) => x.confirmed === false && x.enabled !== false);
  add({
    id: 'recurring-confirm',
    severity: 'warning',
    title: 'Regular payments are confirmed',
    ok: unconf.length === 0,
    detail: unconf.length
      ? `${unconf.length} repeating payment${unconf.length > 1 ? 's were' : ' was'} found in your bank history and ${unconf.length > 1 ? 'are' : 'is'} not in the forecast yet: ${unconf.map((x) => x.name).join(', ')}.`
      : 'All repeating payments found in your bank history are confirmed.',
    fix: unconf.length ? 'Go to Setup, Regular payments, and confirm or remove each one.' : '',
    weeks: [],
  });

  if (p) {
    add({
      id: 'plan-order',
      severity: 'warning',
      title: 'You chose which bills the plan delays first',
      ok: p.orderChosen,
      detail: p.orderChosen ? 'The automatic plan follows your choice.' : 'The automatic plan is delaying the largest bills first until you choose.',
      fix: p.orderChosen ? '' : 'Pick largest, smallest or least overdue first, on the Timing board or in Setup.',
      weeks: [],
    });
    const late = p.delayed;
    add({
      id: 'plan-delays',
      severity: 'warning',
      title: 'No bills are delayed past their due date',
      ok: late.length === 0,
      detail: late.length
        ? `To protect your buffer, the plan pays ${late.length} bill${late.length > 1 ? 's' : ''} late: ${late.slice(0, 6).map((b) => `${b.vendor} (${b.daysLate} days)`).join(', ')}${late.length > 6 ? ', and more' : ''}.`
        : 'Every bill is paid by its due date.',
      fix: late.length ? 'Let these suppliers know, or mark any that must be paid on time.' : '',
      weeks: [],
    });
  }

  return checks;
}
