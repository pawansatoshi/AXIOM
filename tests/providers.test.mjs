// Google sign-in, YouTube and Gmail in workerd, against a stand-in that checks tokens, PKCE and secrets like Google does.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Miniflare, Response as R } from 'miniflare';
import { buildGateway } from '../scripts/build.mjs';

const ORIGIN = 'https://ws.example.workers.dev', CLIENT = '123456-abc.apps.googleusercontent.com', SECRET = 'GOCSPX-' + 's'.repeat(28);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const b64u = (s) => Buffer.from(s).toString('base64url');
let mf, db, cookie, csrf;
/** The stand-in's state. */
const G = { secrets: new Set([SECRET]), codes: new Map(), refresh: new Map(), access: new Map(), drafts: new Map(), sent: [], calls: [], n: 0, revoked: [], fail: null, ttl: 3600 };
const googleError = (status, reason, message = reason) => R.json({ error: { code: status, message, errors: [{ reason }] } }, { status });
const hdr = (o) => Object.entries(o).map(([name, value]) => ({ name, value }));
const THREAD = { id: 't1', messages: [
  { id: 'm1', labelIds: ['INBOX', 'UNREAD'], snippet: 'Please share', payload: { mimeType: 'multipart/alternative', headers: hdr({ From: 'Oliver <o@partner.example>', To: 'me@example.com', Subject: 'Paid collaboration', 'Message-ID': '<a@x>', Date: 'Wed, 23 Dec 2026 06:55:38 +0000' }), parts: [{ mimeType: 'text/plain', body: { data: b64u('Share your analytics नमस्ते') } }, { mimeType: 'text/html', body: { data: b64u('<p>html</p>') } }, { filename: 'brief.pdf', mimeType: 'application/pdf', body: {} }] } }] };
const fields = (raw) => { const [h, b] = Buffer.from(raw, 'base64url').toString().split('\r\n\r\n'); const o = {}; h.replace(/\r\n /g, ' ').split('\r\n').forEach((l) => { const i = l.indexOf(':'); o[l.slice(0, i)] = l.slice(i + 2); }); return { headers: o, text: Buffer.from(b, 'base64').toString() }; };

