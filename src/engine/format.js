// Number and date formatting. Negatives use accounting parentheses: (1,250).

const SYMBOLS = { USD: '$', CAD: '$', AUD: '$', NZD: '$', SGD: '$', HKD: '$', MXN: '$', EUR: '€', GBP: '£', JPY: '¥', CNY: '¥', INR: '₹', CHF: '', SEK: '', NOK: '', DKK: '', PLN: '', BRL: 'R$', ZAR: 'R', ILS: '₪', AED: '' };

export function money(n, opts = {}) {
  const v = Number(n) || 0;
  const { ccy, symbol = false, dash = true, decimals = 0 } = opts;
  if (dash && Math.abs(v) < 0.5) return '–';
  const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const sym = symbol && ccy ? (SYMBOLS[ccy] ?? '') : '';
  const body = sym ? `${sym}${s}` : s;
  return v < 0 ? `(${body})` : body;
}

// Short form for headlines: 412K, 1.3M
export function compact(n) {
  const v = Number(n) || 0;
  const a = Math.abs(v);
  let s;
  if (a >= 1e6) s = `${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2).replace(/\.?0+$/, '')}M`;
  else if (a >= 1e3) s = `${Math.round(a / 1e3)}K`;
  else s = String(Math.round(a));
  return v < 0 ? `(${s})` : s;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function shortDate(s) {
  if (!s) return '';
  const m = Number(s.slice(5, 7));
  const d = Number(s.slice(8, 10));
  return `${MONTHS[m - 1]} ${d}`;
}

export function longDate(s) {
  if (!s) return '';
  return `${shortDate(s)}, ${s.slice(0, 4)}`;
}
