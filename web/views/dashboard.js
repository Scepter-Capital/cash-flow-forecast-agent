import { esc, money, compact, shortDate, showTip, hideTip } from '../util.js';
import { ROWS } from '/engine/forecast.js';
import { pal } from '../brand.js';
import { AGE_BUCKETS, ageBucket, fxRate, customerTotals, href } from './detail.js';

const W = 760;

function niceTicks(min, max, n = 5) {
  const span = max - min || Math.abs(max) || 1;
  const raw = span / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const t = [];
  for (let v = lo; v <= hi + step / 2; v += step) t.push(Math.round(v));
  if (t.length < 2) t.push(Math.round(lo + step));
  return t;
}

// path for a bar with 4px rounded corners on the data end only
function bar(x, y0, y1, w, r = 4) {
  const up = y1 < y0;
  const h = Math.abs(y1 - y0);
  const rr = Math.min(r, h, w / 2);
  if (h < 0.5) return '';
  if (up) return `M${x},${y0}V${y1 + rr}Q${x},${y1} ${x + rr},${y1}H${x + w - rr}Q${x + w},${y1} ${x + w},${y1 + rr}V${y0}Z`;
  return `M${x},${y0}V${y1 - rr}Q${x},${y1} ${x + rr},${y1}H${x + w - rr}Q${x + w},${y1} ${x + w},${y1 - rr}V${y0}Z`;
}


// Data labels never touch the line, the dots, the buffer line, the axis labels or each other.
// Tries spots around the point in order and takes the first clear one.
const textW = (t, size = 11, bold = false) => t.length * size * (bold ? 0.6 : 0.56) + 2;
function segHitsBox(a, b, x0, y0, x1, y1) {
  const inside = (p) => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
  if (inside(a) || inside(b)) return true;
  const cross = (p, q, r, s2) => {
    const d = (q[0] - p[0]) * (s2[1] - r[1]) - (q[1] - p[1]) * (s2[0] - r[0]);
    if (!d) return false;
    const t = ((r[0] - p[0]) * (s2[1] - r[1]) - (r[1] - p[1]) * (s2[0] - r[0])) / d;
    const u = ((r[0] - p[0]) * (q[1] - p[1]) - (r[1] - p[1]) * (q[0] - p[0])) / d;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1;
  };
  const c = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return c.some((p, i) => cross(a, b, p, c[(i + 1) % 4]));
}
function placeLabel(text, px, py, { segs = [], dots = [], taken = [], bounds, size = 11, bold = false }) {
  const w = textW(text, size, bold); const h = size + 2; const pad = 3;
  // candidate spots, nearest first: beside the point, then above and below, stepping further out
  const spots = [[10, 4, 'start'], [-10, 4, 'end']];
  for (const dy of [-14, 20, -22, 30, -30, 42, -40, -50, 56, -62, -76, -92]) for (const dx of [0, -24, 24, -48, 48, -72, 72]) spots.push([dx, dy, 'middle']);
  for (const dy of [-10, 16, -24, 28]) for (const dx of [12, 24]) spots.push([dx, dy, 'start'], [-dx, dy, 'end']);
  spots.sort((a, b) => Math.hypot(a[0], a[1] - 4) - Math.hypot(b[0], b[1] - 4));
  let best = null;
  for (const [dx, dy, anchor] of spots) {
    const tx = px + dx; const ty = py + dy; // text baseline
    const x0 = anchor === 'middle' ? tx - w / 2 : anchor === 'start' ? tx : tx - w;
    const box = [x0 - pad, ty - h + 2 - pad, x0 + w + pad, ty + 2 + pad];
    let bad = 0;
    if (box[0] < bounds.x0 || box[2] > bounds.x1 || box[1] < bounds.y0 || box[3] > bounds.y1) bad += 100;
    for (const [a, b] of segs) if (segHitsBox(a, b, ...box)) bad += 10;
    for (const [cx, cy, r] of dots) if (cx + r > box[0] && cx - r < box[2] && cy + r > box[1] && cy - r < box[3]) bad += 10;
    for (const t of taken) if (t[0] < box[2] && t[2] > box[0] && t[1] < box[3] && t[3] > box[1]) bad += 10;
    if (!bad) { taken.push(box); return { x: tx, y: ty, anchor }; }
    if (!best || bad < best.bad) best = { x: tx, y: ty, anchor, bad, box };
  }
  taken.push(best.box);
  return best;
}
const label = (p, text, { bold = false } = {}) => `<text x="${p.x.toFixed(1)}" y="${p.y.toFixed(1)}" text-anchor="${p.anchor}" font-size="11" ${bold ? 'font-weight="700"' : ''} fill="#0B0B0C" font-family="system-ui" stroke="#fff" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${esc(text)}</text>`;

