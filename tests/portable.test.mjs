// The portable AXIOM as a person runs it: one file, started by Node.js, with a model on the same computer.
// The model here is a small server that speaks the same protocol. The real one is tested in .github/workflows/local-ai.yml.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPortable } from '../scripts/build.mjs';
import { zip, unzip } from '../portable/google.mjs';

const dir = mkdtempSync(join(tmpdir(), 'axiom-')), file = join(dir, 'axiom.mjs');
writeFileSync(file, await buildPortable());
test.after(() => rmSync(dir, { recursive: true, force: true }));
const alive = new Set(); test.after(() => alive.forEach((p) => p.kill('SIGKILL')));
const PASS = 'correct horse battery';
async function run(...args) {
  const p = spawn(process.execPath, [file, '--port', '0', ...args], { cwd: dir, env: { ...process.env, AXIOM_PORTABLE_PASSPHRASE: 'a long test passphrase' } });
  alive.add(p); let out = '';
  await new Promise((yes, no) => { const on = (d) => { out += d; if (/http:\/\/localhost:\d+/.test(out)) yes(); }; p.stdout.on('data', on); p.stderr.on('data', on); p.once('exit', () => no(new Error(out))); });
  const url = /http:\/\/localhost:\d+/.exec(out)[0], code = (/setup#([\w-]+)/.exec(out) || [])[1]; let cookie = '', csrf = '';
  const api = async (path, body, headers) => {
    const r = await fetch(url + path, body === undefined ? { headers: { cookie, ...headers } } : { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf': csrf, ...headers }, body: JSON.stringify(body) });
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    const j = await r.json(); if (j.csrf) csrf = j.csrf;
    return { status: r.status, ...j };
  };
  const sign = async (path) => { const s = await api('/api/auth/state'); return api(path, { code, key: crypto.pbkdf2Sync(PASS, s.salt, s.iterations, 32, 'sha256').toString('hex') }); };
  const tool = async (name, a) => { const r = await api('/api/v1/tools/' + name, a || {}); assert.equal(r.status, 200, r.message); return r.result; };
  return { p, out: () => out, url, api, sign, tool, end: (s) => new Promise((r) => { p.once('exit', r); p.kill(s || 'SIGTERM'); }) };
}
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('Did not happen in time'); await new Promise((r) => setTimeout(r, 250)); } };
const model = async (reply) => { const asked = []; const s = http.createServer((q, a) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { asked.push(JSON.parse(b)); const r = reply(asked.length); a.writeHead(200, { 'content-type': 'application/json' }); a.end(JSON.stringify({ model: 'tiny', choices: [{ message: { content: r } }], usage: { prompt_tokens: 3, completion_tokens: 2 } })); }); }); await new Promise((r) => s.listen(0, '127.0.0.1', r)); return { asked, url: 'http://127.0.0.1:' + s.address().port + '/v1', close: () => { s.closeAllConnections(); s.close(); } }; };

