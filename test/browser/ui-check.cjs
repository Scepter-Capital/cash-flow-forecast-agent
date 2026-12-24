// Browser checks. Usage: node ui-check.cjs <url> <outdir> <puppeteer-core path>
const [,, URL, OUT, PPT] = process.argv;
const puppeteer = require(PPT);
const fs = require('fs');
const net = require('net');
const results = [];
const ok = (name, cond, extra = '') => { results.push([cond ? 'PASS' : 'FAIL', name, extra]); };

function fakeSmtp() {
  const got = [];
  const server = net.createServer((sock) => {
    let inData = false; let buf = '';
    sock.on('error', () => {});
    sock.write('220 fake\r\n');
    sock.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) { if (line === '.') { inData = false; sock.write('250 ok\r\n'); } continue; }
        if (/^EHLO/.test(line)) sock.write('250 OK\r\n');
        else if (/^RCPT TO:<(.+)>/.test(line)) { got.push(line.match(/<(.+)>/)[1]); sock.write('250 ok\r\n'); }
        else if (line === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (line === 'QUIT') { sock.end('221 bye\r\n'); }
        else sock.write('250 ok\r\n');
      }
    });
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res({ server, port: server.address().port, got })));
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const smtp = await fakeSmtp();
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
  const shot = (n) => page.screenshot({ path: `${OUT}/${n}.png` });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const R = () => page.evaluate(() => window.__cff.result);
  const drag = (fromSel, toSel) => page.evaluate((a, b) => {
    const card = document.querySelector(a); const col = document.querySelector(b);
    const dt = new DataTransfer();
    card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    col.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    col.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    card.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    return card.dataset.id;
  }, fromSel, toSel);

  await page.goto(URL, { waitUntil: 'networkidle0' });
  await page.evaluate(() => fetch('/api/state', { method: 'DELETE' }));
  await page.goto(URL, { waitUntil: 'networkidle0' });
  ok('welcome screen shows', !!(await page.$('[data-act="sample"]')));
  await page.click('[data-act="sample"]');
  await page.waitForSelector('#cash-chart svg');
  await wait(300);

  // dashboard is the first page
  ok('dashboard opens first', (await page.evaluate(() => window.__cff.tab)) === 'dashboard' && !!(await page.$('.tiles')));
  ok('credit line banner on dashboard', await page.$eval('.alert-bar', (e) => /draw on your credit line/.test(e.textContent) && /\$44,000/.test(e.textContent)));
  ok('plan summary panel', await page.evaluate(() => [...document.querySelectorAll('.panel h3')].some((h) => h.textContent === 'Automatic plan')));
  await shot('01-dashboard');

  // click a point on the cash chart -> week view
  await page.click('#cash-chart a[href="#week-13"] rect');
  await page.waitForSelector('.wk-cols');
  ok('cash chart point opens week 13', (await page.evaluate(() => location.hash)) === '#week-13');
  const wk = await page.evaluate(() => ({ h: document.querySelector('h2').textContent, items: document.querySelectorAll('.wk-table tbody tr:not(.wk-cat)').length, end: document.querySelectorAll('.wk-tiles .tile')[3].textContent }));
  ok('week view lists items and end cash', /Week 13/.test(wk.h) && wk.items > 3 && /below your buffer/.test(wk.end), JSON.stringify(wk));
  await shot('02-week13');
  await page.click('a.btn[href="#week-12"]');
  await wait(100);
  ok('previous week button', (await page.evaluate(() => location.hash)) === '#week-12');

  // click a money-out bar -> week view scrolled to money out
  await page.goto(URL + '#dashboard', { waitUntil: 'networkidle0' });
  await page.click('#flow-chart a[href="#week-2/out"] rect');
  await wait(200);
  const out = await page.evaluate(() => ({ hash: location.hash, top: document.getElementById('wk-out').getBoundingClientRect().top }));
  ok('money-out bar opens week 2 money out', out.hash === '#week-2/out' && out.top < 300, JSON.stringify(out));
  await shot('03-week2-out');

  // forecast shows only the cash flow
  await page.goto(URL + '#forecast', { waitUntil: 'networkidle0' });
  const labels = await page.$$eval('table.grid tbody th.lbl, table.grid tbody td.lbl', (t) => t.map((x) => x.textContent.trim().replace(/^[▸▾]/, '')));
  ok('forecast ends with cash at end of week', labels[labels.length - 1] === 'Cash at end of week', labels.slice(-2).join(' | '));
  ok('forecast drops buffer, credit and account rows', !labels.some((l) => /buffer|Unused credit|Operating account|Transfers/.test(l)), labels.join(' | '));
  const outIdx = labels.indexOf('Money out'); const totIdx = labels.indexOf('Total money out');
  ok('loan repayments and interest sit in money out', labels.slice(outIdx, totIdx).some((l) => /Loan repayments/.test(l)) && labels.slice(outIdx, totIdx).some((l) => /Interest/.test(l)));
  await shot('04-forecast');
  await page.click('thead a.wk[href="#week-3"]');
  await wait(100);
  ok('forecast week header opens week view', (await page.evaluate(() => location.hash)) === '#week-3');

  // accounts and credit
  await page.goto(URL + '#accounts', { waitUntil: 'networkidle0' });
  const acc = await page.$$eval('.block h3', (h) => h.map((x) => x.textContent));
  ok('accounts tab sections', ['Account balances', 'Credit available', 'Loans', 'Credit cards', 'Transfers between your accounts', 'Currency'].every((x) => acc.includes(x)), acc.join(', '));
  ok('unused credit shown', await page.evaluate(() => document.body.textContent.includes('Cash plus unused credit')));
  await shot('05-accounts');

  // timing board: plan on by default
  await page.goto(URL + '#timing', { waitUntil: 'networkidle0' });
  await page.waitForSelector('.board-grid');
  ok('no Needs a date column with plan on', !(await page.$('.col[data-col="needs"]')));
  const flags = await page.$$eval('.flag', (f) => f.map((x) => x.textContent));
  ok('cards show plan labels', flags.filter((f) => f === 'Placed by plan').length === 5 && flags.some((f) => /^Delayed \d+ days by plan$/.test(f)), [...new Set(flags)].join(', '));
  ok('delay order prompt shows', !!(await page.$('.choice')));
  await shot('06-timing');
  await page.click('[data-order="smallest"]');
  await wait(150);
  ok('choosing delay order saves and hides prompt', (await page.evaluate(() => window.__cff.state.plan.delayOrder)) === 'smallest' && !(await page.$('.choice')));

  // manual override of a plan-placed invoice is locked
  const planned = await page.$eval('.card.ar .flag.plan', (f) => f.closest('.card').dataset.id);
  await drag(`.card[data-id="${planned}"]`, '.col[data-lane="ar"][data-col="12"]');
  await wait(150);
  const inv = await page.evaluate((id) => window.__cff.result.ar.find((i) => i.id === id), planned);
  ok('dragging a planned invoice locks it', inv.status === 'moved' && inv.week === 12, JSON.stringify({ s: inv.status, w: inv.week }));

  // pay-on-time from the dialog stops a delay
  const delayed = await page.evaluate(() => window.__cff.result.ap.find((b) => b.status === 'delayed'));
  if (delayed) {
    await page.click(`.card[data-id="${delayed.id}"]`);
    await page.waitForSelector('dialog[open]');
    await shot('07-dialog');
    await page.click('#dlg-ontime');
    await page.click('dialog button[value="save"]');
    await wait(200);
    const after = await page.evaluate((id) => ({ s: window.__cff.result.ap.find((b) => b.id === id).status, list: window.__cff.state.plan.payOnTime }), delayed.id);
    ok('pay on time keeps the bill on schedule', after.s !== 'delayed' && after.list.includes(delayed.vendor), JSON.stringify(after));
  } else ok('pay on time keeps the bill on schedule', false, 'no delayed bill');

  // one-time and unplanned payments
  ok('one-time lane shows existing items', (await page.$$('.card.ot')).length === 2);
  const before = (await R()).rows.oneTime.reduce((x, y) => x + y, 0);
  await page.click('.lane-title [data-act="add-ot"]');
  await page.waitForSelector('dialog[open] #ot-kind');
  await page.select('#ot-kind', 'other');
  await page.type('#ot-amt', '5000');
  await page.click('dialog button[type="submit"]');
  ok('custom title is required for Other', /title/.test(await page.$eval('#ot-err', (e) => e.textContent)) && !!(await page.$('dialog[open]')));
  await page.select('#ot-kind', 'severance');
  await page.$eval('#ot-amt', (el) => { el.value = '24000'; });
  await page.$eval('#ot-date', (el, v) => { el.value = v; }, (await R()).weeks[3].end);
  await page.select('#ot-every', 'week');
  await page.$eval('#ot-n', (el) => { el.value = '4'; });
  await shot('07b-add-payment');
  await page.click('dialog button[type="submit"]');
  await wait(200);
  const sev = await page.evaluate(() => { const r = window.__cff.result; return { evs: r.events.filter((e) => e.label === 'Severance').map((e) => [e.week, Math.round(e.amountBase)]), total: r.rows.oneTime.reduce((x, y) => x + y, 0) }; });
  ok('severance in 4 weekly payments lands in the forecast', sev.evs.length === 4 && sev.evs[0][0] === 3 && sev.evs.every((e) => e[1] === -6000) && Math.round(sev.total - before) === -24000, JSON.stringify(sev));
  ok('severance card on the board', await page.evaluate(() => [...document.querySelectorAll('.card.ot')].some((c) => /Severance/.test(c.textContent) && /4 weekly payments/.test(c.textContent))));
  const sevId = await page.evaluate(() => window.__cff.state.oneTime.find((o) => o.kind === 'severance').id);
  await drag(`.card.ot[data-id="${sevId}"]`, '.col[data-lane="ot"][data-col="6"]');
  await wait(150);
  ok('dragging a one-time payment moves its start', await page.evaluate((id) => window.__cff.result.oneTime.find((o) => o.id === id).week === 6, sevId));
  await page.click('.lane-title [data-act="add-ot"]');
  await page.waitForSelector('dialog[open] #ot-kind');
  await page.select('#ot-kind', 'other');
  await page.type('#ot-name', 'Board offsite');
  await page.type('#ot-amt', '7500');
  await page.$eval('#ot-date', (el, v) => { el.value = v; }, (await R()).weeks[5].end);
  await page.click('dialog button[type="submit"]');
  await wait(200);
  ok('custom-titled payment added', await page.evaluate(() => window.__cff.result.events.some((e) => e.label === 'Board offsite' && Math.round(e.amountBase) === -7500)));
  await page.click(`.card.ot[data-id="${sevId}"]`);
  await page.waitForSelector('dialog[open] [data-ot="delete"]');
  await page.click('[data-ot="delete"]');
  await wait(200);
  ok('delete takes the payment out', await page.evaluate((id) => !window.__cff.state.oneTime.some((o) => o.id === id), sevId));
  await page.evaluate(() => { document.querySelector('.board').scrollTop = 2000; });
  await shot('07c-onetime-lane');

  // plan off brings back Needs a date
  await page.click('[data-act="plan"]');
  await wait(150);
  ok('plan off shows Needs a date', !!(await page.$('.col[data-col="needs"]')));
  await page.click('[data-act="plan"]');
  await wait(150);

  // checks
  await page.goto(URL + '#checks', { waitUntil: 'networkidle0' });
  ok('checks list includes plan checks', (await page.$$eval('.check', (c) => c.map((x) => x.dataset.check))).includes('plan-delays'));

  // setup: plan + alerts, test email through a fake mail server
  await page.goto(URL + '#setup', { waitUntil: 'networkidle0' });
  ok('setup has plan and alert sections', !!(await page.$('#b-plan')) && !!(await page.$('#b-alerts')));
  await page.$eval('#p-max', (el) => { el.value = '15'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await wait(120);
  ok('max delay setting applies', (await R()).plan.maxDelayDays === 15);
  await page.$eval('#p-max', (el) => { el.value = '30'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await wait(120);
  await page.click('[data-add="recipients"]');
  await wait(150);
  const rid = await page.evaluate(() => window.__cff.state.alerts.recipients[0].id);
  for (const [k, v] of [['name', 'Dana Controller'], ['email', 'controller@example.com']]) {
    await page.$eval(`[data-sec="recipients"][data-id="${rid}"][data-key="${k}"]`, (el, val) => { el.value = val; el.dispatchEvent(new Event('change', { bubbles: true })); }, v);
    await wait(80);
  }
  for (const [k, v] of [['host', '127.0.0.1'], ['port', String(smtp.port)], ['from', 'alerts@example.com']]) {
    await page.$eval(`[data-smtp="${k}"]`, (el, val) => { el.value = val; el.dispatchEvent(new Event('change', { bubbles: true })); }, v);
    await wait(80);
  }
  await page.evaluate(() => { window.__cff.state.alerts.smtp.security = 'none'; });
  await page.click('[data-act="test-mail"]');
  await page.waitForFunction(() => /Sent to|refused|not|No /.test(document.getElementById('mail-status').textContent), { timeout: 8000 });
  await page.waitForFunction(() => { const d = document.getElementById('daily-on'); return d && !d.disabled; }, { timeout: 8000 });
  ok('daily check switch loads its status', await page.$eval('#daily-on', (d) => !d.checked));
  ok('test email sends through the mail server', smtp.got.includes('controller@example.com'), await page.$eval('#mail-status', (e) => e.textContent));
  await page.evaluate(() => document.getElementById('b-alerts').scrollIntoView());
  await shot('08-setup-alerts');

  // persistence
  await wait(600);
  await page.reload({ waitUntil: 'networkidle0' });
  const persisted = await page.evaluate(() => ({ order: window.__cff.state.plan.delayOrder, rcpt: window.__cff.state.alerts.recipients.length, moved: window.__cff.state.ar.filter((i) => i.expectedDate).length }));
  ok('changes persist after reload', persisted.order === 'smallest' && persisted.rcpt === 1 && persisted.moved === 1, JSON.stringify(persisted));
  const secretLeak = await page.evaluate(() => fetch('/api/state').then((r) => r.text()));
  ok('password never returned to the browser', !/smtpPassword/.test(secretLeak));

  await page.setViewport({ width: 820, height: 1000 });
  await page.goto(URL + '#dashboard', { waitUntil: 'networkidle0' });
  await shot('09-narrow');

  // upload files from a blank start
  await page.setViewport({ width: 1440, height: 900 });
  const FIX = require('path').resolve(__dirname, '../fixtures');
  await page.evaluate(() => fetch('/api/state', { method: 'DELETE' }));
  await page.goto(URL, { waitUntil: 'networkidle0' });
  await page.click('a[href="#upload"]');
  await page.waitForSelector('#up-input');
  ok('upload screen opens from the welcome screen', true);
  const up = await page.$('#up-input');
  await up.uploadFile(`${FIX}/qbo-ar-aging.xlsx`, `${FIX}/netsuite-ap-aging.csv`, `${FIX}/bank-debit-credit.csv`, `${FIX}/intacct-ar-aging.csv`);
  await page.waitForFunction(() => document.querySelectorAll('.upfile').length === 4);
  ok('build waits for a company name', await page.$eval('[data-act="use"]', (b) => b.disabled));
  await page.type('#u-name', 'Upload Test Co.');
  await page.select('#u-ccy', 'CAD');
  await wait(100);
  ok('two invoice files are refused', await page.$eval('#up-why', (e) => /one invoices file/.test(e.textContent)));
  const last = await page.$$('.upfile');
  await (await last[3].$('[data-act="remove"]')).click();
  await wait(100);
  const kinds = await page.$$eval('.upfile select[data-set="kind"]', (els) => els.map((e) => e.value));
  ok('file types recognised (Excel AR, NetSuite AP, bank CSV)', kinds.join() === 'ar,ap,bank', kinds.join());
  await shot('10-upload');
  await page.click('[data-act="use"]');
  await page.waitForFunction(() => location.hash === '#dashboard', { timeout: 20000 });
  await wait(400);
  const u = await page.evaluate(() => ({ src: window.__cff.state.source, name: window.__cff.state.company.name, ar: window.__cff.state.ar.length, ap: window.__cff.state.ap.length, bal: window.__cff.state.accounts[0]?.balance, ccy: window.__cff.state.accounts[0]?.currency, payroll: window.__cff.state.recurring.some((x) => x.category === 'payroll' && x.confirmed) }));
  ok('upload builds the forecast', u.src === 'upload' && u.name === 'Upload Test Co.' && u.ar === 2 && u.ap === 2 && u.bal === 120000 && u.ccy === 'CAD' && u.payroll, JSON.stringify(u));
  ok('upload summary shown on the dashboard', await page.$eval('.banner.ok', (e) => /Your files are in/.test(e.textContent)));
  await shot('11-after-upload');

  ok('no console errors', errors.length === 0, errors.join(' || '));
  await browser.close();
  smtp.server.close();
  for (const r of results) console.log(r.join('  '));
  console.log(`${results.filter((r) => r[0] === 'PASS').length}/${results.length} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