function cashChart(r) {
  const H = 270; const m = { l: 62, r: 70, t: 18, b: 36 };
  const vals = r.ending;
  const lo = Math.min(...vals, r.minBuffer, 0);
  // keep a real range when every week is the same (e.g. a new company with no cash yet)
  const hi = Math.max(Math.max(...vals, r.minBuffer) * 1.08, lo + 1000);
  const ticks = niceTicks(lo, hi);
  const y = (v) => m.t + (H - m.t - m.b) * (1 - (v - ticks[0]) / (ticks[ticks.length - 1] - ticks[0]));
  const step = (W - m.l - m.r) / (vals.length - 1);
  const x = (i) => m.l + i * step;
  const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const yb = y(r.minBuffer);
  const lowI = r.low.week;
  // obstacles for data labels: the cash line, the buffer line, every dot
  const P = vals.map((v, i) => [x(i), y(v)]);
  const segs = P.slice(1).map((p, i) => [P[i], p]);
  if (r.minBuffer > 0) segs.push([[m.l, yb], [W - m.r, yb]]);
  const dots = P.map(([cx, cy]) => [cx, cy, 7]);
  const opts = { segs, dots, taken: [], bounds: { x0: m.l + 2, x1: W - 2, y0: 0, y1: y(ticks[0]) - 1 } };
  const last = vals.length - 1;
  let labels = label(placeLabel(`Low ${compact(vals[lowI])}`, P[lowI][0], P[lowI][1], { ...opts, bold: true }), `Low ${compact(vals[lowI])}`, { bold: true });
  if (lowI !== last) labels += label(placeLabel('Cash', P[last][0], P[last][1], opts), 'Cash');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Cash at the end of each week against your minimum buffer. Lowest point ${esc(money(r.low.amount))} in week ${lowI + 1}.">
    <g class="grid">${ticks.map((t) => `<line x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}"/>`).join('')}</g>
    <g class="axis">${ticks.map((t) => `<text x="${m.l - 8}" y="${y(t) + 4}" text-anchor="end">${compact(t)}</text>`).join('')}
      ${vals.map((_, i) => `<text x="${x(i)}" y="${H - m.b + 18}" text-anchor="middle">${shortDate(r.weeks[i].end)}</text>`).join('')}</g>
    ${r.minBuffer > 0 ? `<rect x="${m.l}" y="${yb}" width="${W - m.l - m.r}" height="${Math.max(0, y(ticks[0]) - yb)}" fill="#B3261E" opacity="0.05"/>
    <line x1="${m.l}" x2="${W - m.r}" y1="${yb}" y2="${yb}" stroke="#0B0B0C" stroke-width="1.5" stroke-dasharray="5 4"/>
` : ''}
    ${ticks[0] < 0 ? `<line class="zero" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>` : ''}
    <polyline points="${pts}" fill="none" stroke="${pal.out}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    ${vals.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="4" fill="${v < r.minBuffer ? pal.bad : pal.out}" stroke="#fff" stroke-width="2"/>`).join('')}
    ${labels}
    <line class="xh" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" stroke="#0B0B0C" stroke-width="1" opacity="0"/>
    ${vals.map((v, i) => `<a href="#week-${i + 1}" aria-label="Week ${i + 1}: cash at end ${esc(money(v))}. Open week detail."><rect class="hit" data-i="${i}" data-x="${x(i)}" x="${x(i) - step / 2}" y="${m.t}" width="${step}" height="${H - m.t - m.b}" fill="transparent"/></a>`).join('')}
  </svg>`;
}

function flowChart(r) {
  const H = 250; const m = { l: 62, r: 16, t: 14, b: 36 };
  const ins = r.totals.in; const outs = r.totals.out;
  const hi = Math.max(...ins, 1); const lo = Math.min(...outs, -1);
  const ticks = niceTicks(lo, hi);
  const y = (v) => m.t + (H - m.t - m.b) * (1 - (v - ticks[0]) / (ticks[ticks.length - 1] - ticks[0]));
  const n = ins.length;
  const step = (W - m.l - m.r) / n;
  const bw = Math.min(26, step * 0.45);
  const y0 = y(0);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Money in and money out each week.">
    <g class="grid">${ticks.map((t) => `<line x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}"/>`).join('')}</g>
    <g class="axis">${ticks.map((t) => `<text x="${m.l - 8}" y="${y(t) + 4}" text-anchor="end">${compact(t)}</text>`).join('')}
      ${ins.map((_, i) => `<text x="${m.l + step * i + step / 2}" y="${H - m.b + 18}" text-anchor="middle">${shortDate(r.weeks[i].end)}</text>`).join('')}</g>
    ${ins.map((v, i) => {
      const cx = m.l + step * i + step / 2;
      return `<path d="${bar(cx - bw / 2, y0 - 1, y(v), bw)}" fill="${pal.in}"/><path d="${bar(cx - bw / 2, y0 + 1, y(outs[i]), bw)}" fill="${pal.out}"/>`;
    }).join('')}
    <line class="zero" x1="${m.l}" x2="${W - m.r}" y1="${y0}" y2="${y0}"/>
    ${ins.map((v, i) => `<a href="#week-${i + 1}/in" aria-label="Week ${i + 1}: money in ${esc(money(v))}. Open week detail."><rect class="hit" data-i="${i}" data-side="in" x="${m.l + step * i}" y="${m.t}" width="${step}" height="${y0 - m.t}" fill="transparent"/></a><a href="#week-${i + 1}/out" aria-label="Week ${i + 1}: money out ${esc(money(outs[i]))}. Open week detail."><rect class="hit" data-i="${i}" data-side="out" x="${m.l + step * i}" y="${y0}" width="${step}" height="${H - m.b - y0}" fill="transparent"/></a>`).join('')}
  </svg>`;
}

// ---------- cash bridge: cash today, each line of the forecast, cash in the last week ----------
const BRIDGE_NAMES = {
  ar: 'Customers', newSales: 'New sales', otherIn: 'Other in', draw: 'Credit drawn',
  ap: 'Supplier bills', payroll: 'Payroll', recurring: 'Regular bills', oneTime: 'One-time',
  card: 'Credit cards', tax: 'Sales tax', principal: 'Loan repaid', interest: 'Interest',
};
function bridgeSteps(r) {
  const sum = (k) => r.rows[k].reduce((a, b) => a + b, 0);
  const steps = [{ name: 'Cash today', full: 'Cash today', v: r.opening[0], total: true, href: href('opening') }];
  const inK = ROWS.filter((x) => x.section === 'in').map((x) => x.key);
  const outK = ROWS.filter((x) => x.section === 'out').map((x) => x.key);
  for (const k of [...inK, ...outK]) {
    const v = sum(k);
    if (Math.abs(v) >= 0.5) steps.push({ name: BRIDGE_NAMES[k] || k, full: ROWS.find((x) => x.key === k).label, v, href: href('row', k) });
  }
  const fin = sum('transfers') + sum('fx');
  if (Math.abs(fin) >= 0.5) steps.push({ name: 'Transfers, FX', full: 'Transfers and currency gain / (loss)', v: fin, href: href('row', 'fin') });
  steps.push({ name: `Week ${r.weeks.length}`, full: `Cash at the end of week ${r.weeks.length}`, v: r.ending[r.ending.length - 1], total: true, href: href('ending') });
  return steps;
}
function wrapWords(text, maxW) {
  const out = []; let cur = '';
  for (const w of text.split(' ')) {
    const t = cur ? `${cur} ${w}` : w;
    if (cur && textW(t) > maxW) { out.push(cur); cur = w; } else cur = t;
  }
  if (cur) out.push(cur);
  return out;
}
function bridgeChart(r, steps) {
  const H = 270; const m = { l: 10, r: 10, t: 22, b: 44 };
  let run = 0;
  const segs = steps.map((s) => {
    if (s.total) { run = s.v; return { ...s, a: 0, b: s.v }; }
    const a = run; run += s.v; return { ...s, a, b: run };
  });
  const lo = Math.min(0, ...segs.map((s) => Math.min(s.a, s.b)));
  const hi = Math.max(1000, ...segs.map((s) => Math.max(s.a, s.b)));
  const span = hi - lo || 1;
  // m.t leaves room for labels above the bars; a bar under zero gets 18px more below for its label
  const plotH = H - m.t - m.b - (lo < 0 ? 18 : 0);
  const y = (v) => m.t + plotH * (1 - (v - lo) / span);
  const n = segs.length; const step = (W - m.l - m.r) / n;
  const bw = Math.min(34, step * 0.62);
  const xc = (i) => m.l + step * i + step / 2;
  const y0 = y(0);
  let s = `<line class="zero" x1="${m.l}" x2="${W - m.r}" y1="${y0}" y2="${y0}"/>`;
  let ax = '';
  segs.forEach((g, i) => {
    const top = y(Math.max(g.a, g.b)); const bot = y(Math.min(g.a, g.b));
    const col = g.total ? pal.ink : g.v > 0 ? pal.in : pal.out;
    const h = Math.max(1, bot - top);
    s += `<rect x="${(xc(i) - bw / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${col}"/>`;
    // the value sits clear of its own bar: above it when the bar is above zero, below it when the bar is under zero
    const under = g.total ? g.v < 0 : Math.max(g.a, g.b) <= 0;
    const ly = under ? bot + 15 : top - 6;
    s += label({ x: xc(i), y: ly, anchor: 'middle' }, compact(g.v), { bold: !!g.total });
    wrapWords(g.name, step - 4).slice(0, 2).forEach((w, j) => {
      ax += `<text x="${xc(i).toFixed(1)}" y="${H - m.b + 18 + j * 15}" text-anchor="middle">${esc(w)}</text>`;
    });
  });
  const hits = segs.map((g, i) => `<a href="${g.href}" aria-label="${esc(g.full)}: ${esc(money(g.v))}. See how it is calculated."><rect class="hit" data-b="${i}" x="${(m.l + step * i).toFixed(1)}" y="0" width="${step.toFixed(1)}" height="${H}" fill="transparent"/></a>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Cash bridge from cash today to cash at the end of week ${r.weeks.length}.">
    ${s}<g class="axis">${ax}</g>${hits}
  </svg>`;
}

// ---------- bar rows for the side panels ----------
function barRows(items, sym, { color = pal.in } = {}) {
  const max = Math.max(...items.map((x) => x.v), 0);
  return `<ul class="barrows">${items.map((x) => `<li data-tip="${esc(x.tip || '')}"><a href="${x.href}">
      <span class="br-name">${esc(x.name)}</span>
      <span class="br-bar">${x.v >= 0.5 ? `<i style="width:max(3px, calc((100% - 6.5em) * ${(max ? x.v / max : 0).toFixed(4)}));background:${x.color || color}"></i>` : ''}<span class="num">${money(x.v, sym)}</span></span>
    </a></li>`).join('')}</ul>`;
}

export function render(app) {
  const r = app.result;
  const sym = { ccy: r.base, symbol: true };
  const fxTo = (ccy) => fxRate(app, ccy);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

  // where the money goes: every money-out line over the 13 weeks
  const outs = ROWS.filter((x) => x.section === 'out')
    .map((x) => ({ name: x.label, v: -r.rows[x.key].reduce((a, b) => a + b, 0), href: href('row', x.key) }))
    .filter((x) => x.v >= 0.5).sort((a, b) => b.v - a.v);
  const outTotal = outs.reduce((s, x) => s + x.v, 0);
  outs.forEach((x) => { x.tip = `<b>${esc(x.name)}</b><div class="row"><span>Next ${r.weeks.length} weeks</span><span>${money(x.v, sym)}</span></div><div class="row"><span>Share of money out</span><span>${pct(x.v, outTotal)}%</span></div>`; });

  // who pays you: customer invoices collected inside the forecast
  const custAll = customerTotals(r).map((x) => ({ ...x, href: href('customer', x.name) }));
  const custTotal = custAll.reduce((s, x) => s + x.v, 0);
  const custTop = custAll.slice(0, 5);
  const custRest = custAll.slice(5);
  const custRows = custTop.concat(custRest.length ? [{ name: `${custRest.length} other customer${custRest.length > 1 ? 's' : ''}`, v: custRest.reduce((s, x) => s + x.v, 0), color: `color-mix(in srgb, ${pal.in} 45%, #fff)`, href: href('customer', '*others') }] : []);
  custRows.forEach((x) => { x.tip = `<b>${esc(x.name)}</b><div class="row"><span>Expected in ${r.weeks.length} weeks</span><span>${money(x.v, sym)}</span></div><div class="row"><span>Share of customer payments</span><span>${pct(x.v, custTotal)}%</span></div>`; });
  const top1 = custAll[0];

  // receivables by age: every open invoice, by days past its due date
  const age = AGE_BUCKETS.map((b, i) => ({ name: b.name, color: b.color, v: 0, n: 0, href: href('age', String(i)) }));
  for (const i of r.ar) { const b = age[ageBucket(i, r)]; b.v += Number(i.amount) * fxTo(i.currency); b.n += 1; }
  const arTotal = age.reduce((s, x) => s + x.v, 0);
  const pastDue = arTotal - age[0].v;
  age.forEach((x) => { x.tip = `<b>${esc(x.name)}</b><div class="row"><span>${x.n} invoice${x.n === 1 ? '' : 's'}</span><span>${money(x.v, sym)}</span></div><div class="row"><span>Share of what you are owed</span><span>${pct(x.v, arTotal)}%</span></div>`; });

  const steps = bridgeSteps(r);
  // runway: average weekly operating burn
  const opNet = r.weeks.map((_, w) => r.totals.in[w] - r.rows.draw[w] + r.totals.out[w]);
  const avg = opNet.reduce((a, b) => a + b, 0) / opNet.length;
  const runway = avg < 0 ? Math.floor(r.ending[r.ending.length - 1] / -avg) : null;
  // largest payments
  const map = new Map();
  for (const e of r.events) {
    if (e.amountBase >= 0 || e.category === 'transfers') continue;
    const k = `${e.category}|${e.label}`;
    map.set(k, (map.get(k) || 0) + e.amountBase);
  }
  const top = [...map.entries()].sort((a, b) => a[1] - b[1]).slice(0, 7);
  const needs = r.ar.filter((i) => i.status === 'needsDate');
  const needsT = needs.reduce((s, i) => s + Number(i.amount) * (i.currency === r.base ? 1 : app.state.fxRates?.[i.currency] || 0), 0);

  const p = r.plan;
  let banner = '';
  if (p && p.shortfall.length) {
    const alertsOn = app.state.alerts?.enabled && (app.state.alerts.recipients || []).length;
    banner = `<div class="alert-bar" role="alert">
      <div><b>You will likely need to draw on your credit line.</b> Even after delaying bills, cash falls ${money(p.maxShortfall, sym)} below your buffer by week ${p.shortfall[p.shortfall.length - 1].week + 1}.
      ${p.unusedCredit > 0 ? (p.creditCovers ? `Drawing <b>${money(p.suggestedDraw, sym)}</b> by <b>${shortDate(p.drawBy)}</b> keeps you above it (${money(p.unusedCredit, sym)} unused).` : `Your unused credit (${money(p.unusedCredit, sym)}) is not enough. Talk to your bank.`) : 'There is no unused credit line. Talk to your bank.'}</div>
      <div class="alert-actions"><a class="btn small" href="#week-${p.firstShortWeek + 1}">See week ${p.firstShortWeek + 1}</a>${alertsOn ? `<span class="muted">Email alert goes to ${app.state.alerts.recipients.length} ${app.state.alerts.recipients.length > 1 ? 'people' : 'person'}</span>` : '<a class="btn small ghost" href="#setup" data-jump-to="alerts">Set up email alerts</a>'}</div>
    </div>`;
  }
  const planPanel = p ? `<div class="panel" style="margin-top:16px">
      <h3>Automatic plan</h3>
      <p class="sub">${p.placed.length ? `Placed ${p.placed.length} overdue invoice${p.placed.length > 1 ? 's' : ''} across the 13 weeks.` : 'No overdue invoices to place.'}
      ${p.delayed.length ? `Delayed ${p.delayed.length} bill${p.delayed.length > 1 ? 's' : ''} to protect your buffer:` : 'No bills needed to be delayed.'}</p>
      ${p.delayed.length ? `<ul class="toplist">${p.delayed.slice(0, 5).map((b) => `<li><span>${esc(b.vendor)}</span><span class="num">${b.daysLate} days late</span></li>`).join('')}</ul>` : ''}
      <p class="sub" style="margin-top:8px"><a href="#timing">Review or change on the Timing board</a></p>
    </div>` : '';

  const SRC = { sample: 'Sample data', upload: 'Uploaded files', quickbooks: 'QuickBooks Online', xero: 'Xero', netsuite: 'NetSuite', intacct: 'Sage Intacct' };
  const src = SRC[app.state.source] || '';
  const b = app.brand || {};
  const brandAsk = !b.on && !b.dismissed && app.state.source !== 'sample'
    ? `<div class="banner brand-ask"><span><b>Make it yours.</b> Add your company logo and brand colors to this app. It takes a minute and stays on this computer.</span><span class="banner-actions"><a class="btn small" href="#setup" data-jump-to="brand">Brand the app</a><button class="btn small ghost" data-act="brand-no">No thanks</button></span></div>` : '';
  return `${brandAsk}<div class="section-head"><div><h2 class="h-badge">Dashboard${src ? ` <span class="badge src">${esc(src)}</span>` : ''}</h2><p>Click any bar, point or row to see exactly how the figure is calculated.</p></div></div>
  ${banner}
  <div class="dash">
    <div>
      <div class="panel chart" id="cash-chart">
        <h3>Cash at the end of each week</h3>
        <p class="sub em">All accounts combined, in ${esc(r.base)}.</p>
        <div class="legend"><span><i style="background:${pal.out}"></i>Cash at end of week</span><span><i class="dashline"></i>Minimum buffer, ${money(r.minBuffer, sym)}</span></div>
        ${cashChart(r)}
      </div>
      <div class="panel chart" id="flow-chart" style="margin-top:16px">
        <h3>Money in and money out</h3>
        <div class="legend"><span><i style="background:${pal.in}"></i>Money in</span><span><i style="background:${pal.out}"></i>Money out</span></div>
        ${flowChart(r)}
      </div>
      <div class="panel chart" id="bridge-chart" style="margin-top:16px">
        <h3>Cash bridge, next ${r.weeks.length} weeks</h3>
        <p class="sub em">From cash today to cash at the end of week ${r.weeks.length}, in ${esc(r.base)}.</p>
        <div class="legend"><span><i style="background:${pal.in}"></i>Money in</span><span><i style="background:${pal.out}"></i>Money out</span><span><i style="background:${pal.ink}"></i>Start and end</span></div>
        ${bridgeChart(r, steps)}
      </div>
    </div>
    <div>
      <div class="panel">
        <h3>Runway</h3>
        <p class="sub">${runway === null ? 'Money in is higher than money out over the next 13 weeks on average.' : `At the average weekly burn of ${money(-avg, sym)}, cash at week ${r.weeks.length} would last about <b>${runway} more weeks</b>.`}</p>
        <p class="sub">Leaves out loan drawdowns. Unused credit: ${money(r.undrawn[r.undrawn.length - 1], sym)}. <a href="#accounts">Accounts and credit</a></p>
      </div>
      ${planPanel}
      ${needs.length ? `<div class="panel" style="margin-top:16px"><h3>Overdue invoices to place</h3><p class="sub">${needs.length} invoices worth ${money(needsT, sym)} are not in your cash yet. <a href="#timing">Give them a date</a>.</p></div>` : ''}
      <div class="panel hoverrows" style="margin-top:16px">
        <h3>Where the money goes</h3>
        ${outs.length ? `<p class="sub">${money(outTotal, sym)} going out over the next ${r.weeks.length} weeks.</p>${barRows(outs, sym, { color: pal.out })}` : '<p class="sub">No money going out in the forecast.</p>'}
      </div>
      <div class="panel hoverrows" style="margin-top:16px">
        <h3>Who pays you</h3>
        ${custAll.length ? `<p class="sub">${money(custTotal, sym)} from open invoices over the next ${r.weeks.length} weeks. ${esc(top1.name)} is ${pct(top1.v, custTotal)}% of it${custAll.length > 5 ? `, the top 5 are ${pct(custTop.reduce((a, x) => a + x.v, 0), custTotal)}%` : ''}.</p>${barRows(custRows, sym)}` : '<p class="sub">No customer invoices expected in the forecast.</p>'}
      </div>
      <div class="panel hoverrows" style="margin-top:16px">
        <h3>Receivables by age</h3>
        ${r.ar.length ? `<p class="sub">${money(arTotal, sym)} owed to you. ${pastDue >= 0.5 ? `${money(pastDue, sym)} (${pct(pastDue, arTotal)}%) is past due.` : 'None of it is past due.'}</p>${barRows(age, sym)}` : '<p class="sub">No open customer invoices.</p>'}
      </div>
      <div class="panel" style="margin-top:16px">
        <h3>Largest payments, next 13 weeks</h3>
        <ul class="toplist linked">${top.map(([k, v]) => `<li><a href="${href('payee', k)}"><span>${esc(k.split('|').slice(1).join('|'))}</span><span class="num">${money(v, sym)}</span></a></li>`).join('')}</ul>
      </div>
    </div>
  </div>`;
}

