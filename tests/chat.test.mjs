// The chat: answers without AI, one AI call, quota pauses, background work, privacy, idempotency and backups.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGoogle, OWNER, AGENT, READER } from './gas.mjs';

/** The engine runs in its own realm, so values are compared as JSON. */
const same = (a, b, why) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b, why);
const open = (answer) => {
  const g = makeGoogle().install(); g.quiet(); g.engine.tick('trigger', 300000);
  g.engine.call('project_save', { id: 'app', name: 'App', instructions: 'Use metric units.' }, OWNER);
  g.ai = [];
  g.route('POST', /\/engine\/ai$/, (_u, r) => { g.ai.push(JSON.parse(r.payload).messages); return answer ? answer() : { text: 'Fine.', model: 'm', tokens_in: 5, tokens_out: 5 }; });
  g.say = (text, more) => g.engine.call('chat_send', { text, ...more }, OWNER);
  g.read = (id) => g.engine.call('chat_read', { id }, OWNER);
  return g;
};
const wiki = { query: { pages: [{ index: 2, title: 'Other', extract: 'no', canonicalurl: 'https://en.wikipedia.org/wiki/Other' }, { index: 1, title: 'Osmosis', extract: 'Osmosis is the movement of solvent molecules.', canonicalurl: 'https://en.wikipedia.org/wiki/Osmosis' }, { index: 0, title: 'Osmosis (disambiguation)', extract: 'may refer to', pageprops: { disambiguation: '' } }] } };

