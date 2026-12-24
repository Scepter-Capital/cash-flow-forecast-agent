// Daily background check: runs `cff check` once a day so the shortfall email
// still goes out when the app is closed. Uses the computer's own scheduler
// (Windows Task Scheduler, macOS launchd, cron on Linux). No admin rights.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const TASK = 'Cash Flow Forecast daily check';
const LABEL = 'net.sceptercapital.cash-flow-check';
const MARK = '# cash-flow-forecast-agent daily check';
export const HOUR = 7;

const run = (cmd, args, input) => new Promise((resolve) => {
  const p = execFile(cmd, args, { windowsHide: true, timeout: 20000 }, (err, stdout, stderr) => resolve({ ok: !err, code: err?.code ?? 0, stdout: String(stdout), stderr: String(stderr) }));
  if (input != null) { p.stdin.write(input); p.stdin.end(); }
});

export function command(home) {
  return { node: process.execPath, script: path.join(ROOT, 'bin', 'cff.js'), args: ['check', '--home', home] };
}

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const vbsQ = (s) => `""${String(s).replace(/"/g, '')}""`;

// Windows: a hidden launcher (no console window flashes) and a task that
// also runs when the computer was off at 7am.
export function windowsFiles(home) {
  const c = command(home);
  const vbs = `CreateObject("WScript.Shell").Run "${[c.node, c.script, ...c.args].map(vbsQ).join(' ')}", 0, False\r\n`;
  const launcher = path.join(home, 'daily-check.vbs');
  const start = new Date(); start.setHours(HOUR, 0, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  const at = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}T${pad(HOUR)}:00:00`;
  const xml = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Checks the 13-week cash forecast and emails the people you chose if cash will fall below your buffer.</Description></RegistrationInfo>
  <Triggers><CalendarTrigger><StartBoundary>${at}</StartBoundary><Enabled>true</Enabled><ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay></CalendarTrigger></Triggers>
  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>true</RunOnlyIfNetworkAvailable>
    <ExecutionTimeLimit>PT10M</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author"><Exec><Command>wscript.exe</Command><Arguments>"${xmlEsc(launcher)}"</Arguments></Exec></Actions>
</Task>
`;
  return { vbs, launcher, xml, xmlPath: path.join(home, 'daily-check.xml') };
}

export function macPlist(home) {
  const c = command(home);
  const s = (x) => `<string>${xmlEsc(x)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${s(LABEL)}
  <key>ProgramArguments</key><array>${[c.node, c.script, ...c.args].map(s).join('')}</array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${HOUR}</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardErrorPath</key>${s(path.join(home, 'daily-check.err.log'))}
</dict></plist>
`;
}
const plistPath = () => path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);

export function cronLine(home) {
  const c = command(home);
  const q = (x) => `'${String(x).replace(/'/g, "'\\''")}'`;
  return `0 ${HOUR} * * * ${[c.node, c.script, ...c.args].map(q).join(' ')} ${MARK}`;
}

export async function status() {
  if (process.platform === 'win32') return (await run('schtasks', ['/Query', '/TN', TASK])).ok;
  if (process.platform === 'darwin') return fs.existsSync(plistPath());
  const r = await run('crontab', ['-l']);
  return r.ok && r.stdout.includes(MARK);
}

export async function turnOn(home) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    const f = windowsFiles(home);
    fs.writeFileSync(f.launcher, f.vbs);
    fs.writeFileSync(f.xmlPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(f.xml, 'utf16le')]));
    const r = await run('schtasks', ['/Create', '/TN', TASK, '/XML', f.xmlPath, '/F']);
    fs.rmSync(f.xmlPath, { force: true });
    if (!r.ok) throw new Error((r.stderr || r.stdout).trim() || 'Task Scheduler refused the task.');
    return true;
  }
  if (process.platform === 'darwin') {
    const p = plistPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, macPlist(home));
    const uid = process.getuid?.();
    const r = await run('launchctl', ['bootstrap', `gui/${uid}`, p]);
    if (!r.ok) await run('launchctl', ['load', '-w', p]);
    return true;
  }
  const cur = await run('crontab', ['-l']);
  const lines = (cur.ok ? cur.stdout : '').split('\n').filter((l) => l && !l.includes(MARK));
  lines.push(cronLine(home));
  const r = await run('crontab', ['-'], `${lines.join('\n')}\n`);
  if (!r.ok) throw new Error(r.stderr.trim() || 'Could not add the daily check to cron.');
  return true;
}

export async function turnOff(home) {
  if (process.platform === 'win32') {
    if (await status()) {
      const r = await run('schtasks', ['/Delete', '/TN', TASK, '/F']);
      if (!r.ok) throw new Error((r.stderr || r.stdout).trim());
    }
    fs.rmSync(path.join(home, 'daily-check.vbs'), { force: true });
    return false;
  }
  if (process.platform === 'darwin') {
    const p = plistPath();
    const uid = process.getuid?.();
    const r = await run('launchctl', ['bootout', `gui/${uid}`, p]);
    if (!r.ok) await run('launchctl', ['unload', '-w', p]);
    fs.rmSync(p, { force: true });
    return false;
  }
  const cur = await run('crontab', ['-l']);
  if (cur.ok && cur.stdout.includes(MARK)) {
    const lines = cur.stdout.split('\n').filter((l) => l && !l.includes(MARK));
    await run('crontab', ['-'], lines.length ? `${lines.join('\n')}\n` : '');
  }
  return false;
}
