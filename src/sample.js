// A fictional sample company so anyone can explore the app before connecting.
// Every date is relative to `today`, so the sample always looks current.

import { addDays, dayInMonth, addMonths, lastDayOfMonth } from './engine/dates.js';
import { detectRecurring } from './engine/recurring.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function buildSample(today) {
  const r = rng(20261224);
  const round = (n, to = 50) => Math.round(n / to) * to;

  const accounts = [
    { id: 'op-cad', name: 'Operating account (CAD)', type: 'bank', currency: 'CAD', balance: 178400, include: true, primary: true },
    { id: 'op-usd', name: 'Operating account (USD)', type: 'bank', currency: 'USD', balance: 41000, include: true, primary: true },
    { id: 'sav-cad', name: 'Savings account (CAD)', type: 'bank', currency: 'CAD', balance: 40000, include: true },
    { id: 'stripe', name: 'Stripe', type: 'processor', processor: 'stripe', currency: 'USD', balance: 18750, include: true, payoutLagDays: 2, payoutAccountId: 'op-usd' },
    { id: 'paypal', name: 'PayPal', type: 'processor', processor: 'paypal', currency: 'USD', balance: 4200, include: true, payoutLagDays: 1, payoutAccountId: 'op-usd' },
  ];

  const customers = [
    ['Harbourline Logistics', 'CAD'], ['Peakview Dental Group', 'CAD'], ['Cobalt Freight', 'USD'],
    ['Granite Ridge Construction', 'CAD'], ['Lumen Health Clinics', 'USD'], ['Westbrook Property Management', 'CAD'],
    ['Blue Heron Hotels', 'USD'], ['Summit Field Services', 'CAD'], ['Ironwood Manufacturing', 'CAD'], ['Clearwater Utilities', 'USD'],
  ];
  const ar = [];
  // invoice ages in days; ages above 30 are overdue under the 30-day rule
  const ages = [72, 58, 47, 41, 36, 29, 27, 25, 22, 20, 18, 16, 14, 12, 11, 9, 8, 6, 5, 4, 3, 2];
  ages.forEach((age, i) => {
    const [customer, currency] = customers[i % customers.length];
    const amount = round(4500 + r() * 38000);
    const invoiceDate = addDays(today, -age);
    ar.push({ id: `inv-${1040 + i}`, number: `INV-${1040 + i}`, customer, currency, invoiceDate, dueDate: addDays(invoiceDate, 30), amount });
  });

  const vendors = [
    ['Northline Cloud Hosting', 'USD'], ['Kestrel Legal LLP', 'CAD'], ['Fairway Accounting', 'CAD'], ['Copperleaf Contractors', 'CAD'],
    ['Atlas Recruiting', 'CAD'], ['Vantage Marketing Co.', 'USD'], ['DataForge Development', 'USD'], ['Brightdesk Office Supply', 'CAD'],
    ['Pinecrest Fleet Leasing', 'CAD'], ['Signal Tower Telecom', 'CAD'],
  ];
  const ap = [];
  // days until due; negative = overdue
  const due = [-18, -9, -3, 2, 4, 6, 9, 11, 13, 16, 19, 23, 26, 30, 34, 41, 48];
  due.forEach((d, i) => {
    const [vendor, currency] = vendors[i % vendors.length];
    const amount = round(1800 + r() * 21000);
    const dueDate = addDays(today, d);
    ap.push({ id: `bill-${2210 + i}`, number: `B-${2210 + i}`, vendor, currency, billDate: addDays(dueDate, -30), dueDate, amount });
  });

  // 120 days of bank history for recurring-payment detection
  const tx = [];
  const from = addDays(today, -120);
  let m = dayInMonth(from, 1);
  for (let k = 0; k < 6; k++) {
    const mid = dayInMonth(m, 15);
    const end = lastDayOfMonth(m);
    for (const d of [mid, end]) {
      if (d >= from && d < today) tx.push({ date: d, amount: -(91800 + round(r() * 1200)), description: 'PAYROLL RUN WAGEPOINT', accountId: 'op-cad', currency: 'CAD' });
    }
    const add = (day, amount, description, accountId, currency) => {
      const d = dayInMonth(m, day);
      if (d >= from && d < today) tx.push({ date: d, amount, description, accountId, currency });
    };
    add(1, -14500, 'MERIDIAN PROPERTY GROUP RENT', 'op-cad', 'CAD');
    add(3, -(2450 + round(r() * 80, 10)), 'CRMHUB SUBSCRIPTION', 'op-usd', 'USD');
    add(7, -1180, 'TEAMCHAT SUBSCRIPTION', 'op-usd', 'USD');
    add(10, -8900, 'PINECREST GROUP BENEFITS', 'op-cad', 'CAD');
    add(20, -640, 'SIGNAL TOWER INTERNET', 'op-cad', 'CAD');
    add(12, -(1800 + round(r() * 900)), 'SHELL FUEL', 'op-cad', 'CAD'); // irregular noise
    m = addMonths(m, 1, 1);
  }
  for (let d = addDays(from, 3); d < today; d = addDays(d, 14)) {
    tx.push({ date: d, amount: -12000, description: 'DEVSQUAD CONTRACTOR', accountId: 'op-usd', currency: 'USD' });
  }

  const recurring = detectRecurring(tx, { start: today }).map((x) => ({ ...x, confirmed: x.category !== 'utilities' }));

  const cards = [{
    id: 'visa', name: 'Business Visa', currency: 'CAD', limit: 60000, balance: 23400, statementBalance: 18900,
    statementDay: 20, dueDay: 10, payFromAccountId: 'op-cad', payMode: 'full', avgWeeklySpend: 5200,
  }];

  const loans = [
    { id: 'loc', name: 'Operating line of credit', currency: 'CAD', limit: 400000, drawn: 120000, annualRate: 7.2, interestDay: 25, monthlyPrincipal: 0, principalDay: 0, accountId: 'op-cad', revolving: true, autoDraw: false, draws: [] },
    { id: 'term', name: 'Term loan', currency: 'CAD', limit: 300000, drawn: 240000, annualRate: 6.5, interestDay: 1, monthlyPrincipal: 10000, principalDay: 1, accountId: 'op-cad', revolving: false, autoDraw: false, draws: [] },
  ];

  const taxes = [{
    id: 'gst', name: 'GST/HST', currency: 'CAD', liability: 38600, periodAmount: 41000, frequency: 'quarterly',
    nextDueDate: lastDayOfMonth(addDays(today, 30)), accountId: 'op-cad',
  }];

  const newSales = [
    { id: 'ns-invoiced', name: 'New invoiced sales', currency: 'CAD', weeklyAmount: 44000, lagDays: 30, growthPctPerMonth: 1, accountId: 'op-cad', enabled: true },
    { id: 'ns-stripe', name: 'Stripe subscriptions', currency: 'USD', weeklyAmount: 9800, lagDays: 0, growthPctPerMonth: 2, accountId: 'stripe', enabled: true },
    { id: 'ns-paypal', name: 'PayPal orders', currency: 'USD', weeklyAmount: 1200, lagDays: 0, growthPctPerMonth: 0, accountId: 'paypal', enabled: true },
  ];

  const oneTime = [
    { id: 'ot-1', kind: 'other', name: 'Trade show booth and travel', date: addDays(today, 31), amount: -18000, currency: 'CAD', accountId: 'op-cad' },
    { id: 'ot-2', kind: 'other', name: 'Annual software licences', date: addDays(today, 60), amount: -65000, currency: 'CAD', accountId: 'op-cad' },
  ];

  return {
    version: 1,
    source: 'sample',
    asOf: today,
    company: {
      name: 'Maple Ridge Software (sample)',
      baseCurrency: 'CAD',
      currencies: ['CAD', 'USD'],
      weekEndDay: 5,
      weeks: 13,
      arDays: 30,
      minBuffer: 275000,
    },
    fxRates: { USD: 1.37 },
    plan: { enabled: true, maxDelayDays: 30, payOnTime: [] },
    alerts: { enabled: false, recipients: [], smtp: { host: '', port: 587, security: 'starttls', user: '', from: '' } },
    accounts, ar, ap, recurring, cards, loans, taxes, newSales, oneTime,
    transfers: [
      { id: 'tr-1', date: addDays(today, 27), fromAccountId: 'op-usd', toAccountId: 'op-cad', amount: 60000 },
      { id: 'tr-2', date: addDays(today, 55), fromAccountId: 'op-usd', toAccountId: 'op-cad', amount: 60000 },
      { id: 'tr-3', date: addDays(today, 76), fromAccountId: 'op-usd', toAccountId: 'op-cad', amount: 50000 },
    ],
    transactions: tx,
  };
}
