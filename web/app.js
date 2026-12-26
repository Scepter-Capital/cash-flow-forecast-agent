import { forecast } from '/engine/forecast.js';
import { todayLocal } from '/engine/dates.js';
import { esc, money, compact, shortDate, longDate, hideTip } from './util.js';
import * as forecastView from './views/forecast.js';
import * as timingView from './views/timing.js';
import * as dashView from './views/dashboard.js';
import * as checksView from './views/checks.js';
import * as setupView from './views/setup.js';
import * as welcomeView from './views/welcome.js';
import * as weekView from './views/week.js';
import * as detailView from './views/detail.js';
import * as accountsView from './views/accounts.js';
import * as uploadView from './views/upload.js';
import { openRegister } from './views/register.js';
import { openConnect } from './views/connect.js';
import { applyBrand, colorsFromLogo } from './brand.js';

const VIEWS = {
  dashboard: { label: 'Dashboard', view: dashView, tiles: true },
  forecast: { label: 'Forecast', view: forecastView },
  timing: { label: 'Timing board', view: timingView },
  accounts: { label: 'Accounts and credit', view: accountsView },
  checks: { label: 'Checks', view: checksView },
  setup: { label: 'Setup', view: setupView },
  week: { label: 'Week', view: weekView, hidden: true },
  detail: { label: 'Detail', view: detailView, hidden: true },
  upload: { label: 'Upload files', view: uploadView, hidden: true, noState: true },
};

// '#week-5/out' -> week view for week 5, scrolled to money out
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  const m = /^week-(\d+)(?:\/(in|out))?$/.exec(h);
  if (m) { app.ui.week = Math.max(0, Number(m[1]) - 1); app.ui.weekFocus = m[2] || null; return 'week'; }
  const raw = location.hash.slice(1);
  if (raw.startsWith('detail/')) { app.ui.detail = raw.slice(7); return 'detail'; }
  if (h === 'upload') return 'upload';
  if (h === 'qbo-connected' || h === 'qbo-error' || h === 'register-quickbooks' || h === 'xero-connected' || h === 'xero-error' || h === 'register-xero') return h;
  return VIEWS[h] && !VIEWS[h].hidden ? h : 'dashboard';
}

export const app = {
  state: null,
  result: null,
  today: new URLSearchParams(location.search).get('today') || todayLocal(),
  tab: 'dashboard',
  meta: null,
  ui: { units: 'dollars', expanded: new Set(), filter: '', week: 0, weekFocus: null },
};
window.__cff = app; // for debugging and browser tests
app.saveBrand = (patch) => saveBrand(patch);

// ---------- data ----------

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}

// ---------- branding ----------

export async function loadBrand() {
  try { app.brand = await api('/api/brand'); } catch { app.brand = { on: false }; }
  // the agent saved a logo without colours: pick them from the logo once
  if (app.brand.autoColors && app.brand.hasLogo) {
    try {
      const colors = await colorsFromLogo(`/api/brand/logo?v=${encodeURIComponent(app.brand.updatedAt || '')}`);
      app.brand = await api('/api/brand', { method: 'PUT', body: JSON.stringify({ colors, autoColors: false }) });
    } catch { /* keep the default colours */ }
  }
  app.brandInfo = applyBrand(app.brand, app.state?.company?.name);
  return app.brand;
}

export async function saveBrand(patch) {
  app.brand = await api('/api/brand', { method: patch === null ? 'DELETE' : 'PUT', ...(patch === null ? {} : { body: JSON.stringify(patch) }) });
  app.brandInfo = applyBrand(app.brand, app.state?.company?.name);
  render();
  return app.brand;
}

export function compute() {
  if (!app.state) { app.result = null; return; }
  app.result = forecast(app.state, { today: app.today });
}

let saveTimer = null;
function setSave(text) { document.getElementById('save').textContent = text; }
export function scheduleSave() {
  setSave('Saving');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try { await api('/api/state', { method: 'PUT', body: JSON.stringify(app.state) }); setSave('Saved'); } catch (e) { setSave('Not saved'); console.error(e); }
  }, 350);
}