export function bind(app, root) {
  const r = app.result;
  root.querySelector('[data-act="brand-no"]')?.addEventListener('click', () => app.saveBrand({ dismissed: true }));
  root.querySelectorAll('[data-jump-to]').forEach((a) => a.addEventListener('click', () => { app.ui.setupJump = a.dataset.jumpTo; }));
  const sym = { ccy: r.base, symbol: true };
  const cash = root.querySelector('#cash-chart svg');
  const xh = cash.querySelector('.xh');
  cash.querySelectorAll('.hit').forEach((h) => {
    h.addEventListener('mousemove', (e) => {
      const i = Number(h.dataset.i);
      xh.setAttribute('x1', h.dataset.x); xh.setAttribute('x2', h.dataset.x); xh.setAttribute('opacity', '0.35');
      const d = r.ending[i] - r.minBuffer;
      showTip(`<b>Week ${i + 1}, ends ${shortDate(r.weeks[i].end)}</b><div class="row"><span>Cash at end</span><span>${money(r.ending[i], sym)}</span></div><div class="row"><span>${d < 0 ? 'Below' : 'Above'} buffer by</span><span>${money(Math.abs(d), sym)}</span></div><div class="row muted"><span>Click to see the week</span></div>`, e.clientX, e.clientY);
    });
    h.addEventListener('mouseleave', () => { hideTip(); xh.setAttribute('opacity', '0'); });
  });
  const steps = bridgeSteps(r);
  root.querySelectorAll('#bridge-chart .hit').forEach((h) => {
    h.addEventListener('mousemove', (e) => {
      const g = steps[Number(h.dataset.b)];
      showTip(`<b>${esc(g.full)}</b><div class="row"><span>${g.total ? 'Balance' : g.v > 0 ? 'Money in' : 'Money out'}</span><span>${money(g.v, sym)}</span></div><div class="row muted"><span>Click to see how it is calculated</span></div>`, e.clientX, e.clientY);
    });
    h.addEventListener('mouseleave', hideTip);
  });
  root.querySelectorAll('.hoverrows li[data-tip]').forEach((li) => {
    li.addEventListener('mousemove', (e) => showTip(li.dataset.tip, e.clientX, e.clientY));
    li.addEventListener('mouseleave', hideTip);
  });
  root.querySelectorAll('#flow-chart .hit').forEach((h) => {
    h.addEventListener('mousemove', (e) => {
      const i = Number(h.dataset.i);
      showTip(`<b>Week ${i + 1}, ends ${shortDate(r.weeks[i].end)}</b><div class="row"><span>Money in</span><span>${money(r.totals.in[i], sym)}</span></div><div class="row"><span>Money out</span><span>${money(r.totals.out[i], sym)}</span></div>${Math.abs(r.rows.fx[i]) >= 0.5 ? `<div class="row"><span>Currency gain / (loss)</span><span>${money(r.rows.fx[i], sym)}</span></div>` : ''}<div class="row"><span><b>Net change</b></span><span><b>${money(r.net[i], sym)}</b></span></div><div class="row muted"><span>Click to see the week</span></div>`, e.clientX, e.clientY);
    });
    h.addEventListener('mouseleave', hideTip);
  });
}
