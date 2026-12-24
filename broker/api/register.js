// Step 1 of registration: email a 6-digit code.
import { post, json, isEmail, newChallenge, mail } from '../lib/core.js';

const clean = (s, n) => String(s || '').replace(/[\r\n<>]+/g, ' ').trim().slice(0, n);

export default post(async (b, req, res) => {
  const p = { name: clean(b.name, 100), company: clean(b.company, 140), email: clean(b.email, 200).toLowerCase(), consent: b.consent === true };
  if (!p.name || !p.company) return json(res, 400, { error: 'Add your name and company.' });
  if (!isEmail(p.email)) return json(res, 400, { error: 'That email address does not look right.' });
  if (!p.consent) return json(res, 400, { error: 'Tick the box to continue.' });
  const { code, challenge } = newChallenge(p);
  await mail({
    to: p.email,
    subject: `Your Cash Flow Forecast code: ${code}`,
    text: `Hi ${p.name.split(' ')[0]},\n\nYour code is ${code}. Type it into the cash flow app to connect your accounting system. It works for 15 minutes.\n\nYour financial data stays on your computer. This email is the only thing that came from us.\n\nIf you did not ask for this, ignore this email.\n\nScepter Capital\nhttps://www.sceptercapital.net`,
  });
  return json(res, 200, { challenge });
});
