// Runs the connection service locally for testing: node broker/dev-server.js
import http from 'node:http';
const routes = {
  '/api/register': () => import('./api/register.js'),
  '/api/verify': () => import('./api/verify.js'),
  '/api/config': () => import('./api/config.js'),
  '/api/qbo/callback': () => import('./api/qbo/callback.js'),
  '/api/qbo/token': () => import('./api/qbo/token.js'),
  '/api/qbo/revoke': () => import('./api/qbo/revoke.js'),
  '/api/xero/callback': () => import('./api/xero/callback.js'),
  '/api/xero/token': () => import('./api/xero/token.js'),
  '/api/xero/revoke': () => import('./api/xero/revoke.js'),
};
export function serve(port = Number(process.env.PORT) || 4900) {
  const srv = http.createServer(async (req, res) => {
    const r = routes[new URL(req.url, 'http://x').pathname];
    if (!r) { res.statusCode = 404; return res.end('not found'); }
    return (await r()).default(req, res);
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve(srv)));
}
if (process.argv[1] && process.argv[1].endsWith('dev-server.js')) serve().then((s) => console.log(`connection service on http://127.0.0.1:${s.address().port}`));
