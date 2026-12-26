// Tools for the MCP server (Claude Code, Claude Desktop, Cursor). They read the
// same local forecast the app uses. Only refresh_data, choose_delay_order,
// brand_app and export_excel change anything; what_if never saves.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { forecast, ROWS } from './engine/forecast.js';
import { DELAY_ORDERS } from './engine/plan.js';
import { money, shortDate } from './engine/format.js';
import { addDays, todayLocal } from './engine/dates.js';
import { buildWorkbook } from './export.js';
import { publicBrand, saveBrand, resetBrand, LOGO_TYPES, loadBrand } from './brandstore.js';
import { resolveBrand } from './engine/brand.js';
import { loadState, saveState, dataDir, syncQuickBooks, syncXero, syncNetSuite, syncIntacct, syncStripe, loadSecrets } from './server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DISCLAIMER = 'Educational tool. Not accounting, lending, investment or tax advice.';
const label = Object.fromEntries(ROWS.map((r) => [r.key, r.label]));

function need() {
  const state = loadState();
  if (!state) throw new Error('No forecast yet. Use start_app to open the app, then connect an accounting system, upload files or open the sample company.');
  return state;
}
function run(state, today = todayLocal()) { return forecast(state, { today }); }
const m = (r) => (v) => money(v, { ccy: r.base, symbol: true });

function header(state, r) {
  const lines = [];
  if (state.source === 'sample') lines.push('Note: this is the fictional sample company, not real data.');
  if (state.asOf && state.asOf < r.start) lines.push(`Note: balances and open invoices are from ${shortDate(state.asOf)}. Run refresh_data (or upload new files) for today's numbers.`);
  return lines;
}

function headline(r) {
  const opNet = r.weeks.map((_, w) => r.totals.in[w] - r.rows.draw[w] + r.totals.out[w]);
  const avg = opNet.reduce((a, b) => a + b, 0) / opNet.length;
  return {
    opening: r.openingCash, low: r.low, below: r.weeksBelowBuffer, end: r.ending[r.ending.length - 1],
    burn: avg < 0 ? -avg : 0, runwayWeeks: avg < 0 ? Math.floor(r.ending[r.ending.length - 1] / -avg) : null,
    failed: (r.checks || []).filter((c) => !c.ok).length,
  };
}

