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
