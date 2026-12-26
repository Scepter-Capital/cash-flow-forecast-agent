import { PROCESSORS, isRevolving, ONE_TIME_TYPES } from '/engine/forecast.js';
import { DELAY_ORDERS } from '/engine/plan.js';
import { addDays } from '/engine/dates.js';
import { resolveBrand, normHex } from '/engine/brand.js';
import { colorsFromLogo } from '../brand.js';
import { esc, CURRENCIES, DAYS, uid, longDate } from '../util.js';
import { update, wipe, app as appRef, qboStartUrl, xeroStartUrl, syncQuickBooks, disconnectQuickBooks, connectSystem, syncSystem, disconnectSystem } from '../app.js';

const CATEGORIES = [['payroll', 'Payroll'], ['rent', 'Rent'], ['software', 'Software'], ['insurance', 'Insurance and benefits'], ['utilities', 'Phone, internet, utilities'], ['contractors', 'Contractors'], ['other', 'Other']];
const CADENCE = [['weekly', 'Every week'], ['biweekly', 'Every 2 weeks'], ['semimonthly', '15th and month end'], ['monthly', 'Every month'], ['quarterly', 'Every 3 months'], ['annual', 'Every year']];
const FREQ = [['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['annual', 'Yearly']];
const dayOpts = () => Array.from({ length: 31 }, (_, i) => [String(i + 1), i === 30 ? '31 (month end)' : String(i + 1)]);

const ccyOpts = (s) => {
  const used = new Set([s.company.baseCurrency, ...(s.company.currencies || [])]);
  return [...used, ...CURRENCIES.filter((c) => !used.has(c))].map((c) => [c, c]);
};
const bankOpts = (s) => s.accounts.filter((a) => a.type !== 'processor').map((a) => [a.id, `${a.name} (${a.currency})`]);
const accOpts = (s) => s.accounts.map((a) => [a.id, `${a.name} (${a.currency})`]);

// Section schemas: which list, which columns, defaults for a new row
const SECTIONS = {
  banks: {
    list: (s) => s.accounts, filter: (a) => a.type !== 'processor',
    cols: [
      { key: 'include', label: 'In forecast', type: 'checkbox', get: (r) => r.include !== false },
      { key: 'name', label: 'Account', type: 'text' },
      { key: 'currency', label: 'Currency', type: 'select', options: ccyOpts },
      { key: 'balance', label: 'Balance today', type: 'number' },
      { key: 'primary', label: 'Main account for its currency', type: 'checkbox' },
    ],
    add: (s) => ({ id: uid('acc'), name: 'New bank account', type: 'bank', currency: s.company.baseCurrency, balance: 0, include: true }),
  },
  processors: {
    list: (s) => s.accounts, filter: (a) => a.type === 'processor',
    cols: [
      { key: 'name', label: 'Processor', type: 'text' },
      { key: 'currency', label: 'Currency', type: 'select', options: ccyOpts },
      { key: 'balance', label: 'Balance waiting', type: 'number' },
      { key: 'payoutLagDays', label: 'Days to pay out', type: 'number', step: 1 },
      { key: 'payoutAccountId', label: 'Pays out to', type: 'select', options: bankOpts },
    ],
  },
  recurring: {
    list: (s) => (s.recurring ||= []),
    pending: (r) => r.confirmed === false,
    cols: [
      { key: 'confirmed', label: 'In forecast', type: 'checkbox', get: (r) => r.confirmed !== false && r.enabled !== false, set: (r, v) => { r.confirmed = v; r.enabled = true; } },
      { key: 'name', label: 'Payment', type: 'text' },
      { key: 'category', label: 'Type', type: 'select', options: () => CATEGORIES },
      { key: 'amount', label: 'Amount', type: 'number' },
      { key: 'currency', label: 'Currency', type: 'select', options: ccyOpts },
      { key: 'cadence', label: 'How often', type: 'select', options: () => CADENCE },
      { key: 'nextDate', label: 'Next payment', type: 'date' },
      { key: 'accountId', label: 'Paid from', type: 'select', options: bankOpts },
    ],
    add: (s) => ({ id: uid('rec'), name: 'New payment', category: 'other', amount: 0, currency: s.company.baseCurrency, cadence: 'monthly', nextDate: addDays(appRef.today, 7), confirmed: true, enabled: true, source: 'manual' }),
  },
  newSales: {
    list: (s) => (s.newSales ||= []),
    cols: [
      { key: 'enabled', label: 'In forecast', type: 'checkbox', get: (r) => r.enabled !== false },
      { key: 'name', label: 'Sales stream', type: 'text' },
      { key: 'weeklyAmount', label: 'Sales per week', type: 'number' },
      { key: 'currency', label: 'Currency', type: 'select', options: ccyOpts },
      { key: 'growthPctPerMonth', label: 'Growth % per month', type: 'number', step: 0.1 },
      { key: 'lagDays', label: 'Days until paid', type: 'number', step: 1 },
      { key: 'accountId', label: 'Paid into', type: 'select', options: accOpts },
    ],
    add: (s) => ({ id: uid('ns'), name: 'New sales stream', weeklyAmount: 0, currency: s.company.baseCurrency, growthPctPerMonth: 0, lagDays: 30, enabled: true }),
  },
  cards: {
    list: (s) => (s.cards ||= []),
    cols: [
      { key: 'name', label: 'Card', type: 'text' },
      { key: 'currency', label: 'Currency', type: 'select', options: ccyOpts },
      { key: 'limit', label: 'Limit', type: 'number' },
      { key: 'balance', label: 'Balance owed today', type: 'number' },
      { key: 'statementBalance', label: 'Last statement, unpaid', type: 'number' },
      { key: 'statementDay', label: 'Statement day', type: 'select', options: dayOpts },
      { key: 'dueDay', label: 'Payment due day', type: 'select', options: dayOpts },
      { key: 'avgWeeklySpend', label: 'Spend per week', type: 'number' },
      { key: 'payMode', label: 'Pay', type: 'select', options: () => [['full', 'Full statement'], ['minimum', 'Minimum only']] },
      { key: 'payFromAccountId', label: 'Paid from', type: 'select', options: bankOpts },
    ],
    add: (s) => ({ id: uid('card'), name: 'New card', currency: s.company.baseCurrency, limit: 0, balance: 0, statementBalance: 0, statementDay: 20, dueDay: 10, avgWeeklySpend: 0, payMode: 'full' }),
  },
  loans: {
    list: (s) => (s.loans ||= []),
    cols: [
      { key: 'name', label: 'Loan or credit line', type: 'text' },
      { key: 'currency', label: 'Currency', type: 'select', options: ccyOpts },
      { key: 'limit', label: 'Limit', type: 'number' },
      { key: 'drawn', label: 'Owed today', type: 'number' },
      { key: 'annualRate', label: 'Interest % per year', type: 'number', step: 0.01 },
      { key: 'interestDay', label: 'Interest day', type: 'select', options: dayOpts },
      { key: 'monthlyPrincipal', label: 'Repayment per month', type: 'number' },
      { key: 'principalDay', label: 'Repayment day', type: 'select', options: () => [['0', 'None'], ...dayOpts()] },
      { key: 'accountId', label: 'Account', type: 'select', options: bankOpts },
      { key: 'revolving', label: 'Credit line (can draw more)', type: 'checkbox', get: (r) => isRevolving(r) },
      { key: 'autoDraw', label: 'Draw to protect buffer', type: 'checkbox' },
    ],
    add: (s) => ({ id: uid('loan'), name: 'New loan', currency: s.company.baseCurrency, limit: 0, drawn: 0, annualRate: 0, interestDay: 1, monthlyPrincipal: 0, principalDay: 0, revolving: false, autoDraw: false, draws: [] }),
  },
  taxes: {
    list: (s) => (s.taxes ||= []),
    cols: [
      { key: 'name', label: 'Tax', type: 'text' },
      { key: 'currency', label: 'Currency', type: 'select', options: ccyOpts },
      { key: 'liability', label: 'Owed for current period', type: 'number' },
      { key: 'nextDueDate', label: 'Next payment date', type: 'date' },
      { key: 'frequency', label: 'How often', type: 'select', options: () => FREQ },
      { key: 'periodAmount', label: 'Typical payment after that', type: 'number' },
      { key: 'accountId', label: 'Paid from', type: 'select', options: bankOpts },
    ],
    add: (s) => ({ id: uid('tax'), name: 'Sales tax', currency: s.company.baseCurrency, liability: 0, periodAmount: 0, frequency: 'quarterly', nextDueDate: addDays(appRef.today, 30) }),
  },
  oneTime: {
    list: (s) => (s.oneTime ||= []),
    cols: [
      { key: 'dir', label: 'Money', type: 'select', options: () => [['out', 'Going out'], ['in', 'Coming in']], get: (r) => (Number(r.amount) < 0 ? 'out' : 'in'), set: (r, v) => { r.amount = (v === 'out' ? -1 : 1) * Math.abs(Number(r.amount) || 0); } },
      { key: 'kind', label: 'Type', type: 'select', options: () => [['', 'Not set'], ...Object.entries(ONE_TIME_TYPES)] },
      { key: 'name', label: 'Title', type: 'text' },
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'amount', label: 'Amount', type: 'number', get: (r) => Math.abs(Number(r.amount) || 0), set: (r, v) => { r.amount = (Number(r.amount) < 0 ? -1 : 1) * Math.abs(v); } },
      { key: 'currency', label: 'Currency', type: 'select', options: ccyOpts },
      { key: 'accountId', label: 'Account', type: 'select', options: bankOpts },
    ],
    add: (s) => ({ id: uid('ot'), name: 'One-time payment', date: addDays(appRef.today, 14), amount: -0, currency: s.company.baseCurrency }),
  },
  recipients: {
    list: (s) => alertsOf(s).recipients,
    cols: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'role', label: 'Role', type: 'select', options: () => [['admin', 'Administrator'], ['finance', 'Head of finance'], ['controller', 'Controller'], ['accounting', 'Accountant'], ['other', 'Other']] },
      { key: 'email', label: 'Email', type: 'text' },
    ],
    add: () => ({ id: uid('rcpt'), name: '', role: 'finance', email: '' }),
  },
  transfers: {
    list: (s) => (s.transfers ||= []),
    cols: [
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'fromAccountId', label: 'From', type: 'select', options: accOpts },
      { key: 'toAccountId', label: 'To', type: 'select', options: accOpts },
      { key: 'amount', label: 'Amount (in the From currency)', type: 'number' },
    ],
    add: (s) => ({ id: uid('tr'), date: addDays(appRef.today, 7), fromAccountId: s.accounts[0]?.id, toAccountId: s.accounts[1]?.id || s.accounts[0]?.id, amount: 0 }),
  },
};

