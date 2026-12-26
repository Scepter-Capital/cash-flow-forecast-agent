import { ROWS } from '/engine/forecast.js';
import { esc, money, shortDate, longDate } from '../util.js';
import { href, itemHref } from './detail.js';

// Everything that moves cash in one week, item by item.
export function render(app) {
  const r = app.result;
  const w = Math.min(app.ui.week, r.weeks.length - 1);
  const wk = r.weeks[w];
  const sym = { ccy: r.base, symbol: true };
  const evs = r.events.filter((e) => e.week === w);
  const arById = Object.fromEntries(r.ar.map((i) => [i.id, i]));
  const apById = Object.fromEntries(r.ap.map((b) => [b.id, b]));

  const tag = (e) => {
    if (e.refType === 'ar') {
      const i = arById[e.refId];
      if (i?.status === 'planned') return '<span class="flag plan">Overdue, placed by plan</span>';
      if (i?.status === 'moved') return '<span class="flag moved">Date set by you</span>';
    }
    if (e.refType === 'ap') {
      const b = apById[e.refId];
      if (b?.status === 'delayed') return `<span class="flag over">Delayed ${b.daysLate} days by plan</span>`;
      if (b?.status === 'overdue') return '<span class="flag over">Overdue</span>';
      if (b?.status === 'moved') return '<span class="flag moved">Date set by you</span>';
    }
    return '';
  };
  const ref = (e) => (e.refType === 'ar' ? arById[e.refId]?.number : e.refType === 'ap' ? apById[e.refId]?.number : '') || '';

  const section = (sec, title, total) => {
    const groups = ROWS.filter((x) => x.section === sec).map((row) => {
      const items = evs.filter((e) => e.category === row.key).sort((a, b) => Math.abs(b.amountBase) - Math.abs(a.amountBase));
      if (!items.length) return '';
      const t = items.reduce((s, e) => s + e.amountBase, 0);
      return `<tbody>
        <tr class="wk-cat"><th scope="rowgroup" colspan="3"><a href="${href('row', row.key)}" title="Every item in this line over all weeks">${esc(row.label)}</a></th><td class="num">${money(t, sym)}</td></tr>
        ${items.map((e) => `<tr>
          <td><a href="${itemHref(e)}">${esc(e.label)}</a> <span class="muted">${esc(ref(e))}</span> ${tag(e)}</td>
          <td class="muted">${shortDate(e.date)}</td>
          <td class="num muted">${e.itemCurrency && e.itemCurrency !== r.base ? `${money(e.itemAmount)} ${esc(e.itemCurrency)}` : ''}</td>
          <td class="num">${money(e.amountBase, sym)}</td></tr>`).join('')}
      </tbody>`;
    }).join('');
    return `<section class="panel wk-sec" id="wk-${sec}">
      <div class="wk-sec-h"><h3>${title}</h3><b class="num">${money(total, sym)}</b></div>
      ${groups ? `<table class="wk-table"><thead><tr><th>Item</th><th>Date</th><th class="num">Original currency</th><th class="num">${esc(r.base)}</th></tr></thead>${groups}</table>` : '<p class="muted">Nothing this week.</p>'}
    </section>`;
  };

  const other = evs.filter((e) => e.category === 'transfers' && e.amount < 0);
  const below = r.ending[w] < r.minBuffer;
  const prev = w > 0 ? `<a class="btn small ghost" href="#week-${w}">← Week ${w}</a>` : '';
  const next = w < r.weeks.length - 1 ? `<a class="btn small ghost" href="#week-${w + 2}">Week ${w + 2} →</a>` : '';

  return `<div class="section-head">
      <div><p class="crumb"><a href="#dashboard">Dashboard</a> / Week ${w + 1}</p>
      <h2>Week ${w + 1}: ${longDate(wk.start)} to ${longDate(wk.end)}</h2>
      <p>Every payment in and out this week. Click any item to see how it is calculated. To change when an invoice or bill lands, use the <a href="#timing">Timing board</a>.</p></div>
      <div class="toolbar">${prev}${next}</div>
    </div>
    <section class="tiles wk-tiles">
      <div class="tile"><div class="k">Cash at start</div><div class="v">${money(r.opening[w], sym)}</div></div>
      <div class="tile"><div class="k">Money in</div><div class="v">${money(r.totals.in[w], sym)}</div></div>
      <div class="tile"><div class="k">Money out</div><div class="v">${money(r.totals.out[w], sym)}</div></div>
      <div class="tile ${below ? 'bad' : ''}"><div class="k">Cash at end</div><div class="v">${money(r.ending[w], sym)}</div><div class="s">${below ? `${money(r.minBuffer - r.ending[w], sym)} below your buffer` : `${money(r.ending[w] - r.minBuffer, sym)} above your buffer`}</div></div>
    </section>
    <div class="wk-cols">
      ${section('in', 'Money in', r.totals.in[w])}
      ${section('out', 'Money out', r.totals.out[w])}
    </div>
    ${other.length || Math.abs(r.rows.fx[w]) >= 0.5 ? `<section class="panel" style="margin-top:16px"><h3>Also this week</h3><p class="sub">These move money between your own accounts and do not change total cash.</p>
      <ul class="toplist">${other.map((e) => `<li><span>${esc(e.label)} <span class="muted">from ${esc(r.accounts.find((a) => a.id === e.accountId)?.name || '')}, ${shortDate(e.date)}</span></span><span class="num">${money(-e.amount)} ${esc(r.accounts.find((a) => a.id === e.accountId)?.currency || '')}</span></li>`).join('')}
      ${Math.abs(r.rows.fx[w]) >= 0.5 ? `<li><span>Currency gain / (loss)</span><span class="num">${money(r.rows.fx[w], sym)}</span></li>` : ''}</ul></section>` : ''}`;
}