test('it answers, does background work, and keeps everything through a kill and a restart', async () => {
  const m = await model((n) => (n === 1 ? 'Use the small one.' : JSON.stringify({ done: true, summary: 'Finished without the cloud' })));
  try {
    const args = ['--data', join(dir, 'a'), '--model', 'tiny', '--model-url', m.url];
    let h = await run(...args);
    assert.equal((await h.sign('/api/auth/claim')).ok, true);
    const calc = await h.tool('chat_send', { text: 'What is 18% of 2,450?' });
    assert.equal(calc.messages[1].text, '441'); assert.equal(m.asked.length, 0);
    const a = await h.tool('chat_send', { text: 'Which pump do you suggest?', chat: calc.chat.id });
    assert.deepEqual([a.messages[1].text, a.messages[1].source.model], ['Use the small one.', 'tiny']);
    const { messages } = await h.tool('chat_send', { text: 'Sort my notes', mode: 'research', chat: calc.chat.id });
    await h.end('SIGKILL');
    h = await run(...args);
    assert.equal((await h.api('/api/v1/tools/status', {})).status, 401);
    assert.equal((await h.sign('/api/auth/login')).ok, true);
    const last = await until(async () => { const c = await h.tool('chat_read', { id: calc.chat.id }); const x = c.messages.find((y) => y.id === messages[1].id); return x.state === 'done' && [c, x]; });
    assert.equal(last[0].messages.length, 6); assert.equal(last[1].text, 'Finished without the cloud');
    const st = await h.tool('status'); assert.equal(st.scheduler.healthy, true); assert.ok(st.backups >= 1, 'the daily backup ran by itself');
    const b = (await h.tool('backup_list')).backups[0]; assert.equal((await h.tool('backup_verify', { id: b.id })).intact, true);
    assert.equal(statSync(join(dir, 'a', 'axiom.db')).mode & 0o77, 0, 'only the owner of the computer can read the file');
    await h.end();
  } finally { m.close(); }
});
test('a copy made in the browser starts stopped, and its work goes on after "Resume work"', async () => {
  const raw = readFileSync(new URL('../compute/tests/data/portable-from-browser.json', import.meta.url), 'utf8'); writeFileSync(join(dir, 'copy.json'), raw);
  const h = await run('--data', join(dir, 'b'), '--import', join(dir, 'copy.json'));
  assert.match(h.out(), /Imported 2 tasks/);
  await h.sign('/api/auth/claim');
  const { chats } = await h.tool('chat_list'); assert.ok(chats.length > 0);
  assert.ok((await h.tool('chat_read', { id: chats[0].id })).messages.length > 1);
  assert.equal((await h.tool('status')).emergency_stop.by, 'import');
  await h.tool('emergency_resume'); assert.equal((await h.tool('status')).emergency_stop, null);
  await h.end();
  await assert.rejects(run('--data', join(dir, 'b'), '--import', join(dir, 'copy.json')), /already holds a workspace/);
  const bad = JSON.parse(raw); bad.data = 'A' + bad.data.slice(1); if (bad.data === JSON.parse(raw).data) bad.data = 'B' + bad.data.slice(1); writeFileSync(join(dir, 'bad.json'), JSON.stringify(bad));
  await assert.rejects(run('--data', join(dir, 'c'), '--import', join(dir, 'bad.json')), /Wrong passphrase, or the file was damaged/);
});
test('strangers cannot get in: other host names, other sites, missing tokens, guessed passphrases', async () => {
  const h = await run('--data', join(dir, 'd'));
  assert.equal((await h.api('/api/auth/claim', { code: 'x', key: 'a'.repeat(64) })).status, 403);
  await h.sign('/api/auth/claim');
  const port = Number(new URL(h.url).port), raw = (headers) => new Promise((yes) => http.get({ port, host: '127.0.0.1', path: '/api/auth/state', headers }, (r) => { r.resume(); yes(r.statusCode); }));
  assert.equal(await raw({ host: 'evil.example:' + port }), 421);
  assert.equal((await h.api('/api/v1/tools/status', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await h.api('/api/v1/tools/status', {}, { 'x-csrf': 'no' })).status, 403);
  assert.equal((await h.api('/api/v1/tools/status', {}, { cookie: '' })).status, 401);
  let last; for (let i = 0; i < 11; i++) last = await h.api('/api/auth/login', { key: 'b'.repeat(64) });
  assert.equal(last.status, 429);
  const wait = await h.tool('chat_send', { text: 'Tell me a story' }); assert.equal(wait.messages[1].state, 'waiting', 'without a model the question waits');
  await h.end();
});
test('zip files are read back exactly, and damaged ones are refused', () => {
  const z = zip([['a/नमस्ते.txt', Buffer.from('one')], ['b.bin', crypto.randomBytes(5000)]]);
  assert.deepEqual(unzip(z).map((x) => x[0]), ['a/नमस्ते.txt', 'b.bin']); assert.equal(unzip(z)[0][1].toString(), 'one');
  z[54] ^= 1; assert.throws(() => unzip(z), /damaged/);
});
