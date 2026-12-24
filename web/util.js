import { money, compact, shortDate, longDate } from '/engine/format.js';

export { money, compact, shortDate, longDate };

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const CURRENCIES = ['CAD', 'USD', 'EUR', 'GBP', 'AUD', 'NZD', 'CHF', 'JPY', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'MXN', 'BRL', 'INR', 'SGD', 'HKD', 'CNY', 'KRW', 'ZAR', 'ILS', 'AED', 'TRY', 'PHP', 'THB', 'IDR', 'MYR'];

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const uid = (p = 'id') => `${p}-${Math.random().toString(36).slice(2, 9)}`;

// Display a base-currency amount in the chosen units
export function cell(n, units) {
  if (units === 'k') {
    const v = (Number(n) || 0) / 1000;
    if (Math.abs(v) < 0.05) return '–';
    const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    return v < 0 ? `(${s})` : s;
  }
  return money(n);
}

export function ccyAmount(n, ccy, base) {
  return `${money(n, { dash: false })}${ccy && ccy !== base ? ` <span class="ccy">${esc(ccy)}</span>` : ''}`;
}

const tipEl = () => document.getElementById('tip');
export function showTip(html, x, y) {
  const t = tipEl();
  t.innerHTML = html;
  t.hidden = false;
  const r = t.getBoundingClientRect();
  let left = x + 14;
  let top = y + 14;
  if (left + r.width > window.innerWidth - 8) left = x - r.width - 14;
  if (top + r.height > window.innerHeight - 8) top = y - r.height - 14;
  t.style.left = `${left}px`;
  t.style.top = `${top}px`;
}
export function hideTip() { tipEl().hidden = true; }

// Split the 13 weeks into blocks narrow enough to show without sideways scrolling.
// colPx: width one week column needs; fixedPx: label column and padding; extraCols: columns added to the last block (a total).
export function weekBlocks(n, { colPx = 80, fixedPx = 240, extraCols = 0, extraPx = 0, minPer = 3 } = {}) {
  const main = document.getElementById('main');
  const cs = main ? getComputedStyle(main) : null;
  const avail = main ? main.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 4 : 1200;
  colPx += (window.__fitBoost || 0) * 10; // raised by render() if a table still did not fit
  const per = Math.max(minPer, Math.floor((avail - fixedPx) / colPx));
  if (extraPx && n * colPx + fixedPx + extraPx <= avail) return [Array.from({ length: n }, (_, i) => i)];
  if (extraPx) extraCols = Math.ceil(extraPx / colPx);
  let k = Math.ceil((n + extraCols) / per);
  let size = Math.ceil(n / k);
  while (k < n && (size > per || n - size * (k - 1) + extraCols > per)) { k += 1; size = Math.ceil(n / k); }
  const out = [];
  for (let s = 0; s < n; s += size) out.push(Array.from({ length: Math.min(size, n - s) }, (_, i) => s + i));
  return out;
}

// Width a column of formatted numbers needs at the grid's 13px tabular figures:
// digits are about 7.3px, commas, points and brackets about 3.8px, plus cell padding.
export function numColPx(strings, { min = 72, pad = 16 } = {}) {
  const w = (t) => { t = String(t); const d = (t.match(/[0-9]/g) || []).length; return d * 7.3 + (t.length - d) * 3.8; };
  return Math.max(min, Math.ceil(strings.reduce((m, t) => Math.max(m, w(t)), 0) + pad));
}