// ---- what-if changes ----
const has = (hay, needle) => String(hay || '').toLowerCase().includes(String(needle || '').toLowerCase().trim());
function weekEnd(r, week) {
  const w = Number(week);
  if (!Number.isInteger(w) || w < 1 || w > r.weeks.length) throw new Error(`Week must be between 1 and ${r.weeks.length}.`);
  return r.weeks[w - 1].end;
}
function applyChange(s, r, c) {
  const t = c.type;
  if (t === 'move_bill') {
    const bills = (s.ap || []).filter((b) => has(b.vendor, c.supplier) || (c.supplier && String(b.number) === String(c.supplier)));
    if (!bills.length) throw new Error(`No open bill matches "${c.supplier}".`);
    const date = c.to_date || weekEnd(r, c.to_week);
    for (const b of bills) { b.payDate = date; delete b.splits; }
    return `Paid ${bills.length} bill${bills.length > 1 ? 's' : ''} from ${bills[0].vendor} on ${shortDate(date)}`;
  }
  if (t === 'customer_late') {
    const days = Number(c.days);
    if (!Number.isFinite(days)) throw new Error('customer_late needs days.');
    const fr = forecast(s, { today: r.start, skipChecks: true });
    const invs = fr.ar.filter((x) => has(x.customer, c.customer) || (c.customer && String(x.number) === String(c.customer)));
    if (!invs.length) throw new Error(`No open invoice matches "${c.customer}".`);
    for (const x of invs) { const inv = s.ar.find((i) => i.id === x.id); inv.expectedDate = addDays(x.date || r.start, days); }
    return `${invs[0].customer} pays ${days} days later than now expected (${invs.length} invoice${invs.length > 1 ? 's' : ''})`;
  }
  if (t === 'add_payment') {
    const amt = Math.abs(Number(c.amount));
    if (!amt) throw new Error('add_payment needs an amount.');
    const date = c.date || weekEnd(r, c.week);
    s.oneTime = [...(s.oneTime || []), { id: `whatif-${(s.oneTime || []).length}`, kind: 'other', name: c.name || (c.direction === 'in' ? 'Money in' : 'Payment'), date, amount: c.direction === 'in' ? amt : -amt, currency: s.company.baseCurrency }];
    return `${c.direction === 'in' ? 'Added money in' : 'Added a payment'} of ${money(amt, { ccy: s.company.baseCurrency, symbol: true })} on ${shortDate(date)}${c.name ? ` (${c.name})` : ''}`;
  }
  if (t === 'stop_recurring') {
    const hits = (s.recurring || []).filter((x) => has(x.name, c.name));
    if (!hits.length) throw new Error(`No regular payment matches "${c.name}".`);
    for (const x of hits) x.confirmed = false;
    return `Stopped ${hits.map((x) => x.name).join(', ')}`;
  }
  if (t === 'change_sales') {
    const pct = Number(c.percent);
    if (!Number.isFinite(pct)) throw new Error('change_sales needs percent.');
    for (const n of s.newSales || []) n.weeklyAmount = Math.round(Number(n.weeklyAmount || 0) * (1 + pct / 100));
    return `New sales ${pct >= 0 ? 'up' : 'down'} ${Math.abs(pct)}%`;
  }
  if (t === 'change_min_cash') {
    s.company.minBuffer = Math.max(0, Number(c.amount) || 0);
    return `Minimum cash set to ${money(s.company.minBuffer, { ccy: s.company.baseCurrency, symbol: true })}`;
  }
  throw new Error(`Unknown change type "${t}".`);
}

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref(); } catch { /* the URL is returned anyway */ }
}
async function findApp() {
  for (let p = 4813; p < 4820; p++) {
    try {
      const j = await fetch(`http://127.0.0.1:${p}/api/meta`, { signal: AbortSignal.timeout(800) }).then((x) => x.json());
      if (j?.dataDir && path.resolve(j.dataDir) === path.resolve(dataDir())) return `http://127.0.0.1:${p}/`;
    } catch { /* not here */ }
  }
  return null;
}

