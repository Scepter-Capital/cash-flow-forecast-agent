// Exchanges a sign-in code or refresh token for Xero tokens. Needs a
// registration. Tokens go back to the user's computer and are not kept here.
import { post, json, checkLicense, xeroToken, xero } from '../../lib/core.js';

export default post(async (b, req, res) => {
  if (!checkLicense(b.license)) return json(res, 401, { error: 'Register (free) to connect Xero.' });
  const body = b.refresh_token
    ? { grant_type: 'refresh_token', refresh_token: String(b.refresh_token) }
    : { grant_type: 'authorization_code', code: String(b.code || ''), redirect_uri: xero().redirectUri };
  const r = await xeroToken(body);
  return json(res, r.status === 200 ? 200 : 400, r.body);
});
