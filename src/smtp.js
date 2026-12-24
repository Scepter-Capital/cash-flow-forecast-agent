// Minimal SMTP client (no dependencies). Sends through the user's own mail
// server: Microsoft 365, Gmail (app password), or any SMTP provider.
// security: 'tls' (port 465), 'starttls' (port 587) or 'none' (testing only).

import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import crypto from 'node:crypto';

const clean = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
export const isEmail = (s) => /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/.test(String(s || '').trim());

function encodeHeader(s) {
  const v = clean(s);
  return /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`;
}

function b64lines(s) {
  return Buffer.from(s, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n');
}

export function buildMessage({ from, to, subject, text, html }) {
  const boundary = `b_${crypto.randomBytes(12).toString('hex')}`;
  const domain = (String(from).split('@')[1] || os.hostname() || 'localhost').replace(/[^a-zA-Z0-9.-]/g, '');
  const head = [
    `From: ${clean(from)}`,
    `To: ${to.map(clean).join(', ')}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    'MIME-Version: 1.0',
  ];
  if (!html) {
    return [...head, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64lines(text)].join('\r\n');
  }
  return [
    ...head,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64lines(text),
    `--${boundary}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64lines(html),
    `--${boundary}--`, '',
  ].join('\r\n');
}

export function sendMail({ host, port, security = 'starttls', user, pass, from, to, subject, text, html, timeoutMs = 20000 }) {
  return new Promise((resolve, reject) => {
    if (!host) return reject(new Error('No mail server set'));
    if (!isEmail(from)) return reject(new Error('The From address is not valid'));
    const rcpts = (to || []).filter(isEmail);
    if (!rcpts.length) return reject(new Error('No valid recipients'));
    const p = Number(port) || (security === 'tls' ? 465 : 587);

    let socket;
    let buf = '';
    let waiter = null;
    const pending = [];
    const fail = (e) => { try { socket?.destroy(); } catch { /* closed */ } reject(e instanceof Error ? e : new Error(String(e))); };
    const timer = setTimeout(() => fail(new Error('The mail server did not answer in time')), timeoutMs);

    const onData = (d) => {
      buf += d.toString('utf8');
      for (;;) {
        let idx = 0; const lines = []; let done = false;
        for (;;) {
          const nl = buf.indexOf('\r\n', idx);
          if (nl < 0) break;
          const line = buf.slice(idx, nl); lines.push(line); idx = nl + 2;
          if (/^\d{3}( |$)/.test(line)) { done = true; break; }
        }
        if (!done) break;
        buf = buf.slice(idx);
        const res = { code: Number(lines[lines.length - 1].slice(0, 3)), text: lines.join('\n') };
        if (waiter) { const w = waiter; waiter = null; w(res); } else pending.push(res);
      }
    };
    const read = () => new Promise((res) => { if (pending.length) res(pending.shift()); else waiter = res; });
    const cmd = async (line, ok, label) => {
      if (line != null) socket.write(`${line}\r\n`);
      const r = await read();
      if (!ok.includes(r.code)) throw new Error(`${label || 'Mail server'} refused: ${r.text.split('\n').pop()}`);
      return r;
    };
    const attach = (s) => { s.on('data', onData); s.on('error', fail); };

    const run = async () => {
      await cmd(null, [220], 'Greeting');
      const me = os.hostname().replace(/[^a-zA-Z0-9.-]/g, '') || 'localhost';
      let ehlo = await cmd(`EHLO ${me}`, [250], 'EHLO');
      if (security === 'starttls') {
        await cmd('STARTTLS', [220], 'STARTTLS');
        socket.removeListener('data', onData);
        socket = tls.connect({ socket, servername: host });
        attach(socket);
        await new Promise((res, rej) => { socket.once('secureConnect', res); socket.once('error', rej); });
        ehlo = await cmd(`EHLO ${me}`, [250], 'EHLO');
      }
      if (user) {
        const caps = ehlo.text.toUpperCase();
        if (/AUTH[ =][^\n]*PLAIN/.test(caps)) {
          await cmd(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass || ''}`).toString('base64')}`, [235], 'Sign-in');
        } else {
          await cmd('AUTH LOGIN', [334], 'Sign-in');
          await cmd(Buffer.from(user).toString('base64'), [334], 'Sign-in');
          await cmd(Buffer.from(pass || '').toString('base64'), [235], 'Sign-in');
        }
      }
      await cmd(`MAIL FROM:<${clean(from)}>`, [250], 'Sender');
      const accepted = [];
      for (const r of rcpts) {
        try { await cmd(`RCPT TO:<${clean(r)}>`, [250, 251], 'Recipient'); accepted.push(r); } catch { /* skip refused */ }
      }
      if (!accepted.length) throw new Error('The mail server refused every recipient');
      await cmd('DATA', [354], 'DATA');
      const msg = buildMessage({ from, to: accepted, subject, text, html });
      const r = await cmd(`${msg.replace(/\r\n\./g, '\r\n..')}\r\n.`, [250], 'Message');
      socket.write('QUIT\r\n');
      clearTimeout(timer);
      socket.end();
      resolve({ accepted, response: r.text });
    };

    const onConnect = () => run().catch((e) => { clearTimeout(timer); fail(e); });
    if (security === 'tls') socket = tls.connect({ host, port: p, servername: host }, onConnect);
    else socket = net.connect({ host, port: p }, onConnect);
    attach(socket);
  });
}