// Change the state, recompute, save and redraw.
// The redraw waits a frame so that when a change comes from pressing Tab,
// focus has already moved to the next field and can be put back there.
let frame = 0;
export function update(mutate) {
  mutate(app.state);
  compute();
  scheduleSave();
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => render());
}

export async function loadSample() {
  const { state } = await api('/api/sample', { method: 'POST', body: JSON.stringify({ today: app.today }) });
  app.state = state;
  compute();
  setSave('Saved');
  go('dashboard');
}

// Replace the whole state (after an upload) and open the dashboard.
export function setState(state) {
  app.state = state;
  compute();
  scheduleSave();
  go('dashboard');
}

// ---------- accounting connections ----------

export const qboStartUrl = () => `http://localhost:${location.port || 80}/connect/quickbooks/start`;
export const xeroStartUrl = () => `http://localhost:${location.port || 80}/connect/xero/start`;

export async function loadConnections() {
  try { app.connect = await api('/api/connect/status'); } catch { app.connect = null; }
  return app.connect;
}

export async function syncQuickBooks({ quiet = false } = {}) {
  app.ui.syncing = true;
  if (!quiet) render();
  try {
    const { state, summary } = await api('/api/connect/quickbooks/sync', { method: 'POST', body: '{}' });
    app.ui.importSummary = summary;
    app.ui.syncError = null;
    app.state = state;
    compute();
  } catch (e) {
    app.ui.syncError = e.message;
  }
  app.ui.syncing = false;
  await loadConnections();
  go('dashboard');
}

// NetSuite (beta) and Stripe: credentials pasted into a dialog.
const NAMES = { quickbooks: 'QuickBooks', xero: 'Xero', netsuite: 'NetSuite', intacct: 'Sage Intacct', stripe: 'Stripe' };
function landed({ state, summary }) {
  app.ui.importSummary = summary;
  app.ui.syncError = null;
  app.state = state;
  compute();
}
export function connectSystem(kind) {
  openConnect(kind, { registered: !!app.connect?.registration, onDone: async (j) => { landed(j); await loadConnections(); go('dashboard'); } });
}
export async function syncSystem(kind) {
  if (kind === 'quickbooks') return syncQuickBooks();
  app.ui.syncing = kind;
  render();
  try { landed(await api(`/api/connect/${kind}/sync`, { method: 'POST', body: '{}' })); } catch (e) { app.ui.syncError = e.message; }
  app.ui.syncing = false;
  await loadConnections();
  go('dashboard');
}
export async function disconnectSystem(kind) {
  if (kind === 'quickbooks') return disconnectQuickBooks();
  await api(`/api/connect/${kind}/disconnect`, { method: 'POST', body: '{}' });
  const { state } = await api('/api/state');
  app.state = state;
  if (state) compute();
  await loadConnections();
  render();
}

export async function disconnectQuickBooks() {
  await api('/api/connect/quickbooks/disconnect', { method: 'POST', body: '{}' });
  const { state } = await api('/api/state');
  app.state = state;
  compute();
  await loadConnections();
  render();
}

export async function wipe() {
  await api('/api/state', { method: 'DELETE' });
  app.state = null;
  app.result = null;
  await loadBrand();
  go('dashboard');
}

// ---------- routing and render ----------

export function go(tab) {
  if (location.hash !== `#${tab}`) location.hash = tab;
  else render();
}

function focusKey() {
  const a = document.activeElement;
  if (!a || !a.dataset || !a.dataset.fk) return null;
  return { key: a.dataset.fk, start: a.selectionStart, end: a.selectionEnd };
}
function restoreFocus(f) {
  if (!f) return;
  const el = document.querySelector(`[data-fk="${CSS.escape(f.key)}"]`);
  if (!el) return;
  el.focus({ preventScroll: true });
  try { if (f.start != null) el.setSelectionRange(f.start, f.end); } catch { /* not a text input */ }
}

