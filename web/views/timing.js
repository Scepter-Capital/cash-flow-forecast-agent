import { weekOf, addDays, diffDays } from '/engine/dates.js';
import { esc, money, shortDate, longDate, ccyAmount, weekBlocks } from '../util.js';
import { update, render as rerender } from '../app.js';
import { DELAY_ORDERS } from '/engine/plan.js';
import { ONE_TIME_TYPES } from '/engine/forecast.js';
import { CURRENCIES, uid } from '../util.js';

const normV = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const isOnTime = (app, vendor) => (app.state.plan?.payOnTime || []).map(normV).includes(normV(vendor));

let dragging = null;

const toBase = (app, amt, ccy) => (ccy === app.result.base ? 1 : (app.state.fxRates?.[ccy] || 0)) * Number(amt);

function colKey(item, r) {
  if (item.status === 'needsDate') return 'needs';
  if (item.date > r.end) return 'later';
  return String(weekOf(item.date, r.weeks));
}

function card(app, kind, it) {
  const r = app.result;
  const name = kind === 'ar' ? it.customer : it.vendor;
  const flags = [];
  if (it.status === 'delayed') flags.push(`<span class="flag over">Delayed ${it.daysLate} days by plan</span>`);
  else if (it.overdue) {
    const days = diffDays(it.defaultDate, r.start);
    flags.push(`<span class="flag over">${kind === 'ar' ? 'Overdue' : 'Past due'} ${days} day${days === 1 ? '' : 's'}</span>`);
  }
  if (it.status === 'planned') flags.push('<span class="flag plan">Placed by plan</span>');
  if (it.status === 'moved') flags.push('<span class="flag moved">Set by you</span>');
  if (kind === 'ap' && isOnTime(app, it.vendor)) flags.push('<span class="flag">Pay on time</span>');
  const q = app.ui.filter.trim().toLowerCase();
  const hide = q && !`${name} ${it.number || ''}`.toLowerCase().includes(q);
  return `<div class="card ${kind}" draggable="true" tabindex="0" role="button" data-kind="${kind}" data-id="${esc(it.id)}" ${hide ? 'hidden' : ''}
    aria-label="${esc(name)} ${esc(it.number || '')}, ${esc(money(it.amount))} ${esc(it.currency || r.base)}. Press Enter to change the date.">
    <div class="n" title="${esc(name)}">${esc(name)}</div>
    <div class="a"><span class="muted">${esc(it.number || '')}</span><span>${ccyAmount(it.amount, it.currency, r.base)}</span></div>
    ${flags.length ? `<div class="f">${flags.join('')}</div>` : ''}
  </div>`;
}

function otCard(app, it) {
  const r = app.result;
  const q = app.ui.filter.trim().toLowerCase();
  const type = it.kind && it.kind !== 'other' ? ONE_TIME_TYPES[it.kind] : '';
  const hide = q && !`${it.displayName} ${type}`.toLowerCase().includes(q);
  const flags = [];
  if (type && type !== it.displayName) flags.push(`<span class="flag">${esc(type)}</span>`);
  if (it.payments > 1) flags.push(`<span class="flag">${it.payments} ${it.installments?.every === 'month' ? 'monthly' : 'weekly'} payments</span>`);
  return `<div class="card ot" draggable="true" tabindex="0" role="button" data-kind="ot" data-id="${esc(it.id)}" ${hide ? 'hidden' : ''}
    aria-label="${esc(it.displayName)}, ${esc(money(it.amount))} ${esc(it.currency || r.base)}. Press Enter to edit.">
    <div class="n" title="${esc(it.displayName)}">${esc(it.displayName)}</div>
    <div class="a"><span class="muted">${shortDate(it.date)}</span><span>${ccyAmount(it.amount, it.currency, r.base)}</span></div>
    ${flags.length ? `<div class="f">${flags.join('')}</div>` : ''}
  </div>`;
}

