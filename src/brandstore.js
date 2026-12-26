// The company's logo and brand colours, stored on this computer next to the
// forecast (brand.json and brand-logo.<ext>). Kept apart from state.json so
// connecting a different system or reloading the sample keeps the branding.
// "Delete everything" removes the whole folder, branding included.

import fs from 'node:fs';
import path from 'node:path';
import { normHex } from './engine/brand.js';

export const LOGO_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml' };
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg' };
export const MAX_LOGO = 1024 * 1024;

const file = (dir) => path.join(dir, 'brand.json');
const logoFile = (dir, type) => path.join(dir, `brand-logo.${EXT[type]}`);

export function loadBrand(dir) {
  try { return JSON.parse(fs.readFileSync(file(dir), 'utf8')); } catch { return {}; }
}
function write(dir, b) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  b.updatedAt = new Date().toISOString();
  fs.writeFileSync(file(dir), JSON.stringify(b, null, 1), { mode: 0o600 });
  return b;
}

// What the browser and the agent see. Never includes file paths.
export function publicBrand(dir) {
  const b = loadBrand(dir);
  const hasLogo = !!(b.logoType && fs.existsSync(logoFile(dir, b.logoType)));
  return {
    on: !!(hasLogo || b.colors),
    hasLogo,
    colors: b.colors || null,
    autoColors: !!b.autoColors,
    dismissed: !!b.dismissed,
    updatedAt: b.updatedAt || null,
  };
}

export function readLogo(dir) {
  const b = loadBrand(dir);
  if (!b.logoType) return null;
  try { return { type: b.logoType, data: fs.readFileSync(logoFile(dir, b.logoType)) }; } catch { return null; }
}

// Checks a logo's bytes really are the image type claimed.
export function checkLogo(type, buf) {
  if (!EXT[type]) throw new Error('The logo must be a PNG, JPG, WebP or SVG file.');
  if (!buf.length) throw new Error('The logo file is empty.');
  if (buf.length > MAX_LOGO) throw new Error('The logo is over 1 MB. Export a smaller version (about 600 pixels wide is plenty).');
  const head = buf.subarray(0, 512).toString('latin1');
  const ok = type === 'image/png' ? buf[0] === 0x89 && head.slice(1, 4) === 'PNG'
    : type === 'image/jpeg' ? buf[0] === 0xff && buf[1] === 0xd8
      : type === 'image/webp' ? head.slice(0, 4) === 'RIFF' && head.slice(8, 12) === 'WEBP'
        : /<svg[\s>]/i.test(buf.subarray(0, 4096).toString('utf8'));
  if (!ok) throw new Error('That file does not look like the image type it says it is.');
}

// Update: { logo: {type, data:Buffer} | null, colors: {...} | null, autoColors, dismissed }
export function saveBrand(dir, patch) {
  const b = loadBrand(dir);
  if (patch.logo === null) {
    if (b.logoType) fs.rmSync(logoFile(dir, b.logoType), { force: true });
    delete b.logoType;
  } else if (patch.logo) {
    checkLogo(patch.logo.type, patch.logo.data);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (b.logoType) fs.rmSync(logoFile(dir, b.logoType), { force: true });
    fs.writeFileSync(logoFile(dir, patch.logo.type), patch.logo.data, { mode: 0o600 });
    b.logoType = patch.logo.type;
  }
  if (patch.colors === null) delete b.colors;
  else if (patch.colors) {
    const c = {};
    for (const k of ['bar', 'accent', 'second']) {
      if (patch.colors[k] == null || patch.colors[k] === '') continue;
      const h = normHex(patch.colors[k]);
      if (!h) throw new Error(`"${patch.colors[k]}" is not a color code. Use a hex code such as #1F4E79.`);
      c[k] = h;
    }
    b.colors = Object.keys(c).length ? { ...(b.colors || {}), ...c } : b.colors;
  }
  if (patch.autoColors != null) b.autoColors = !!patch.autoColors;
  if (patch.dismissed != null) b.dismissed = !!patch.dismissed;
  return write(dir, b);
}

export function resetBrand(dir) {
  const b = loadBrand(dir);
  if (b.logoType) fs.rmSync(logoFile(dir, b.logoType), { force: true });
  fs.rmSync(file(dir), { force: true });
  // keep the "no thanks" answer so the prompt does not come back
  if (b.dismissed) write(dir, { dismissed: true });
}

// "data:image/png;base64,...." -> {type, data}
export function fromDataUrl(s) {
  const m = /^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(s || ''));
  if (!m) throw new Error('The logo could not be read.');
  return { type: m[1].toLowerCase(), data: Buffer.from(m[2], 'base64') };
}
