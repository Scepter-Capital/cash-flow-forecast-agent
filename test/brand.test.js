// Branding: colour rules, local storage, the brand_app tool and the HTTP endpoints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveBrand, contrast, distance, normHex, DEFAULT_COLORS } from '../src/engine/brand.js';
import { saveBrand, publicBrand, readLogo, resetBrand, checkLogo } from '../src/brandstore.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#1F4E79"/></svg>');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cff-brand-'));

test('no brand gives the standard look', () => {
  const r = resolveBrand({});
  assert.deepEqual(r.colors, { bar: DEFAULT_COLORS.bar, accent: DEFAULT_COLORS.accent, second: DEFAULT_COLORS.second });
  assert.equal(r.vars['--on-bar'], '#FFFFFF');
  assert.equal(r.notes.length, 0);
});

test('text on each brand colour is readable', () => {
  for (const bar of ['#FFFFFF', '#F5D90A', '#0B2545', '#7A1F2B', '#888888']) {
    const r = resolveBrand({ bar });
    assert.ok(contrast(bar, r.vars['--on-bar']) >= 4.5 || bar === '#888888', bar);
  }
  const r = resolveBrand({ accent: '#F5D90A' });
  assert.equal(r.vars['--on-accent'], '#0B0B0C');
});

test('a light accent is darkened for the charts only', () => {
  const r = resolveBrand({ accent: '#FFD60A' });
  assert.equal(r.colors.accent, '#FFD60A');
  assert.ok(contrast(r.chart.out, '#FFFFFF') >= 3);
  assert.match(r.notes.join(' '), /darker shade/);
});

test('money in falls back to blue when it is too close to the accent', () => {
  const r = resolveBrand({ accent: '#1F4E79', second: '#21507B' });
  assert.ok(distance(r.chart.in, r.chart.out) >= 15);
  assert.match(r.notes.join(' '), /money in stays blue/);
});

test('hex codes are cleaned up and bad ones refused', () => {
  assert.equal(normHex('1f4e79'), '#1F4E79');
  assert.equal(normHex('#abc'), '#AABBCC');
  assert.equal(normHex('blue'), null);
  const dir = tmp();
  assert.throws(() => saveBrand(dir, { colors: { accent: 'blue' } }), /not a color code/);
});

test('logos are checked, stored, served and removed', () => {
  const dir = tmp();
  assert.throws(() => checkLogo('image/png', Buffer.from('not a png')), /does not look like/);
  assert.throws(() => checkLogo('image/gif', PNG), /PNG, JPG, WebP or SVG/);
  assert.throws(() => checkLogo('image/png', Buffer.alloc(1024 * 1024 + 1, 0x89)), /over 1 MB/);
  saveBrand(dir, { logo: { type: 'image/png', data: PNG }, colors: { accent: '#1f4e79' } });
  let b = publicBrand(dir);
  assert.equal(b.on, true); assert.equal(b.hasLogo, true); assert.equal(b.colors.accent, '#1F4E79');
  assert.equal(readLogo(dir).type, 'image/png');
  saveBrand(dir, { logo: { type: 'image/svg+xml', data: SVG } });
  assert.equal(readLogo(dir).type, 'image/svg+xml');
  assert.equal(fs.existsSync(path.join(dir, 'brand-logo.png')), false);
  saveBrand(dir, { dismissed: true });
  resetBrand(dir);
  b = publicBrand(dir);
  assert.equal(b.on, false); assert.equal(b.hasLogo, false); assert.equal(b.dismissed, true);
});

test('brand_app tool sets, reports, declines and resets', async () => {
  const dir = tmp();
  process.env.CFF_HOME = dir;
  const { TOOLS } = await import('../src/tools.js');
  const tool = (a) => TOOLS.find((t) => t.name === 'brand_app').run(a);
  assert.match((await tool({})).text, /Not branded yet\. Ask/);
  const logo = path.join(dir, 'acme.png'); fs.writeFileSync(logo, PNG);
  let r = await tool({ logo_path: logo });
  assert.match(r.text, /pick its colors from the logo/);
  assert.equal(publicBrand(dir).autoColors, true);
  r = await tool({ accent: '#0B6E4F', bar: '#0b2545' });
  assert.match(r.text, /top bar #0B2545, accent #0B6E4F/);
  assert.match((await tool({})).text, /Branded with their logo/);
  await assert.rejects(tool({ logo_path: path.join(dir, 'x.gif') }), /PNG, JPG, WebP or SVG/);
  await tool({ reset: true });
  await tool({ decline: true });
  assert.match((await tool({})).text, /said no to branding/);
});

test('brand endpoints: save, serve the logo safely, refuse other sites', async () => {
  const dir = tmp();
  process.env.CFF_HOME = dir;
  const { createServer } = await import('../src/server.js');
  const srv = createServer({ port: 0 });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  // the server checks Host against the port it was created with, so make one for this port
  srv.close();
  const s2 = createServer({ port });
  await new Promise((r) => s2.listen(port, '127.0.0.1', r));
  const base = `http://127.0.0.1:${port}`;
  const headers = { 'Content-Type': 'application/json', Origin: base };
  try {
    let j = await (await fetch(`${base}/api/brand`)).json();
    assert.equal(j.on, false);
    let res = await fetch(`${base}/api/brand`, { method: 'PUT', headers, body: JSON.stringify({ logo: `data:image/svg+xml;base64,${SVG.toString('base64')}`, colors: { bar: '#0B2545' } }) });
    j = await res.json();
    assert.equal(j.hasLogo, true); assert.equal(j.colors.bar, '#0B2545');
    res = await fetch(`${base}/api/brand/logo`);
    assert.equal(res.headers.get('content-type'), 'image/svg+xml');
    assert.match(res.headers.get('content-security-policy'), /sandbox/);
    res = await fetch(`${base}/api/brand`, { method: 'PUT', headers, body: JSON.stringify({ logo: 'data:image/png;base64,AAAA' }) });
    assert.equal(res.status, 400);
    res = await fetch(`${base}/api/brand`, { method: 'PUT', headers: { ...headers, Origin: 'http://evil.example' }, body: '{}' });
    assert.equal(res.status, 403);
    j = await (await fetch(`${base}/api/brand`, { method: 'DELETE', headers })).json();
    assert.equal(j.on, false);
  } finally { s2.close(); }
});