export function render(app) {
  const r = app.result;
  const needs = r.ar.filter((i) => i.status === 'needsDate');
  const keys = [...(needs.length ? ['needs'] : []), ...r.weeks.map((w) => String(w.index)), 'later'];
  const cols = keys.length;
  const group = (items) => {
    const g = Object.fromEntries(keys.map((k) => [k, []]));
    for (const it of items) (g[colKey(it, r)] || g.later).push(it);
    for (const k of keys) g[k].sort((a, b) => toBase(app, b.amount, b.currency) - toBase(app, a.amount, a.currency));
    return g;
  };
  const ar = group(r.ar);
  const ap = group(r.ap);
  const ot = group(r.oneTime.filter((o) => Number(o.amount) < 0).map((o) => ({ ...o, amount: Math.abs(Number(o.amount)), date: o.firstDate })));

  const head = (ks) => ks.map((k) => {
    if (k === 'needs') {
      const t = needs.reduce((s, i) => s + toBase(app, i.amount, i.currency), 0);
      return `<div class="bh needs"><b>Needs a date</b><span class="muted">Overdue invoices</span><div class="cash">${money(t)} not counted</div></div>`;
    }
    if (k === 'later') return `<div class="bh"><b>After week ${r.weeks.length}</b><span class="muted">from ${shortDate(addDays(r.end, 1))}</span><div class="cash muted">Outside forecast</div></div>`;
    const w = Number(k);
    const below = r.ending[w] < r.minBuffer;
    return `<div class="bh"><b>Week ${w + 1}</b><span class="muted">ends ${shortDate(r.weeks[w].end)}</span><div class="cash ${below ? 'below' : ''}">End cash ${money(r.ending[w])}${below ? ' ▼' : ''}</div></div>`;
  }).join('');

  const lane = (kind, g, ks) => ks.map((k) => {
    const items = g[k];
    const t = items.reduce((s, i) => s + toBase(app, i.amount, i.currency), 0);
    const dis = kind !== 'ar' && k === 'needs';
    return `<div class="col ${k === 'needs' ? 'needs' : ''}" data-lane="${kind}" data-col="${k}" ${dis ? 'data-nodrop="1"' : ''}>
      ${items.length ? `<div class="col-tot"><span>${items.length} item${items.length > 1 ? 's' : ''}</span><span>${kind === 'ar' ? money(t) : money(-t)}</span></div>` : ''}
      ${items.map((it) => (kind === 'ot' ? otCard(app, it) : card(app, kind, it))).join('')}
      ${dis && kind === 'ap' ? '<p class="note">Bills are never left out. Overdue bills start in week 1.</p>' : ''}
    </div>`;
  }).join('');

  const arIn = r.ar.filter((i) => i.date && i.date <= r.end).reduce((s, i) => s + toBase(app, i.amount, i.currency), 0);
  const apOut = r.ap.filter((i) => i.date <= r.end).reduce((s, i) => s + toBase(app, i.amount, i.currency), 0);
  const moved = r.ar.filter((i) => i.status === 'moved').length + r.ap.filter((i) => i.status === 'moved').length;
  const p = r.plan;
  const ps = app.state.plan || {};
  const help = p
    ? `<b>The automatic plan is on.</b> Customers pay ${r.cfg.arDays} days after the invoice date and bills are paid on their due date. Overdue invoices are spread across the 13 weeks in the order that best protects your ${money(r.minBuffer, { ccy: r.base, symbol: true })} buffer. If cash would still fall short, bills are paid later, up to ${p.maxDelayDays} days past due. Anything you drag or date yourself is locked and the plan works around it.`
    : `<b>The automatic plan is off.</b> Customers pay ${r.cfg.arDays} days after the invoice date, and bills are paid on their due date. Overdue invoices wait in <b>Needs a date</b> and are left out of your cash until you place them.`;
  const orderCard = p && !p.orderChosen ? `<div class="choice" role="group" aria-label="Which bills should the plan delay first?">
      <b>Which bills should the plan delay first?</b> Until you choose, it delays the largest bills first.
      <div class="choice-btns">${Object.entries(DELAY_ORDERS).map(([k, l]) => `<button class="btn small ghost" data-order="${k}">${esc(l)}</button>`).join('')}</div>
    </div>` : '';

  // as many week columns side by side as fit; the rest wrap into the next band
  const per = weekBlocks(cols, { colPx: 168, fixedPx: 0, minPer: 2 });
  const bands = per.map((idx) => idx.map((i) => keys[i]));
  const label = (k) => (k === 'needs' ? 'Needs a date' : k === 'later' ? `After week ${r.weeks.length}` : `Week ${Number(k) + 1}`);
  const bandName = (ks) => (ks.length === 1 ? label(ks[0]) : `${label(ks[0])} to ${label(ks[ks.length - 1]).replace(/^./, (c) => c.toLowerCase())}`);

  return `<div class="section-head"><div><h2>Timing board</h2>
      <p>The plan sets every date for you. If you disagree with one, drag the card to another week or click it to pick a date.</p></div>
      <div class="toolbar"><label class="switch"><input type="checkbox" data-act="plan" ${p ? 'checked' : ''}> Automatic plan</label>
      ${p ? `<span class="muted">Delays: ${esc(DELAY_ORDERS[p.order].split(' (')[0].toLowerCase())}, max ${p.maxDelayDays} days · <a href="#setup">change</a></span>` : ''}</div></div>
    <div class="board-help">${help}</div>
    ${orderCard}
    <div class="board-tools">
      <input type="search" placeholder="Find a customer, supplier or number" value="${esc(app.ui.filter)}" data-fk="board-filter" aria-label="Filter cards">
      <span class="muted">${r.ar.length} open invoices, ${money(arIn, { ccy: r.base, symbol: true })} expected in 13 weeks · ${r.ap.length} open bills, ${money(apOut, { ccy: r.base, symbol: true })} to pay · ${moved} moved</span>
      ${moved ? '<button class="btn small ghost" data-act="reset-all">Clear my changes</button>' : ''}
      <button class="btn small orange" data-act="add-ot" style="margin-left:auto">+ Add a one-time payment</button>
    </div>
    ${bands.map((ks, bi) => `<div class="board">
      ${bands.length > 1 ? `<p class="wk-block-h">${esc(bandName(ks))}</p>` : ''}
      <div class="board-grid" style="grid-template-columns: repeat(${ks.length}, minmax(0, 1fr))">
        ${head(ks)}
        <div class="lane-title">Money coming in <span>Open customer invoices from your AR aging</span></div>
        ${lane('ar', ar, ks)}
        <div class="lane-title">Money going out <span>Open supplier bills from your AP aging</span></div>
        ${lane('ap', ap, ks)}
        <div class="lane-title">One-time and unplanned payments ${bi === 0 ? '<span>Restructuring, severance, fees and anything else not in your aging report. The plan never moves these.</span><button class="btn small orange" data-act="add-ot">+ Add a payment</button>' : ''}</div>
        ${lane('ot', ot, ks)}
      </div>
    </div>`).join('')}`;
}