function alertsOf(s) {
  s.alerts ||= { enabled: false, recipients: [], smtp: {} };
  s.alerts.recipients ||= [];
  s.alerts.smtp ||= {};
  for (const r of s.alerts.recipients) r.id ||= uid('rcpt');
  return s.alerts;
}

const PROVIDERS = {
  m365: { label: 'Microsoft 365 / Outlook', host: 'smtp.office365.com', port: 587, security: 'starttls' },
  gmail: { label: 'Gmail / Google Workspace', host: 'smtp.gmail.com', port: 587, security: 'starttls' },
  outlookcom: { label: 'Outlook.com', host: 'smtp-mail.outlook.com', port: 587, security: 'starttls' },
};

function input(sec, row, c, s) {
  const v = c.get ? c.get(row) : row[c.key];
  const fk = `${sec}.${row.id}.${c.key}`;
  const attrs = `data-sec="${sec}" data-id="${esc(row.id)}" data-key="${c.key}" data-fk="${esc(fk)}" aria-label="${esc(c.label)}"`;
  if (c.type === 'checkbox') return `<input type="checkbox" ${attrs} ${v ? 'checked' : ''}>`;
  if (c.type === 'select') {
    const opts = c.options(s);
    const cur = v == null ? '' : String(v);
    const has = opts.some(([o]) => o === cur);
    return `<select ${attrs}>${has ? '' : `<option value="${esc(cur)}">${cur ? esc(cur) : 'Choose'}</option>`}${opts.map(([o, l]) => `<option value="${esc(o)}" ${o === cur ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  }
  if (c.type === 'number') return `<input type="number" step="${c.step ?? 'any'}" ${attrs} value="${v ?? ''}">`;
  if (c.type === 'date') return `<input type="date" ${attrs} value="${esc(v || '')}">`;
  return `<input type="text" ${attrs} value="${esc(v ?? '')}">`;
}

function table(sec, s) {
  const S = SECTIONS[sec];
  const rows = S.list(s).filter(S.filter || (() => true));
  if (!rows.length && !S.add) return '<p class="muted">None yet.</p>';
  // tables that would not fit across turn each row into a card (see .ed-s/m/l/xl in style.css)
  const n = S.cols.length + 1;
  const size = n <= 4 ? 's' : n <= 6 ? 'm' : n <= 8 ? 'l' : 'xl';
  return `<div class="edwrap"><table class="ed ed-${size}"><thead><tr>${S.cols.map((c) => `<th>${esc(c.label)}</th>`).join('')}<th></th></tr></thead>
    <tbody>${rows.map((r) => `<tr class="${S.pending?.(r) ? 'pending' : ''}">${S.cols.map((c) => `<td class="${c.type === 'checkbox' ? 'chk' : ''}" data-label="${esc(c.label)}">${input(sec, r, c, s)}</td>`).join('')}
      <td class="rmc">${S.add ? `<button class="rm" data-rm="${sec}" data-id="${esc(r.id)}" aria-label="Remove ${esc(r.name || 'row')}" title="Remove">×</button>` : ''}</td></tr>`).join('')}
    ${rows.length ? '' : `<tr><td colspan="${S.cols.length + 1}" class="muted">None yet.</td></tr>`}</tbody></table></div>
    ${S.add ? `<button class="btn small ghost add" data-add="${sec}">+ Add</button>` : ''}`;
}

function usedCurrencies(s) {
  const set = new Set(s.company.currencies || []);
  const add = (x) => x && set.add(x);
  s.accounts.forEach((a) => add(a.currency));
  ['ar', 'ap', 'recurring', 'newSales', 'cards', 'loans', 'taxes', 'oneTime'].forEach((k) => (s[k] || []).forEach((x) => add(x.currency)));
  set.delete(s.company.baseCurrency);
  return [...set];
}

const BLOCKS = [
  ['company', 'Company'], ['brand', 'Branding'], ['plan', 'Automatic plan'], ['fx', 'Exchange rates'], ['banks', 'Bank accounts'], ['processors', 'Payment processors'],
  ['recurring', 'Regular payments'], ['newSales', 'New sales'], ['cards', 'Credit cards'], ['loans', 'Loans and credit lines'],
  ['taxes', 'Sales tax'], ['oneTime', 'One-time items'], ['transfers', 'Transfers'], ['alerts', 'Email alerts'], ['data', 'Your data'],
];

const BRAND_FIELDS = [
  ['bar', 'Top bar', 'Behind your logo and the tabs.'],
  ['accent', 'Accent', 'Buttons, the current tab, the cash line and money out on the charts.'],
  ['second', 'Second color', 'Money in on the charts.'],
];
function brandBlock(app) {
  const b = app.brand || {};
  const info = app.brandInfo || resolveBrand(b.colors || {});
  const c = info.colors;
  return `<section class="block" id="b-brand"><h3>Branding</h3><p>Put your company logo and brand colors on this app. They are saved on this computer only.</p>
    <div class="brand-preview" aria-hidden="true"><img src="${b.hasLogo ? `/api/brand/logo?v=${encodeURIComponent(b.updatedAt || '')}` : '/logo.png'}" alt="" class="${b.hasLogo ? 'own' : ''}"><span class="bp-tab on">Dashboard</span><span class="bp-tab">Forecast</span><span class="bp-btn">Button</span><span class="bp-key"><i style="background:${info.chart.in}"></i>Money in <i style="background:${info.chart.out}"></i>Money out</span></div>
    <div class="brand-row">
      <div class="field"><label for="brand-logo">Logo</label>
        <input type="file" id="brand-logo" accept="image/png,image/jpeg,image/webp,image/svg+xml" data-brandfile>
        <span class="hint">PNG, JPG, WebP or SVG, up to 1 MB. A wide logo with a transparent background works best.</span></div>
      <div class="brand-btns">${b.hasLogo ? '<button class="btn small ghost" data-brand-act="pick">Pick colors from my logo</button><button class="btn small ghost" data-brand-act="nologo">Remove logo</button>' : ''}</div>
    </div>
    <div class="brand-colors">${BRAND_FIELDS.map(([k, l, h]) => `<div class="field brand-color"><label for="bc-${k}">${l}</label>
      <span class="bc-in"><input type="color" id="bc-${k}" value="${c[k]}" data-brandc="${k}" aria-label="${l} color"><input type="text" value="${c[k]}" data-brandhex="${k}" maxlength="7" aria-label="${l} hex code" spellcheck="false"></span>
      <span class="hint">${h}</span></div>`).join('')}</div>
    ${info.notes.length ? `<ul class="brand-notes">${info.notes.map((n) => `<li>${n}</li>`).join('')}</ul>` : ''}
    <p class="brand-err" id="brand-err" role="alert" hidden></p>
    ${b.on ? '<p style="margin-top:12px"><button class="btn small ghost" data-brand-act="reset">Go back to the standard look</button></p>' : ''}
  </section>`;
}

function bindBrand(app, root) {
  const err = root.querySelector('#brand-err');
  const fail = (e) => { err.textContent = e.message || String(e); err.hidden = false; };
  const save = (patch) => app.saveBrand(patch).catch(fail);
  const block = root.querySelector('#b-brand');
  if (!block) return;
  // keep these inputs away from the forecast's own change handler
  block.addEventListener('change', (e) => e.stopPropagation());
  block.addEventListener('input', (e) => e.stopPropagation());
  block.querySelector('[data-brandfile]')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 1024 * 1024) return fail(new Error('The logo is over 1 MB. Export a smaller version (about 600 pixels wide is plenty).'));
    const url = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(f); });
    let colors;
    try { colors = app.brand?.colors ? undefined : await colorsFromLogo(url); } catch { colors = undefined; }
    app.ui.setupJump = 'brand';
    save({ logo: url, ...(colors ? { colors } : {}) });
  });
  block.querySelectorAll('[data-brandc]').forEach((el) => el.addEventListener('change', () => { app.ui.setupJump = 'brand'; save({ colors: { [el.dataset.brandc]: el.value } }); }));
  block.querySelectorAll('[data-brandhex]').forEach((el) => el.addEventListener('change', () => {
    const h = normHex(el.value);
    if (!h) return fail(new Error(`"${el.value}" is not a color code. Use a hex code such as #1F4E79.`));
    app.ui.setupJump = 'brand';
    save({ colors: { [el.dataset.brandhex]: h } });
  }));
  block.querySelectorAll('[data-brand-act]').forEach((el) => el.addEventListener('click', async () => {
    app.ui.setupJump = 'brand';
    const act = el.dataset.brandAct;
    if (act === 'nologo') return save({ logo: null });
    if (act === 'reset') return save(null);
    if (act === 'pick') {
      try { save({ colors: await colorsFromLogo(`/api/brand/logo?v=${encodeURIComponent(app.brand.updatedAt || '')}`) }); } catch (e) { fail(e); }
    }
  }));
}

