#!/usr/bin/env node
// Cash Flow Forecast MCP server. Zero dependencies: speaks MCP (JSON-RPC 2.0,
// newline-delimited) over stdio. Reads the forecast stored on this computer.
// Network calls happen only when refreshing from a connected accounting system.
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { TOOLS } from '../src/tools.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // notifications need no reply
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'cash-flow-forecast', version: pkg.version },
        instructions: 'Tools for a founder\'s 13-week cash flow forecast, which lives on this computer. Start with forecast_summary; use start_app when there is no forecast yet. Show tool text to the user as is. Educational only, never lending, investment or tax advice.',
      });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`);
      try {
        const out = await tool.run(params.arguments || {});
        const content = [];
        if (out.text) content.push({ type: 'text', text: out.text });
        if (out.json) content.push({ type: 'text', text: JSON.stringify(out.json, null, 2) });
        return reply(id, { content });
      } catch (e) {
        return reply(id, { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  handle(msg).catch((e) => { if (msg && msg.id !== undefined) fail(msg.id, -32603, e.message); });
});
