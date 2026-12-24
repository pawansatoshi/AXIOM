// Proof on a machine with a real local model: the portable AXIOM answers, works in the background and survives a restart.
// node scripts/live-portable.mjs <model>
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPortable } from './build.mjs';
const dir = mkdtempSync(join(tmpdir(), 'axiom-')), file = join(dir, 'axiom.mjs'), key = (s) => crypto.pbkdf2Sync('only for this run', s.salt, s.iterations, 32, 'sha256').toString('hex');
writeFileSync(file, await buildPortable());
async function start(path) {
  const p = spawn(process.execPath, [file, '--data', join(dir, 'data'), '--port', '0', '--model', process.argv[2]], { env: { PATH: process.env.PATH } }); let out = '';
  await new Promise((yes) => p.stdout.on('data', (d) => { out += d; if (/http:\/\/localhost:\d+/.test(out)) yes(); }));
  const url = /http:\/\/localhost:\d+/.exec(out)[0], s = await (await fetch(url + '/api/auth/state')).json();
  const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: (/setup#([\w-]+)/.exec(out) || [])[1], key: key(s) }) }), cookie = r.headers.get('set-cookie').split(';')[0], { csrf } = await r.json();
  const tool = async (name, a = {}) => { const j = await (await fetch(url + '/api/v1/tools/' + name, { method: 'POST', headers: { cookie, 'x-csrf': csrf, 'content-type': 'application/json' }, body: JSON.stringify(a) })).json(); assert.ok(j.ok, j.message); return j.result; };
  return { tool, kill: () => new Promise((yes) => { p.once('exit', yes); p.kill('SIGKILL'); }) };
}
let a = await start('/api/auth/claim');
const calc = await a.tool('chat_send', { text: 'What is 17 * 19?' }); assert.equal(calc.messages[1].text, '323'); assert.equal(calc.messages[1].source.kind, 'calculated');
const said = (await a.tool('chat_send', { text: 'Name the capital of France in one word.', chat: calc.chat.id, ai: true })).messages[1];
console.log(JSON.stringify(said)); assert.match(said.text, /Paris/i); assert.equal(said.source.kind, 'ai'); assert.ok(said.source.tokens > 0);
for (const [source, query, want] of [['wikipedia', 'photosynthesis', /light/i], ['crossref', 'attention is all you need', /doi\.org/], ['arxiv', 'graph neural networks', /arxiv\.org/]]) {
  const r = await a.tool('research_find', { source, query, limit: 3 }); assert.ok(r.results.length, source); assert.match(JSON.stringify(r.results), want);
  console.log(source, r.results.length, 'results, first:', r.results[0].title, r.results[0].url);
}
const { id } = await a.tool('task_create', { kind: 'ai_prompt', title: 'Background', input: { prompt: 'Name the capital of Japan in one word.' } });
await a.kill(); a = await start('/api/auth/login');
for (let i = 0; ; i++) { const t = await a.tool('task_get', { id }); if (t.status === 'done') { console.log(t.result); assert.match(t.result, /Tokyo/i); break; } assert.ok(i < 120, t.status + ' ' + t.error); await new Promise((r) => setTimeout(r, 2000)); }
assert.equal((await a.tool('chat_read', { id: calc.chat.id })).messages.length, 4);
await a.kill(); console.log('PASSED: portable AXIOM with', process.argv[2]);
process.exit(0);