export function render(app) {
  const s = app.state;
  const c = s.company;
  const others = usedCurrencies(s);
  const procs = new Set(s.accounts.filter((a) => a.type === 'processor').map((a) => a.processor || 'other'));
  const pending = (s.recurring || []).filter((x) => x.confirmed === false).length;
  const pl = s.plan || {};
  const vendors = [...new Set((s.ap || []).map((b) => b.vendor))].sort();
  const onTime = new Set((pl.payOnTime || []).map((x) => x.toLowerCase()));
  const al = alertsOf(s);
  const sm = al.smtp;

  return `<div class="section-head"><div><h2>Setup</h2><p>Everything here was filled in from your data and can be changed. Changes save automatically and the forecast updates right away.</p></div></div>
  <div class="setup">
    <nav class="setup-nav" aria-label="Setup sections">${BLOCKS.map(([id, l]) => `<a href="#setup" data-jump="${id}">${l}${id === 'recurring' && pending ? ` (${pending})` : ''}</a>`).join('')}</nav>
    <div>
      <section class="block" id="b-company"><h3>Company</h3><p>The basics of your forecast.</p>
        <div class="fields">
          <div class="field"><label for="f-name">Company name</label><input id="f-name" type="text" data-co="name" data-fk="co.name" value="${esc(c.name || '')}"></div>
          <div class="field"><label for="f-base">Main currency (reporting)</label><select id="f-base" data-co="baseCurrency" data-fk="co.base">${CURRENCIES.map((x) => `<option ${x === c.baseCurrency ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
          <div class="field"><label>Other currencies you use</label>
            <details class="multi"><summary>${(c.currencies || []).filter((x) => x !== c.baseCurrency).join(', ') || 'None'}</summary>
              <div class="menu">${CURRENCIES.filter((x) => x !== c.baseCurrency).map((x) => `<label><input type="checkbox" data-ccy="${x}" ${(c.currencies || []).includes(x) ? 'checked' : ''}> ${x}</label>`).join('')}</div>
            </details></div>
          <div class="field"><label for="f-wk">Weeks end on</label><select id="f-wk" data-co="weekEndDay" data-fk="co.wk">${DAYS.map((d, i) => `<option value="${i}" ${i === (c.weekEndDay ?? 5) ? 'selected' : ''}>${d}</option>`).join('')}</select></div>
          <div class="field"><label for="f-buf">Minimum cash buffer (${esc(c.baseCurrency)})</label><input id="f-buf" type="number" step="1000" data-co="minBuffer" data-fk="co.buf" value="${c.minBuffer ?? 0}"></div>
          <div class="field"><label for="f-ar">Customers pay this many days after the invoice date</label><input id="f-ar" type="number" step="1" data-co="arDays" data-fk="co.ar" value="${c.arDays ?? 30}"></div>
        </div></section>

      ${brandBlock(app)}

      <section class="block" id="b-plan"><h3>Automatic plan</h3><p>Sets the timing of invoices and bills to keep cash above your buffer. Dates you set by hand on the Timing board are never changed.</p>
        <div class="fields">
          <div class="field"><label for="p-on">Automatic plan</label><select id="p-on" data-plan="enabled" data-fk="plan.on"><option value="1" ${pl.enabled !== false ? 'selected' : ''}>On</option><option value="0" ${pl.enabled === false ? 'selected' : ''}>Off</option></select></div>
          <div class="field"><label for="p-order">Which bills to delay first</label><select id="p-order" data-plan="delayOrder" data-fk="plan.order">${pl.delayOrder ? '' : '<option value="" selected>Not chosen yet (largest first)</option>'}${Object.entries(DELAY_ORDERS).map(([k, l]) => `<option value="${k}" ${pl.delayOrder === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
          <div class="field"><label for="p-max">Latest a bill can be paid (days past due)</label><input id="p-max" type="number" step="1" min="0" data-plan="maxDelayDays" data-fk="plan.max" value="${pl.maxDelayDays ?? 30}"></div>
          <div class="field"><label>Suppliers to always pay on time</label>
            <details class="multi"><summary>${(pl.payOnTime || []).length ? esc(pl.payOnTime.join(', ')) : 'None'}</summary>
              <div class="menu">${vendors.length ? vendors.map((v) => `<label><input type="checkbox" data-ontime="${esc(v)}" ${onTime.has(v.toLowerCase()) ? 'checked' : ''}> ${esc(v)}</label>`).join('') : '<span class="muted">No open bills</span>'}</div>
            </details></div>
        </div></section>

      <section class="block" id="b-fx"><h3>Exchange rates</h3><p>How many ${esc(c.baseCurrency)} one unit of each currency buys. Used to add everything up in ${esc(c.baseCurrency)}.</p>
        ${others.length ? `<div class="fields">${others.map((x) => `<div class="field"><label for="fx-${x}">1 ${x} =</label><input id="fx-${x}" type="number" step="any" data-fx="${x}" data-fk="fx.${x}" value="${s.fxRates?.[x] ?? ''}" placeholder="${esc(c.baseCurrency)}"></div>`).join('')}</div>
        <button class="btn small ghost add" data-act="fx">Get today's rates</button> <span class="note" id="fx-note">${s.fxAsOf ? `Rates from the European Central Bank, ${longDate(s.fxAsOf)}.` : ''}</span>` : '<p class="muted">Everything is in one currency.</p>'}
      </section>

      <section class="block" id="b-banks"><h3>Bank accounts</h3><p>Balances come from your accounting system's bank feeds. Untick an account to leave it out.</p>${table('banks', s)}</section>

      <section class="block" id="b-processors"><h3>Payment processors</h3><p>Money from card and online payments waits here before it reaches your bank. Pick every processor you use.</p>
        <details class="multi"><summary>${[...procs].map((p) => PROCESSORS[p]?.name || p).join(', ') || 'None selected'}</summary>
          <div class="menu">${Object.entries(PROCESSORS).map(([k, p]) => `<label><input type="checkbox" data-proc="${k}" ${procs.has(k) ? 'checked' : ''}> ${esc(p.name)}</label>`).join('')}</div>
        </details>
        <div style="margin-top:12px">${procs.size ? table('processors', s) : ''}</div></section>

      <section class="block" id="b-recurring"><h3>Regular payments</h3><p>Found by looking for payments that repeat in your bank history. ${pending ? `<b>${pending} found but not yet in the forecast</b> (highlighted). Tick them to include.` : 'Untick anything that has stopped.'}</p>${table('recurring', s)}</section>

      <section class="block" id="b-newSales"><h3>New sales not invoiced yet</h3><p>Your open invoices only cover sales you have already billed. This adds the sales you expect to make each week, paid after the delay you set.</p>${table('newSales', s)}</section>

      <section class="block" id="b-cards"><h3>Credit cards</h3><p>Card spending does not leave your bank until you pay the card. The forecast pays the statement on its due day.</p>${table('cards', s)}</section>

      <section class="block" id="b-loans"><h3>Loans and credit lines</h3><p>Interest and repayments come out on the days you set. Tick "Draw to protect buffer" to draw on a credit line whenever cash would fall below your buffer.</p>${table('loans', s)}</section>

      <section class="block" id="b-taxes"><h3>Sales tax</h3><p>GST, HST, VAT or US sales tax you collect and pay to the government.</p>${table('taxes', s)}</section>

      <section class="block" id="b-oneTime"><h3>One-time items</h3><p>Anything that will happen once: restructuring, severance, an equipment purchase, a grant, a tax refund. Payments can also be added, split into instalments and moved on the <a href="#timing">Timing board</a>.</p>${table('oneTime', s)}</section>

      <section class="block" id="b-transfers"><h3>Transfers between your accounts</h3><p>Moving money between your own accounts. These do not change your total cash.</p>${table('transfers', s)}</section>

      <section class="block" id="b-alerts"><h3>Email alerts</h3><p>When cash would fall below your buffer even after delaying bills, an email goes to these people so you can arrange a draw on your credit line in time. It is sent from your own email account, straight from this computer. Nothing goes through Scepter.</p>
        <label class="check-line"><input type="checkbox" data-alert="enabled" ${al.enabled ? 'checked' : ''}> Send email alerts</label>
        ${s.source === 'sample' ? '<p class="note">Alerts are never sent for the sample company. The test button still works.</p>' : ''}
        <h4 class="sub-h">Who gets the alert</h4>
        ${table('recipients', s)}
        <h4 class="sub-h">Send from</h4>
        <div class="fields">
          <div class="field"><label for="m-prov">Email provider</label><select id="m-prov" data-provider="1"><option value="">Choose to fill in the settings</option>${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('')}</select></div>
          <div class="field"><label for="m-host">Mail server (SMTP)</label><input id="m-host" type="text" data-smtp="host" data-fk="smtp.host" value="${esc(sm.host || '')}" placeholder="smtp.office365.com"></div>
          <div class="field"><label for="m-port">Port</label><input id="m-port" type="number" data-smtp="port" data-fk="smtp.port" value="${esc(sm.port || 587)}"></div>
          <div class="field"><label for="m-sec">Security</label><select id="m-sec" data-smtp="security" data-fk="smtp.sec">${[['starttls', 'STARTTLS (port 587)'], ['tls', 'SSL/TLS (port 465)']].map(([k, l]) => `<option value="${k}" ${(sm.security || 'starttls') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          <div class="field"><label for="m-user">Sign-in email</label><input id="m-user" type="text" autocomplete="off" data-smtp="user" data-fk="smtp.user" value="${esc(sm.user || '')}"></div>
          <div class="field"><label for="m-pass">Password or app password</label><input id="m-pass" type="password" autocomplete="new-password" data-secret="smtpPassword" placeholder="Stored only on this computer"></div>
          <div class="field"><label for="m-from">Send as (From address)</label><input id="m-from" type="text" data-smtp="from" data-fk="smtp.from" value="${esc(sm.from || '')}"></div>
        </div>
        <p class="note">Gmail and Microsoft 365 accounts with two-step sign-in need an app password. Your IT admin may need to allow SMTP sending for the account.</p>
        <button class="btn small ghost add" data-act="test-mail">Send a test email</button> <span class="note" id="mail-status"></span>
        <div id="mail-log" class="note"></div>
        <div class="daily">
          <label class="chk"><input type="checkbox" id="daily-on" disabled> <b>Check every morning, even when this app is closed</b></label>
          <p class="note">At 7am this computer checks the forecast and emails the people above if cash will fall below your buffer. The computer needs to be on; if it was off or asleep, the check runs as soon as it wakes. If you move or reinstall the app, switch this off and on again.</p>
          <p class="note" id="daily-status"></p>
        </div>
      </section>

      <section class="block" id="b-data"><h3>Your data</h3>
        <p>Source: ${esc(s.source || 'manual')}${s.asOf ? `, as of ${longDate(s.asOf)}` : ''}. Stored only on this computer, in <code>${esc(app.meta?.dataDir || '')}</code>.</p>
        ${(() => {
          const q = app.connect?.quickbooks;
          if (q?.connected) return `<p><b>Connected to QuickBooks${q.company ? `: ${esc(q.company)}` : ''}</b>${q.env === 'sandbox' ? ' (test company)' : ''}.${q.lastSync ? ` Last refreshed ${esc(new Date(q.lastSync).toLocaleString())}.` : ''} Read-only: nothing is ever changed in QuickBooks.</p>
            <button class="btn small" data-act="qbo-sync-setup">Refresh from QuickBooks</button> <button class="btn small ghost" data-act="qbo-off">Disconnect QuickBooks</button>`;
          if (q?.available && !app.connect?.netsuite?.connected && !app.connect?.intacct?.connected && !app.connect?.xero?.connected) return `<a class="btn small" href="${qboStartUrl()}">Connect QuickBooks</a>`;
          return '';
        })()}
        ${(() => {
          const x = app.connect?.xero;
          if (x?.connected) return `<p><b>Connected to Xero${x.company ? `: ${esc(x.company)}` : ''}</b>.${x.lastSync ? ` Last refreshed ${esc(new Date(x.lastSync).toLocaleString())}.` : ''} Read-only: nothing is ever changed in Xero.</p>
            <button class="btn small" data-sys-sync="xero">Refresh from Xero</button> <button class="btn small ghost" data-sys-off="xero">Disconnect Xero</button>`;
          if (x?.available && !['quickbooks', 'netsuite', 'intacct'].some((k) => app.connect?.[k]?.connected)) return `<a class="btn small" href="${xeroStartUrl()}">Connect Xero</a>`;
          return '';
        })()}
        ${[['netsuite', 'NetSuite', 'NetSuite (beta)'], ['intacct', 'Sage Intacct', 'Sage Intacct (beta)'], ['stripe', 'Stripe', 'Stripe']].map(([k, n, label]) => {
          const c = app.connect?.[k];
          if (c?.connected) return `<p><b>Connected to ${label}${c.company ? `: ${esc(c.company)}` : ''}</b>.${c.lastSync ? ` Last refreshed ${esc(new Date(c.lastSync).toLocaleString())}.` : ''} Read-only: nothing is ever changed in ${n}.</p>
            <button class="btn small" data-sys-sync="${k}">Refresh from ${n}</button> <button class="btn small ghost" data-sys-off="${k}">Disconnect ${n}</button>`;
          const acct = ['quickbooks', 'xero', 'netsuite', 'intacct'].filter((x) => x !== k && app.connect?.[x]?.connected);
          if (k !== 'stripe' && acct.length) return '';
          return `<button class="btn small" data-sys-on="${k}">Connect ${label}</button>`;
        }).join(' ')}
        <a class="btn small ghost" href="#upload">Upload new files</a>
        <button class="btn small danger" data-act="wipe">Delete all data and start over</button>
      </section>
    </div>
  </div>`;
}

function parse(c, el) {
  if (c.type === 'checkbox') return el.checked;
  if (c.type === 'number') { const n = Number(el.value); return Number.isFinite(n) ? n : 0; }
  if (c.type === 'select' && /Day$/.test(c.key)) return Number(el.value);
  return el.value;
}

export function bind(app, root) {
  bindBrand(app, root);
  if (app.ui.setupJump) {
    const id = app.ui.setupJump; app.ui.setupJump = null;
    requestAnimationFrame(() => root.querySelector(`#b-${id}`)?.scrollIntoView({ block: 'start' }));
  }
  root.querySelectorAll('[data-jump]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    root.querySelector(`#b-${a.dataset.jump}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));

  root.querySelector('.setup').addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.sec) {
      const S = SECTIONS[el.dataset.sec];
      const c = S.cols.find((x) => x.key === el.dataset.key);
      const v = parse(c, el);
      update((s) => {
        const row = S.list(s).find((x) => x.id === el.dataset.id);
        if (!row) return;
        if (c.set) c.set(row, v); else row[c.key] = v;
        if (c.key === 'primary' && v) s.accounts.forEach((a) => { if (a !== row && a.currency === row.currency && a.type !== 'processor') a.primary = false; });
      });
    } else if (el.dataset.co) {
      const k = el.dataset.co;
      update((s) => {
        const co = s.company;
        if (k === 'baseCurrency') {
          const old = co.baseCurrency; const nb = el.value;
          const rates = { ...(s.fxRates || {}), [old]: 1 };
          const div = rates[nb];
          s.fxRates = {};
          if (div) for (const [cc, rv] of Object.entries(rates)) if (cc !== nb) s.fxRates[cc] = Math.round((rv / div) * 1e6) / 1e6;
          co.currencies = [...new Set([nb, ...(co.currencies || []).filter((x) => x !== nb), old])];
          co.baseCurrency = nb;
        } else if (k === 'name') co.name = el.value;
        else co[k] = Number(el.value) || 0;
      });
    } else if (el.dataset.plan) {
      const k = el.dataset.plan;
      update((s) => {
        s.plan ||= {};
        if (k === 'enabled') s.plan.enabled = el.value === '1';
        else if (k === 'delayOrder') { if (el.value) s.plan.delayOrder = el.value; else delete s.plan.delayOrder; }
        else s.plan.maxDelayDays = Math.max(0, Number(el.value) || 0);
      });
    } else if (el.dataset.ontime) {
      update((s) => {
        s.plan ||= {};
        const list = (s.plan.payOnTime || []).filter((x) => x.toLowerCase() !== el.dataset.ontime.toLowerCase());
        if (el.checked) list.push(el.dataset.ontime);
        s.plan.payOnTime = list;
      });
      requestAnimationFrame(() => document.querySelector('#b-plan details')?.setAttribute('open', ''));
    } else if (el.dataset.alert) {
      update((s) => { alertsOf(s).enabled = el.checked; });
    } else if (el.dataset.smtp) {
      update((s) => { const sm = alertsOf(s).smtp; sm[el.dataset.smtp] = el.dataset.smtp === 'port' ? Number(el.value) || 587 : el.value.trim(); });
    } else if (el.dataset.provider) {
      const pv = PROVIDERS[el.value];
      if (pv) update((s) => { Object.assign(alertsOf(s).smtp, { host: pv.host, port: pv.port, security: pv.security }); });
    } else if (el.dataset.secret) {
      const v = el.value;
      fetch('/api/secrets', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [el.dataset.secret]: v }) })
        .then((r) => r.json()).then((j) => { el.value = ''; el.placeholder = j.passwordSet ? 'Saved on this computer' : 'Stored only on this computer'; });
    } else if (el.dataset.fx) {
      update((s) => { s.fxRates = { ...(s.fxRates || {}), [el.dataset.fx]: Number(el.value) || 0 }; delete s.fxAsOf; });
    } else if (el.dataset.ccy) {
      update((s) => {
        const set = new Set(s.company.currencies || []);
        if (el.checked) set.add(el.dataset.ccy); else set.delete(el.dataset.ccy);
        s.company.currencies = [...set];
      });
    } else if (el.dataset.proc) {
      const k = el.dataset.proc;
      update((s) => {
        if (el.checked) {
          const bank = s.accounts.find((a) => a.type !== 'processor' && a.currency === s.company.baseCurrency) || s.accounts[0];
          s.accounts.push({ id: uid('proc'), name: PROCESSORS[k].name, type: 'processor', processor: k, currency: bank?.currency || s.company.baseCurrency, balance: 0, include: true, payoutLagDays: PROCESSORS[k].payoutLagDays, payoutAccountId: bank?.id });
        } else {
          s.accounts = s.accounts.filter((a) => !(a.type === 'processor' && (a.processor || 'other') === k));
        }
      });
      requestAnimationFrame(() => document.querySelector('#b-processors details')?.setAttribute('open', ''));
    }
  });

  root.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => {
    const S = SECTIONS[b.dataset.add];
    update((s) => { S.list(s).push(S.add(s)); });
  }));
  root.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
    const S = SECTIONS[b.dataset.rm];
    update((s) => {
      const list = S.list(s);
      const i = list.findIndex((x) => x.id === b.dataset.id);
      if (i >= 0) list.splice(i, 1);
    });
  }));

  root.querySelector('[data-act="fx"]')?.addEventListener('click', async (e) => {
    const s = app.state; const note = root.querySelector('#fx-note');
    e.currentTarget.disabled = true; note.textContent = 'Getting rates';
    try {
      const r = await fetch(`/api/fx?base=${s.company.baseCurrency}&symbols=${usedCurrencies(s).join(',')}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      update((st) => { st.fxRates = { ...(st.fxRates || {}), ...j.rates }; st.fxAsOf = j.date; });
    } catch (err) { note.textContent = err.message; e.currentTarget.disabled = false; }
  });
  const mailLog = (j) => {
    const pw = root.querySelector('#m-pass');
    if (pw && j.passwordSet) pw.placeholder = 'Saved on this computer';
    const last = (j.log || []).slice(0, 3);
    const box = root.querySelector('#mail-log');
    if (box) box.innerHTML = last.map((e) => `${esc(new Date(e.at).toLocaleString())}: ${e.kind === 'test' ? 'Test' : 'Alert'} ${e.ok ? `sent to ${esc((e.to || []).join(', '))}` : `failed (${esc(e.error || '')})`}`).join('<br>');
  };
  fetch('/api/alerts').then((r) => r.json()).then(mailLog).catch(() => {});
  const daily = root.querySelector('#daily-on');
  const dailyShow = (j) => {
    if (!daily) return;
    daily.checked = !!j.on;
    daily.disabled = false;
    const lc = j.lastCheck;
    const st = root.querySelector('#daily-status');
    if (st) st.textContent = j.error ? j.error : lc ? `Last check ${new Date(lc.at).toLocaleString()}: ${lc.detail}` : (j.on ? 'On. The first check runs tomorrow at 7am.' : '');
  };
  if (daily) {
    fetch('/api/schedule').then((r) => r.json()).then(dailyShow).catch(() => {});
    daily.addEventListener('change', async () => {
      daily.disabled = true;
      const r = await fetch('/api/schedule', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: daily.checked }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { daily.checked = !daily.checked; dailyShow({ on: daily.checked, error: `Could not change the daily check: ${j.error || r.status}` }); } else dailyShow(j);
    });
  }
  root.querySelector('[data-act="test-mail"]')?.addEventListener('click', async (e) => {
    const st = root.querySelector('#mail-status');
    const btn = e.currentTarget;
    btn.disabled = true; st.textContent = 'Sending';
    try {
      await fetch('/api/state', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(appRef.state) });
      const r = await fetch('/api/alerts/test', { method: 'POST' });
      const j = await r.json();
      st.textContent = r.ok ? `Sent to ${j.accepted.join(', ')}` : j.error;
    } catch (err) { st.textContent = err.message; }
    btn.disabled = false;
    fetch('/api/alerts').then((r) => r.json()).then(mailLog).catch(() => {});
  });
  root.querySelector('[data-act="qbo-sync-setup"]')?.addEventListener('click', () => syncQuickBooks());
  root.querySelector('[data-act="qbo-off"]')?.addEventListener('click', () => {
    if (confirm('Disconnect QuickBooks? Your forecast stays, but it will no longer refresh from QuickBooks.')) disconnectQuickBooks();
  });
  root.querySelectorAll('[data-sys-on]').forEach((b) => b.addEventListener('click', () => connectSystem(b.dataset.sysOn)));
  root.querySelectorAll('[data-sys-sync]').forEach((b) => b.addEventListener('click', () => syncSystem(b.dataset.sysSync)));
  root.querySelectorAll('[data-sys-off]').forEach((b) => b.addEventListener('click', () => {
    const n = { xero: 'Xero', netsuite: 'NetSuite', intacct: 'Sage Intacct', stripe: 'Stripe' }[b.dataset.sysOff];
    if (confirm(`Disconnect ${n}? Your forecast stays, but it will no longer refresh from ${n}. The saved credentials are deleted from this computer.`)) disconnectSystem(b.dataset.sysOff);
  }));
  root.querySelector('[data-act="wipe"]').addEventListener('click', () => {
    if (confirm('Delete everything stored by this app on this computer? This cannot be undone.')) wipe();
  });
}
