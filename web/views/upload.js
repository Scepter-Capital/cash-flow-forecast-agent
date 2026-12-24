// Upload exported files: AR aging, AP aging and bank transactions.
// Files are read in the browser; nothing leaves this computer.

import { readFile, applyImports, blankState, describe } from '/engine/imports.js';
import { esc, money, shortDate, CURRENCIES } from '../util.js';
import { app as appRef, setState, go } from '../app.js';

const KINDS = [['ar', 'Customer invoices (AR aging)'], ['ap', 'Supplier bills (AP aging)'], ['bank', 'Bank transactions'], ['skip', 'Do not use this file']];

const ui = { files: [], company: null, busy: false };

function companyDefaults() {
  const s = appRef.state;
  if (s && s.source !== 'sample') return null;
  return ui.company || (ui.company = { name: '', baseCurrency: 'USD', minBuffer: '' });
}

async function addFiles(list) {
  for (const f of list) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const entry = { id: Math.random().toString(36).slice(2), name: f.name, bytes, opts: {}, account: '', newAccount: { name: '', currency: '', balance: '' } };
    await reread(entry);
    ui.files.push(entry);
  }
  draw();
}

async function reread(entry) {
  try {
    const opts = { ...entry.opts };
    if (opts.kind === 'skip') opts.kind = undefined;
    entry.imp = await readFile(entry.name, entry.bytes, opts);
  } catch (e) {
    entry.imp = { kind: null, items: [], error: e.message || 'This file could not be read.' };
  }
  if (entry.opts.kind === 'skip') entry.imp = { ...entry.imp, kind: 'skip' };
  const imp = entry.imp;
  if (imp.kind === 'bank') {
    if (!entry.newAccount.currency && imp.currency) entry.newAccount.currency = imp.currency;
    if (entry.newAccount.balance === '' && imp.balance) entry.newAccount.balance = String(imp.balance.balance);
    if (!entry.newAccount.name) entry.newAccount.name = imp.account ? `Bank account ending ${String(imp.account).slice(-4)}` : entry.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
  }
}

function baseCurrency() {
  const c = companyDefaults();
  return c ? c.baseCurrency : appRef.state.company.baseCurrency;
}

function bankOptions() {
  const s = appRef.state;
  if (!s || s.source === 'sample') return [];
  return s.accounts.filter((a) => a.type !== 'processor');
}

const opt = (v, l, sel) => `<option value="${esc(v)}" ${String(sel) === String(v) ? 'selected' : ''}>${esc(l)}</option>`;