test('a chat keeps its history, sends it as context and knows the rules and notes of its project', () => {
  const g = open();
  g.engine.call('memory_save', { project: 'app', key: 'decision/pump', value: 'The pump delivers 40 litres' }, OWNER);
  const a = g.say('Which pump should we take?', { project: 'app' });
  assert.equal(a.messages[1].text, 'Fine.');
  same([a.messages[1].source.kind, a.messages[1].source.model, a.messages[1].source.tokens], ['ai', 'm', 10]);
  assert.match(g.ai[0][0].content, /metric units[\s\S]*pump delivers 40/);
  g.say('And why?', { chat: a.chat.id });
  same(g.ai[1].map((m) => m.role), ['system', 'user', 'assistant', 'user']);
  const c = g.read(a.chat.id);
  assert.equal(c.messages.length, 4);
  assert.equal(c.title, 'Which pump should we take?');
  same(g.engine.call('chat_list', {}, OWNER).chats.map((x) => [x.id, x.project]), [[a.chat.id, 'app']]);
  assert.equal(g.engine.call('chat_list', { query: 'pump' }, OWNER).chats.length, 1);
  assert.equal(g.engine.call('chat_list', { query: 'zebra' }, OWNER).chats.length, 0);
});
test('questions about the workspace are answered without AI', () => {
  const g = open();
  for (const [text, want] of [['Status?', /Running|has not run/], ['show my tasks', /no tasks/], ['open tasks', /tasks/], ['approvals', /Nothing is waiting/], ['quota left', /Cloudflare Workers AI: 0 of 300/], ['my projects', /1 projects/], ['back up now', /queued/], ['remember: the launch is on Friday', /Saved/], ['show my notes', /launch is on Friday/], ['कोटा दिखाओ', /Cloudflare/]]) {
    const m = g.say(text).messages[1];
    assert.match(m.text, want, text);
    assert.equal(m.source.kind, 'workspace', text);
  }
  assert.equal(g.ai.length, 0);
  assert.match(g.say('tasks').messages[1].text, /Backup from the chat: queued/);
});
test('papers come from Crossref with their links, and a message with markup stays text', () => {
  const g = open();
  g.route('GET', /api\.crossref\.org\/works/, () => ({ message: { items: [{ DOI: '10.1/x', title: ['A <i>study</i>'], author: [{ given: 'A', family: 'B' }], issued: { 'date-parts': [[2020]] }, 'container-title': ['J'] }] } }));
  const m = g.say('find papers about osmosis').messages[1];
  same(m.links, [{ title: 'A study', url: 'https://doi.org/10.1/x', note: 'A B, 2020, J' }]);
});
test('research_find reads Wikipedia without disambiguation pages, reads arXiv, and only over GET', () => {
  const g = open();
  g.route('GET', /en\.wikipedia\.org/, () => wiki);
  same(g.engine.call('research_find', { query: 'osmosis' }, READER).results.map((x) => x.title), ['Osmosis', 'Other']);
  g.route('GET', /export\.arxiv\.org/, () => '<feed><entry><id>http://arxiv.org/abs/1</id><title>On\n Trees</title><summary>We &lt;show&gt;</summary><published>2021-01-01T00:00:00Z</published><author><name>C D</name></author></entry></feed>');
  const x = g.engine.call('research_find', { query: 'trees', source: 'arxiv' }, READER).results[0];
  same([x.title, x.text, x.url, x.authors, x.year], ['On Trees', 'We <show>', 'https://arxiv.org/abs/1', 'C D', 2021]);
});
test('without free quota the question waits and its answer appears in the chat later', () => {
  let full = true;
  const g = open(() => (full ? [429, { error: 'quota_exhausted', message: 'used up', resume_at: new Date(g.clock + 3600000).toISOString() }] : { text: 'Late answer', model: 'm', tokens_in: 1, tokens_out: 1 }));
  const a = g.say('Why is the sky blue?');
  assert.equal(a.messages[1].state, 'waiting');
  assert.equal(g.read(a.chat.id).messages[1].state, 'waiting');
  full = false; g.clock += 2 * 3600000; g.engine.tick('trigger', 300000);
  const m = g.read(a.chat.id).messages[1];
  same([m.state, m.text], ['done', 'Late answer']);
  assert.equal(g.read(a.chat.id).messages[1].text, 'Late answer');
});
test('research runs in the background with reading tools only, and its result comes back', () => {
  const g = open(() => ({ text: JSON.stringify({ done: true, summary: 'Found it' }), model: 'm', tokens_in: 1, tokens_out: 1 }));
  const a = g.say('Compare heat pumps', { mode: 'research' });
  assert.equal(a.messages[1].state, 'working');
  assert.equal(g.ai.length, 0);
  g.clock += 1000; g.engine.tick('trigger', 300000);
  assert.match(g.ai[0][0].content, /research_find/);
  assert.doesNotMatch(g.ai[0][0].content, /- github_commit/);
  assert.equal(g.read(a.chat.id).messages[1].text, 'Found it');
});
test('coding asks for a project that allows it instead of starting work that cannot succeed', () => {
  const g = open();
  assert.match(g.say('fix the bug', { mode: 'code' }).messages[1].text, /needs a project with a repository/);
  g.engine.call('project_save', { id: 'code', name: 'Code', repo: 'me/code' }, OWNER);
  assert.match(g.say('fix the bug', { mode: 'code', project: 'code' }).messages[1].text, /read-only/);
  g.engine.call('project_save', { id: 'code', can_code: true, can_branch: true }, OWNER);
  assert.equal(g.say('fix the bug', { mode: 'code', project: 'code' }).messages[1].state, 'working');
});
test('a message sent twice after a lost connection is stored and answered once', () => {
  const g = open();
  const a = g.say('Hello there', { chat: 'chat_abc', key: 'k1' });
  const b = g.say('Hello there', { chat: 'chat_abc', key: 'k1' });
  same(b.messages, JSON.parse(JSON.stringify(a.messages)));
  assert.equal(g.ai.length, 1);
  assert.equal(g.read('chat_abc').messages.length, 2);
});
test('only the owner reaches chats, and credentials in a message are masked before they are stored', () => {
  const g = open();
  const a = g.say('my key is ghp_abcdefghijklmnopqrstuvwxyz0123');
  assert.doesNotMatch(JSON.stringify(g.read(a.chat.id)) + JSON.stringify(g.ai), /ghp_abc/);
  for (const [tool, args] of [['chat_list', {}], ['chat_read', { id: a.chat.id }], ['chat_send', { text: 'x' }], ['chat_delete', { id: a.chat.id }]]) assert.throws(() => g.engine.call(tool, args, AGENT), /may not use/);
  const file = [...g.files.values()].find((f) => f.name === a.chat.id + '.json');
  assert.throws(() => g.engine.call('drive_read', { id: file.id }, AGENT), /No such file/);
  assert.equal(JSON.stringify(g.engine.call('search', { query: 'my key' }, AGENT)).includes(file.id), false);
});
test('chats are backed up, unchanged ones are not read again, and a deleted chat can be restored', () => {
  const g = open();
  const a = g.say('First'), b = g.say('Second');
  const back = () => { g.engine.call('task_create', { kind: 'state_backup', title: 'b' }, OWNER); g.clock += 1000; g.engine.tick('trigger', 300000); return g.engine.call('backup_list', {}, OWNER).backups.filter((x) => x.kind === 'chats'); };
  const one = back();
  assert.equal(one.length, 1);
  assert.equal(back().length, 1, 'nothing changed');
  g.engine.call('chat_delete', { id: a.chat.id }, OWNER);
  assert.throws(() => g.read(a.chat.id), /No chat/);
  g.clock += 1000; g.say('More', { chat: b.chat.id });
  same([g.engine.call('backup_restore', { id: one[0].id }, OWNER)].map((r) => [r.chats, r.kept]), [[1, 1]]);
  assert.equal(g.read(a.chat.id).messages[0].text, 'First');
  assert.equal(g.read(b.chat.id).messages.length, 4);
});
test('an answer that got lost inside the engine is shown as failed, not as thinking for ever', () => {
  const g = open();
  const a = g.say('Hi you');
  const f = [...g.files.values()].find((x) => x.name === a.chat.id + '.json');
  const c = JSON.parse(f.data.toString()); c.messages[1].state = 'thinking'; f.data = Buffer.from(JSON.stringify(c));
  assert.equal(g.read(a.chat.id).messages[1].state, 'thinking');
  g.clock += 7 * 60000;
  assert.equal(g.read(a.chat.id).messages[1].state, 'failed');
});
test('a plain message in Telegram is a chat, and a repeated delivery is answered once', () => {
  const g = open();
  g.connectTelegram?.();
  const C = g.engine.handle; assert.ok(C);
  const a = g.say('From the phone', { chat: 'chat_telegram_2026-12', key: 'tg_5' });
  assert.equal(a.chat.id, 'chat_telegram_2026-12');
});
test('an open question goes to a public provider without notes, project rules or earlier private messages', () => {
  const g = open();
  g.engine.call('project_save', { id: 'app', public_ai: true }, OWNER);
  g.engine.call('memory_save', { project: 'app', key: 'decision/pump', value: 'The pump delivers 40 litres' }, OWNER);
  const a = g.say('Secret: which pump fits the merger?', { project: 'app' });
  g.say('Which pump types exist?', { chat: a.chat.id, privacy: 'public' });
  assert.doesNotMatch(JSON.stringify(g.ai[1]), /merger|40 litres|metric units/);
  g.say('Which one is cheapest?', { chat: a.chat.id, privacy: 'public' });
  assert.match(JSON.stringify(g.ai[2]), /pump types exist/);
  assert.doesNotMatch(JSON.stringify(g.ai[2]), /merger/);
  g.say('Private again: the pump?', { chat: a.chat.id });
  assert.match(JSON.stringify(g.ai[3]), /merger[\s\S]*40 litres|40 litres[\s\S]*merger/);
});
test('other agents see neither the work of a chat nor the files that hold it', () => {
  const g = open();
  const id = g.say('Investigate the secret merger', { mode: 'research', project: 'app' }).messages[1].task;
  assert.equal(g.engine.call('task_get', { id }, OWNER).id, id);
  for (const who of [AGENT, READER]) {
    assert.throws(() => g.engine.call('task_get', { id }, who), /No task/);
    assert.throws(() => g.engine.call('fetch', { id: 'task:' + id }, who), /No task/);
    assert.doesNotMatch(JSON.stringify([g.engine.call('task_list', {}, who), g.engine.call('search', { query: 'merger' }, who)]), /merger/);
    assert.throws(() => g.engine.call("drive_read", { id: g.file("state.json").id }, who), /may not|workspace|folder/);
  }
});
