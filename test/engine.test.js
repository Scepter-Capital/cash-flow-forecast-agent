import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWeeks, addMonths, weekOf } from '../src/engine/dates.js';
import { forecast, arTiming, apTiming, occurrences, rowDetail } from '../src/engine/forecast.js';
import { detectRecurring } from '../src/engine/recurring.js';
import { money, compact } from '../src/engine/format.js';
import { buildSample } from '../src/sample.js';

const TODAY = '2026-12-24'; // a Thursday

const base = (over = {}) => ({
  company: { name: 'T', baseCurrency: 'CAD', weekEndDay: 5, weeks: 13, arDays: 30, minBuffer: 0 },
  fxRates: { USD: 1.4 },
  accounts: [{ id: 'cad', name: 'CAD', type: 'bank', currency: 'CAD', balance: 1000, primary: true }],
  ...over,
});
const sum = (a) => a.reduce((x, y) => x + y, 0);
const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

test('weeks end on Friday and week 1 can be partial', () => {
  const w = buildWeeks(TODAY, 5, 13);
  assert.equal(w.length, 13);
  assert.equal(w[0].start, '2026-12-24');
  assert.equal(w[0].end, '2026-12-25');
  assert.equal(w[1].start, '2026-12-26');
  assert.equal(w[1].end, '2027-01-01');
  assert.equal(w[12].end, '2027-03-19');
  assert.equal(weekOf('2026-12-01', w), -1);
  assert.equal(weekOf('2027-03-20', w), 13);
  // starting on a Friday gives a one-day week 1
  assert.equal(buildWeeks('2026-12-25', 5, 2)[0].end, '2026-12-25');
});

test('month math clamps to month end and keeps the anchor day', () => {
  assert.equal(addMonths('2027-01-31', 1, 31), '2027-02-28');
  assert.equal(addMonths('2027-01-31', 2, 31), '2027-03-31');
});

test('AR: invoice date + 30, overdue invoices need a date, overrides win', () => {
  const t1 = arTiming({ invoiceDate: '2026-12-10' }, TODAY, 30);
  assert.deepEqual([t1.date, t1.status], ['2027-01-09', 'default']);
  const t2 = arTiming({ invoiceDate: '2026-11-01' }, TODAY, 30);
  assert.deepEqual([t2.date, t2.status, t2.overdue], [null, 'needsDate', true]);
  const t3 = arTiming({ invoiceDate: '2026-11-01', expectedDate: '2027-01-15' }, TODAY, 30);
  assert.deepEqual([t3.date, t3.status, t3.overdue], ['2027-01-15', 'moved', true]);
});

test('AP: due date, overdue bills land in week 1, overrides win', () => {
  assert.equal(apTiming({ dueDate: '2027-01-20' }, TODAY).date, '2027-01-20');
  const o = apTiming({ dueDate: '2026-12-01' }, TODAY);
  assert.deepEqual([o.date, o.status], [TODAY, 'overdue']);
  assert.equal(apTiming({ dueDate: '2026-12-01', payDate: '2027-02-05' }, TODAY).date, '2027-02-05');
});

test('with the plan off, overdue invoices are excluded until scheduled', () => {
  const s = base({ plan: { enabled: false }, ar: [{ id: 'a', customer: 'C', invoiceDate: '2026-10-01', amount: 500, currency: 'CAD' }] });
  assert.equal(sum(forecast(s, { today: TODAY }).rows.ar), 0);
  s.ar[0].expectedDate = '2027-01-08';
  const r = forecast(s, { today: TODAY });
  assert.equal(r.rows.ar[2], 500);
  assert.equal(r.ending[12], 1500);
});

test('foreign-currency invoice converts into the receiving account', () => {
  const s = base({ ar: [{ id: 'a', customer: 'C', invoiceDate: '2026-12-20', amount: 100, currency: 'USD' }] });
  const r = forecast(s, { today: TODAY });
  near(sum(r.rows.ar), 140);
  near(r.accounts[0].ending[12], 1140);
});