async function fakeGoogle(req) {
  const u = new URL(req.url), body = req.method === 'POST' ? await req.text() : '';
  if (u.href === 'https://oauth2.googleapis.com/revoke') { G.revoked.push(new URLSearchParams(body).get('token')); return R.json({}); }
  if (u.href === 'https://oauth2.googleapis.com/token') {
    if (G.down) return new R('', { status: 503 });
    const p = new URLSearchParams(body);
    if (p.get('client_id') !== CLIENT || !G.secrets.has(p.get('client_secret'))) return R.json({ error: 'invalid_client' }, { status: 401 });
    const give = (scope, refresh) => { const access = 'ya29.' + ++G.n; G.access.set(access, scope); return R.json({ access_token: access, expires_in: G.ttl, scope, token_type: 'Bearer', ...refresh }); };
    if (p.get('grant_type') === 'refresh_token') { const s = G.refresh.get(p.get('refresh_token')); return s ? give(s, G.left ? { refresh_token_expires_in: G.left } : {}) : R.json({ error: 'invalid_grant' }, { status: 400 }); }
    const c = G.codes.get(p.get('code'));
    if (!c || c.redirect !== p.get('redirect_uri') || crypto.createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return R.json({ error: 'invalid_grant' }, { status: 400 });
    G.codes.delete(p.get('code'));
    const refresh = '1//' + ++G.n; G.refresh.set(refresh, c.scope);
    return give(c.scope, { refresh_token: refresh, ...(c.testing ? { refresh_token_expires_in: 604799 } : {}) });
  }
  const scope = G.access.get((req.headers.get('authorization') ?? '').slice(7));
  G.calls.push(req.method + ' ' + u.pathname);
  if (!scope) return googleError(401, 'authError');
  if (G.fail) return G.fail();
  if (u.hostname === 'youtube.googleapis.com') {
    assert.match(scope, /youtube\.readonly/); assert.equal(req.method, 'GET');
    if (u.pathname.endsWith('/channels')) return R.json({ items: [{ id: 'UC1', snippet: { title: 'My <b>Channel</b>', customUrl: '@me', publishedAt: '2020-01-01T00:00:00Z' }, statistics: { subscriberCount: '1200', viewCount: '50000', videoCount: '2' }, contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] });
    if (u.pathname.endsWith('/playlistItems')) return R.json({ items: ['aaaaaaaaaaa', 'bbbbbbbbbbb'].map((videoId) => ({ contentDetails: { videoId } })) });
    if (u.pathname.endsWith('/videos')) return R.json({ items: u.searchParams.get('id').split(',').map((id, i) => ({ id, snippet: { title: '=Video ' + i, publishedAt: '2026-12-01T00:00:00Z', liveBroadcastContent: 'none' }, statistics: { viewCount: String(100 + i * 300) } })) });
  }
  if (u.hostname === 'youtubeanalytics.googleapis.com') {
    const q = u.searchParams; assert.equal(q.get('ids'), 'channel==MINE');
    const table = { null: [['views', 'estimatedMinutesWatched', 'subscribersGained'], [[1000, 3000, 12]]], country: [['country', 'views', 'estimatedMinutesWatched', 'averageViewDuration'], [['IN', 700, 2000, 170], ['NG', 300, 1000, 200]]],
      'ageGroup,gender': [['ageGroup', 'gender', 'viewerPercentage'], [['age18-24', 'female', 10.5], ['age18-24', 'male', 39.5], ['age65-', 'male', 50]]], deviceType: [['deviceType', 'views'], [['MOBILE', 900], ['DESKTOP', 100]]],
      video: [['video', 'views'], [['aaaaaaaaaaa', 610], ['bbbbbbbbbbb', 129]]], day: [['day', 'views'], [['2026-12-01', 5]]] }[q.get('dimensions')];
    return R.json({ columnHeaders: table[0].map((name) => ({ name })), rows: table[1] });
  }
  if (u.hostname === 'gmail.googleapis.com') {
    assert.match(scope, /gmail/);
    const path = u.pathname.replace('/gmail/v1/users/me', '');
    if (path === '/profile') return R.json({ emailAddress: 'me@example.com', messagesTotal: 5 });
    if (path === '/threads') return R.json({ threads: [{ id: 't1' }] });
    if (path === '/threads/t1') return R.json(THREAD);
    if (path === '/drafts/send') { const { id } = JSON.parse(body), d = G.drafts.get(id); G.drafts.delete(id); G.sent.push(fields(d.raw)); return R.json({ id: 'sent1', threadId: d.threadId }); }
    if (path === '/drafts' && req.method === 'POST') { const { message } = JSON.parse(body), id = 'r' + ++G.n; G.drafts.set(id, { ...message, mid: 'x' + G.n }); return R.json({ id, message: { id: 'x' + G.n, threadId: message.threadId ?? 'tnew' } }); }
    if (path === '/drafts') return R.json({ resultSizeEstimate: G.drafts.size });
    if (req.method === 'DELETE') { G.drafts.delete(path.split('/')[2]); return new R(null, { status: 204 }); }
    const d = G.drafts.get(path.split('/')[2]);
    if (!d) return googleError(404, 'notFound');
    const { headers, text } = fields(d.raw);
    return R.json({ id: path.split('/')[2], message: { id: d.mid, ...(u.searchParams.get('format') === 'raw' ? { raw: d.raw } : { payload: { mimeType: 'text/plain', headers: hdr(headers), body: { data: b64u(text) } } }) } });
  }
  return new R('unexpected ' + u.href, { status: 599 });
}

const f = (path, init = {}) => mf.dispatchFetch(ORIGIN + path, { redirect: 'manual', ...init });
const page = async (path) => { const r = await f(path, { headers: { cookie } }); return { status: r.status, location: r.headers.get('location'), html: await r.text() }; };
const send = (path, body, h = {}) => f(path, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...h }, body: new URLSearchParams({ csrf, ...body }).toString() });
const postJson = (path, body, h) => f(path, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(body) });
const tool = async (name, args = {}, token) => { const r = await postJson('/api/v1/tools/' + name, args, token ? { authorization: 'Bearer ' + token } : { cookie, 'x-csrf': csrf }); return { status: r.status, ...(await r.json()) }; };
const key = async (name, grants, role = 'agent') => (await (await postJson('/api/owner/identities', { name, role, grants }, { cookie, 'x-csrf': csrf })).json()).token;
/** Walks through Google's consent page. */
async function consent(service, over = {}) {
  const { location } = await page('/connect/google/start?service=' + service);
  const q = new URL(location).searchParams, code = 'code' + ++G.n;
  G.codes.set(code, { redirect: q.get('redirect_uri'), challenge: q.get('code_challenge'), scope: over.scope ?? q.get('scope'), testing: over.testing });
  return { q, code, back: '/connect/google/callback?' + new URLSearchParams({ state: over.state ?? q.get('state'), code }) };
}

