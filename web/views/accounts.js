import { esc, cell, money, shortDate } from '../util.js';
import { render as rerender } from '../app.js';

export function render(app) {
  const r = app.result;
  const u = app.ui.units;
  const sym = { ccy: r.base, symbol: true };
  const head = `<thead><tr><th class="lbl" scope="col"></th>${r.weeks.map((w) => `<th scope="col"><a class="wk" href="#week-${w.index + 1}">Week ${w.index + 1}</a><small>ends ${shortDate(w.end)}</small></th>`).join('')}</tr></thead>`;
  const row = (label, vals, { cls = '', ccy = '', bad = () => false } = {}) =>
    `<tr class="${cls}"><th class="lbl" scope="row">${label}${ccy ? `<span class="ccy">${esc(ccy)}</span>` : ''}</th>${vals.map((v, w) => `<td class="num ${bad(v, w) ? 'below' : ''}">${cell(v, u)}</td>`).join('')}</tr>`;
  const table = (rows) => `<div class="gridwrap small"><table class="grid">${head}<tbody>${rows}</tbody></table></div>`;

  const banks = r.accounts.filter((a) => a.type !== 'processor');
  const procs = r.accounts.filter((a) => a.type === 'processor');
  const lines = r.loans.filter((l) => l.revolving);
  const sumW = (f) => r.weeks.map((_, w) => f(w));

  const blocks = [];
  blocks.push(`<section class="block"><h3>Account balances</h3><p>End-of-week balance in each account, in its own currency.</p>${table(
    banks.map((a) => row(esc(a.name), a.ending, { ccy: a.currency, bad: (v) => v < 0 })).join('')
    + (procs.length ? procs.map((a) => row(`${esc(a.name)} <span class="muted">(waiting to pay out)</span>`, a.ending, { ccy: a.currency })).join('') : '')
    + row(`Total cash in ${esc(r.base)}`, r.ending, { cls: 'key', bad: (v) => v < r.minBuffer }),
  )}</section>`);

  if (r.loans.length) {
    blocks.push(`<section class="block"><h3>Credit available</h3><p>How much more you could draw on your credit lines, and your cash plus that credit.</p>${table(
      lines.map((l) => row(`${esc(l.name)} owed <span class="muted">(limit ${money(l.limit)})</span>`, l.drawn, { ccy: l.currency })).join('')
      + row('Unused credit available', r.undrawn, { cls: 'tot' })
      + row('Cash plus unused credit', r.liquidity, { cls: 'key' }),
    )}</section>`);
    blocks.push(`<section class="block"><h3>Loans</h3><p>Balance owed on each loan, and what was drawn, repaid and paid in interest each week (in ${esc(r.base)}).</p>${table(
      r.loans.map((l) => row(`${esc(l.name)} owed`, l.drawn, { ccy: l.currency })).join('')
      + row('Drawdowns', r.rows.draw, { cls: 'tot' })
      + row('Repayments', r.rows.principal)
      + row('Interest', r.rows.interest),
    )}</section>`);
  }

  if (r.cards.length) {
    blocks.push(`<section class="block"><h3>Credit cards</h3><p>Balance owed at the end of each week. Spending is added daily; the statement is paid on its due day.</p>${table(
      r.cards.map((c) => row(`${esc(c.name)} <span class="muted">(limit ${money(c.limit)})</span>`, c.balance, { ccy: c.currency, bad: (v) => c.limit > 0 && v > c.limit })).join(''),
    )}</section>`);
  }

  const transfers = r.events.filter((e) => e.category === 'transfers' && e.amount < 0);
  if (transfers.length) {
    const acc = (id) => r.accounts.find((a) => a.id === id);
    blocks.push(`<section class="block"><h3>Transfers between your accounts</h3><p>Payment processor payouts and moves between your own accounts. They do not change total cash.</p>
      <div class="edwrap"><table class="ed list"><thead><tr><th>Date</th><th>What</th><th>From</th><th class="num">Amount</th></tr></thead><tbody>
      ${transfers.map((e) => `<tr><td>${shortDate(e.date)}</td><td>${esc(e.label)}</td><td>${esc(acc(e.accountId)?.name || '')}</td><td class="num">${money(-e.amount)} <span class="ccy">${esc(acc(e.accountId)?.currency || '')}</span></td></tr>`).join('')}
      </tbody></table></div></section>`);
  }

  const fx = Object.entries(r.fxUsed || {});
  if (fx.length) {
    blocks.push(`<section class="block"><h3>Currency</h3><p>Exchange rates used each week (${esc(r.base)} per unit) and the gain or loss on foreign-currency balances. Change rates in <a href="#setup">Setup</a>.</p>
      <div class="gridwrap small"><table class="grid">${head}<tbody>
      ${fx.map(([c, rates]) => `<tr><th class="lbl" scope="row">1 ${esc(c)} in ${esc(r.base)}</th>${rates.map((v) => `<td class="num">${v ? v.toFixed(4) : 'missing'}</td>`).join('')}</tr>`).join('')}
      ${row('Currency gain / (loss)', r.rows.fx, { cls: 'tot' })}
      </tbody></table></div></section>`);
  }

  return `<div class="section-head"><div><h2>Accounts and credit</h2><p>What happens in each bank account, credit line, loan and card. All figures are end of week. The totals here agree with the <a href="#forecast">Forecast</a>.</p></div>
    <div class="toolbar"><div class="seg" role="group" aria-label="Units">
      <button data-units="dollars" aria-pressed="${u !== 'k'}">Whole amounts</button>
      <button data-units="k" aria-pressed="${u === 'k'}">Thousands</button></div></div></div>
    ${blocks.join('')}`;
}

export function bind(app, root) {
  root.querySelectorAll('[data-units]').forEach((b) => b.addEventListener('click', () => { app.ui.units = b.dataset.units; rerender(); }));
}