test('recurring schedules: semimonthly, monthly, biweekly', () => {
  const semi = occurrences({ nextDate: '2026-12-31', cadence: 'semimonthly' }, TODAY, '2027-02-28');
  assert.deepEqual(semi, ['2026-12-31', '2027-01-15', '2027-01-31', '2027-02-15', '2027-02-28']);
  const mon = occurrences({ nextDate: '2027-01-31', cadence: 'monthly' }, TODAY, '2027-03-31');
  assert.deepEqual(mon, ['2027-01-31', '2027-02-28', '2027-03-31']);
  const bi = occurrences({ nextDate: '2027-01-02', cadence: 'biweekly' }, TODAY, '2027-01-31');
  assert.deepEqual(bi, ['2027-01-02', '2027-01-16', '2027-01-30']);
});

test('unconfirmed or disabled recurring items stay out; payroll gets its own row', () => {
  const s = base({
    recurring: [
      { id: 'p', name: 'Payroll', category: 'payroll', amount: 100, cadence: 'monthly', nextDate: '2027-01-15' },
      { id: 'x', name: 'Maybe', category: 'software', amount: 50, cadence: 'monthly', nextDate: '2027-01-15', confirmed: false },
      { id: 'y', name: 'Off', category: 'rent', amount: 70, cadence: 'monthly', nextDate: '2027-01-15', enabled: false },
    ],
  });
  const r = forecast(s, { today: TODAY });
  assert.equal(sum(r.rows.payroll), -300);
  assert.equal(sum(r.rows.recurring), 0);
});

test('recurring occurrence is skipped when the same vendor has an open bill that week', () => {
  const s = base({
    recurring: [{ id: 'r', name: 'Meridian Rent', vendor: 'meridian rent', category: 'rent', amount: 100, cadence: 'monthly', nextDate: '2027-01-01' }],
    ap: [{ id: 'b', vendor: 'Meridian Rent', dueDate: '2027-01-01', amount: 100 }],
  });
  const r = forecast(s, { today: TODAY });
  assert.equal(sum(r.rows.recurring), -200); // Feb 1 and Mar 1 only
  assert.equal(sum(r.rows.ap), -100);
});

test('processor sales wait for payout and move to the bank as a transfer', () => {
  const s = base({
    accounts: [
      { id: 'cad', name: 'CAD', type: 'bank', currency: 'CAD', balance: 0, primary: true },
      { id: 'st', name: 'Stripe', type: 'processor', currency: 'CAD', balance: 300, payoutLagDays: 2, payoutAccountId: 'cad' },
    ],
  });
  const r = forecast(s, { today: TODAY });
  const st = r.accounts.find((a) => a.id === 'st');
  assert.equal(st.ending[0], 300); // week 1 is two days, payout lands Dec 26
  assert.equal(st.ending[1], 0);
  assert.equal(r.accounts[0].ending[1], 300);
  assert.equal(sum(r.rows.transfers), 0);
  assert.equal(r.processorCash[0], 300);
});

test('FX schedule revalues foreign balances and the model still ties out', () => {
  const s = base({
    accounts: [
      { id: 'cad', name: 'CAD', type: 'bank', currency: 'CAD', balance: 0, primary: true },
      { id: 'usd', name: 'USD', type: 'bank', currency: 'USD', balance: 1000 },
    ],
    fxSchedule: { USD: [1.4, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5] },
  });
  const r = forecast(s, { today: TODAY });
  near(r.rows.fx[1], 100);
  near(r.ending[12], 1500);
  assert.ok(r.checks.find((c) => c.id === 'ties-out').ok);
});

test('credit card: last statement paid on the due day, new spend accrues', () => {
  const s = base({
    accounts: [{ id: 'cad', name: 'CAD', type: 'bank', currency: 'CAD', balance: 10000, primary: true }],
    cards: [{ id: 'v', name: 'Visa', currency: 'CAD', limit: 5000, balance: 1000, statementBalance: 800, statementDay: 20, dueDay: 10, payFromAccountId: 'cad', avgWeeklySpend: 700 }],
  });
  const r = forecast(s, { today: TODAY });
  const pays = r.events.filter((e) => e.category === 'card');
  assert.equal(pays[0].date, '2027-01-10');
  near(pays[0].amount, -800);
  assert.equal(pays[1].date, '2027-02-10');
  // statement on Jan 20 = 1000 + 28 days of spend (Dec 24 to Jan 20) - 800 paid
  near(pays[1].amount, -(1000 + 28 * 100 - 800), 0.5);
});

