// Public settings the app needs to start a QuickBooks sign-in.
import { json, qbo, endpoints } from '../lib/core.js';

export default async function handler(req, res) {
  const c = qbo();
  if (!c.clientId) return json(res, 200, { quickbooks: null });
  const authorizeUrl = (await endpoints(c.env)).authorization_endpoint;
  return json(res, 200, { quickbooks: { clientId: c.clientId, env: c.env, redirectUri: c.redirectUri, authorizeUrl } });
}
