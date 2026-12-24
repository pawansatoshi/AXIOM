// Opens the real pages in Chromium at phone size, against the gateway in workerd. Usage: node tests/preview.mjs <out dir>
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { Miniflare, Response as R } from 'miniflare';
import { buildGateway } from '../scripts/build.mjs';
import { makeGoogle } from './gas.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const O = 'https://ws.example.workers.dev', out = process.argv[2];
await buildGateway();
const google = makeGoogle({ gateway: O }); let app;
const mf = new Miniflare({ modules: true, scriptPath: 'dist/gateway.js', compatibilityDate: '2026-07-01', d1Databases: ['DB'], bindings: { MASTER_KEY: crypto.randomBytes(32).toString('base64url'), PUBLIC_ORIGIN: O, GOOGLE_CLOUD_PROJECT: 'demo' }, outboundService: async (r) => new R(app.post(await r.text())) });
const db = await mf.getD1Database('DB');
for (const s of ['0001_init', '0002_providers'].map((f) => readFileSync(`gateway/migrations/${f}.sql`, 'utf8')).join('\n').replace(/^--.*$/gm, '').split(/;\s*\n(?!SELECT)/).map((x) => x.trim().replace(/;$/, '')).filter(Boolean)) await db.prepare(s).run();
await db.prepare('INSERT INTO settings VALUES (?,?,?)').bind('claim', JSON.stringify({ hash: crypto.createHash('sha256').update('c0de').digest('hex'), expires: Date.now() + 1e6 }), 1).run();
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 360, height: 720 }, deviceScaleFactor: Number(process.env.SCALE || 1), serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
page.on('console', (m) => m.type() === 'error' && console.log('console:', m.text())); page.on('pageerror', (e) => console.log('pageerror:', e.message));
await ctx.route('**/*', async (route) => {
  const q = route.request(); if (!q.url().startsWith(O)) return route.abort();
  const r = await mf.dispatchFetch(q.url(), { method: q.method(), headers: await q.allHeaders(), body: q.postData() ?? undefined, redirect: 'manual' });
  await route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) });
});
const shot = (n) => page.screenshot({ path: `${out}/${n}.png`, fullPage: true });
await page.goto(O + '/setup#c0de'); await page.fill('#p', 'correct horse battery'); await page.fill('#p2', 'correct horse battery'); await shot('1-claim');
await page.click('form button'); await page.getByText('Connect your Google account').waitFor(); await shot('2-google');
await page.getByRole('button', { name: 'Copy the code' }).click(); await page.getByText('Copied').waitFor();
const code = await page.evaluate(() => navigator.clipboard.readText());
google.route('GET', /\/engine\/code/, () => google.dl); google.dl = await (await mf.dispatchFetch(O + '/engine/code?code=' + /"pairingCode": "([^"]+)/.exec(code)[1])).json();
google.route('POST', /\/engine\/pair$/, (_u, r) => { google.pair = r.payload; return {}; });
app = google.paste(code); console.log(app.open());
console.log('pair', (await mf.dispatchFetch(O + '/engine/pair', { method: 'POST', body: google.pair })).status);
if (process.argv[3]) await (await import(process.argv[3])).default({ page, shot, google, O, app });
else { await page.getByRole('button', { name: 'Check connection' }).click(); await page.getByText('MCP address').waitFor(); await shot('3-home'); }
await b.close(); await mf.dispose();
