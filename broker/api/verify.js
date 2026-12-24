// Step 2 of registration: check the code, save the lead, issue a registration.
import { post, json, checkCode, license, addLead } from '../lib/core.js';

export default post(async (b, req, res) => {
  const c = checkCode(b.challenge, b.code);
  if (!c) return json(res, 400, { error: 'That code is not right or has expired.' });
  const person = { name: c.name, company: c.company, email: c.email, consent: c.consent };
  await addLead(person, { version: String(b.version || '').slice(0, 20) });
  return json(res, 200, { license: license(person), name: c.name, company: c.company, email: c.email });
});
