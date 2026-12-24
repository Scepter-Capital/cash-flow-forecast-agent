// Intuit sends the browser here after sign-in (Intuit requires https). We pass
// it straight back to the app on the user's computer; nothing is kept.
export default function handler(req, res) {
  const url = new URL(req.url, 'https://x');
  let port = 0;
  try { port = Number(JSON.parse(Buffer.from(url.searchParams.get('state').split('.')[0], 'base64url').toString()).p); } catch { /* bad state */ }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    res.statusCode = 400; res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end('This sign-in link is not valid. Go back to the cash flow app and click Connect QuickBooks again.');
  }
  const q = new URLSearchParams();
  for (const k of ['code', 'state', 'realmId', 'error']) if (url.searchParams.get(k)) q.set(k, url.searchParams.get(k));
  res.statusCode = 302;
  res.setHeader('Location', `http://localhost:${port}/connect/quickbooks/callback?${q}`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  return res.end();
}