function setDate(app, kind, id, date) {
  update((s) => {
    const list = kind === 'ar' ? s.ar : s.ap;
    const it = list.find((x) => x.id === id);
    if (!it) return;
    const field = kind === 'ar' ? 'expectedDate' : 'payDate';
    if (date) it[field] = date; else delete it[field];
  });
}

function targetDate(app, kind, it, col) {
  const r = app.result;
  if (col === 'needs') return null; // back to unscheduled (or its default)
  if (col === 'later') return addDays(r.end, 7);
  const w = Number(col);
  // dropping into the week of its original date keeps that exact date
  if (it.defaultDate >= r.start && weekOf(it.defaultDate, r.weeks) === w) return r.plan ? it.defaultDate : null;
  return r.weeks[w].end;
}

function openDialog(app, kind, id) {
  const r = app.result;
  const it = (kind === 'ar' ? r.ar : r.ap).find((x) => x.id === id);
  if (!it) return;
  const dlg = document.getElementById('dlg');
  const name = kind === 'ar' ? it.customer : it.vendor;
  const rule = kind === 'ar' ? `Invoice date + ${r.cfg.arDays} days: ${longDate(it.defaultDate)}` : `Due date: ${longDate(it.defaultDate)}`;
  const current = it.date ? longDate(it.date) : 'Not scheduled';
  const why = it.status === 'planned' ? 'The automatic plan placed this overdue invoice where it best protects your buffer.'
    : it.status === 'delayed' ? `The automatic plan pays this bill ${it.daysLate} days late to keep cash above your buffer.`
      : it.status === 'moved' ? 'You set this date. The plan will not change it.' : '';
  const onTime = kind === 'ap' && isOnTime(app, it.vendor);
  dlg.innerHTML = `<form method="dialog">
    <div class="dlg-h"><h3>${esc(name)}</h3><p>${kind === 'ar' ? 'Customer invoice' : 'Supplier bill'} ${esc(it.number || '')}</p></div>
    <div class="dlg-b">
      <dl>
        <dt>Amount</dt><dd>${money(it.amount, { dash: false })} ${esc(it.currency || r.base)}</dd>
        <dt>${kind === 'ar' ? 'Invoice date' : 'Bill date'}</dt><dd>${longDate(kind === 'ar' ? it.invoiceDate : it.billDate)}</dd>
        ${it.dueDate ? `<dt>Due date</dt><dd>${longDate(it.dueDate)}</dd>` : ''}
        <dt>Starting rule</dt><dd>${esc(rule)}</dd>
        <dt>In the forecast</dt><dd><b>${esc(current)}</b></dd>
      </dl>
      ${it.status === 'needsDate' ? '<p class="note">This invoice is overdue, so it is left out of your cash until you choose a date.</p>' : ''}
      ${why ? `<p class="note">${esc(why)}</p>` : ''}
      <div class="field"><label for="dlg-date">${kind === 'ar' ? 'When do you expect to be paid?' : 'When will you pay this bill?'}</label>
        <input type="date" id="dlg-date" value="${esc(it.date || '')}" min="${r.start}"></div>
      ${kind === 'ap' ? `<label class="check-line"><input type="checkbox" id="dlg-ontime" ${onTime ? 'checked' : ''}> Always pay ${esc(name)} on time (the plan never delays this supplier)</label>` : ''}
    </div>
    <div class="dlg-f">
      ${it.status === 'moved' ? `<button class="btn small ghost" value="reset">${r.plan ? 'Let the plan decide' : 'Back to starting rule'}</button>` : ''}
      <span class="spacer"></span>
      <button class="btn small ghost" value="cancel">Cancel</button>
      <button class="btn small orange" value="save">Save date</button>
    </div>
  </form>`;
  dlg.onclose = () => {
    const v = dlg.returnValue;
    const ot = dlg.querySelector('#dlg-ontime');
    if (v === 'save') {
      const d = dlg.querySelector('#dlg-date').value;
      const changed = d && d !== it.date;
      update((s) => {
        if (ot && ot.checked !== onTime) {
          s.plan ||= {};
          const list = (s.plan.payOnTime || []).filter((x) => normV(x) !== normV(name));
          if (ot.checked) list.push(name);
          s.plan.payOnTime = list;
        }
        if (changed) {
          const item = (kind === 'ar' ? s.ar : s.ap).find((x) => x.id === id);
          item[kind === 'ar' ? 'expectedDate' : 'payDate'] = r.plan || d !== it.defaultDate ? d : undefined;
          if (!item[kind === 'ar' ? 'expectedDate' : 'payDate']) delete item[kind === 'ar' ? 'expectedDate' : 'payDate'];
        }
      });
    } else if (v === 'reset') setDate(app, kind, id, null);
  };
  dlg.returnValue = '';
  dlg.showModal();
  dlg.querySelector('#dlg-date').focus();
}

