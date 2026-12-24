import { post, json, checkLicense, intuitRevoke } from '../../lib/core.js';

export default post(async (b, req, res) => {
  if (!checkLicense(b.license)) return json(res, 401, { error: 'not registered' });
  await intuitRevoke(String(b.token || ''));
  return json(res, 200, { ok: true });
});
