// Puts dist/gateway.js live: first on uaiw-staging, then on uaiw. Undoes the change if the new version does not answer.
// Settings, secrets, databases and schedules of the Workers stay as they are.
//   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... BUILD=<commit> node scripts/deploy.mjs
import { readFileSync } from 'node:fs';

const { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT, BUILD } = process.env;
const API = process.env.CLOUDFLARE_API ?? 'https://api.cloudflare.com/client/v4';
const HEALTH = process.env.HEALTH_URL ?? 'https://NAME.pawansatoshi.workers.dev';
const PAUSE = Number(process.env.PAUSE_MS ?? 5000);
if (!TOKEN) throw new Error('The repository secret CLOUDFLARE_API_TOKEN is missing. docs/DEPLOYMENT.md shows how to add it.');
if (!ACCOUNT || !/^[0-9a-f]{40}$/.test(BUILD ?? '')) throw new Error('CLOUDFLARE_ACCOUNT_ID and BUILD (a commit) are needed');

async function cf(method, path, body) {
  const form = body instanceof FormData;
  const r = await fetch(`${API}/accounts/${ACCOUNT}/workers/scripts/${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body && !form ? { 'content-type': 'application/json' } : {}) }, body: form ? body : body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.success) throw new Error(`Cloudflare refused ${method} ${path}: HTTP ${r.status} ${(j.errors ?? []).map((e) => e.message).join('; ')}`);
  return j.result;
}

/** The new version must name its own build, serve the public pages and keep closed doors closed. */
async function healthy(name) {
  const base = HEALTH.replace('NAME', name);
  let last = '';
  for (let i = 0; i < 12; i++) {
    try {
      const h = await (await fetch(`${base}/health`, { signal: AbortSignal.timeout(10000) })).json();
      const page = await fetch(`${base}/privacy`, { signal: AbortSignal.timeout(10000) });
      const mcp = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10000) });
      if (h.ok && h.build === BUILD && page.status === 200 && mcp.status === 401) return;
      last = `build ${h.build}, privacy page ${page.status}, MCP without sign-in ${mcp.status}`;
    } catch (e) { last = e.message; }
    await new Promise((r) => setTimeout(r, PAUSE));
  }
  throw new Error(`${name} did not pass its health check: ${last}`);
}

async function deploy(name) {
  const [{ bindings }, { deployments }] = [await cf('GET', `${name}/settings`), await cf('GET', `${name}/deployments`)];
  const before = deployments[0]?.versions;
  if (!before?.length || !bindings.some((b) => b.name === 'MASTER_KEY')) throw new Error(`${name} is not the Worker this script expects`);
  const metadata = { main_module: 'gateway.js', compatibility_date: '2026-07-01', observability: { enabled: true },
    bindings: [...bindings.filter((b) => b.name !== 'BUILD').map((b) => ({ type: 'inherit', name: b.name })), { type: 'plain_text', name: 'BUILD', text: BUILD }] };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('gateway.js', new Blob([readFileSync('dist/gateway.js')], { type: 'application/javascript+module' }), 'gateway.js');
  await cf('PUT', name, form);
  try { await healthy(name); } catch (e) {
    await cf('POST', `${name}/deployments`, { strategy: 'percentage', versions: before.map(({ version_id, percentage }) => ({ version_id, percentage })) });
    throw new Error(`${e.message}. The earlier version is live again.`);
  }
  console.log(`LIVE ${name} ${BUILD}`);
}

for (const name of ['uaiw-staging', 'uaiw']) await deploy(name);