test('loans: monthly interest and principal, auto-draw protects the buffer', () => {
  const s = base({
    company: { baseCurrency: 'CAD', weekEndDay: 5, weeks: 13, minBuffer: 500 },
    accounts: [{ id: 'cad', name: 'CAD', type: 'bank', currency: 'CAD', balance: 1000, primary: true }],
    loans: [
      { id: 't', name: 'Term', currency: 'CAD', limit: 12000, drawn: 12000, annualRate: 12, interestDay: 1, monthlyPrincipal: 100, principalDay: 1, accountId: 'cad' },
      { id: 'l', name: 'LOC', currency: 'CAD', limit: 5000, drawn: 0, annualRate: 6, interestDay: 25, accountId: 'cad', autoDraw: true },
    ],
    oneTime: [{ id: 'o', name: 'Big bill', date: '2027-01-06', amount: -2000, currency: 'CAD' }],
  });
  const r = forecast(s, { today: TODAY });
  const int = r.events.filter((e) => e.category === 'interest' && e.refId === 't');
  near(int[0].amount, -120); // 12000 * 12% / 12 on Jan 1
  assert.equal(sum(r.rows.principal), -300); // Jan, Feb, Mar
  assert.ok(r.rows.draw[2] > 0, 'auto-draw in week 3');
  assert.ok(r.ending[2] >= 500);
  assert.equal(r.weeksBelowBuffer.length, 0);
});

test('sales tax: first remittance is the current liability, then the period amount', () => {
  const s = base({ taxes: [{ id: 'g', name: 'GST', liability: 300, periodAmount: 400, frequency: 'monthly', nextDueDate: '2027-01-31' }] });
  const r = forecast(s, { today: TODAY });
  const t = r.events.filter((e) => e.category === 'tax').map((e) => [e.date, e.amount]);
  assert.deepEqual(t, [['2027-01-31', -300], ['2027-02-28', -400]]);
});

test('new sales are collected after the lag', () => {
  const s = base({ newSales: [{ id: 'n', name: 'Sales', weeklyAmount: 100, lagDays: 30, currency: 'CAD' }] });
  const r = forecast(s, { today: TODAY });
  assert.equal(r.rows.newSales[0], 0);
  assert.ok(r.rows.newSales[5] > 0);
  assert.equal(r.events.filter((e) => e.category === 'newSales')[0].date, '2027-01-24');
});

test('checks flag negative accounts, buffer breaches and missing rates', () => {
  const s = base({
    company: { baseCurrency: 'CAD', weekEndDay: 5, weeks: 13, minBuffer: 2000 },
    accounts: [
      { id: 'cad', name: 'CAD', type: 'bank', currency: 'CAD', balance: 1000, primary: true },
      { id: 'eur', name: 'EUR', type: 'bank', currency: 'EUR', balance: 10 },
    ],
    ap: [{ id: 'b', vendor: 'V', dueDate: '2027-01-05', amount: 1500, currency: 'CAD' }],
  });
  const r = forecast(s, { today: TODAY });
  const c = Object.fromEntries(r.checks.map((x) => [x.id, x]));
  assert.equal(c['negative-account'].ok, false);
  assert.equal(c['below-buffer'].ok, false);
  assert.equal(c['fx-missing'].ok, false);
  assert.match(c['fx-missing'].detail, /EUR/);
});

test('sample company: ties out and tells the intended story', () => {
  const s = buildSample(TODAY);
  const r = forecast(s, { today: TODAY });
  const c = Object.fromEntries(r.checks.map((x) => [x.id, x]));
  assert.ok(c['ties-out'].ok);
  assert.ok(c['transfers-net'].ok);
  assert.ok(c['negative-account'].ok);
  assert.ok(c['ar-needs-date'].ok, 'plan places every overdue invoice');
  assert.equal(r.plan.placed.length, 5);
  assert.ok(r.plan.delayed.length >= 1, 'plan delays bills');
  assert.ok(r.plan.delayed.every((b) => b.daysLate <= 30));
  assert.equal(c['below-buffer'].ok, false);
  assert.match(c['below-buffer'].detail, /Drawing \$/);
  assert.ok(r.plan.suggestedDraw > 0 && r.plan.creditCovers);
  assert.equal(c['plan-order'].ok, false);
  assert.ok(rowDetail(r, 'ar').length > 0);
});

