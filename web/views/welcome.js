import { loadSample, qboStartUrl, xeroStartUrl, connectSystem } from '../app.js';

const SYSTEMS = [
  ['QuickBooks Online', 'Sign in with Intuit. Reads bank balances, open invoices and open bills.'],
  ['Xero', 'Sign in with Xero. Reads bank balances, open invoices and open bills.'],
  ['NetSuite', 'Beta. Your NetSuite admin creates a read-only access token once. We walk them through it.'],
  ['Sage Intacct', 'Beta. Uses your company\'s own Sage Web Services licence and a read-only user. We walk your admin through it.'],
  ['Upload files', 'AR aging, AP aging and bank transactions exported from any accounting system.'],
];

export function render(app) {
  return `<section class="welcome">
    <h1>Your 13-week cash forecast, <em>built from your books.</em></h1>
    <p class="lede">Connect your accounting system and the forecast fills itself in: bank balances, customer invoices, supplier bills, payroll, rent, card and loan payments, and sales tax. Your only job is to tell it when you plan to pay your bills.</p>
    <div class="connect">
      <div class="conn primary">
        <h3>Explore with a sample company</h3>
        <p>A fictional software company with CAD and USD accounts, Stripe, PayPal, a credit card, a line of credit and a few overdue invoices. Try moving bills around.</p>
        <button class="btn orange" data-act="sample">Open the sample</button>
      </div>
      ${SYSTEMS.map(([n, d]) => `<div class="conn">
        <h3>${n}</h3>
        <p>${d}</p>
        ${n === 'Upload files' ? '<a class="btn small" href="#upload">Upload files</a>'
    : n === 'QuickBooks Online' && app.connect?.quickbooks?.available ? `<a class="btn small" href="${qboStartUrl()}">Connect QuickBooks</a>`
      : n === 'Xero' && app.connect?.xero?.available ? `<a class="btn small" href="${xeroStartUrl()}">Connect Xero</a>`
      : n === 'NetSuite' ? '<button class="btn small" data-act="ns-on">Connect NetSuite</button>'
      : n === 'Sage Intacct' ? '<button class="btn small" data-act="si-on">Connect Sage Intacct</button>'
      : `<span class="badge">${n === 'Xero' ? 'Not available right now. Upload Xero exports instead.' : 'Not available right now. Upload files instead.'}</span>`}
      </div>`).join('')}
    </div>
    <div class="promise">
      <div><b>Your financial data stays here</b><p>The app runs on your computer. Your books are never sent to Scepter or anyone else. Connecting an accounting system asks for your name, company and email once.</p></div>
      <div><b>No spreadsheet skills</b><p>Every line fills itself in. You drag a bill to the week you will pay it.</p></div>
      <div><b>Rolls forward</b><p>Refresh each week and the forecast moves with you, always 13 weeks out.</p></div>
    </div>
  </section>`;
}

export function bind(app, root) {
  root.querySelector('[data-act="ns-on"]')?.addEventListener('click', () => connectSystem('netsuite'));
  root.querySelector('[data-act="si-on"]')?.addEventListener('click', () => connectSystem('intacct'));
  root.querySelector('[data-act="sample"]').addEventListener('click', (e) => {
    e.currentTarget.disabled = true;
    loadSample();
  });
}
