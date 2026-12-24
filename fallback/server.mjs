// Runs the relay on any computer or server with Node 22 or newer: npm run build && node fallback/server.mjs [port]
// Put it behind HTTPS before using it over a network. It listens on this computer only.
import http from 'node:http';
import { handle } from '../dist/relay.js';
export const server = http.createServer(async (req, res) => {
  try {
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > 2.1e6) { res.writeHead(413).end(); return; } chunks.push(c); }
    const r = await handle(new Request('http://' + (req.headers.host || '127.0.0.1') + req.url, { method: req.method, headers: Object.entries(req.headers).filter(([, v]) => typeof v === 'string'), body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }));
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
  } catch { if (!res.headersSent) res.writeHead(400); res.end(); }
});
if (process.argv[1] === new URL(import.meta.url).pathname) server.listen(Number(process.argv[2]) || 8787, '127.0.0.1', () => console.log('Relay on http://127.0.0.1:' + server.address().port));
