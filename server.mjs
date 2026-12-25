import crypto from 'node:crypto';
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import { buildGateway } from './scripts/build.mjs';

const root = new URL('.', import.meta.url);
const scriptUrl = new URL('./dist/gateway.js', root);
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_ORIGIN = (
  process.env.PUBLIC_ORIGIN ||
  process.env.APP_URL ||
  `http://localhost:${PORT}`
).replace(/\/$/, '');
const MASTER_KEY =
  process.env.MASTER_KEY || crypto.randomBytes(32).toString('base64url');

if (!existsSync(scriptUrl)) {
  const bytes = await buildGateway();
  console.log('gateway bundle with engine:', bytes, 'bytes');
}

const bindings = {
  MASTER_KEY,
  PUBLIC_ORIGIN,
  ...(process.env.GOOGLE_CLOUD_PROJECT
    ? { GOOGLE_CLOUD_PROJECT: process.env.GOOGLE_CLOUD_PROJECT }
    : {}),
  ...(process.env.CI_REPOSITORY
    ? { CI_REPOSITORY: process.env.CI_REPOSITORY }
    : {}),
  ...(process.env.CI_OWNER_ID ? { CI_OWNER_ID: process.env.CI_OWNER_ID } : {}),
  ...(process.env.ENVIRONMENT ? { ENVIRONMENT: process.env.ENVIRONMENT } : {}),
  ...(process.env.BUILD ? { BUILD: process.env.BUILD } : {}),
};

const mf = new Miniflare({
  modules: true,
  scriptPath: fileURLToPath(scriptUrl),
  compatibilityDate: '2026-07-01',
  d1Databases: ['DB'],
  bindings,
});

const db = await mf.getD1Database('DB');

const migrationSql = ['0001_init', '0002_providers']
  .map((name) =>
    readFileSync(new URL(`./gateway/migrations/${name}.sql`, root), 'utf8'),
  )
  .join('\n')
  .replace(/^--.*$/gm, '')
  .split(/;\s*\n(?!SELECT)/)
  .map((stmt) => stmt.trim().replace(/;$/, ''))
  .filter(Boolean);

for (const stmt of migrationSql) {
  await db.prepare(stmt).run();
}

const claimCode =
  process.env.INITIAL_CLAIM_CODE || crypto.randomBytes(32).toString('base64url');
const claimHash = crypto.createHash('sha256').update(claimCode).digest('hex');
await db
  .prepare('INSERT INTO settings VALUES (?,?,?)')
  .bind(
    'claim',
    JSON.stringify({ hash: claimHash, expires: Date.now() + 7 * 86400000 }),
    Date.now(),
  )
  .run();

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);

const RESPONSE_SKIP = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-encoding',
  'content-length',
  'x-frame-options',
]);

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function firstHeader(value) {
  if (!value) return '';
  return String(Array.isArray(value) ? value[0] : value)
    .split(',')[0]
    .trim();
}

const server = http.createServer(async (req, res) => {
  try {
    const method = req.method || 'GET';
    const rawUrl = req.url || '/';
    const targetUrl = new URL(rawUrl, PUBLIC_ORIGIN);

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      const lower = key.toLowerCase();
      if (HOP_BY_HOP.has(lower)) continue;
      if (Array.isArray(value)) {
        for (const item of value) headers.append(lower, item);
      } else {
        headers.set(lower, value);
      }
    }

    const fwdProto =
      firstHeader(req.headers['x-forwarded-proto']) ||
      (req.socket.encrypted ? 'https' : 'http');
    const fwdHost =
      firstHeader(req.headers['x-forwarded-host']) ||
      firstHeader(req.headers.host);
    if (fwdHost && req.headers.origin) {
      const externalOrigin = `${fwdProto}://${fwdHost}`;
      if (req.headers.origin === externalOrigin) {
        headers.set('origin', PUBLIC_ORIGIN);
      }
    }

    if (!headers.has('cf-connecting-ip')) {
      const clientIp =
        firstHeader(req.headers['x-forwarded-for']) ||
        req.socket.remoteAddress ||
        'local';
      headers.set('cf-connecting-ip', clientIp);
    }

    const hasBody = method !== 'GET' && method !== 'HEAD';
    const body = hasBody ? await readBody(req) : undefined;

    const workerRes = await mf.dispatchFetch(targetUrl.toString(), {
      method,
      headers,
      body: hasBody && body && body.length > 0 ? body : undefined,
      redirect: 'manual',
    });

    const outBody =
      method === 'HEAD' ? null : Buffer.from(await workerRes.arrayBuffer());

    res.statusCode = workerRes.status;
    for (const [key, value] of workerRes.headers.entries()) {
      const lower = key.toLowerCase();
      if (lower === 'set-cookie' || RESPONSE_SKIP.has(lower)) continue;
      if (lower === 'content-security-policy') {
        const relaxed = value
          .replace(/frame-ancestors\s+'none'\s*;?\s*/gi, '')
          .trim()
          .replace(/;\s*$/, '');
        if (relaxed) res.setHeader(key, relaxed);
        continue;
      }
      res.setHeader(key, value);
    }

    const setCookies =
      typeof workerRes.headers.getSetCookie === 'function'
        ? workerRes.headers.getSetCookie()
        : [];
    if (setCookies.length > 0) {
      res.setHeader('set-cookie', setCookies);
    }

    if (outBody !== null) {
      res.setHeader('content-length', String(outBody.length));
      res.end(outBody);
    } else {
      res.end();
    }
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) {
      res.statusCode = 502;
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: 'gateway_error' }));
    } else {
      res.end();
    }
  }
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  await mf.dispose().catch(() => {});
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, () => {
  console.log(`AI Workspace gateway listening on http://${HOST}:${PORT}`);
  console.log(`Public origin: ${PUBLIC_ORIGIN}`);
  console.log(`Owner setup link: ${PUBLIC_ORIGIN}/setup#${claimCode}`);
});
