// MCP server over stdio, against the sample company in a temporary folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSample } from '../src/sample.js';
import { todayLocal } from '../src/engine/dates.js';

function client(env) {
  const p = spawn(process.execPath, [new URL('../mcp/server.js', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = ''; const waiting = new Map(); let id = 0;
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(m.id)?.(m); } });
  const call = (method, params) => new Promise((res) => { const n = ++id; waiting.set(n, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  const tool = async (name, args = {}) => { const m = await call('tools/call', { name, arguments: args }); return { text: m.result.content[0].text, isError: !!m.result.isError }; };
  return { call, tool, close: () => p.kill() };
}

test('MCP tools answer from the local forecast', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cff-mcp-'));
  const c = client({ CFF_HOME: dir });
  try {
    const init = await c.call('initialize', { protocolVersion: '2025-06-18' });
    assert.equal(init.result.serverInfo.name, 'cash-flow-forecast');
    const list = await c.call('tools/list', {});
    assert.deepEqual(list.result.tools.map((t) => t.name), ['start_app', 'forecast_summary', 'week_detail', 'what_if', 'explain_checks', 'choose_delay_order', 'refresh_data', 'brand_app', 'export_excel']);

    let r = await c.tool('forecast_summary');
    assert.equal(r.isError, true);
    assert.match(r.text, /No forecast yet/);

    const s = buildSample(todayLocal());
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(s));
    r = await c.tool('forecast_summary');
    assert.match(r.text, /sample company/);
    assert.match(r.text, /Lowest point: .* in week \d+/);
    assert.match(r.text, /Educational tool/);

    r = await c.tool('week_detail', { week: 2 });
    assert.match(r.text, /^.*Week 2: /m);
    assert.match(r.text, /Payroll/);

    const bill = s.ap[0];
    r = await c.tool('what_if', { changes: [{ type: 'move_bill', supplier: bill.vendor, to_week: 13 }, { type: 'add_payment', name: 'New hire', amount: 9000, week: 4 }] });
    assert.match(r.text, /not saved/);
    assert.match(r.text, /Lowest point: .* -> /);
    assert.match(r.text, /Week 13: .* -> .*\(down \$9,000\)/, 'shows each week that changes');
    assert.match(r.text, /automatic plan re-times/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'))).ap[0].payDate, bill.payDate, 'what_if does not save');
    r = await c.tool('what_if', { changes: [{ type: 'move_bill', supplier: 'Nobody Inc', to_week: 3 }] });
    assert.equal(r.isError, true);

    r = await c.tool('explain_checks');
    assert.match(r.text, /choose_delay_order|checks pass|What to do/);
    r = await c.tool('choose_delay_order', { order: 'smallest' });
    assert.match(r.text, /Smallest bills first/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'))).plan.delayOrder, 'smallest');

    r = await c.tool('export_excel', { path: dir });
    const file = r.text.replace(/^Saved /, '');
    assert.ok(fs.existsSync(file) && file.endsWith('.xlsx'));
    assert.equal(fs.readFileSync(file).subarray(0, 2).toString(), 'PK');

    r = await c.tool('refresh_data');
    assert.match(r.text, /Nothing is connected/);
  } finally {
    c.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
