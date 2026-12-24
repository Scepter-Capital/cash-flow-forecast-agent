import { ROWS, rowDetail } from '/engine/forecast.js';
import { esc, cell, shortDate, weekBlocks, numColPx } from '../util.js';
import { render as rerender } from '../app.js';

const sum = (a) => a.reduce((x, y) => x + y, 0);
const nonzero = (vals) => vals.some((v) => Math.abs(v) >= 0.5);

export function render(app) {
  const r = app.result;
  const u = app.ui.units;
  const W = r.weeks.length;
  let WS = r.weeks.map((_, i) => i); // weeks shown in the block being drawn
  let withTotal = true;
  const cols = (vals, { total = true, cls = () => '' } = {}) =>
    WS.map((w) => `<td class="num ${cls(vals[w], w)}">${cell(vals[w], u)}</td>`).join('') + (withTotal ? `<td class="num total">${total ? cell(sum(vals), u) : ''}</td>` : '');
  const blank = () => `<td colspan="${WS.length + (withTotal ? 1 : 0)}"></td>`;

  const line = (row) => {
    const vals = r.rows[row.key];
    if (!nonzero(vals)) return '';
    const open = app.ui.expanded.has(row.key);
    const detail = rowDetail(r, row.key);
    let h = `<tr><th class="lbl" scope="row"><button class="exp" data-row="${row.key}" aria-expanded="${open}" aria-label="Show what makes up ${esc(row.label)}">${open ? '▾' : '▸'}</button><span class="help" title="${esc(row.help)}">${esc(row.label)}</span></th>${cols(vals)}</tr>`;
    if (open) for (const d of detail.slice(0, 60)) h += `<tr class="sub"><td class="lbl" title="${esc(d.label)}">${esc(d.label)}</td>${cols(d.weeks)}</tr>`;
    return h;
  };

  const bodyRows = () => {
    let body = `<tr><th class="lbl" scope="row">Cash at start of week</th>${cols(r.opening, { total: false })}</tr>`;
    body += `<tr class="sec"><td class="lbl">Money in</td>${blank()}</tr>`;
    body += ROWS.filter((x) => x.section === 'in').map(line).join('');
    body += `<tr class="tot"><th class="lbl" scope="row">Total money in</th>${cols(r.totals.in)}</tr>`;
    body += `<tr class="sec"><td class="lbl">Money out</td>${blank()}</tr>`;
    body += ROWS.filter((x) => x.section === 'out').map(line).join('');
    body += `<tr class="tot"><th class="lbl" scope="row">Total money out</th>${cols(r.totals.out)}</tr>`;
    // currency moves only show when they change total cash
    if (nonzero(r.rows.fx)) body += `<tr><th class="lbl" scope="row"><span class="exp"></span><span class="help" title="Change in the value of foreign-currency balances. Details on the Accounts and credit tab.">Currency gain / (loss)</span></th>${cols(r.rows.fx)}</tr>`;
    body += `<tr class="tot"><th class="lbl" scope="row">Net change in cash</th>${cols(r.net)}</tr>`;
    body += `<tr class="key"><th class="lbl" scope="row">Cash at end of week</th>${cols(r.ending, { total: false, cls: (v) => (v < r.minBuffer ? 'below' : '') })}</tr>`;
    return body;
  };

  // how wide a week column must be: the longest figure, including the 13-week totals
  const all = [r.opening, r.ending, r.net, r.totals.in, r.totals.out, ...ROWS.map((x) => r.rows[x.key])];
  const weekFigs = all.flatMap((v) => v.map((x) => cell(x, u)));
  const totFigs = all.map((v) => cell(sum(v), u)).concat(['13 weeks']);
  const blocks = weekBlocks(W, { colPx: numColPx(weekFigs), fixedPx: 236, extraPx: numColPx(totFigs) });
  const tables = blocks.map((ws, bi) => {
    WS = ws; withTotal = bi === blocks.length - 1;
    const head = ws.map((i) => `<th scope="col"><a class="wk" href="#week-${i + 1}" title="See everything in week ${i + 1}">Week ${i + 1}</a><small>ends ${shortDate(r.weeks[i].end)}</small></th>`).join('');
    return `<div class="wk-block">${blocks.length > 1 ? `<p class="wk-block-h">Weeks ${ws[0] + 1} to ${ws[ws.length - 1] + 1}</p>` : ''}
      <div class="gridwrap"><table class="grid">
        <thead><tr><th class="lbl" scope="col"></th>${head}${withTotal ? '<th scope="col" class="total">13 weeks</th>' : ''}</tr></thead>
        <tbody>${bodyRows()}</tbody>
      </table></div></div>`;
  }).join('');

  return `<div class="section-head">
      <div><h2>13-week cash flow</h2><p>In ${esc(r.base)}${u === 'k' ? ' thousands' : ''}. Click ▸ to see what makes up a line, or a week to see every item in it. Red shading means cash is below your buffer. Loans, transfers and account balances are on <a href="#accounts">Accounts and credit</a>.</p></div>
      <div class="toolbar">
        <a class="btn small" href="/api/export.xlsx" download>Download Excel</a>
        <div class="seg" role="group" aria-label="Units">
          <button data-units="dollars" aria-pressed="${u !== 'k'}">Whole ${esc(r.base)}</button>
          <button data-units="k" aria-pressed="${u === 'k'}">Thousands</button>
        </div>
      </div>
    </div>
    ${tables}`;
}

export function bind(app, root) {
  root.querySelectorAll('[data-row]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.row;
    if (app.ui.expanded.has(k)) app.ui.expanded.delete(k); else app.ui.expanded.add(k);
    rerender();
  }));
  root.querySelectorAll('[data-units]').forEach((b) => b.addEventListener('click', () => { app.ui.units = b.dataset.units; rerender(); }));
}