const planCase = (over = {}) => base({
  company: { baseCurrency: 'CAD', weekEndDay: 5, weeks: 13, minBuffer: 1000 },
  accounts: [{ id: 'cad', name: 'CAD', type: 'bank', currency: 'CAD', balance: 1500, primary: true }],
  ap: [
    { id: 'big', vendor: 'Big Co', dueDate: '2027-01-05', amount: 800, currency: 'CAD' },
    { id: 'small', vendor: 'Small Co', dueDate: '2027-01-05', amount: 300, currency: 'CAD' },
  ],
  ar: [{ id: 'in', customer: 'Cust', invoiceDate: '2026-12-20', amount: 2000, currency: 'CAD' }], // due Jan 19
  ...over,
});

test('plan: overdue invoices are spread across the weeks, none left unscheduled', () => {
  const ar = Array.from({ length: 4 }, (_, i) => ({ id: `o${i}`, customer: `C${i}`, invoiceDate: '2026-10-01', amount: 100 * (i + 1), currency: 'CAD' }));
  const r = forecast(base({ ar }), { today: TODAY });
  assert.equal(r.ar.filter((i) => i.status === 'needsDate').length, 0);
  const weeks = r.ar.map((i) => i.week).sort((a, b) => a - b);
  assert.deepEqual(weeks, [0, 3, 6, 9]);
  assert.equal(sum(r.rows.ar), 1000);
});

test('plan: overdue invoices go where they close a gap', () => {
  const s = base({
    company: { baseCurrency: 'CAD', weekEndDay: 5, weeks: 13, minBuffer: 500 },
    accounts: [{ id: 'cad', name: 'CAD', type: 'bank', currency: 'CAD', balance: 600, primary: true }],
    oneTime: [{ id: 'x', name: 'Bill', date: '2027-01-06', amount: -900, currency: 'CAD' }], // week 3 drops to -300
    ar: [
      { id: 's', customer: 'Small', invoiceDate: '2026-10-01', amount: 100, currency: 'CAD' },
      { id: 'l', customer: 'Large', invoiceDate: '2026-10-01', amount: 1000, currency: 'CAD' },
    ],
  });
  const r = forecast(s, { today: TODAY });
  const large = r.ar.find((i) => i.id === 'l');
  assert.ok(large.week <= 2, `large invoice placed in week ${large.week + 1}`);
});

test('plan: bills are delayed to protect the buffer, within the limit', () => {
  const r = forecast(planCase(), { today: TODAY });
  const big = r.ap.find((b) => b.id === 'big');
  assert.equal(big.status, 'delayed');
  assert.ok(big.daysLate > 0 && big.daysLate <= 30);
  assert.equal(r.ap.find((b) => b.id === 'small').status, 'default');
  assert.equal(r.weeksBelowBuffer.length, 0);
});

test('plan: smallest-first order and pay-on-time suppliers', () => {
  const r1 = forecast(planCase({ plan: { delayOrder: 'smallest' } }), { today: TODAY });
  assert.equal(r1.ap.find((b) => b.id === 'small').status, 'delayed');
  const r2 = forecast(planCase({ plan: { payOnTime: ['Big Co'] } }), { today: TODAY });
  assert.equal(r2.ap.find((b) => b.id === 'big').status, 'default');
  assert.equal(r2.ap.find((b) => b.id === 'small').status, 'delayed');
});

test('plan: dates set by the user are never changed', () => {
  const s = planCase();
  s.ap[0].payDate = '2027-01-05';
  const r = forecast(s, { today: TODAY });
  assert.equal(r.ap.find((b) => b.id === 'big').status, 'moved');
  assert.equal(r.ap.find((b) => b.id === 'big').date, '2027-01-05');
});