function tiles(r) {
  const below = r.weeksBelowBuffer.length;
  const fails = r.checks.filter((c) => !c.ok);
  const lowBad = r.low.amount < r.minBuffer;
  return `<section class="tiles" aria-label="Summary">
    <div class="tile"><div class="k">Cash today</div><div class="v">${money(r.openingCash, { ccy: r.base, symbol: true })}</div><div class="s"><a href="#detail/opening">${r.accounts.length} accounts, in ${esc(r.base)}</a></div></div>
    <div class="tile ${lowBad ? 'bad' : ''}"><div class="k">Lowest point</div><div class="v">${money(r.low.amount, { ccy: r.base, symbol: true })}</div><div class="s"><a href="#week-${r.low.week + 1}">Week ${r.low.week + 1}, ending ${shortDate(r.weeks[r.low.week].end)}</a></div></div>
    <div class="tile ${below ? 'bad' : ''}"><div class="k">Weeks below your buffer</div><div class="v">${below} of ${r.weeks.length}</div><div class="s">Buffer ${money(r.minBuffer, { ccy: r.base, symbol: true })}</div></div>
    <div class="tile ${fails.length ? 'warn' : ''}"><div class="k">Needs your attention</div><div class="v">${fails.length}</div><div class="s">${fails.length ? `<a href="#checks">See what to review</a>` : 'Nothing to review'}</div></div>
  </section>`;
}

function staleBanner() {
  const s = app.state;
  if (!s.asOf || s.asOf >= app.today) return '';
  if (s.source === 'sample') {
    return `<div class="banner"><span>The sample company was built on ${longDate(s.asOf)}. Reload it to see today's dates.</span><button class="btn small" data-act="reload-sample">Reload sample</button></div>`;
  }
  if (NAMES[s.source] && app.connect?.[s.source]?.connected) {
    return `<div class="banner"><span>Balances and open invoices are from ${longDate(s.asOf)}.</span><button class="btn small" data-act="src-sync">Refresh from ${NAMES[s.source]}</button></div>`;
  }
  return `<div class="banner"><span>Balances and open invoices are from ${longDate(s.asOf)}. Refresh from your accounting system to roll the forecast forward.</span></div>`;
}

export function render() {
  hideTip();
  const main = document.getElementById('main');
  const f = focusKey();
  const scroll = [...main.querySelectorAll('[data-keep-scroll]')].map((el) => [el.dataset.keepScroll, el.scrollLeft, el.scrollTop]);
  const tabsEl = document.getElementById('tabs');

  if (app.ui.syncing) {
    main.innerHTML = app.ui.syncing === 'stripe'
      ? '<section class="syncing"><h2>Reading your Stripe balance</h2><p>The balance waiting to pay out and the last four months of activity. This takes a few seconds.</p></section>'
      : `<section class="syncing"><h2>Reading your ${NAMES[app.ui.syncing] || 'QuickBooks'} data</h2><p>Open invoices, open bills, bank accounts and the last four months of bank activity. This takes a few seconds.</p></section>`;
    return;
  }
  const errHtml = app.ui.syncError ? `<div class="banner bad"><span>${esc(app.ui.syncError)}</span><button class="btn small ghost" data-act="close-err">Close</button></div>` : '';
  if (!app.state) {
    tabsEl.innerHTML = '';
    const v = app.tab === 'upload' ? uploadView : welcomeView;
    main.innerHTML = errHtml + v.render(app);
    v.bind?.(app, main);
    main.querySelector('[data-act="close-err"]')?.addEventListener('click', () => { app.ui.syncError = null; render(); });
    return;
  }
  const r = app.result;
  const fails = r.checks.filter((c) => !c.ok).length;
  tabsEl.innerHTML = Object.entries(VIEWS).filter(([, v]) => !v.hidden).map(([k, v]) =>
    `<a href="#${k}" ${app.tab === k || (app.tab === 'week' && k === 'dashboard') ? 'aria-current="page"' : ''}>${v.label}${k === 'checks' && fails ? ` <span class="count" aria-label="${fails} to review">${fails}</span>` : ''}</a>`).join('');

  const v = VIEWS[app.tab] || VIEWS.dashboard;
  const sum = app.tab === 'dashboard' && app.ui.importSummary;
  const sumHtml = sum ? `<div class="banner ok"><div><b>Your files are in.</b><ul>${sum.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div><button class="btn small ghost" data-act="close-sum">Close</button></div>` : '';
  main.innerHTML = `${errHtml}${staleBanner()}${sumHtml}${v.tiles ? tiles(r) : ''}${v.view.render(app)}`;
  main.querySelector('[data-act="close-err"]')?.addEventListener('click', () => { app.ui.syncError = null; render(); });
  main.querySelector('[data-act="src-sync"]')?.addEventListener('click', () => syncSystem(app.state.source));
  v.view.bind?.(app, main);
  main.querySelector('[data-act="close-sum"]')?.addEventListener('click', () => { app.ui.importSummary = null; render(); });
  main.querySelector('[data-act="reload-sample"]')?.addEventListener('click', loadSample);
  for (const [k, x, y] of scroll) {
    const el = main.querySelector(`[data-keep-scroll="${k}"]`);
    if (el) { el.scrollLeft = x; el.scrollTop = y; }
  }
  restoreFocus(f);
  // safety net: if a week table is still wider than its box, redraw with wider columns
  const tight = [...main.querySelectorAll('.gridwrap')].some((g) => g.scrollWidth > g.clientWidth + 1);
  if (tight && (window.__fitBoost || 0) < 6) { window.__fitBoost = (window.__fitBoost || 0) + 1; render(); }
}

