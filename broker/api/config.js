// Public settings the app needs to start a QuickBooks or Xero sign-in.
import { json, qbo, xero, endpoints } from '../lib/core.js';

export default async function handler(req, res) {
  const c = qbo();
  const x = xero();
  const quickbooks = c.clientId ? { clientId: c.clientId, env: c.env, redirectUri: c.redirectUri, authorizeUrl: (await endpoints(c.env)).authorization_endpoint } : null;
  return json(res, 200, { quickbooks, xero: x.clientId ? { clientId: x.clientId, redirectUri: x.redirectUri } : null });
}
