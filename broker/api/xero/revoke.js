import { post, json, checkLicense, xeroRevoke } from '../../lib/core.js';

export default post(async (b, req, res) => {
  if (!checkLicense(b.license)) return json(res, 401, { error: 'not registered' });
  await xeroRevoke(String(b.token || ''));
  return json(res, 200, { ok: true });
});
