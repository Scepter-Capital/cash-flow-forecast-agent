#!/usr/bin/env node
// cash-flow-forecast-agent: starts the local app and opens it in the browser.
//   npx -y github:Scepter-Capital/cash-flow-forecast-agent          start the app
//   npx -y github:Scepter-Capital/cash-flow-forecast-agent --port 5000
//   ... --no-open     do not open a browser
//   ... reset         delete all local data
//   ... check         run the daily alert check once (used by the scheduler)

import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
if (val('--home')) process.env.CFF_HOME = val('--home');

const { start, deleteState, dataDir, runCheck } = await import('../src/server.js');

if (args[0] === 'check') {
  const r = await runCheck();
  console.log(`${r.status}: ${r.detail}`);
  process.exit(r.status === 'error' ? 1 : 0);
}

if (args[0] === 'reset') {
  deleteState();
  console.log(`Deleted ${dataDir()}`);
  process.exit(0);
}

if (flag('--help') || flag('-h')) {
  console.log('Usage: cash-flow-forecast-agent [--port 4813] [--no-open] | reset | check');
  process.exit(0);
}

const { url } = await start({ port: Number(val('--port')) || 4813 });
console.log(`\nCash flow forecast is running at ${url}`);
console.log(`Your data is stored only on this computer, in ${dataDir()}`);
console.log('Press Ctrl+C to stop.\n');

if (!flag('--no-open')) {
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref(); } catch { /* open it yourself */ }
}
