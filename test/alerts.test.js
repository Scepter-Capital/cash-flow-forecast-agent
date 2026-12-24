import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sendMail, isEmail } from '../src/smtp.js';
import { alertFor, shouldSend } from '../src/alerts.js';
import { forecast } from '../src/engine/forecast.js';
import { buildSample } from '../src/sample.js';
import { todayLocal } from '../src/engine/dates.js';

// A tiny fake SMTP server that records the conversation.
function fakeSmtp() {
  const sessions = [];
  const server = net.createServer((sock) => {
    const s = { lines: [], data: '' };
    sessions.push(s);
    let inData = false; let buf = '';
    sock.on('error', () => {}); // clients may hang up without waiting
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; sock.write('250 queued\r\n'); } else s.data += `${line}\n`;
          continue;
        }
        s.lines.push(line);
        if (/^EHLO/.test(line)) sock.write('250-fake\r\n250-AUTH LOGIN PLAIN\r\n250 OK\r\n');
        else if (/^AUTH PLAIN/.test(line)) sock.write(Buffer.from(line.slice(11), 'base64').toString() === '\0me@x.com\0secret' ? '235 ok\r\n' : '535 bad\r\n');
        else if (/^MAIL FROM/.test(line)) sock.write('250 ok\r\n');
        else if (/^RCPT TO:<bad@/.test(line)) sock.write('550 no\r\n');
        else if (/^RCPT TO/.test(line)) sock.write('250 ok\r\n');
        else if (line === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (line === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
      }
    });
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res({ server, port: server.address().port, sessions })));
}

test('sendMail signs in, skips refused recipients and delivers the message', async () => {
  const { server, port, sessions } = await fakeSmtp();
  try {
    const r = await sendMail({ host: '127.0.0.1', port, security: 'none', user: 'me@x.com', pass: 'secret', from: 'me@x.com', to: ['cfo@x.com', 'bad@x.com', 'not-an-email'], subject: 'Cash alert: café', text: 'Hello\n.line starting with dot' });
    assert.deepEqual(r.accepted, ['cfo@x.com']);
    const s = sessions[0];
    assert.ok(s.lines.some((l) => l.startsWith('AUTH PLAIN')));
    assert.match(s.data, /Subject: =\?UTF-8\?B\?/);
    const body = s.data.split('\n\n').slice(1).join('').replace(/\n/g, '');
    assert.equal(Buffer.from(body, 'base64').toString(), 'Hello\n.line starting with dot');
  } finally { server.close(); }
});

test('sendMail reports a bad password clearly', async () => {
  const { server, port } = await fakeSmtp();
  try {
    await assert.rejects(sendMail({ host: '127.0.0.1', port, security: 'none', user: 'me@x.com', pass: 'wrong', from: 'me@x.com', to: ['a@x.com'], subject: 's', text: 't' }), /Sign-in refused/);
  } finally { server.close(); }
});

test('header injection is neutralised', async () => {
  const { server, port, sessions } = await fakeSmtp();
  try {
    await sendMail({ host: '127.0.0.1', port, security: 'none', from: 'me@x.com', to: ['a@x.com'], subject: 'Hi\r\nBcc: evil@x.com', text: 't' });
    assert.ok(!/^Bcc:/m.test(sessions[0].data));
  } finally { server.close(); }
  assert.equal(isEmail('a@b.co'), true);
  assert.equal(isEmail('a@b'), false);
});

test('alert text names the shortfall, the credit draw and the delayed bills', () => {
  const s = buildSample('2026-12-24');
  const r = forecast(s, { today: '2026-12-24' });
  const a = alertFor(r, s, 'http://127.0.0.1:4813/');
  assert.match(a.subject, /will likely need to draw on its credit line by Mar 13/);
  assert.match(a.text, /Drawing \$44,000 by Mar 13, 2027/);
  assert.match(a.text, /DataForge Development/);
  assert.ok(!/—|--/.test(a.text));
  // no alert when the buffer is met
  s.company.minBuffer = 0;
  assert.equal(alertFor(forecast(s, { today: '2026-12-24' }), s), null);
});

