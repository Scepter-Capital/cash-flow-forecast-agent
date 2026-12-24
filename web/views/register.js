// Free registration before connecting an accounting system: name, company,
// email, then a 6-digit code sent to that email.

import { esc } from '../util.js';

const SYSTEM = { quickbooks: 'QuickBooks', xero: 'Xero', netsuite: 'NetSuite', intacct: 'Sage Intacct', stripe: 'Stripe' };

async function post(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again.');
  return j;
}

// onDone runs after a successful registration.
export function openRegister(system, onDone) {
  const dlg = document.getElementById('dlg');
  const name = SYSTEM[system] || 'your accounting system';
  const person = { name: '', company: '', email: '', consent: false };

  const step1 = () => {
    dlg.innerHTML = `<form method="dialog" id="reg1" novalidate>
      <div class="dlg-h"><h3>Connect ${esc(name)}</h3><p>Free. Tell us who you are once.</p></div>
      <div class="dlg-b">
        <p class="reg-note">Your financial data stays on this computer. Only these details go to Scepter Capital, the firm that makes this app.</p>
        <div class="field"><label for="reg-name">Your name</label><input id="reg-name" type="text" autocomplete="name" value="${esc(person.name)}" required></div>
        <div class="field"><label for="reg-co">Company name</label><input id="reg-co" type="text" autocomplete="organization" value="${esc(person.company)}" required></div>
        <div class="field"><label for="reg-email">Work email</label><input id="reg-email" type="email" autocomplete="email" value="${esc(person.email)}" required></div>
        <label class="reg-consent"><input type="checkbox" id="reg-consent" required ${person.consent ? 'checked' : ''}> Send me occasional emails from Scepter Capital. Unsubscribe anytime.</label>
        <p class="note">We email you a code to confirm the address. By registering you agree to the <a href="https://www.sceptercapital.net/terms" target="_blank" rel="noopener">terms of use</a>. See our <a href="https://www.sceptercapital.net/privacy-policy" target="_blank" rel="noopener">privacy policy</a>.</p>
        <p class="up-err" id="reg-err" hidden></p>
      </div>
      <div class="dlg-f"><button type="button" class="btn ghost" value="cancel" id="reg-cancel">Cancel</button><button type="submit" class="btn orange" id="reg-send">Email me a code</button></div>
    </form>`;
    const f = dlg.querySelector('#reg1');
    const err = dlg.querySelector('#reg-err');
    dlg.querySelector('#reg-cancel').onclick = () => dlg.close();
    f.onsubmit = async (e) => {
      e.preventDefault();
      person.name = f.querySelector('#reg-name').value.trim();
      person.company = f.querySelector('#reg-co').value.trim();
      person.email = f.querySelector('#reg-email').value.trim();
      person.consent = f.querySelector('#reg-consent').checked;
      const bad = !person.name ? 'Add your name.' : !person.company ? 'Add your company name.' : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(person.email) ? 'That email address does not look right.' : !person.consent ? 'Tick the box to continue.' : '';
      if (bad) { err.textContent = bad; err.hidden = false; return; }
      const btn = f.querySelector('#reg-send');
      btn.disabled = true; btn.textContent = 'Sending';
      try { await post('/api/register', person); step2(); } catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; btn.textContent = 'Email me a code'; }
    };
    if (!dlg.open) dlg.showModal();
    f.querySelector(person.name ? '#reg-send' : '#reg-name').focus();
  };

  const step2 = () => {
    dlg.innerHTML = `<form method="dialog" id="reg2" novalidate>
      <div class="dlg-h"><h3>Check your email</h3><p>We sent a 6-digit code to ${esc(person.email)}</p></div>
      <div class="dlg-b">
        <div class="field"><label for="reg-code">Code</label><input id="reg-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" class="reg-code"></div>
        <p class="note">It can take a minute to arrive. Check your junk folder too. <button type="button" class="linkbtn" id="reg-back">Change email or send a new code</button></p>
        <p class="up-err" id="reg-err" hidden></p>
      </div>
      <div class="dlg-f"><button type="button" class="btn ghost" id="reg-cancel">Cancel</button><button type="submit" class="btn orange" id="reg-go">Confirm and connect</button></div>
    </form>`;
    const f = dlg.querySelector('#reg2');
    const err = dlg.querySelector('#reg-err');
    const code = f.querySelector('#reg-code');
    dlg.querySelector('#reg-cancel').onclick = () => dlg.close();
    dlg.querySelector('#reg-back').onclick = step1;
    code.oninput = () => { code.value = code.value.replace(/\D/g, '').slice(0, 6); err.hidden = true; };
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (code.value.length !== 6) { err.textContent = 'Type the 6 digits from the email.'; err.hidden = false; return; }
      const btn = f.querySelector('#reg-go');
      btn.disabled = true; btn.textContent = 'Checking';
      try {
        const j = await post('/api/register/verify', { code: code.value });
        dlg.close();
        onDone?.(j);
      } catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; btn.textContent = 'Confirm and connect'; }
    };
    code.focus();
  };

  dlg.onclose = null;
  step1();
}
