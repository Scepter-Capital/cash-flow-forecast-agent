// Credit line alert: when cash would fall below the buffer even after the
// automatic plan, email the administrator and the finance contacts they set up.

import { money, shortDate, longDate } from './engine/format.js';

const RESEND_DAYS = 7;

export function alertFor(result, state, appUrl = '') {
  const p = result.plan;
  if (!p || !p.shortfall.length) return null;
  const r = result;
  const sym = { ccy: r.base, symbol: true };
  const name = state.company?.name || 'Your company';
  const first = p.shortfall[0];
  const weeks = p.shortfall.map((x) => `  Week ${x.week + 1} (ending ${shortDate(r.weeks[x.week].end)}): ${money(x.amount, sym)} below the buffer`);
  const credit = p.unusedCredit > 0
    ? (p.creditCovers
      ? `Your credit lines have ${money(p.unusedCredit, sym)} unused. Drawing ${money(p.suggestedDraw, sym)} by ${longDate(p.drawBy)} would keep cash above the buffer.`
      : `Your credit lines have only ${money(p.unusedCredit, sym)} unused, short of the ${money(p.suggestedDraw, sym)} needed. Talk to your bank soon.`)
    : 'There is no unused credit line to draw on. Talk to your bank soon.';
  const delayed = p.delayed.length
    ? ['', `The forecast already delays ${p.delayed.length} supplier bill${p.delayed.length > 1 ? 's' : ''} to help:`,
      ...p.delayed.map((b) => `  ${b.vendor} ${b.number || ''}: ${money(b.amount)} ${b.currency || r.base}, paid ${b.daysLate} days late on ${shortDate(b.date)}`)]
    : [];
  const subject = `Cash alert: ${name} will likely need to draw on its credit line by ${shortDate(p.drawBy)}`;
  const text = [
    `${name}'s 13-week cash forecast shows cash falling below the ${money(r.minBuffer, sym)} minimum buffer.`,
    '',
    ...weeks,
    '',
    `Lowest point: ${money(r.low.amount, sym)} in week ${r.low.week + 1} (ending ${shortDate(r.weeks[r.low.week].end)}).`,
    '',
    credit,
    ...delayed,
    '',
    appUrl ? `Open the forecast on the computer that runs it: ${appUrl}#dashboard` : '',
    '',
    'Sent by Cash Flow Forecast, an open-source tool running on your own computer.',
    'Educational tool. Not accounting, lending, investment or tax advice.',
  ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
  const sig = `${r.weeks[first.week].end}|${Math.round(p.maxShortfall / 5000)}`;
  return { sig, subject, text };
}

export function recipients(state) {
  return (state.alerts?.recipients || []).map((x) => String(x.email || '').trim()).filter(Boolean);
}

// Should this alert go out now? Not twice for the same shortfall within a week.
export function shouldSend(alert, log, now = Date.now()) {
  if (!alert) return false;
  const last = (log || []).filter((e) => e.ok && e.kind === 'alert').slice(-1)[0];
  if (!last) return true;
  if (last.sig !== alert.sig) return true;
  return now - Date.parse(last.at) > RESEND_DAYS * 86400000;
}
