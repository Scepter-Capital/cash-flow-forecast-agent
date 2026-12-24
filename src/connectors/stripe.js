// Stripe connector. Uses a restricted, read-only API key that the founder
// creates in their own Stripe dashboard and pastes into the app. The key stays
// on this computer. Reads the Stripe balance, recent balance activity and the
// payout delay, so money waiting in Stripe and its payout timing show up in
// the forecast. Nothing is ever changed in Stripe.

import { addDays } from '../engine/dates.js';

const API = () => (process.env.CFF_STRIPE_API || 'https://api.stripe.com').replace(/\/$/, '');
const HISTORY_DAYS = 120;
const MAX_PAGES = 100; // 10,000 balance entries

// Currencies Stripe counts in whole units, not cents.
const ZERO_DECIMAL = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf']);
const units = (amount, ccy) => (ZERO_DECIMAL.has(String(ccy).toLowerCase()) ? Number(amount) : Number(amount) / 100);
const n2 = (x) => Math.round(Number(x || 0) * 100) / 100;

export function checkKey(key) {
  const k = String(key || '').trim();
  if (/^sk_(live|test)_/.test(k)) return 'That is a secret key with full access. Create a restricted key with read-only access instead (see the steps).';
  if (!/^rk_(live|test)_[A-Za-z0-9]{10,}$/.test(k)) return 'That does not look like a Stripe restricted key. It starts with rk_live_.';
  return '';
}

async function get(key, path, params = {}) {
  const q = new URLSearchParams(params);
  let r;
  try {
    r = await fetch(`${API()}/v1${path}${q.size ? `?${q}` : ''}`, {
      headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': '2024-06-20' },
      signal: AbortSignal.timeout(20000),
    });
  } catch { throw new Error('Stripe is not reachable. Check your internet connection and try again.'); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error('Stripe did not accept the key. Check it was copied in full, or create a new restricted key.');
  if (r.status === 403) throw new Error(`The Stripe key needs read access to ${path.includes('balance_transactions') ? 'Balance transactions' : path.includes('balance') ? 'Balance' : 'this data'}. Edit the key in Stripe and allow Read.`);
  if (!r.ok) throw new Error(j.error?.message || `Stripe returned ${r.status}`);
  return j;
}

const SALE = new Set(['charge', 'payment']);
const label = (t) => (SALE.has(t.type) ? 'Stripe sales (after fees)'
  : t.type === 'payout' ? 'Stripe payout'
    : t.type === 'refund' || t.type === 'payment_refund' ? 'Stripe refund'
      : /dispute/.test(t.type) ? 'Stripe dispute'
        : t.type === 'stripe_fee' || /fee/.test(t.type) ? 'Stripe fees'
          : `Stripe ${String(t.type).replace(/_/g, ' ')}`);

// Same shape as an uploaded bank file, one per currency, so the shared import
// rules apply. Sales are counted after Stripe's fees; payouts are transfers.
export function toImports({ account, balance, transactions }) {
  const byCcy = {};
  const add = (ccy) => (byCcy[ccy] ||= { balance: 0, items: [] });
  for (const b of [...(balance.available || []), ...(balance.pending || [])]) add(b.currency.toUpperCase()).balance += units(b.amount, b.currency);
  for (const t of transactions) {
    const ccy = t.currency.toUpperCase();
    const date = new Date(t.created * 1000).toISOString().slice(0, 10);
    const amount = n2(units(SALE.has(t.type) ? t.net : t.amount, t.currency));
    if (amount) add(ccy).items.push({ date, amount, description: label(t) });
  }
  const delay = Number(account?.settings?.payouts?.schedule?.delay_days);
  const name = account?.settings?.dashboard?.display_name || account?.business_profile?.name || '';
  const files = Object.entries(byCcy).map(([ccy, x]) => ({
    kind: 'bank', currency: ccy, items: x.items,
    newAccount: { id: `stripe-${ccy.toLowerCase()}`, name: Object.keys(byCcy).length > 1 ? `Stripe (${ccy})` : 'Stripe', currency: ccy, balance: n2(x.balance), type: 'processor', processor: 'stripe', payoutLagDays: Number.isFinite(delay) && delay > 0 ? delay : 2 },
  }));
  return { name, files };
}

export async function pull(key, today) {
  const since = Math.floor(new Date(`${addDays(today, -HISTORY_DAYS)}T00:00:00Z`).getTime() / 1000);
  const balance = await get(key, '/balance');
  const transactions = [];
  let after = null;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await get(key, '/balance_transactions', { limit: '100', 'created[gte]': String(since), ...(after ? { starting_after: after } : {}) });
    transactions.push(...(page.data || []));
    if (!page.has_more || !page.data?.length) break;
    after = page.data[page.data.length - 1].id;
  }
  // The payout delay is a nice-to-have: restricted keys may not read it.
  const account = await get(key, '/account').catch(() => null);
  return toImports({ account, balance, transactions });
}