export const TOOLS = [
  {
    name: 'start_app',
    description: 'Open the Cash Flow Forecast app in the browser (starts it if needed) and return its address. Use when the founder wants to build, see or change their forecast, connect QuickBooks, Xero, NetSuite, Sage Intacct or Stripe, or upload files.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      let url = await findApp();
      if (url) { openBrowser(url); return { text: `The app is open at ${url}` }; }
      spawn(process.execPath, [path.join(ROOT, 'bin', 'cff.js')], { detached: true, stdio: 'ignore', env: process.env }).unref();
      for (let i = 0; i < 25 && !url; i++) { await new Promise((r) => setTimeout(r, 200)); url = await findApp(); }
      if (!url) throw new Error('The app did not start. Run "npx cash-flow-forecast-agent" in a terminal to see why.');
      return { text: `The app is open at ${url}\nIt runs on this computer. Financial data stays here.` };
    },
  },
  {
    name: 'forecast_summary',
    description: 'Headline numbers of the 13-week cash forecast: cash today, lowest point, weeks below the minimum cash, cash at week 13, average weekly burn and runway, and how many checks need attention.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      const state = need(); const r = run(state); const h = headline(r); const $ = m(r);
      const lines = [...header(state, r),
        `${state.company?.name || 'Your company'}: 13 weeks from ${shortDate(r.start)}, in ${r.base}.`,
        `Cash today: ${$(h.opening)}`,
        `Lowest point: ${$(h.low.amount)} in week ${h.low.week + 1} (ending ${shortDate(r.weeks[h.low.week].end)})`,
        `Minimum cash you want to keep: ${$(r.minBuffer)}. Weeks below it: ${h.below.length ? h.below.map((w) => w + 1).join(', ') : 'none'}`,
        `Cash at the end of week ${r.weeks.length}: ${$(h.end)}`,
        h.runwayWeeks === null ? 'Money in is higher than money out on average over the 13 weeks.' : `Average weekly burn: ${$(h.burn)}. At that rate, week ${r.weeks.length} cash lasts about ${h.runwayWeeks} more weeks.`,
        `Checks needing attention: ${h.failed}${h.failed ? ' (use explain_checks)' : ''}`,
        '', DISCLAIMER];
      return { text: lines.join('\n'), json: { base: r.base, start: r.start, ...h, minBuffer: r.minBuffer, ending: r.ending.map(Math.round) } };
    },
  },
  {
    name: 'week_detail',
    description: 'Everything going in and out in one forecast week (1 to 13): cash at the start and end, and each item.',
    inputSchema: { type: 'object', properties: { week: { type: 'integer', minimum: 1, maximum: 13, description: 'Week number, 1 to 13' } }, required: ['week'], additionalProperties: false },
    async run({ week }) {
      const state = need(); const r = run(state); const $ = m(r);
      const w = Number(week) - 1;
      if (!(w >= 0 && w < r.weeks.length)) throw new Error(`Week must be between 1 and ${r.weeks.length}.`);
      const evs = r.events.filter((e) => e.week === w && e.category !== 'transfers').sort((a, b) => a.amountBase - b.amountBase);
      const lines = [...header(state, r), `Week ${w + 1}: ${shortDate(r.weeks[w].start)} to ${shortDate(r.weeks[w].end)}, in ${r.base}`,
        `Cash at start: ${$(r.opening[w])}`, `Money in: ${$(r.totals.in[w])}`, `Money out: ${$(r.totals.out[w])}`, `Cash at end: ${$(r.ending[w])}${r.ending[w] < r.minBuffer ? ` (below your minimum of ${$(r.minBuffer)})` : ''}`, ''];
      for (const e of evs) lines.push(`${shortDate(e.date)}  ${label[e.category] || e.category}: ${e.label}  ${$(e.amountBase)}`);
      if (!evs.length) lines.push('Nothing scheduled this week.');
      return { text: lines.join('\n') };
    },
  },
  {
    name: 'what_if',
    description: 'Try changes without saving them and compare the result with the current forecast. Change types: move_bill {supplier, to_week or to_date}; customer_late {customer, days}; add_payment {name, amount, week or date, direction "out" or "in"}; stop_recurring {name}; change_sales {percent}; change_min_cash {amount}. Names match on part of the name.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['changes'],
      properties: {
        changes: {
          type: 'array', minItems: 1,
          items: {
            type: 'object', required: ['type'],
            properties: {
              type: { type: 'string', enum: ['move_bill', 'customer_late', 'add_payment', 'stop_recurring', 'change_sales', 'change_min_cash'] },
              supplier: { type: 'string' }, customer: { type: 'string' }, name: { type: 'string' },
              to_week: { type: 'integer' }, to_date: { type: 'string', description: 'YYYY-MM-DD' }, week: { type: 'integer' }, date: { type: 'string', description: 'YYYY-MM-DD' },
              days: { type: 'number' }, amount: { type: 'number' }, percent: { type: 'number' }, direction: { type: 'string', enum: ['out', 'in'] },
            },
          },
        },
      },
    },
    async run({ changes }) {
      const state = need(); const before = run(state); const $ = m(before);
      const s = JSON.parse(JSON.stringify(state));
      const did = changes.map((c) => applyChange(s, before, c));
      const after = run(s); const a = headline(after); const b = headline(before);
      const row = (n, x, y) => `${n}: ${x} -> ${y}`;
      const lines = [...header(state, before), 'What if (not saved):', ...did.map((d) => `- ${d}`), '',
        row('Lowest point', `${$(b.low.amount)} (week ${b.low.week + 1})`, `${$(a.low.amount)} (week ${a.low.week + 1})`),
        row('Weeks below minimum cash', b.below.length ? b.below.map((w) => w + 1).join(', ') : 'none', a.below.length ? a.below.map((w) => w + 1).join(', ') : 'none'),
        row(`Cash at week ${after.weeks.length}`, $(b.end), $(a.end)),
        '', 'Cash at the end of each week that changes:',
        ...(() => {
          const ch = after.ending.map((v, w) => [w, before.ending[w], v]).filter(([, x, y]) => Math.abs(x - y) >= 1);
          return ch.length ? ch.map(([w, x, y]) => `Week ${w + 1}: ${$(x)} -> ${$(y)} (${y >= x ? 'up' : 'down'} ${$(Math.abs(y - x))})${y < after.minBuffer ? ', below your minimum' : ''}`) : ['No week changes.'];
        })(),
        ...(after.plan && s.plan?.enabled !== false ? ['', 'The automatic plan re-times overdue invoices and delayable bills around these changes, so weeks other than the changed ones can move too.'] : []),
        '', 'To keep a change, make it in the app (Timing board or Setup).', DISCLAIMER];
      return { text: lines.join('\n'), json: { before: { low: b.low, below: b.below, ending: before.ending.map(Math.round) }, after: { low: a.low, below: a.below, ending: after.ending.map(Math.round) } } };
    },
  },
  {
    name: 'explain_checks',
    description: 'Every forecast check that needs attention, in plain English, with what to do about it. Also says if the founder still has to choose which bills get delayed first.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      const state = need(); const r = run(state);
      const bad = (r.checks || []).filter((c) => !c.ok);
      const lines = [...header(state, r)];
      if (!bad.length) lines.push(`All ${(r.checks || []).length} checks pass.`);
      for (const c of bad) lines.push(`- ${c.title}: ${c.detail}${c.fix ? ` What to do: ${c.fix}` : ''}`);
      if (r.plan && !r.plan.orderChosen) lines.push('', `Not chosen yet: which bills the automatic plan delays first when cash runs short. Options: ${Object.values(DELAY_ORDERS).join('; ')}. Ask the founder, then use choose_delay_order.`);
      lines.push('', DISCLAIMER);
      return { text: lines.join('\n') };
    },
  },
  {
    name: 'choose_delay_order',
    description: 'Save the founder\'s choice of which supplier bills the automatic plan delays first when cash would dip below the minimum: largest, smallest or newest (least overdue). Only call after the founder has chosen.',
    inputSchema: { type: 'object', properties: { order: { type: 'string', enum: Object.keys(DELAY_ORDERS) } }, required: ['order'], additionalProperties: false },
    async run({ order }) {
      const state = need();
      if (!DELAY_ORDERS[order]) throw new Error('Order must be largest, smallest or newest.');
      state.plan = { ...(state.plan || {}), delayOrder: order };
      state.updatedAt = new Date().toISOString();
      saveState(state);
      return { text: `Saved: ${DELAY_ORDERS[order]}.` };
    },
  },
  {
    name: 'refresh_data',
    description: 'Refresh the forecast from the connected accounting system (QuickBooks, Xero, NetSuite or Sage Intacct) and Stripe, so it uses today\'s balances, invoices and bills.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      const state = need();
      const sec = loadSecrets();
      const out = [];
      if (state.source === 'quickbooks' && sec.qbo) out.push(...(await syncQuickBooks()).summary);
      else if (state.source === 'xero' && sec.xero) out.push(...(await syncXero()).summary);
      else if (state.source === 'netsuite' && sec.netsuite) out.push(...(await syncNetSuite()).summary);
      else if (state.source === 'intacct' && sec.intacct) out.push(...(await syncIntacct()).summary);
      if (sec.stripe && loadState()?.connections?.stripe) out.push(...(await syncStripe()).summary);
      if (!out.length) return { text: 'Nothing is connected to refresh from. Upload new files in the app (start_app), or connect QuickBooks, Xero, NetSuite, Sage Intacct or Stripe there.' };
      return { text: ['Refreshed.', ...out.map((x) => `- ${x}`)].join('\n') };
    },
  },
  {
    name: 'brand_app',
    description: 'Brand the Cash Flow Forecast app with the company\'s own logo and colors, or check whether it is branded. With no arguments it reports the current branding. Give logo_path (a PNG, JPG, WebP or SVG file on this computer) and, if the founder knows them, hex colors for the top bar, accent and second color; without colors they are picked from the logo when the app next opens. decline: true records that the founder does not want branding, so the app stops asking. reset: true goes back to the standard look.',
    inputSchema: {
      type: 'object',
      properties: {
        logo_path: { type: 'string', description: 'Path to the logo file on this computer.' },
        bar: { type: 'string', description: 'Hex color for the top bar behind the logo and tabs, such as #0B2545.' },
        accent: { type: 'string', description: 'Hex color for buttons, the current tab, the cash line and money out.' },
        second: { type: 'string', description: 'Hex color for money in on the charts.' },
        decline: { type: 'boolean', description: 'The founder does not want the app branded.' },
        reset: { type: 'boolean', description: 'Remove the logo and colors.' },
      },
      additionalProperties: false,
    },
    async run({ logo_path: lp, bar, accent, second, decline, reset } = {}) {
      const dir = dataDir();
      if (reset) { resetBrand(dir); return { text: 'Branding removed. The app is back to the standard look. Refresh the app page to see it.' }; }
      if (decline) { saveBrand(dir, { dismissed: true }); return { text: 'Noted: no branding. The app will not ask again. The founder can still add a logo later in Setup, Branding.' }; }
      const colors = { bar, accent, second };
      const hasColors = Object.values(colors).some(Boolean);
      if (!lp && !hasColors) {
        const b = publicBrand(dir);
        if (!b.on) return { text: b.dismissed ? 'Not branded. The founder said no to branding before; do not ask again unless they bring it up.' : 'Not branded yet. Ask the founder once whether they would like the app to carry their logo and brand colors.' };
        const c = resolveBrand(b.colors || {}).colors;
        return { text: `Branded${b.hasLogo ? ' with their logo' : ''}. Top bar ${c.bar}, accent ${c.accent}, second color ${c.second}.${b.autoColors ? ' Colors will be picked from the logo when the app next opens.' : ''} Change anything in the app under Setup, Branding.` };
      }
      const patch = {};
      if (lp) {
        const file = path.resolve(String(lp).replace(/^~(?=$|[\\/])/, os.homedir()));
        const type = LOGO_TYPES[path.extname(file).slice(1).toLowerCase()];
        if (!type) throw new Error('The logo must be a PNG, JPG, WebP or SVG file.');
        if (!fs.existsSync(file)) throw new Error(`No file at ${file}.`);
        patch.logo = { type, data: fs.readFileSync(file) };
      }
      if (hasColors) patch.colors = colors;
      else if (lp && !loadBrand(dir).colors) patch.autoColors = true;
      saveBrand(dir, patch);
      const lines = ['Saved.'];
      if (lp) lines.push(patch.autoColors ? 'Logo added. The app will pick its colors from the logo the next time it opens.' : 'Logo added.');
      if (hasColors) {
        const r = resolveBrand(loadBrand(dir).colors || {});
        lines.push(`Colors: top bar ${r.colors.bar}, accent ${r.colors.accent}, second color ${r.colors.second}.`);
        lines.push(...r.notes);
      }
      lines.push('Open the app with start_app, or refresh the page if it is open. Everything can be changed under Setup, Branding.');
      return { text: lines.join('\n') };
    },
  },
  {
    name: 'export_excel',
    description: 'Save the forecast as an Excel workbook with live formulas (forecast, every item, open invoices, open bills, accounts) and return where it was saved.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Optional folder or .xlsx file path. Default: the Downloads folder.' } }, additionalProperties: false },
    async run({ path: p } = {}) {
      const state = need(); const today = todayLocal(); const r = run(state, today);
      const name = `${String(state.company?.name || 'cash').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'cash'}-13-week-forecast-${today}.xlsx`;
      const downloads = path.join(os.homedir(), 'Downloads');
      let file = p ? path.resolve(p.replace(/^~(?=$|[\\/])/, os.homedir())) : path.join(fs.existsSync(downloads) ? downloads : dataDir(), name);
      if (!/\.xlsx$/i.test(file)) file = path.join(file, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buildWorkbook(state, r, { today }));
      return { text: `Saved ${file}` };
    },
  },
];