test('plan: a gap it cannot close is reported with a credit line suggestion', () => {
  const s = planCase({
    plan: { payOnTime: ['Big Co', 'Small Co'] },
    loans: [
      { id: 'loc', name: 'LOC', currency: 'CAD', limit: 5000, drawn: 0, annualRate: 0, accountId: 'cad', revolving: true },
      { id: 'term', name: 'Term', currency: 'CAD', limit: 9000, drawn: 1000, annualRate: 0, monthlyPrincipal: 0, revolving: false },
    ],
  });
  const r = forecast(s, { today: TODAY });
  assert.ok(r.plan.shortfall.length > 0);
  assert.equal(r.plan.unusedCredit, 5000); // the term loan is not drawable
  assert.equal(r.plan.suggestedDraw, 1000);
  assert.ok(r.plan.creditCovers);
  assert.equal(r.plan.drawBy, r.weeks[r.plan.firstShortWeek].start);
});

test('recurring detection finds payroll, rent and software, skips card payments', () => {
  const tx = [];
  for (const d of ['2026-09-15', '2026-09-30', '2026-10-15', '2026-10-31', '2026-11-15', '2026-11-30']) tx.push({ date: d, amount: -50000, description: 'PAYROLL ADP 8812', accountId: 'a', currency: 'CAD' });
  for (const d of ['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']) tx.push({ date: d, amount: -9000, description: 'Office Rent #123', accountId: 'a', currency: 'CAD' });
  for (const d of ['2026-09-05', '2026-10-05', '2026-11-05']) tx.push({ date: d, amount: -300, description: 'GITHUB INC', accountId: 'a', currency: 'USD' });
  for (const d of ['2026-09-10', '2026-10-10', '2026-11-10']) tx.push({ date: d, amount: -4000, description: 'VISA PAYMENT', accountId: 'a', currency: 'CAD' });
  const found = detectRecurring(tx, { start: TODAY });
  const by = Object.fromEntries(found.map((f) => [f.category, f]));
  assert.equal(by.payroll.cadence, 'semimonthly');
  assert.equal(by.payroll.nextDate, '2026-12-31');
  assert.equal(by.rent.cadence, 'monthly');
  assert.equal(by.rent.nextDate, '2027-01-01');
  assert.equal(by.software.cadence, 'monthly');
  assert.ok(!found.some((f) => /visa/i.test(f.name)));
  assert.ok(found.every((f) => f.confirmed === false));
});

test('one-time payments: presets, custom titles and instalments', () => {
  const s = base({
    accounts: [{ id: 'cad', name: 'CAD', type: 'bank', currency: 'CAD', balance: 100000, primary: true }],
    oneTime: [
      { id: 'sev', kind: 'severance', date: '2027-01-08', amount: -9000, currency: 'CAD', installments: { count: 3, every: 'week' } },
      { id: 'own', kind: 'other', name: 'Board offsite', date: '2027-01-15', amount: -2000, currency: 'CAD' },
      { id: 'mon', kind: 'restructuring', name: '', date: '2027-01-31', amount: -3000, currency: 'CAD', installments: { count: 3, every: 'month' } },
    ],
  });
  const r = forecast(s, { today: TODAY });
  const sev = r.events.filter((e) => e.refId === 'sev');
  assert.deepEqual(sev.map((e) => [e.date, e.amount, e.label]), [['2027-01-08', -3000, 'Severance'], ['2027-01-15', -3000, 'Severance'], ['2027-01-22', -3000, 'Severance']]);
  assert.equal(r.events.find((e) => e.refId === 'own').label, 'Board offsite');
  assert.deepEqual(r.events.filter((e) => e.refId === 'mon').map((e) => e.date), ['2027-01-31', '2027-02-28', '2027-03-31'].filter((d) => d <= r.end));
  assert.equal(r.oneTime.find((o) => o.id === 'sev').payments, 3);
  assert.equal(r.oneTime.find((o) => o.id === 'mon').displayName, 'Restructuring costs');
  assert.equal(sum(r.rows.oneTime), -9000 - 2000 - 2000); // March 31 is after week 13
});

test('money uses accounting parentheses, no minus or plus signs', () => {
  assert.equal(money(-1250.4), '(1,250)');
  assert.equal(money(1250.4), '1,250');
  assert.equal(money(0), '–');
  assert.equal(money(-5, { ccy: 'USD', symbol: true }), '($5)');
  assert.equal(compact(-412345), '(412K)');
  assert.equal(compact(1340000), '1.34M');
});
