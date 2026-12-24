// Finds repeating payments (payroll, rent, software) in bank history and
// estimates weekly receipts. Results are suggestions the user confirms.

import { addDays, diffDays, addMonths, lastDayOfMonth } from './dates.js';

const PAYROLL = /\b(payroll|salary|salaries|wages|adp|gusto|ceridian|dayforce|wagepoint|paychex|rippling|deel|remote com|justworks|trinet|nethris|payworks)\b/;
const SKIP = /\b(transfer|xfer|payout|visa|mastercard|amex|american express|card payment|loan|interest|line of credit|loc|gst|hst|pst|qst|vat|sales tax|cra|irs|receiver general)\b/;
const CATS = [
  ['rent', /\b(rent|lease|property|landlord|realty)\b/],
  ['software', /\b(subscription|software|saas|cloud|hosting|aws|amazon web|google|microsoft|azure|slack|atlassian|github|salesforce|hubspot|adobe|zoom|notion|figma|dropbox|openai|anthropic)\b/],
  ['insurance', /\b(insurance|benefits|assurance)\b/],
  ['utilities', /\b(hydro|electric|power|gas|water|telus|rogers|bell|verizon|at t|comcast|internet|phone)\b/],
  ['contractors', /\b(contractor|consulting|consultant|agency|freelance)\b/],
];

export function payeeKey(desc) {
  return String(desc || '')
    .toLowerCase()
    .replace(/[0-9#*]+/g, ' ')
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\b(pos|ach|eft|pad|debit|credit|online|bill payment|payment|pmt|ref|inv|invoice|preauth|pre authorized|withdrawal)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 3)
    .join(' ');
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function cadenceOf(dates) {
  const gaps = [];
  for (let i = 1; i < dates.length; i++) gaps.push(diffDays(dates[i - 1], dates[i]));
  const g = median(gaps);
  const spread = Math.max(...gaps) - Math.min(...gaps);
  const days = dates.map((d) => Number(d.slice(8, 10)));
  const semi = dates.every((d) => {
    const n = Number(d.slice(8, 10));
    return (n >= 13 && n <= 16) || d >= addDays(lastDayOfMonth(d), -3);
  }) && days.some((n) => n <= 16) && days.some((n) => n > 16);
  if (semi && g >= 12 && g <= 19) return 'semimonthly';
  if (g >= 6 && g <= 8 && spread <= 3) return 'weekly';
  if (g >= 13 && g <= 15 && spread <= 3) return 'biweekly';
  if (g >= 27 && g <= 33 && spread <= 6) return 'monthly';
  if (g >= 85 && g <= 95) return 'quarterly';
  return null;
}

function nextFrom(last, cadence, start) {
  let d = last;
  const anchor = Number(last.slice(8, 10));
  for (let k = 1; k < 200; k++) {
    if (cadence === 'weekly') d = addDays(last, 7 * k);
    else if (cadence === 'biweekly') d = addDays(last, 14 * k);
    else if (cadence === 'monthly') d = addMonths(last, k, anchor);
    else if (cadence === 'quarterly') d = addMonths(last, 3 * k, anchor);
    else if (cadence === 'semimonthly') {
      // next 15th or month end after last
      const mid = addMonths(last.slice(0, 8) + '01', 0, 15);
      const end = lastDayOfMonth(last);
      let x = last < mid ? mid : last < end ? end : addMonths(last.slice(0, 8) + '01', 1, 15);
      while (x < start) {
        const e = lastDayOfMonth(x);
        x = x < e ? e : addMonths(x.slice(0, 8) + '01', 1, 15);
      }
      return x;
    }
    if (d >= start) return d;
  }
  return d;
}

// transactions: [{date, amount (negative = money out), description, accountId, currency}]
export function detectRecurring(transactions, { start, minCount = 2 } = {}) {
  const groups = new Map();
  for (const t of transactions || []) {
    if (!(Number(t.amount) < 0)) continue;
    const desc = String(t.description || '').toLowerCase();
    if (SKIP.test(desc) && !PAYROLL.test(desc)) continue;
    const key = payeeKey(desc);
    if (!key) continue;
    const k = `${key}|${t.accountId || ''}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  const out = [];
  for (const [k, txs] of groups) {
    if (txs.length < minCount) continue;
    txs.sort((a, b) => (a.date < b.date ? -1 : 1));
    const dates = txs.map((t) => t.date);
    const cadence = cadenceOf(dates);
    if (!cadence) continue;
    const amounts = txs.map((t) => Math.abs(Number(t.amount)));
    const recent = amounts.slice(-3);
    const amt = median(recent);
    const varies = Math.max(...recent) - Math.min(...recent) > 0.15 * amt;
    const desc = String(txs[0].description || '').toLowerCase();
    const category = PAYROLL.test(desc) ? 'payroll' : (CATS.find(([, re]) => re.test(desc))?.[0] || 'other');
    const last = dates[dates.length - 1];
    out.push({
      id: `rec-${k.replace(/[^a-z0-9]+/g, '-')}`,
      name: titleCase(k.split('|')[0]),
      vendor: k.split('|')[0],
      category,
      amount: Math.round(amt * 100) / 100,
      currency: txs[0].currency,
      cadence,
      nextDate: nextFrom(last, cadence, start || last),
      accountId: txs[0].accountId,
      confirmed: false,
      enabled: true,
      source: 'detected',
      evidence: { count: txs.length, lastDate: last, amountVaries: varies },
    });
  }
  return out.sort((a, b) => b.amount - a.amount);
}

// Average weekly money in over the last `weeks` weeks, by account, excluding
// transfers and payouts. Used as the default for "new sales".
// skip: { accountId: RegExp } leaves out deposits that are really payouts from
// a connected processor (so Stripe sales are not counted twice).
export function trailingReceipts(transactions, { start, weeks = 13, skip = {} } = {}) {
  const from = addDays(start, -7 * weeks);
  const byAcc = {};
  for (const t of transactions || []) {
    if (!(Number(t.amount) > 0) || t.date < from || t.date >= start) continue;
    if (/\b(transfer|xfer|payout|loan|advance|refund)\b/i.test(t.description || '')) continue;
    if (skip[t.accountId]?.test(t.description || '')) continue;
    byAcc[t.accountId] = (byAcc[t.accountId] || 0) + Number(t.amount);
  }
  return Object.fromEntries(Object.entries(byAcc).map(([k, v]) => [k, v / weeks]));
}

function titleCase(s) {
  return s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}
