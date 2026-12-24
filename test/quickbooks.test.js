import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toImports, authorizeUrl, takeState } from '../src/connectors/quickbooks.js';
import { applyImports, blankState } from '../src/engine/imports.js';
import { forecast } from '../src/engine/forecast.js';

const TODAY = '2026-12-24';
const data = {
  company: { CompanyName: 'Sandbox Company US 1494', Country: 'US' },
  prefs: { CurrencyPrefs: { HomeCurrency: { value: 'USD' } } },
  invoices: [
    { Id: '1', DocNumber: '1037', CustomerRef: { name: 'Sonnenschein Family Store' }, TxnDate: '2026-11-20', DueDate: '2026-12-20', Balance: 362.07 },
    { Id: '2', DocNumber: '1038', CustomerRef: { name: 'Amy\'s Bird Sanctuary' }, TxnDate: '2026-12-10', DueDate: '2027-01-09', Balance: 0 },
  ],
  bills: [{ Id: '9', DocNumber: '', VendorRef: { name: 'Norton Lumber and Building Materials' }, TxnDate: '2026-12-01', DueDate: '2026-12-31', Balance: 205 }],
  accounts: [
    { Id: '35', Name: 'Checking', AccountType: 'Bank', CurrentBalance: 1201, Active: true },
    { Id: '36', Name: 'Savings', AccountType: 'Bank', CurrentBalance: 800, Active: true },
    { Id: '41', Name: 'Mastercard', AccountType: 'Credit Card', CurrentBalance: 157.72, Active: true },
    { Id: '50', Name: 'Old account', AccountType: 'Bank', CurrentBalance: 0, Active: false },
  ],
  purchases: [
    { TxnDate: '2026-10-01', TotalAmt: 900, AccountRef: { value: '35' }, EntityRef: { name: 'Hicks Hardware' } },
    { TxnDate: '2026-11-01', TotalAmt: 900, AccountRef: { value: '35' }, EntityRef: { name: 'Hicks Hardware' } },
    { TxnDate: '2026-12-01', TotalAmt: 900, AccountRef: { value: '35' }, EntityRef: { name: 'Hicks Hardware' } },
    { TxnDate: '2026-12-05', TotalAmt: 50, AccountRef: { value: '41' }, EntityRef: { name: 'Card spend' } },
  ],
  billPayments: [{ TxnDate: '2026-12-02', TotalAmt: 100, CheckPayment: { BankAccountRef: { value: '35' } }, VendorRef: { name: 'PG&E' } }],
  deposits: [{ TxnDate: '2026-12-03', TotalAmt: 400, DepositToAccountRef: { value: '35' }, Line: [{ DepositLineDetail: { Entity: { name: 'Cash sales' } } }] }],
  payments: [{ TxnDate: '2026-12-04', TotalAmt: 250, DepositToAccountRef: { value: '36' }, CustomerRef: { name: 'Cool Cars' } }],
};

test('QuickBooks records become import files', () => {
  const r = toImports(data);
  assert.equal(r.companyName, 'Sandbox Company US 1494');
  assert.equal(r.home, 'USD');
  const [ar, ap, chk, sav] = r.files;
  assert.deepEqual(ar.items.map((x) => [x.number, x.amount]), [['1037', 362.07]], 'paid invoices are left out');
  assert.equal(ap.items[0].number, '9', 'a bill with no number uses its id');
  assert.equal(r.files.length, 4, 'inactive bank accounts are left out');
  assert.equal(chk.newAccount.id, 'qbo-35');
  assert.equal(chk.items.length, 5, 'card purchases do not land in the bank account');
  assert.deepEqual(sav.items, [{ date: '2026-12-04', amount: 250, description: 'Cool Cars' }]);
  assert.deepEqual(r.cards, [{ name: 'Mastercard', balance: 157.72, currency: 'USD' }]);
});

test('a QuickBooks refresh updates balances without duplicating accounts', () => {
  const r = toImports(data);
  const first = applyImports(blankState(TODAY, { name: r.companyName, baseCurrency: r.home }), r.files, { today: TODAY }).state;
  assert.equal(first.accounts.length, 2);
  assert.ok(first.recurring.some((x) => /hicks/i.test(x.name) && x.confirmed === false), 'unclear vendor waits for an OK');
  data.accounts[0].CurrentBalance = 5000;
  const again = applyImports(first, toImports(data).files, { today: TODAY }).state;
  assert.equal(again.accounts.length, 2);
  assert.equal(again.accounts.find((a) => a.id === 'qbo-35').balance, 5000);
  assert.equal(again.transactions.length, first.transactions.length);
  assert.equal(forecast(again, { today: TODAY }).weeks.length, 13);
});

test('sign-in state values work once and only once', async () => {
  process.env.QBO_CLIENT_ID = 'abc';
  process.env.QBO_CLIENT_SECRET = 'local-dev-secret';
  const url = new URL(await authorizeUrl(4813));
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:4813/connect/quickbooks/callback');
  assert.equal(url.searchParams.get('scope'), 'com.intuit.quickbooks.accounting');
  const st = url.searchParams.get('state');
  assert.equal(takeState(st), true);
  assert.equal(takeState(st), false);
  assert.equal(takeState('forged'), false);
});
