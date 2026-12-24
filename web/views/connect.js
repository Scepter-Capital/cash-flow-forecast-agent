// Connect dialogs for systems that use pasted credentials: NetSuite (beta)
// and Stripe. Both ask for the free registration first.

import { esc } from '../util.js';
import { openRegister } from './register.js';

const SYSTEMS = {
  netsuite: {
    title: 'Connect NetSuite (beta)',
    sub: 'Your NetSuite admin sets this up once, in about 15 minutes.',
    steps: `<ol class="steps">
      <li><b>Turn on token access.</b> Setup, Company, Enable Features, SuiteCloud: tick REST Web Services and Token-Based Authentication.</li>
      <li><b>Create a read-only role.</b> Setup, Users/Roles, Manage Roles, New. Permissions: REST Web Services (Full), Log in using Access Tokens (Full), plus View on Accounts, Transactions, Find Transaction, Customers, Vendors and Currency. Add the role to your user.</li>
      <li><b>Create an integration.</b> Setup, Integration, Manage Integrations, New. Name it Cash Flow Forecast, tick Token-Based Authentication only (untick everything else), save, and copy the consumer key and secret.</li>
      <li><b>Create an access token.</b> Setup, Users/Roles, Access Tokens, New. Pick the integration, your user and the read-only role, save, and copy the token ID and secret.</li>
      <li><b>Find the account ID</b> under Setup, Company, Company Information.</li>
    </ol>`,
    fields: [
      ['account', 'Account ID', 'text', '1234567'],
      ['consumerKey', 'Consumer key', 'password', ''],
      ['consumerSecret', 'Consumer secret', 'password', ''],
      ['tokenId', 'Token ID', 'password', ''],
      ['tokenSecret', 'Token secret', 'password', ''],
    ],
    note: 'Beta: bank balances are read in your base currency. Check them against NetSuite after the first refresh.',
  },
  intacct: {
    title: 'Connect Sage Intacct (beta)',
    sub: 'Uses your company\'s own Sage Web Services licence. Your Intacct admin sets this up once.',
    steps: `<ol class="steps">
      <li><b>Check you have a Web Services licence.</b> It gives you a sender ID and sender password. Many companies already have one for other integrations; if not, your Sage account manager sells it.</li>
      <li><b>Turn on Web Services.</b> Company, Admin, Subscriptions: Web Services must be on.</li>
      <li><b>Authorize the sender ID.</b> Company, Setup, Company, Security tab, Web Services authorizations: add your sender ID.</li>
      <li><b>Create a read-only Web Services user.</b> Company, Admin, Web Services users, Add. Give it read-only access to Accounts Receivable, Accounts Payable, Cash Management and General Ledger.</li>
      <li><b>Company ID</b> is the one you type when you sign in to Intacct. Add an entity ID only if your company uses multiple entities and you want one of them.</li>
    </ol>`,
    fields: [
      ['senderId', 'Sender ID', 'text', ''],
      ['senderPassword', 'Sender password', 'password', ''],
      ['companyId', 'Company ID', 'text', ''],
      ['userId', 'Web Services user ID', 'text', ''],
      ['userPassword', 'Web Services user password', 'password', ''],
      ['entityId', 'Entity ID (optional)', 'text', ''],
    ],
    optional: ['entityId'],
    note: 'Beta: bank balances are your last reconciled balance plus ledger activity since. Check them against Intacct after the first refresh.',
  },
  stripe: {
    title: 'Connect Stripe',
    sub: 'Adds money waiting in Stripe and when it pays out to your bank.',
    steps: `<ol class="steps">
      <li>In Stripe, open <b>Developers</b>, then <b>API keys</b>, then <b>Create restricted key</b>. Choose "Providing this key to another website" if asked, and name it Cash Flow Forecast.</li>
      <li>Set <b>Balance</b> to <b>Read</b> (and Balance transactions, if Stripe lists it separately). Leave everything else as None.</li>
      <li>Create the key and copy it. It starts with rk_live_.</li>
    </ol>`,
    fields: [['key', 'Restricted key', 'password', 'rk_live_...']],
    note: 'Never paste a secret key (sk_live_). It has full access to your Stripe account.',
  },
};

async function post(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Something went wrong. Try again.'); e.register = j.register; throw e; }
  return j;
}

// registered: whether the free registration is done. onDone({state, summary}).
export function openConnect(kind, { registered, onDone }) {
  if (!registered) return openRegister(kind, () => openConnect(kind, { registered: true, onDone }));
  const sys = SYSTEMS[kind];
  const dlg = document.getElementById('dlg');
  dlg.innerHTML = `<form method="dialog" id="conn" novalidate>
    <div class="dlg-h"><h3>${esc(sys.title)}</h3><p>${esc(sys.sub)}</p></div>
    <div class="dlg-b">
      ${sys.steps}
      ${sys.fields.map(([k, l, t, ph]) => `<div class="field"><label for="c-${k}">${esc(l)}</label><input id="c-${k}" name="${k}" type="${t}" autocomplete="off" spellcheck="false" placeholder="${esc(ph)}"></div>`).join('')}
      <p class="note">${esc(sys.note)} What you paste stays on this computer. Read-only: nothing is ever changed.</p>
      <p class="up-err" id="c-err" hidden></p>
    </div>
    <div class="dlg-f"><button type="button" class="btn ghost" id="c-cancel">Cancel</button><button type="submit" class="btn orange" id="c-go">Connect</button></div>
  </form>`;
  const f = dlg.querySelector('#conn');
  const err = dlg.querySelector('#c-err');
  dlg.querySelector('#c-cancel').onclick = () => dlg.close();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(sys.fields.map(([k]) => [k, f.querySelector(`#c-${k}`).value.trim()]));
    if (Object.entries(body).some(([k, v]) => !v && !(sys.optional || []).includes(k))) { err.textContent = 'Fill in every box.'; err.hidden = false; return; }
    const btn = f.querySelector('#c-go');
    btn.disabled = true; btn.textContent = 'Connecting';
    err.hidden = true;
    try {
      const j = await post(`/api/connect/${kind}/connect`, body);
      dlg.close();
      onDone?.(j);
    } catch (x) {
      if (x.register) { dlg.close(); return openConnect(kind, { registered: false, onDone }); }
      err.textContent = x.message; err.hidden = false; btn.disabled = false; btn.textContent = 'Connect';
    }
  };
  if (!dlg.open) dlg.showModal();
  f.querySelector('input').focus();
}
