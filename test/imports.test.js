import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile, parseDate, parseAmount, applyImports, blankState, interpret, parseCSV } from '../src/engine/imports.js';
import { forecast } from '../src/engine/forecast.js';
import { buildSample } from '../src/sample.js';

const fx = (n) => new URL(`./fixtures/${n}`, import.meta.url);
const text = (n) => readFileSync(fx(n), 'utf8');
const TODAY = '2026-12-24';

test('amounts and dates in common export formats', () => {
  assert.equal(parseAmount('$1,234.56'), 1234.56);
  assert.equal(parseAmount('(1,000.00)'), -1000);
  assert.equal(parseAmount('-2.450,00'), -2450);
  assert.equal(parseAmount('1 234,50'), 1234.5);
  assert.equal(parseAmount(''), null);
  assert.equal(parseDate('2026-12-01'), '2026-12-01');
  assert.equal(parseDate('12/10/2026'), '2026-12-10');
  assert.equal(parseDate('03/04/2026', 'dmy'), '2026-04-03');
  assert.equal(parseDate('15/11/2026'), '2026-11-15');
  assert.equal(parseDate('2 Dec 2026'), '2026-12-02');
  assert.equal(parseDate('Dec 24, 2026'), '2026-12-24');
  assert.equal(parseDate('hello'), null);
});

test('QuickBooks A/R aging detail CSV', async () => {
  const r = await readFile('ar.csv', text('qbo-ar-aging-detail.csv'));
  assert.equal(r.kind, 'ar');
  assert.equal(r.items.length, 4);
  const cm = r.items.find((x) => x.number === 'CM-7');
  assert.equal(cm.amount, -300);
  assert.equal(r.items.find((x) => x.number === '1040').amount, 2500);
  assert.equal(r.items[0].due, '2027-01-09');
});

test('Xero aged payables detail, grouped by contact with aging columns', async () => {
  const r = await readFile('ap.csv', text('xero-aged-payables-detail.csv'));
  assert.equal(r.kind, 'ap');
  assert.deepEqual(r.items.map((x) => [x.name, x.number, x.amount]), [
    ['Northline Cloud Hosting', 'NCH-881', 2400], ['Northline Cloud Hosting', 'NCH-802', 1950], ['Kestrel Legal LLP', 'KL-2210', 6800]]);
  assert.equal(r.items[0].date, '2026-12-02');
});

test('NetSuite A/P aging with foreign currency and day-first dates', async () => {
  const r = await readFile('ap.csv', text('netsuite-ap-aging.csv'));
  assert.equal(r.kind, 'ap');
  assert.equal(r.dateOrder, 'dmy');
  const df = r.items.find((x) => x.number === 'DF-301');
  assert.equal(df.currency, 'USD');
  assert.equal(df.amount, 9000);
  assert.equal(df.due, '2026-12-31');
});

test('Sage Intacct A/R aging', async () => {
  const r = await readFile('ar.csv', text('intacct-ar-aging.csv'));
  assert.equal(r.kind, 'ar');
  assert.equal(r.items.length, 3);
  assert.equal(r.items[1].amount, -1000);
  assert.equal(r.items[0].name, 'Lumen Health Clinics');
});

test('Excel export with real dates', async () => {
  const r = await readFile('ar.xlsx', readFileSync(fx('qbo-ar-aging.xlsx')));
  assert.equal(r.kind, 'ar');
  assert.deepEqual(r.items.map((x) => [x.number, x.date, x.due, x.amount]), [
    ['1051', '2026-12-10', '2027-01-09', 12500], ['1040', '2026-11-05', '2026-12-05', 2500.25]]);
});

test('bank CSV with withdrawals and deposits, newest first', async () => {
  const r = await readFile('bank.csv', text('bank-debit-credit.csv'));
  assert.equal(r.kind, 'bank');
  assert.equal(r.items.length, 9);
  assert.equal(r.items[0].amount, -1180);
  assert.equal(r.items[2].amount, 12500);
  assert.deepEqual(r.balance, { balance: 120000, date: '2026-12-20' });
});

test('bank CSV with semicolons, comma decimals and day-first dates', async () => {
  const r = await readFile('bank.csv', text('bank-dmy-semicolon.csv'), { kind: 'bank' });
  assert.equal(r.kind, 'bank');
  assert.deepEqual(r.items.map((x) => [x.date, x.amount]), [['2026-12-03', -2450], ['2026-12-15', 9800]]);
});

test('OFX bank statement', async () => {
  const r = await readFile('bank.ofx', text('bank.ofx'));
  assert.equal(r.kind, 'bank');
  assert.equal(r.currency, 'USD');
  assert.equal(r.items.length, 2);
  assert.equal(r.items[1].description, 'STRIPE PAYOUT Weekly payout');
  assert.deepEqual(r.balance, { balance: 41000, date: '2026-12-24' });
});

test('ambiguous numeric dates are flagged', () => {
  const r = interpret(parseCSV('Date,Description,Amount\n03/04/2026,A,-10\n05/06/2026,B,20\n'), { kind: 'bank' });
  assert.equal(r.ambiguousDates, true);
  const d = interpret(parseCSV('Date,Description,Amount\n03/04/2026,A,-10\n'), { kind: 'bank', dateOrder: 'dmy' });
  assert.equal(d.items[0].date, '2026-04-03');
});

test('a file that is not a report gives a clear message', async () => {
  const r = await readFile('x.csv', 'hello,world\n1,2\n');
  assert.equal(r.kind, null);
  assert.match(r.error, /column headings/);
});

test('uploads build a working forecast from a blank start', async () => {
  const ar = await readFile('ar.csv', text('qbo-ar-aging-detail.csv'));
  const ap = await readFile('ap.csv', text('xero-aged-payables-detail.csv'));
  const bank = await readFile('bank.csv', text('bank-debit-credit.csv'));
  const start = blankState(TODAY, { name: 'Maple Test Inc.', baseCurrency: 'CAD', minBuffer: 50000 });
  const { state, summary } = applyImports(start, [
    { ...ar }, { ...ap }, { ...bank, newAccount: { name: 'Operating', currency: 'CAD' } },
  ], { today: TODAY });
  assert.equal(state.ar.length, 4);
  assert.equal(state.ap.length, 3);
  assert.equal(state.accounts.length, 1);
  assert.equal(state.accounts[0].balance, 120000);
  assert.ok(state.recurring.some((x) => x.category === 'payroll'));
  assert.ok(state.recurring.some((x) => x.category === 'rent'));
  assert.ok(state.recurring.every((x) => x.confirmed), 'payroll and rent count from the start');
  assert.ok(summary.length >= 3);
  const r = forecast(state, { today: TODAY });
  assert.equal(r.weeks.length, 13);
  assert.equal(Math.round(r.openingCash), 120000);
  assert.ok(r.totals.in.some((v) => v > 0));
  // import again: nothing duplicated, dates set by hand are kept
  state.ap[0].payDate = '2027-01-15';
  const again = applyImports(state, [{ ...ap }, { ...bank, accountId: state.accounts[0].id }], { today: TODAY });
  assert.equal(again.state.transactions.length, 9);
  assert.equal(again.state.ap[0].payDate, '2027-01-15');
});

test('uploading over the sample keeps the input untouched', async () => {
  const sample = buildSample(TODAY);
  const ar = await readFile('ar.csv', text('intacct-ar-aging.csv'));
  const { state } = applyImports(sample, [ar], { today: TODAY });
  assert.equal(state.source, 'upload');
  assert.equal(sample.source, 'sample');
  assert.equal(state.ar.length, 3);
});