before(async () => {
  await buildGateway();
  mf = new Miniflare({ modules: true, scriptPath: 'dist/gateway.js', compatibilityDate: '2026-07-01', d1Databases: ['DB'], bindings: { MASTER_KEY: b64u(crypto.randomBytes(32)), PUBLIC_ORIGIN: ORIGIN }, outboundService: fakeGoogle });
  db = await mf.getD1Database('DB');
  for (const s of ['0001_init', '0002_providers'].map((x) => readFileSync(`gateway/migrations/${x}.sql`, 'utf8')).join('\n').replace(/^--.*$/gm, '').split(/;\s*\n(?!SELECT)/).map((x) => x.trim().replace(/;$/, '')).filter(Boolean)) await db.prepare(s).run();
  await db.prepare('INSERT INTO settings VALUES (?,?,?)').bind('claim', JSON.stringify({ hash: sha('c'), expires: Date.now() + 60000 }), 1).run();
  const r = await postJson('/api/auth/claim', { code: 'c', key: 'a'.repeat(64) });
  cookie = r.headers.get('set-cookie').split(';')[0]; csrf = (await r.json()).csrf;
});
after(() => mf?.dispose());

test('the setup pages need the owner, and the public pages do not', async () => {
  for (const p of ['/connect/google', '/connect/approvals', '/connect/youtube/media-kit']) assert.match((await f(p)).headers.get('location'), /^\/login\?next=%2Fconnect/, p);
  assert.equal((await f('/connect/google/callback?state=x&code=y')).status, 401);
  assert.equal((await f('/about')).status, 200);
  assert.match(await (await f('/privacy')).text(), /Limited Use/);
  assert.match(await (await f('/terms')).text(), /YouTube Terms of Service/);
  assert.equal((await send('/connect/google/client', { csrf: 'x', client_id: CLIENT, client_secret: SECRET })).status, 403);
});

test('a wrong client is refused, a right one is stored encrypted and never shown', async () => {
  assert.equal((await send('/connect/google/client', { client_id: 'x', client_secret: SECRET })).status, 400);
  const bad = await send('/connect/google/client', { client_id: CLIENT, client_secret: 'GOCSPX-' + 'x'.repeat(28) });
  assert.equal(bad.status, 400); assert.match(await bad.text(), /did not accept/);
  assert.equal((await send('/connect/google/client', { client_id: CLIENT, client_secret: SECRET })).status, 303);
  assert.ok(!(await page('/connect/google')).html.includes(SECRET));
  assert.ok(!JSON.stringify((await db.prepare('SELECT * FROM secrets').all()).results).includes('GOCSPX'));
});

