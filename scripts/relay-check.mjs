// Checks a public copy of the relay from outside: node scripts/relay-check.mjs https://address
// It holds no real key. A made-up one shows that keys are needed and that the host can reach Google.
import assert from 'node:assert/strict';
const at = process.argv[2].replace(/\/$/, '');
const get = (p, init) => fetch(at + p, { redirect: 'error', ...init });
const token = (u) => 'axr1_' + Buffer.from(JSON.stringify({ u, i: 'a'.repeat(16), k: 'b'.repeat(64), r: 'owner' })).toString('base64url');
const status = (t) => get('/api/v1/tools/status', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t }, body: '{}' });
const health = await get('/health');
assert.equal((await health.json()).relay, true);
assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
const page = await get('/');
assert.match(await page.text(), /AXIOM emergency access/); assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
assert.match(await (await get('/relay.js')).text(), /Emergency key/);
assert.equal((await get('/mcp', { method: 'POST', body: '{}' })).status, 401);
assert.equal((await status(token('https://evil.example/exec'))).status, 401, 'only Google addresses are accepted');
const r = await status(token('https://script.google.com/macros/s/AKfycbNOTAREALDEPLOYMENT00/exec')), j = await r.json();
assert.equal(j.error, 'engine_unreachable', JSON.stringify(j));
console.log('relay ok, and it reaches Google:', j.message);
const tools = await (await get('/api/v1/tools', { headers: { authorization: 'Bearer ' + token('https://script.google.com/macros/s/AKfycbNOTAREALDEPLOYMENT00/exec') } })).json();
assert.ok(tools.result.length > 20 && !tools.result.some((t) => /^(gmail|youtube)_/.test(t.name)));
console.log(tools.result.length, 'tools');
