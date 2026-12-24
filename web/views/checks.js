import { esc } from '../util.js';

const LINKS = {
  'negative-account': ['timing', 'Open the Timing board'],
  'below-buffer': ['timing', 'Open the Timing board'],
  'ar-needs-date': ['timing', 'Place overdue invoices'],
  'ap-overdue': ['timing', 'Review overdue bills'],
  'recurring-confirm': ['setup', 'Confirm regular payments'],
  'fx-missing': ['setup', 'Add exchange rates'],
  'card-limit': ['setup', 'Edit credit cards'],
  'loan-limit': ['setup', 'Edit loans'],
  'plan-order': ['timing', 'Choose on the Timing board'],
  'plan-delays': ['timing', 'See delayed bills'],
};

export function render(app) {
  const r = app.result;
  const order = (c) => (c.ok ? 2 : c.severity === 'critical' ? 0 : 1);
  const list = [...r.checks].sort((a, b) => order(a) - order(b));
  const fails = list.filter((c) => !c.ok).length;
  return `<div class="section-head"><div><h2>Checks</h2><p>${fails ? `${fails} thing${fails > 1 ? 's' : ''} to look at.` : 'Everything checks out.'} These run every time anything changes.</p></div></div>
  <div class="checks">${list.map((c) => {
    const cls = c.ok ? 'ok' : c.severity;
    const link = !c.ok && LINKS[c.id];
    return `<div class="check ${cls}" data-check="${c.id}">
      <span class="ic" aria-hidden="true">${c.ok ? '✓' : c.severity === 'critical' ? '!' : '?'}</span>
      <h3>${esc(c.title)}<span class="st">${c.ok ? 'OK' : c.severity === 'critical' ? 'Fix' : 'Review'}</span></h3>
      <p>${esc(c.detail)}</p>
      ${c.fix ? `<p class="fix">${esc(c.fix)}</p>` : ''}
      ${link ? `<p><a class="btn small ghost" href="#${link[0]}">${esc(link[1])}</a></p>` : ''}
    </div>`;
  }).join('')}</div>`;
}