// Coming back from the Intuit sign-in page.
async function connectReturn() {
  if (app.tab === 'qbo-connected') { app.tab = 'dashboard'; history.replaceState(null, '', '#dashboard'); await syncQuickBooks(); return true; }
  if (app.tab === 'register-quickbooks') {
    app.tab = 'dashboard';
    history.replaceState(null, '', app.state ? '#dashboard' : '#');
    render();
    openRegister('quickbooks', async () => { await loadConnections(); location.href = qboStartUrl(); });
    return true;
  }
  if (app.tab === 'xero-connected') { app.tab = 'dashboard'; history.replaceState(null, '', '#dashboard'); await syncSystem('xero'); return true; }
  if (app.tab === 'register-xero') {
    app.tab = 'dashboard';
    history.replaceState(null, '', app.state ? '#dashboard' : '#');
    render();
    openRegister('xero', async () => { await loadConnections(); location.href = xeroStartUrl(); });
    return true;
  }
  if (app.tab === 'xero-error') {
    app.tab = 'dashboard';
    history.replaceState(null, '', '#dashboard');
    app.ui.syncError = (await loadConnections())?.xero?.error || 'Xero sign-in did not finish.';
  }
  if (app.tab === 'qbo-error') {
    app.tab = 'dashboard';
    history.replaceState(null, '', '#dashboard');
    app.ui.syncError = (await loadConnections())?.quickbooks?.error || 'QuickBooks sign-in did not finish.';
  }
  return false;
}

// pages that split the 13 weeks to fit the window redraw when its width changes
let lastW = 0; let rz;
window.addEventListener('resize', () => {
  clearTimeout(rz);
  rz = setTimeout(() => {
    const w = document.getElementById('main')?.clientWidth || 0;
    if (Math.abs(w - lastW) < 8) return;
    lastW = w;
    window.__fitBoost = 0;
    if (app.state && ['forecast', 'accounts', 'timing'].includes(app.tab)) render();
  }, 150);
});

window.addEventListener('hashchange', async () => {
  window.__fitBoost = 0;
  app.tab = route();
  if (await connectReturn()) return;
  render();
  const focus = app.tab === 'week' && app.ui.weekFocus && document.getElementById(`wk-${app.ui.weekFocus}`);
  if (focus) focus.scrollIntoView({ block: 'start' }); else window.scrollTo({ top: 0 });
});

// ---------- boot ----------

(async function boot() {
  try {
    app.meta = await api('/api/meta');
    document.getElementById('datadir').textContent = app.meta.dataDir;
    const { state } = await api('/api/state');
    app.state = state;
    app.tab = route();
    await Promise.all([loadConnections(), loadBrand()]);
    compute();
    if (await connectReturn()) return;
    render();
  } catch (e) {
    document.getElementById('main').innerHTML = `<div class="banner">Could not start: ${esc(e.message)}</div>`;
    console.error(e);
  }
})();

export { esc, money, compact };
