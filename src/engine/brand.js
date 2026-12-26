// Brand colours: checks and the CSS custom properties they drive.
// Pure functions, run the same in Node and in the browser.
//
// A brand has three colours:
//   bar     the top bar behind the logo and tabs
//   accent  buttons, the current tab, the cash line and money out
//   second  money in on the charts
// Text on each colour is picked automatically (ink or white). Colours that
// would be hard to read on a white chart are darkened for the charts only,
// and a second colour too close to the accent falls back to the default blue,
// so money in and money out can always be told apart.

export const DEFAULT_COLORS = { bar: '#0B0B0C', accent: '#E9531F', second: '#2F6F9F' };
const INK = '#0B0B0C';
const WHITE = '#FFFFFF';

export const isHex = (s) => /^#[0-9a-f]{6}$/i.test(String(s || ''));
export const normHex = (s) => {
  let h = String(s || '').trim().replace(/^#?/, '#');
  if (/^#[0-9a-f]{3}$/i.test(h)) h = '#' + h.slice(1).split('').map((c) => c + c).join('');
  return isHex(h) ? h.toUpperCase() : null;
};

const toRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const toHex = (rgb) => '#' + rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const unlin = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function luminance(h) {
  const [r, g, b] = toRgb(h).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
// readable text on a background: ink or white, whichever reads better
export const onColor = (bg) => (contrast(bg, INK) >= contrast(bg, WHITE) ? INK : WHITE);

function oklab(h) {
  const [r, g, b] = toRgb(h).map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function fromOklab([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return toHex([4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(unlin));
}
// perceptual distance, about 0 to 100
export const distance = (a, b) => { const p = oklab(a); const q = oklab(b); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) * 100; };
export const chroma = (h) => { const [, a, b] = oklab(h); return Math.hypot(a, b); };

// darken (keeping the hue) until the colour has `min` contrast with white
export function readableOnWhite(h, min = 3) {
  if (contrast(h, WHITE) >= min) return h;
  const [L, a, b] = oklab(h);
  for (let k = 1; k <= 40; k++) {
    const c = fromOklab([L * (1 - k * 0.02), a, b]);
    if (contrast(c, WHITE) >= min) return c;
  }
  return INK;
}
export const darker = (h, by = 0.12) => { const [L, a, b] = oklab(h); return fromOklab([Math.max(0, L - by), a, b]); };

// Turns stored colours into everything the app uses, with notes on any fix made.
export function resolveBrand(colors = {}) {
  const c = {
    bar: normHex(colors.bar) || DEFAULT_COLORS.bar,
    accent: normHex(colors.accent) || DEFAULT_COLORS.accent,
    second: normHex(colors.second) || DEFAULT_COLORS.second,
  };
  const notes = [];
  const out = readableOnWhite(c.accent);
  if (out !== c.accent) notes.push('Your accent color is light, so the charts use a darker shade of it to stay readable on white.');
  let inn = readableOnWhite(c.second);
  if (inn !== c.second) notes.push('Your second color is light, so the charts use a darker shade of it.');
  if (distance(inn, out) < 15) {
    inn = distance(DEFAULT_COLORS.second, out) >= 15 ? DEFAULT_COLORS.second : INK;
    notes.push('Your second color is too close to your accent to tell money in from money out, so money in stays blue on the charts.');
  }
  const barText = onColor(c.bar);
  // the current-tab underline sits on the bar: if the accent disappears into it, use the bar's text colour
  const tabLine = contrast(c.accent, c.bar) >= 1.6 ? c.accent : barText;
  return {
    colors: c,
    notes,
    vars: {
      '--bar': c.bar,
      '--on-bar': barText,
      '--on-bar-2': barText === WHITE ? 'rgba(255,255,255,.78)' : 'rgba(11,11,12,.72)',
      '--tab-line': tabLine,
      '--orange': c.accent,
      '--orange-d': darker(c.accent),
      '--on-accent': onColor(c.accent),
      '--out': out,
      '--in': inn,
    },
    chart: { out, in: inn },
  };
}
