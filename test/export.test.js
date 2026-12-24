import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { buildSample } from '../src/sample.js';
import { forecast } from '../src/engine/forecast.js';
import { buildWorkbook } from '../src/export.js';

// read the zip back (central directory) to check the parts
function unzip(buf) {
  const out = {};
  let p = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const n = buf.readUInt16LE(p + 10); let c = buf.readUInt32LE(p + 16);
  for (let i = 0; i < n; i++) {
    const comp = buf.readUInt32LE(c + 20), nl = buf.readUInt16LE(c + 28), el = buf.readUInt16LE(c + 30), cl = buf.readUInt16LE(c + 32), off = buf.readUInt32LE(c + 42);
    const name = buf.toString('utf8', c + 46, c + 46 + nl);
    const lnl = buf.readUInt16LE(off + 26), lel = buf.readUInt16LE(off + 28);
    out[name] = zlib.inflateRawSync(buf.subarray(off + 30 + lnl + lel, off + 30 + lnl + lel + comp)).toString('utf8');
    c += 46 + nl + el + cl;
  }
  return out;
}

test('Excel export: live formulas, all sheets, cached values match the forecast', () => {
  const today = '2026-12-24';
  const s = buildSample(today);
  const r = forecast(s, { today });
  const parts = unzip(buildWorkbook(s, r, { today }));
  assert.match(parts['xl/workbook.xml'], /name="Forecast".*name="Detail".*name="Open invoices".*name="Open bills".*name="Accounts"/);
  const f = parts['xl/worksheets/sheet1.xml'];
  assert.match(f, /<f>SUMIFS\(Detail!\$H\$5:\$H\$\d+,Detail!\$C\$5:\$C\$\d+,\$A\d+,Detail!\$A\$5:\$A\$\d+,1\)<\/f>/);
  assert.ok(f.includes(`<v>${Math.round(r.ending[12] * 100) / 100}</v>`), 'week 13 ending cash is cached');
  assert.match(f, /conditionalFormatting/);
  assert.match(parts['xl/styles.xml'], /#,##0;\(#,##0\)/, 'negatives in parentheses');
  const detailRows = (parts['xl/worksheets/sheet2.xml'].match(/<row /g) || []).length;
  assert.equal(detailRows, 3 + r.events.filter((e) => e.week >= 0 && e.week < 13).length, "title, note, header, then one row per item");
});