function openOneTimeDialog(app, id) {
  const r = app.result;
  const s = app.state;
  const existing = id ? (s.oneTime || []).find((o) => o.id === id) : null;
  const o = existing || { kind: 'restructuring', name: '', amount: 0, currency: r.base, date: r.weeks[Math.min(2, r.weeks.length - 1)].end, accountId: '' };
  const banks = s.accounts.filter((a) => a.type !== 'processor');
  const n = Math.max(1, Number(o.installments?.count) || 1);
  const every = n > 1 ? (o.installments?.every === 'month' ? 'month' : 'week') : 'once';
  const ccys = [...new Set([r.base, ...(s.company.currencies || []), ...CURRENCIES])];
  const dlg = document.getElementById('dlg');
  dlg.onclose = null;
  dlg.returnValue = '';
  dlg.innerHTML = `<form class="otform" novalidate>
    <div class="dlg-h"><h3>${existing ? 'Edit payment' : 'Add a one-time payment'}</h3><p>For costs that are not in your aging report. The automatic plan never moves these.</p></div>
    <div class="dlg-b">
      <div class="field"><label for="ot-kind">Type of payment</label>
        <select id="ot-kind">${Object.entries(ONE_TIME_TYPES).map(([k, l]) => `<option value="${k}" ${o.kind === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
      <div class="field"><label for="ot-name">Title <span class="muted" id="ot-name-hint">(optional)</span></label>
        <input id="ot-name" type="text" maxlength="80" value="${esc(o.name || '')}"></div>
      <div class="two">
        <div class="field"><label for="ot-amt">Total amount</label><input id="ot-amt" type="number" min="0" step="any" value="${o.amount ? Math.abs(Number(o.amount)) : ''}"></div>
        <div class="field"><label for="ot-ccy">Currency</label><select id="ot-ccy">${ccys.map((c) => `<option ${c === (o.currency || r.base) ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
      </div>
      <div class="two">
        <div class="field"><label for="ot-date">${n > 1 ? 'First payment' : 'Payment date'}</label><input id="ot-date" type="date" value="${esc(o.date || '')}"></div>
        <div class="field"><label for="ot-acc">Paid from</label><select id="ot-acc"><option value="">Main account</option>${banks.map((a) => `<option value="${esc(a.id)}" ${o.accountId === a.id ? 'selected' : ''}>${esc(a.name)} (${esc(a.currency)})</option>`).join('')}</select></div>
      </div>
      <div class="two">
        <div class="field"><label for="ot-every">Paid</label><select id="ot-every">
          <option value="once" ${every === 'once' ? 'selected' : ''}>In one payment</option>
          <option value="week" ${every === 'week' ? 'selected' : ''}>In equal weekly payments</option>
          <option value="month" ${every === 'month' ? 'selected' : ''}>In equal monthly payments</option></select></div>
        <div class="field" id="ot-n-wrap" ${every === 'once' ? 'hidden' : ''}><label for="ot-n">Number of payments</label><input id="ot-n" type="number" min="2" max="104" step="1" value="${Math.max(2, n)}"></div>
      </div>
      <p class="note" id="ot-err" role="alert"></p>
    </div>
    <div class="dlg-f">
      ${existing ? '<button type="button" class="btn small danger" data-ot="delete">Delete</button>' : ''}
      <span class="spacer"></span>
      <button type="button" class="btn small ghost" data-ot="cancel">Cancel</button>
      <button type="submit" class="btn small orange">${existing ? 'Save' : 'Add payment'}</button>
    </div>
  </form>`;
  const $ = (sel) => dlg.querySelector(sel);
  const syncHint = () => { $('#ot-name-hint').textContent = $('#ot-kind').value === 'other' ? '(required)' : '(optional, replaces the type as the name)'; };
  syncHint();
  $('#ot-kind').addEventListener('change', syncHint);
  $('form').addEventListener('input', () => { $('#ot-err').textContent = ''; });
  $('form').addEventListener('change', () => { $('#ot-err').textContent = ''; });
  $('#ot-every').addEventListener('change', () => { $('#ot-n-wrap').hidden = $('#ot-every').value === 'once'; });
  $('[data-ot="cancel"]').addEventListener('click', () => dlg.close());
  $('[data-ot="delete"]')?.addEventListener('click', () => {
    if (!confirm('Delete this payment from the forecast?')) return;
    dlg.close();
    update((st) => { st.oneTime = (st.oneTime || []).filter((x) => x.id !== id); });
  });
  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const kind = $('#ot-kind').value;
    const name = $('#ot-name').value.trim();
    const amt = Number($('#ot-amt').value);
    const date = $('#ot-date').value;
    const ev = $('#ot-every').value;
    const count = ev === 'once' ? 1 : Math.floor(Number($('#ot-n').value));
    const err = kind === 'other' && !name ? 'Give the payment a title.'
      : !(amt > 0) ? 'Enter the total amount.'
        : !date ? 'Pick a date.'
          : ev !== 'once' && !(count >= 2 && count <= 104) ? 'Number of payments must be between 2 and 104.' : '';
    if (err) { $('#ot-err').textContent = err; return; }
    dlg.close();
    update((st) => {
      st.oneTime ||= [];
      const item = existing ? st.oneTime.find((x) => x.id === id) : { id: uid('ot') };
      Object.assign(item, { kind, name, amount: -amt, currency: $('#ot-ccy').value, date, accountId: $('#ot-acc').value || undefined });
      if (!item.accountId) delete item.accountId;
      if (count > 1) item.installments = { count, every: ev }; else delete item.installments;
      if (!existing) st.oneTime.push(item);
    });
  });
  dlg.showModal();
  $('#ot-kind').focus();
}

export function bind(app, root) {
  const r = app.result;
  root.querySelectorAll('[data-act="add-ot"]').forEach((b) => b.addEventListener('click', () => openOneTimeDialog(app, null)));
  root.querySelector('input[type=search]').addEventListener('input', (e) => {
    app.ui.filter = e.target.value;
    const q = app.ui.filter.trim().toLowerCase();
    root.querySelectorAll('.card').forEach((c) => { c.hidden = q && !c.textContent.toLowerCase().includes(q); });
  });
  root.querySelector('[data-act="plan"]').addEventListener('change', (e) => {
    update((s) => { s.plan = { ...(s.plan || {}), enabled: e.target.checked }; });
  });
  root.querySelectorAll('[data-order]').forEach((b) => b.addEventListener('click', () => {
    update((s) => { s.plan = { ...(s.plan || {}), delayOrder: b.dataset.order }; });
  }));
  root.querySelector('[data-act="reset-all"]')?.addEventListener('click', () => {
    if (!confirm('Clear every date you set by hand and let the plan decide again?')) return;
    update((s) => { s.ar.forEach((i) => delete i.expectedDate); s.ap.forEach((b) => delete b.payDate); });
  });
  root.querySelectorAll('.card').forEach((c) => {
    c.addEventListener('dragstart', (e) => {
      dragging = { kind: c.dataset.kind, id: c.dataset.id };
      e.dataTransfer.setData('text/plain', `${dragging.kind}:${dragging.id}`);
      e.dataTransfer.effectAllowed = 'move';
      requestAnimationFrame(() => c.classList.add('dragging'));
    });
    c.addEventListener('dragend', () => { c.classList.remove('dragging'); dragging = null; root.querySelectorAll('.col.over').forEach((x) => x.classList.remove('over')); });
    const open = () => (c.dataset.kind === 'ot' ? openOneTimeDialog(app, c.dataset.id) : openDialog(app, c.dataset.kind, c.dataset.id));
    c.addEventListener('click', open);
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
  root.querySelectorAll('.col').forEach((col) => {
    const ok = () => dragging && dragging.kind === col.dataset.lane && !col.dataset.nodrop;
    col.addEventListener('dragover', (e) => { if (ok()) { e.preventDefault(); col.classList.add('over'); } });
    col.addEventListener('dragleave', () => col.classList.remove('over'));
    col.addEventListener('drop', (e) => {
      col.classList.remove('over');
      if (!ok()) return;
      e.preventDefault();
      const { kind, id } = dragging;
      if (kind === 'ot') {
        const k = col.dataset.col;
        const date = k === 'later' ? addDays(r.end, 7) : r.weeks[Number(k)].end;
        update((s) => { const o = (s.oneTime || []).find((x) => x.id === id); if (o) o.date = date; });
        return;
      }
      const it = (kind === 'ar' ? r.ar : r.ap).find((x) => x.id === id);
      if (!it) return;
      setDate(app, kind, id, targetDate(app, kind, it, col.dataset.col));
    });
  });
}

export { rerender };