function fileCard(f) {
  const imp = f.imp || {};
  const kind = imp.kind || '';
  const base = baseCurrency();
  const noCcy = (kind === 'ar' || kind === 'ap') && imp.items.some((x) => !x.currency);
  const preview = imp.items?.slice(0, 5) || [];
  let table = '';
  if (kind === 'ar' || kind === 'ap') {
    table = `<table class="wk-table"><thead><tr><th>${kind === 'ar' ? 'Customer' : 'Supplier'}</th><th>Number</th><th>Date</th><th>Due</th><th class="num">Open amount</th></tr></thead><tbody>
      ${preview.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.number)}</td><td>${x.date ? shortDate(x.date) : '–'}</td><td>${x.due ? shortDate(x.due) : '–'}</td><td class="num">${money(x.amount)}${x.currency && x.currency !== base ? ` <span class="ccy">${esc(x.currency)}</span>` : ''}</td></tr>`).join('')}
    </tbody></table>`;
  } else if (kind === 'bank') {
    table = `<table class="wk-table"><thead><tr><th>Date</th><th>Description</th><th class="num">Amount</th></tr></thead><tbody>
      ${preview.map((x) => `<tr><td>${shortDate(x.date)}</td><td>${esc(x.description)}</td><td class="num">${money(x.amount)}</td></tr>`).join('')}
    </tbody></table>`;
  }
  const accs = bankOptions();
  return `<div class="upfile" data-file="${f.id}">
    <div class="upfile-h">
      <div><b>${esc(f.name)}</b><span>${imp.error ? '' : esc(describe(imp, base))}${imp.skipped ? `. ${imp.skipped} total and heading rows left out.` : ''}</span></div>
      <button class="btn small ghost" data-act="remove" aria-label="Remove ${esc(f.name)}">Remove</button>
    </div>
    <div class="fields">
      <div class="field"><label for="k-${f.id}">This file is</label><select id="k-${f.id}" data-set="kind">${kind ? '' : '<option value="" selected>Choose</option>'}${KINDS.map(([v, l]) => opt(v, l, kind)).join('')}</select></div>
      ${imp.ambiguousDates || f.opts.dateOrder ? `<div class="field"><label for="d-${f.id}">Dates like 03/04 mean</label><select id="d-${f.id}" data-set="dateOrder">${opt('mdy', 'Month / day (March 4)', imp.dateOrder)}${opt('dmy', 'Day / month (3 April)', imp.dateOrder)}</select></div>` : ''}
      ${noCcy ? `<div class="field"><label for="c-${f.id}">Currency of these amounts</label><select id="c-${f.id}" data-set="currency">${CURRENCIES.map((c) => opt(c, c, f.currency || base)).join('')}</select></div>` : ''}
      ${kind === 'bank' ? `<div class="field"><label for="a-${f.id}">Bank account</label><select id="a-${f.id}" data-set="account">${opt('', 'A new account', f.account)}${accs.map((a) => opt(a.id, `${a.name} (${a.currency})`, f.account)).join('')}</select></div>
        ${f.account ? '' : `<div class="field"><label for="an-${f.id}">Account name</label><input id="an-${f.id}" type="text" data-na="name" value="${esc(f.newAccount.name)}"></div>
        <div class="field"><label for="ac-${f.id}">Account currency</label><select id="ac-${f.id}" data-na="currency">${CURRENCIES.map((c) => opt(c, c, f.newAccount.currency || base)).join('')}</select></div>`}
        <div class="field"><label for="ab-${f.id}">Balance today${imp.balance ? ` (from the file, ${shortDate(imp.balance.date)})` : ''}</label><input id="ab-${f.id}" type="number" step="any" data-na="balance" value="${esc(f.newAccount.balance)}" placeholder="Type today's balance"></div>` : ''}
    </div>
    ${imp.error ? `<p class="up-err">${esc(imp.error)}</p>` : ''}
    ${(imp.warnings || []).map((w) => `<p class="up-warn">${esc(w)}</p>`).join('')}
    ${table}${imp.items?.length > 5 ? `<p class="note">And ${imp.items.length - 5} more.</p>` : ''}
  </div>`;
}

function ready() {
  const use = ui.files.filter((f) => ['ar', 'ap', 'bank'].includes(f.imp?.kind) && f.imp.items.length);
  const c = companyDefaults();
  if (c && !c.name.trim()) return { ok: false, use, why: 'Add your company name.' };
  if (!use.length) return { ok: false, use, why: 'Add at least one file.' };
  const kinds = use.map((f) => f.imp.kind);
  if (kinds.filter((k) => k === 'ar').length > 1 || kinds.filter((k) => k === 'ap').length > 1) return { ok: false, use, why: 'Use one invoices file and one bills file. Remove the extra.' };
  const noBank = !kinds.includes('bank') && !(appRef.state && appRef.state.source !== 'sample' && appRef.state.accounts.length);
  return { ok: true, use, why: noBank ? 'No bank file yet. Without one, cash today starts at zero; you can add balances in Setup.' : '' };
}

export function render() {
  const s = appRef.state;
  const c = companyDefaults();
  const r = ready();
  return `<div class="section-head"><div><h2>Upload files</h2>
    <p>Export these reports from your accounting system and bank, then drop them here. Files are read on this computer and never sent anywhere.</p></div></div>
    <div class="upload">
      <div class="up-guide">
        <div><b>Customer invoices</b><p>The AR aging detail report: every open invoice with its date and due date.</p><p class="note">QuickBooks: Reports, A/R Aging Detail, Export. Xero: Reports, Aged Receivables Detail, Export. NetSuite and Sage Intacct: the A/R aging detail report, exported to CSV or Excel.</p></div>
        <div><b>Supplier bills</b><p>The AP aging detail report: every open bill with its date and due date.</p><p class="note">QuickBooks: A/P Aging Detail. Xero: Aged Payables Detail. NetSuite and Sage Intacct: the A/P aging detail report.</p></div>
        <div><b>Bank transactions</b><p>The last 4 months or more, one file per account. Used for today's balance and to find payroll, rent and subscriptions.</p><p class="note">From online banking: CSV, OFX or QFX. Your accounting system's bank register export also works.</p></div>
      </div>
      ${c ? `<section class="block"><h3>Your company</h3>${s?.source === 'sample' ? '<p>Your files replace the sample company.</p>' : ''}
        <div class="fields">
          <div class="field"><label for="u-name">Company name</label><input id="u-name" type="text" data-co="name" value="${esc(c.name)}"></div>
          <div class="field"><label for="u-ccy">Main currency</label><select id="u-ccy" data-co="baseCurrency">${CURRENCIES.map((x) => opt(x, x, c.baseCurrency)).join('')}</select></div>
          <div class="field"><label for="u-buf">Minimum cash to keep on hand</label><input id="u-buf" type="number" step="1000" min="0" data-co="minBuffer" value="${esc(c.minBuffer)}" placeholder="For example 100000"></div>
        </div></section>` : `<p class="note">Invoices and bills you upload replace the ones loaded now. Dates you set on the Timing board are kept for the same invoice or bill. Bank transactions are added, never doubled.</p>`}
      <label class="drop" id="drop" tabindex="0">
        <input type="file" id="up-input" multiple accept=".csv,.tsv,.txt,.xlsx,.ofx,.qfx">
        <b>Drop files here or click to choose</b>
        <span>CSV, Excel (.xlsx), OFX or QFX. You can add several at once.</span>
      </label>
      ${ui.files.map(fileCard).join('')}
      <div class="up-go">
        <button class="btn orange" data-act="use" ${r.ok && !ui.busy ? '' : 'disabled'}>Build my forecast</button>
        ${s && s.source !== 'sample' ? '<a class="btn ghost" href="#setup">Cancel</a>' : ''}
        <span class="note" id="up-why">${esc(r.why)}</span>
      </div>
    </div>`;
}

function draw() {
  const main = document.getElementById('main');
  const y = window.scrollY;
  main.innerHTML = render();
  bind(appRef, main);
  window.scrollTo({ top: y });
}

export function bind(app, root) {
  const input = root.querySelector('#up-input');
  const drop = root.querySelector('#drop');
  input.addEventListener('change', () => { addFiles([...input.files]); });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles([...e.dataTransfer.files]); });

  root.querySelector('#u-ccy')?.addEventListener('change', (e) => { ui.company.baseCurrency = e.target.value; draw(); });
  root.querySelectorAll('[data-co]').forEach((el) => el.addEventListener('input', () => {
    ui.company[el.dataset.co] = el.value;
    const r = ready();
    root.querySelector('[data-act="use"]').disabled = !r.ok;
    root.querySelector('#up-why').textContent = r.why;
  }));

  root.querySelectorAll('.upfile').forEach((card) => {
    const f = ui.files.find((x) => x.id === card.dataset.file);
    card.querySelector('[data-act="remove"]').addEventListener('click', () => { ui.files = ui.files.filter((x) => x !== f); draw(); });
    card.querySelectorAll('[data-set]').forEach((el) => el.addEventListener('change', async () => {
      const k = el.dataset.set;
      if (k === 'kind' || k === 'dateOrder') { f.opts[k] = el.value || undefined; await reread(f); }
      if (k === 'currency') f.currency = el.value;
      if (k === 'account') f.account = el.value;
      draw();
    }));
    card.querySelectorAll('[data-na]').forEach((el) => el.addEventListener('input', () => { f.newAccount[el.dataset.na] = el.value; }));
  });

  root.querySelector('[data-act="use"]').addEventListener('click', async (e) => {
    const r = ready();
    if (!r.ok) return;
    e.currentTarget.disabled = true;
    ui.busy = true;
    const c = companyDefaults();
    const start = c
      ? blankState(app.today, { name: c.name.trim(), baseCurrency: c.baseCurrency, minBuffer: Number(c.minBuffer) || 0 })
      : app.state;
    const files = r.use.map((f) => ({
      ...f.imp,
      currency: f.currency || f.imp.currency || null,
      accountId: f.imp.kind === 'bank' ? f.account || null : null,
      newAccount: f.imp.kind === 'bank' ? { ...f.newAccount, balance: f.newAccount.balance === '' ? '' : Number(f.newAccount.balance) } : null,
    }));
    const { state, summary } = applyImports(start, files, { today: app.today });
    // Accounts or invoices in other currencies need exchange rates to add up.
    const base = state.company.baseCurrency;
    const missing = state.company.currencies.filter((c) => c !== base && !Number(state.fxRates?.[c]));
    if (missing.length) {
      try {
        const res = await fetch(`/api/fx?base=${base}&symbols=${missing.join(',')}`);
        const j = await res.json();
        if (!res.ok) throw new Error(j.error);
        state.fxRates = { ...(state.fxRates || {}), ...j.rates };
        state.fxAsOf = j.date;
        summary.push(`Exchange rates for ${missing.join(', ')} added from the European Central Bank. Change them in Setup.`);
      } catch {
        summary.push(`Add exchange rates for ${missing.join(', ')} in Setup. Until then those amounts are left out of the totals.`);
      }
    }
    ui.busy = false;
    ui.files = [];
    ui.company = null;
    app.ui.importSummary = summary;
    setState(state);
  });
}
