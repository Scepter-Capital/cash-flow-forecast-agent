import { resolveBrand, DEFAULT_COLORS, normHex, distance, chroma, luminance, contrast } from '/engine/brand.js';

// Chart colours the views read at render time. Changed in place by applyBrand.
export const pal = { in: DEFAULT_COLORS.second, out: DEFAULT_COLORS.accent, ink: '#0B0B0C', bad: '#B3261E' };

export function applyBrand(brand, companyName) {
  const r = resolveBrand(brand?.colors || {});
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries(r.vars)) root.setProperty(k, v);
  pal.in = r.chart.in; pal.out = r.chart.out;
  const img = document.querySelector('#logo img');
  const icon = document.querySelector('link[rel="icon"]');
  if (brand?.hasLogo) {
    const src = `/api/brand/logo?v=${encodeURIComponent(brand.updatedAt || '')}`;
    img.src = src; img.alt = companyName || 'Company logo';
    img.classList.add('own');
    icon.href = src;
  } else {
    img.src = '/logo.png'; img.alt = 'Scepter Capital';
    img.classList.remove('own');
    icon.href = '/favicon.png';
  }
  document.title = brand?.on && companyName ? `${companyName} · Cash Flow Forecast` : 'Cash Flow Forecast';
  return r;
}

// Suggests the three brand colours from a logo image: the most used strong
// colour becomes the accent, the next clearly different one the second colour,
// and the bar is dark or light so the logo stands out on it.
export async function colorsFromLogo(src) {
  const im = new Image();
  im.src = src;
  await im.decode();
  const W = 160; const H = Math.max(1, Math.round((im.naturalHeight / im.naturalWidth || 1) * W)) || 80;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(im, 0, 0, W, H);
  const px = g.getImageData(0, 0, W, H).data;
  const buckets = new Map(); let lumSum = 0; let n = 0;
  const hex = (r, gg, b) => '#' + [r, gg, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const k = (px[i] >> 4) << 8 | (px[i + 1] >> 4) << 4 | (px[i + 2] >> 4);
    const bk = buckets.get(k) || { n: 0, r: 0, g: 0, b: 0 };
    bk.n++; bk.r += px[i]; bk.g += px[i + 1]; bk.b += px[i + 2];
    buckets.set(k, bk);
    lumSum += luminance(hex(px[i], px[i + 1], px[i + 2])); n++;
  }
  // each group of similar pixels is represented by its true average colour
  const ranked = [...buckets.values()].sort((a, b) => b.n - a.n).map((x) => hex(Math.round(x.r / x.n), Math.round(x.g / x.n), Math.round(x.b / x.n)));
  const strong = ranked.filter((h) => chroma(h) > 0.06 && luminance(h) > 0.02 && luminance(h) < 0.85);
  const accent = strong[0] || DEFAULT_COLORS.accent;
  const second = strong.find((h) => distance(h, accent) >= 20) || DEFAULT_COLORS.second;
  // a mostly light logo (white text) needs a dark bar; a mostly dark one a light bar
  const avg = n ? lumSum / n : 0.5;
  const dark = ranked.find((h) => luminance(h) < 0.03 && contrast(h, accent) >= 1.6);
  const bar = avg > 0.45 ? (dark || DEFAULT_COLORS.bar) : '#FFFFFF';
  return { bar: normHex(bar), accent: normHex(accent), second: normHex(second) };
}