test('the same alert is not sent twice within a week', () => {
  const a = { sig: 'x' };
  assert.equal(shouldSend(a, []), true);
  const log = [{ kind: 'alert', ok: true, sig: 'x', at: new Date().toISOString() }];
  assert.equal(shouldSend(a, log), false);
  assert.equal(shouldSend({ sig: 'y' }, log), true);
  assert.equal(shouldSend(a, [{ ...log[0], at: new Date(Date.now() - 8 * 86400000).toISOString() }]), true);
  assert.equal(shouldSend(a, [{ ...log[0], ok: false }]), true);
});

test('saving a real forecast with a shortfall emails the alert once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cff-'));
  process.env.CFF_HOME = dir;
  const { maybeAlert, loadLog } = await import(`../src/server.js?${Date.now()}`);
  const { server, port, sessions } = await fakeSmtp();
  try {
    const s = buildSample(todayLocal());
    s.source = 'upload';
    s.alerts = { enabled: true, recipients: [{ name: 'Admin', email: 'admin@x.com' }, { name: 'Controller', email: 'cfo@x.com' }], smtp: { host: '127.0.0.1', port, security: 'none', from: 'alerts@x.com' } };
    const r1 = await maybeAlert(s, 'http://127.0.0.1:4813/');
    assert.deepEqual(r1.accepted, ['admin@x.com', 'cfo@x.com']);
    const r2 = await maybeAlert(s, 'http://127.0.0.1:4813/');
    assert.equal(r2, null);
    assert.equal(sessions.length, 1);
    assert.equal(loadLog().length, 1);
    // sample data never sends
    s.source = 'sample';
    s.company.minBuffer = 400000;
    assert.equal(await maybeAlert(s), null);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('daily check from the command line: skips, sends once, then stays quiet', async () => {
  const { execFile } = await import('node:child_process');
  const { saveState } = await import(`../src/server.js?${Date.now()}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cff-check-'));
  const cli = (args) => new Promise((resolve) => execFile(process.execPath, [new URL('../bin/cff.js', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), 'check', '--home', dir], (err, stdout) => resolve({ code: err?.code ?? 0, out: stdout.trim() })));
  const { server, port, sessions } = await fakeSmtp();
  try {
    assert.match((await cli()).out, /^skipped: No forecast yet/);
    const s = buildSample(todayLocal());
    process.env.CFF_HOME = dir;
    saveState(s);
    assert.match((await cli()).out, /^skipped: Sample data/);
    s.source = 'upload';
    s.alerts = { enabled: true, recipients: [{ name: 'Admin', email: 'admin@x.com' }], smtp: { host: '127.0.0.1', port, security: 'none', from: 'alerts@x.com' } };
    saveState(s);
    const first = await cli();
    assert.match(first.out, /^sent: Alert emailed to admin@x.com/);
    assert.match((await cli()).out, /^ok: Shortfall already emailed this week/);
    assert.equal(sessions.length, 1);
    const last = JSON.parse(fs.readFileSync(path.join(dir, 'last-check.json'), 'utf8'));
    assert.equal(last.status, 'ok');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scheduler entries point at this app and the data folder', async () => {
  const sch = await import('../src/schedule.js');
  const home = path.join(os.tmpdir(), 'My "Data"');
  const w = sch.windowsFiles(home);
  assert.match(w.vbs, /^CreateObject\("WScript\.Shell"\)\.Run """/);
  assert.match(w.vbs, /, 0, False/);
  assert.ok(w.vbs.includes('""check"" ""--home""'));
  assert.ok(!w.vbs.includes('"Data"'), 'quotes inside paths are stripped, not left to break the command');
  assert.match(w.xml, /<StartWhenAvailable>true<\/StartWhenAvailable>/);
  assert.match(w.xml, /<Command>wscript\.exe<\/Command>/);
  assert.match(sch.macPlist(home), /<key>Hour<\/key><integer>7<\/integer>/);
  assert.match(sch.macPlist(home), /&quot;Data&quot;/);
  const c = sch.cronLine("/tmp/it's");
  assert.match(c, /^0 7 \* \* \* /);
  assert.ok(c.includes("'/tmp/it'\\''s'"));
  assert.ok(c.endsWith('# cash-flow-forecast-agent daily check'));
});