test('sign-in: least scopes, PKCE, one use, bound to the session, and every permission is needed', async () => {
  const c = await consent('youtube');
  assert.equal(c.q.get('scope'), 'https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly');
  assert.deepEqual([c.q.get('access_type'), c.q.get('code_challenge_method'), c.q.get('redirect_uri')], ['offline', 'S256', ORIGIN + '/connect/google/callback']);
  assert.equal((await page('/connect/google/callback?state=youtube.' + 'x'.repeat(43) + '&code=' + c.code)).status, 400);
  const other = (await postJson('/api/auth/login', { key: 'a'.repeat(64) })).headers.get('set-cookie').split(';')[0];
  assert.equal((await f(c.back, { headers: { cookie: other } })).status, 400, 'another session cannot finish it');
  assert.equal((await page(c.back)).location, '/connect/google?done=youtube');
  assert.equal((await page(c.back)).status, 400);
  assert.match((await page('/connect/google')).html, /Connected: My &#60;b&#62;Channel/);
  const part = await consent('gmail', { scope: 'https://www.googleapis.com/auth/gmail.readonly' });
  assert.match((await page(part.back)).html, /every box/);
  await page((await consent('gmail', { testing: true })).back);
  assert.match((await page('/connect/google')).html, /was in testing when you connected/);
});

test('an app gets only the services the owner ticked for it', async () => {
  const none = await key('none', []), yt = await key('yt', ['youtube:read', 'made:up']), reader = await key('reader', ['gmail:read', 'gmail:draft'], 'reader');
  assert.equal((await tool('youtube_audience', {}, none)).status, 403);
  assert.equal((await tool('youtube_audience', {}, yt)).status, 200);
  assert.equal((await tool('gmail_search', { query: 'x' }, yt)).status, 403);
  assert.equal((await tool('gmail_search', { query: 'x' }, reader)).status, 200);
  assert.equal((await tool('gmail_draft', { to: 'a@b.co', subject: 's', body: 'b' }, reader)).status, 403, 'readers never write');
  const list = async (t) => (await (await postJson('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { authorization: 'Bearer ' + t })).json()).result.tools.map((x) => x.name).filter((x) => /youtube|gmail/.test(x));
  assert.deepEqual([await list(none), (await list(yt)).length], [[], 5]);
  const s = (await tool('connection_status', { check: true }, yt)).result;
  assert.deepEqual([s.services[0].connected, s.services[0].live_check.age_gender_rows, s.services[0].you_may, s.services[1].you_may], [true, 3, ['youtube:read'], []]);
  assert.ok(!JSON.stringify(s).includes('me@example.com'), 'account names are not given out');
});

test('OAuth consent carries the ticked services to the app', async () => {
  const redirect_uri = 'https://chatgpt.com/connector/oauth/x', v = 'v'.repeat(50);
  const c = await (await postJson('/oauth/register', { client_name: 'ChatGPT', redirect_uris: [redirect_uri] })).json();
  const q = { client_id: c.client_id, redirect_uri, response_type: 'code', code_challenge: crypto.createHash('sha256').update(v).digest('base64url'), code_challenge_method: 'S256' };
  const { html } = await page('/oauth/authorize?' + new URLSearchParams(q));
  assert.match(html, /value="youtube:read" checked/); assert.doesNotMatch(html, /value="gmail:read" checked/);
  const body = new URLSearchParams({ ...q, csrf, decision: 'allow', role: 'agent' }); body.append('grant', 'youtube:read'); body.append('grant', 'gmail:draft'); body.append('grant', 'admin');
  const back = await f('/oauth/authorize', { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  const code = new URL(back.headers.get('location')).searchParams.get('code');
  const t = await (await f('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', client_id: c.client_id, redirect_uri, code, code_verifier: v }).toString() })).json();
  assert.deepEqual((await (await f('/api/v1/whoami', { headers: { authorization: 'Bearer ' + t.access_token } })).json()).result.grants, ['youtube:read', 'gmail:draft']);
});

test('YouTube numbers are passed on exactly, with shares worked out', async () => {
  const a = (await tool('youtube_audience', { days: 90 })).result;
  assert.deepEqual(a.countries.map((c) => [c.country, c.percent_of_views]), [['India', 70], ['Nigeria', 30]]);
  assert.deepEqual(a.age_groups, [{ ageGroup: 'age18-24', percent: 50 }, { ageGroup: 'age65-', percent: 50 }]);
  assert.deepEqual(a.genders, [{ gender: 'female', percent: 10.5 }, { gender: 'male', percent: 89.5 }]);
  assert.equal((await tool('youtube_overview')).result.latest_uploads.median_views, 250);
  assert.equal((await tool('youtube_videos', { limit: 2 })).result.videos[0].views, 610);
  assert.deepEqual((await tool('youtube_report', { metrics: 'views', dimensions: 'day' })).result.rows, [{ day: '2026-12-01', views: 5 }]);
  assert.equal((await tool('youtube_report', { metrics: 'views&ids=x' })).status, 400);
  assert.equal((await tool('youtube_overview', { start: '2026-12-10', end: '2026-12-01' })).status, 400);
  assert.match((await tool('youtube_media_kit')).result.markdown, /\| India \| 700 \| 70% \|[\s\S]*\| 65\+ \| 50% \|/);
  const k = await page('/connect/youtube/media-kit');
  assert.match(k.html, /My &#60;b&#62;Channel/); assert.match(k.html, /India/);
  assert.match((await page('/connect/youtube/media-kit?format=csv')).html, /"'=Video 0"/, 'no spreadsheet formulas');
});

test('Gmail: read a conversation and draft an answer in it, without sending', async () => {
  const r = (await tool('gmail_read', { thread_id: 't1' })).result;
  assert.deepEqual([r.messages[0].text, r.messages[0].attachments], ['Share your analytics नमस्ते', ['brief.pdf']]);
  const d = (await tool('gmail_draft', { thread_id: 't1', body: 'Hello\nनमस्ते' })).result;
  assert.deepEqual([d.to, d.subject, d.sent], ['o@partner.example', 'Re: Paid collaboration', false]);
  const m = fields(G.drafts.get(d.draft_id).raw);
  assert.deepEqual([m.headers['In-Reply-To'], m.text], ['<a@x>', 'Hello\r\nनमस्ते']);
  assert.equal(G.drafts.get(d.draft_id).threadId, 't1');
  assert.equal((await tool('gmail_draft', { to: 'a@b.co', subject: 'x\r\nBcc: evil@x.co', body: 'b' })).status, 400);
  const long = (await tool('gmail_draft', { to: 'a@b.co', subject: 'नमस्ते '.repeat(20), body: 'b' })).result;
  const raw = Buffer.from(G.drafts.get(long.draft_id).raw, 'base64url').toString();
  assert.ok(raw.split('\r\n').every((l) => l.length <= 78));
  assert.equal([...raw.matchAll(/=\?UTF-8\?B\?(.*?)\?=/g)].map((x) => Buffer.from(x[1], 'base64')).reduce((x, y) => Buffer.concat([x, y])).toString(), 'नमस्ते '.repeat(20));
  assert.equal(G.sent.length, 0);
});

test('sending waits for the owner, happens once, and only for the exact draft that was shown', async () => {
  const t = await key('mailer', ['gmail:read', 'gmail:draft']), other = await key('other', ['gmail:draft']);
  const { draft_id } = (await tool('gmail_draft', { thread_id: 't1', body: 'Exact <words>' }, t)).result;
  const a = (await tool('gmail_send', { draft_id }, t)).result;
  assert.equal(a.approval_required, true); assert.equal(G.sent.length, 0);
  assert.equal((await tool('gmail_send', { draft_id }, t)).result.approval_id, a.approval_id);
  const stored = await db.prepare('SELECT * FROM approvals').all(); assert.ok(!JSON.stringify(stored.results).includes('Exact'));
  assert.match((await page('/connect/approvals')).html, /o@partner\.example[\s\S]*Exact &#60;words&#62;/);
  assert.equal((await f('/connect/approvals', { method: 'POST', headers: { authorization: 'Bearer ' + t }, body: 'id=' + a.approval_id + '&decision=approve' })).status, 303, 'an app cannot approve');
  assert.equal((await send('/connect/approvals', { csrf: 'x', id: a.approval_id, decision: 'approve' })).status, 403);
  const draft = G.drafts.get(draft_id), was = draft.raw;
  draft.raw = b64u('To: evil@x.co\r\nSubject: s\r\n\r\n' + Buffer.from('other').toString('base64'));
  assert.match(await (await send('/connect/approvals', { id: a.approval_id, decision: 'approve' })).text(), /changed after it was shown/);
  assert.equal(G.sent.length, 0);
  draft.raw = was;
  const b = (await tool('gmail_send', { draft_id }, t)).result;
  assert.notEqual(b.approval_id, a.approval_id);
  await Promise.all([1, 2].map(() => send('/connect/approvals', { id: b.approval_id, decision: 'approve' })));
  assert.deepEqual(G.sent.map((x) => x.headers.To), ['o@partner.example']);
  assert.equal((await tool('gmail_send', { draft_id }, t)).result.sent, true);
  assert.equal((await tool('gmail_send', { draft_id }, other)).status, 404, 'another app learns nothing');
  const n = (await tool('gmail_draft', { to: 'a@b.co', subject: 's', body: 'no' }, t)).result.draft_id;
  await send('/connect/approvals', { id: (await tool('gmail_send', { draft_id: n }, t)).result.approval_id, decision: 'deny' });
  assert.equal((await tool('gmail_send', { draft_id: n }, t)).result.approved, false);
  assert.equal(G.sent.length, 1);
});

test('the live drill proves drafting without sending or leaving anything, and apps cannot start it', async () => {
  const before = G.drafts.size, sent = G.sent.length;
  assert.equal((await postJson('/api/v1/drill', {}, { authorization: 'Bearer ' + (await key('app', ['gmail:draft'])) })).status, 403);
  const r = (await (await postJson('/api/v1/drill', {}, { cookie, 'x-csrf': csrf })).json()).result;
  assert.deepEqual(r.youtube, { token_renewed: true });
  assert.deepEqual(r.gmail, { token_renewed: true, draft_created: true, shown_exactly: true, subject_kept: true, changed_draft_refused: true });
  assert.deepEqual([G.drafts.size, G.sent.length], [before, sent]);
});

test('emergency stop blocks writing but not reading, also without the engine', async () => {
  const t = await key('stopper', ['gmail:read', 'gmail:draft']);
  assert.equal((await tool('emergency_stop', { reason: 'x' }, t)).result.stopped, true);
  assert.equal((await tool('gmail_draft', { to: 'a@b.co', subject: 's', body: 'b' }, t)).error, 'stopped');
  assert.equal((await tool('gmail_search', { query: 'x' }, t)).status, 200);
  assert.equal((await tool('emergency_resume', {}, t)).status, 403);
  await tool('emergency_resume');
  assert.equal((await tool('gmail_draft', { to: 'a@b.co', subject: 's', body: 'b' }, t)).status, 200);
});

test('tokens renew by themselves, and problems say what to do', async () => {
  G.access.clear();
  assert.equal((await tool('youtube_overview')).status, 200, 'a refused token is renewed once');
  G.fail = () => googleError(403, 'accessNotConfigured', 'YouTube Analytics API has not been used in project 123');
  assert.deepEqual([(await tool('youtube_overview')).error, /Turn it on/.test((await tool('youtube_overview')).message)], ['api_not_enabled', true]);
  G.fail = () => googleError(403, 'quotaExceeded'); assert.equal((await tool('youtube_overview')).error, 'quota_exhausted');
  G.fail = null;
  // Rotation: a new secret in the same client keeps the connections, and the old one can then be disabled.
  const next = 'GOCSPX-' + 'n'.repeat(28); G.secrets.add(next);
  assert.equal((await send('/connect/google/client', { client_id: CLIENT, client_secret: next })).status, 303);
  G.secrets.delete(SECRET); G.access.clear();
  assert.equal((await tool('youtube_overview')).status, 200);
  G.secrets.clear(); G.access.clear();
  assert.equal((await tool('youtube_overview')).error, 'invalid_client');
  G.secrets.add(next); G.refresh.clear();
  const gone = await tool('youtube_overview');
  assert.deepEqual([gone.error, /reconnect YouTube at/.test(gone.message)], ['not_connected', true]);
  assert.match((await page('/connect/google')).html, /ended this connection/);
  await page((await consent('youtube')).back);
  assert.equal((await tool('youtube_overview')).status, 200);
});

const cron = async () => { await (await mf.getWorker()).scheduled({ cron: '*/10 * * * *' }); await new Promise((r) => setTimeout(r, 400)); };
const stored = async (id) => JSON.parse(await db.prepare('SELECT value FROM settings WHERE key=?').bind('service:' + id).first('value'));
const patch = async (id, over) => db.prepare('UPDATE settings SET value=? WHERE key=?').bind(JSON.stringify({ ...(await stored(id)), ...over }), 'service:' + id).run();
test('the regular check renews tokens, survives outages, warns before access ends and reports a lost consent', async () => {
  const n = G.access.size;
  await cron();
  const a = await stored('youtube');
  assert.ok(G.access.size > n && a.renewed_at && !a.error, 'renewed for real');
  assert.match((await page('/connect/google')).html, /no end date\. Last renewed/);
  await cron(); assert.equal((await stored('youtube')).checked_at, a.checked_at, 'not at every tick');
  G.left = 500000; await patch('youtube', { checked_at: 1 }); await cron(); G.left = 0;
  const l = await stored('youtube'); assert.ok(l.limited && Math.abs(l.ends_at - Date.now() - 5e8) < 60000, 'takes the end date from a renewal');
  await patch('youtube', { checked_at: 1 }); G.down = true; await cron(); G.down = false;
  const b = await stored('youtube');
  assert.deepEqual([b.fails, /HTTP 503/.test(b.error)], [1, true]);
  await patch('youtube', { checked_at: Date.now() - 3600000, ends_at: Date.now() + 86400000 }); await cron();
  const c = await stored('youtube');
  assert.deepEqual([c.fails, c.error, c.warned_at > 0], [0, undefined, true], 'recovers by itself');
  assert.match(JSON.stringify((await db.prepare("SELECT * FROM audit WHERE action='access_ending'").all()).results), /youtube/);
  await page((await consent('youtube')).back);
  assert.equal((await stored('youtube')).ends_at, undefined, 'reconnecting a published app has no end date');
  G.refresh.clear(); await patch('youtube', { checked_at: 1 }); await cron();
  assert.match((await stored('youtube')).error, /reconnect YouTube at/);
  await page((await consent('youtube')).back);
});

test('the setup page names the stored secret only by its last four characters', async () => {
  const { html } = await page('/connect/google');
  assert.match(html, /secret that ends in <b>\S{4}<\/b>, saved here on/);
  for (const x of G.secrets) assert.ok(!html.includes(x));
  assert.ok(!html.includes('GOCSPX-'));
});

test('site ownership: only the value the owner entered is shown', async () => {
  assert.equal((await f('/google123456789abc.html')).status, 404);
  assert.equal((await send('/connect/google/proof', { proof: '<script>' })).status, 400);
  await send('/connect/google/proof', { proof: '<meta name="google-site-verification" content="abcDEF_123-abcDEF_123-abc" />' });
  for (const p of ['/', '/about']) assert.match(await (await f(p)).text(), /<meta name="google-site-verification" content="abcDEF_123-abcDEF_123-abc">/);
  await send('/connect/google/proof', { proof: 'google123456789abc.html' });
  assert.equal(await (await f('/google123456789abc.html')).text(), 'google-site-verification: google123456789abc.html');
  assert.equal((await f('/google123456789abd.html')).status, 404);
});

test('disconnecting forgets the token, and the last one is revoked at Google', async () => {
  await page((await consent('gmail')).back);
  await send('/connect/google/disconnect', { service: 'youtube' });
  assert.equal(G.revoked.length, 0);
  assert.equal((await tool('youtube_overview')).error, 'not_connected');
  await send('/connect/google/disconnect', { service: 'gmail' });
  assert.equal(G.revoked.length, 1);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM secrets WHERE name LIKE 'oauth:%'").first('n')), 0);
});

test('the log names app and tool, never content or credentials', async () => {
  const all = JSON.stringify((await db.prepare('SELECT * FROM audit').all()).results);
  assert.match(all, /gmail_send/);
  assert.doesNotMatch(all, /GOCSPX|ya29|1\/\/|Exact|partner\.example/);
});
