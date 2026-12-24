// The chat. It opens from the copy on this phone at once and then asks the engine for news.
// Text from models and sources is put on the page as text nodes only, never as HTML.
const MODES = [['quick', 'Quick answer'], ['large', 'Careful answer'], ['research', 'Research'], ['code', 'Coding'], ['team', 'Expert team']];
const saved = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('ax:' + k)) ?? d; } catch { return d; } },
  /** Phone storage is small, so the oldest chat copies make room. The originals are in Drive. */
  set(k, v) {
    for (;;) {
      try { localStorage.setItem('ax:' + k, JSON.stringify(v)); return; } catch {
        const old = Object.keys(localStorage).filter((x) => x.startsWith('ax:c:') && x !== 'ax:' + k).sort((a, b) => ((JSON.parse(localStorage[a]).updated || '') < (JSON.parse(localStorage[b]).updated || '') ? -1 : 1))[0];
        if (!old) return;
        localStorage.removeItem(old);
      }
    }
  },
  drop(k) { localStorage.removeItem('ax:' + k); },
  clear() { Object.keys(localStorage).filter((k) => k.startsWith('ax:')).forEach((k) => localStorage.removeItem(k)); },
};
const rnd = (p) => p + '_' + [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, '0')).join('');
const heads = () => saved.get('chats', []);
const sortHeads = (l) => l.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || ((a.updated || '') < (b.updated || '') ? 1 : -1));
function keepHead(c) { const { messages, ...head } = c; saved.set('chats', sortHeads([head].concat(heads().filter((x) => x.id !== c.id))).slice(0, 300)); }
function keep(c) { saved.set('c:' + c.id, Object.assign({}, c, { messages: c.messages.slice(-80) })); keepHead(c); }
const PENDING = ['thinking', 'working', 'waiting', 'unsent'];
const offline = (e) => e instanceof TypeError || (!navigator.onLine && !e.code);

// ---- text to page ----
const LINK = /^https:\/\/[^\s"<>]+$/;
const link = (text, url) => (LINK.test(url) ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text) : text);
function inline(s) {
  const out = [], re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])|<br ?\/?>/g;
  let at = 0, m;
  while ((m = re.exec(s))) {
    if (m.index > at) out.push(s.slice(at, m.index));
    out.push(m[1] ? h('code', {}, m[1]) : m[2] ? h('strong', {}, m[2]) : m[3] ? link(m[3], m[4]) : m[5] ? link(m[5], m[5]) : h('br'));
    at = m.index + m[0].length;
  }
  out.push(s.slice(at));
  return out;
}
const copyText = (get) => act(t('Copy'), async (b) => { await navigator.clipboard.writeText(get()); b.textContent = t('Copied'); setTimeout(() => { b.textContent = t('Copy'); }, 1500); }, 'link');
function markdown(text) {
  const box = h('div', { class: 'md' });
  String(text).split(/^```/m).forEach((part, i) => {
    if (i % 2) { const src = part.slice(part.indexOf('\n') + 1).replace(/\n$/, ''); box.append(h('div', { class: 'snip' }, h('pre', { tabindex: 0 }, src), copyText(() => src))); return; }
    let list = null, para = [];
    const end = () => { if (para.length) box.append(h('p', {}, ...para.flatMap((l, n) => (n ? [h('br'), ...inline(l)] : inline(l))))); para = []; };
    const lines = part.split('\n');
    for (let n = 0; n < lines.length; n++) {
      const l = lines[n]; let m;
      if ((m = /^\s*(?:[-*•]|(\d{1,3})[.)])\s+(.*)$/.exec(l))) {
        end();
        const tag = m[1] ? 'OL' : 'UL';
        if (!list || list.tagName !== tag) box.append(list = h(tag, m[1] && m[1] !== '1' ? { start: m[1] } : {}));
        list.append(h('li', {}, ...inline(m[2])));
        continue;
      }
      if (list && /^\s{2,}\S/.test(l)) { list.lastChild.append(h('br'), ...inline(l.trim())); continue; }
      if (!l.trim()) { end(); if (!/^\s*(?:[-*•]|\d{1,3}[.)])\s/.test(lines[n + 1] || '')) list = null; continue; }
      list = null;
      if ((m = /^#{1,6}\s+(.*)$/.exec(l))) { end(); box.append(h('h4', {}, ...inline(m[1].replace(/\*\*/g, '')))); continue; }
      if ((m = /^>\s?(.*)$/.exec(l))) { end(); box.append(h('blockquote', {}, ...inline(m[1]))); continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { end(); continue; }
      if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[n + 1] || '')) {
        end();
        const cells = (x) => x.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()), rows = [];
        const top = cells(l);
        for (n += 2; n < lines.length && /^\s*\|.*\|\s*$/.test(lines[n]); n++) rows.push(cells(lines[n]));
        n--;
        box.append(h('div', { class: 'wrap', tabindex: 0 }, h('table', {}, h('tr', {}, top.map((c) => h('th', {}, ...inline(c)))), rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, ...inline(c))))))));
        continue;
      }
      para.push(l);
    }
    end();
  });
  return box;
}

// ---- one message ----
function origin(m) {
  const s = m.source || {};
  if (s.kind === 'calculated') return t('Calculated without AI') + (s.name ? ' · ' + s.name : '') + (s.license ? ' · ' + s.license : '');
  if (s.kind === 'reference') return t('Reference text, not written by AI') + ' · ' + s.name + ' · ' + s.license;
  if (s.kind === 'workspace') return t('From your workspace, without AI');
  if (s.kind === 'ai') return t(s.team ? 'Written by an AI team' : 'Written by AI, please check important facts') + (s.model ? ' · ' + s.model.split('/').pop() : '') + (s.tokens ? ' · ' + s.tokens.toLocaleString('en-IN') + ' ' + t('tokens') : '');
  return '';
}
function bubble(m, c) {
  if (m.role === 'user') return h('div', { class: 'msg user' }, m.text, m.state === 'unsent' && h('p', { class: 'fine' }, t('Not sent yet. It is sent when you are online.')));
  const box = h('div', { class: 'msg ai' });
  const asked = () => { const i = c.messages.indexOf(m); return c.messages.slice(0, i).reverse().find((x) => x.role === 'user') || {}; };
  if (m.state === 'thinking') { box.append(h('p', { class: 'soft dots', role: 'status' }, t('Thinking'))); return box; }
  if (m.state === 'unsent') return box;
  if (m.state === 'waiting' || m.state === 'working') {
    const team = m.team && m.team.length ? h('ol', { class: 'parts' }, m.team.map((p) => h('li', { class: p.state }, h('b', {}, roles && roles[p.role] ? roles[p.role].name : p.role.replace(/-/g, ' ')), p.steps > 0 && h('span', { class: 'fine' }, ' ' + steps(p.steps))))) : null;
    box.append(h('div', { class: 'live', role: 'status' },
      m.approval ? h('p', {}, h('b', {}, t('This needs your decision'))) : m.state === 'waiting' || m.status === 'paused' ? h('p', {}, h('b', {}, t('The free AI quota is used up.')), ' ' + t('The answer comes here by itself. It continues') + ' ' + when(m.until) + '.')
        : h('p', { class: m.status === 'running' ? 'dots' : '' }, h('b', {}, m.status === 'running' ? t('Working in the background') : t('Queued. It starts within five minutes, also when your phone is off.'))),
      m.step && h('p', { class: 'soft' }, m.step), team,
      h('div', { class: 'from' }, m.approval && h('a', { class: 'button', href: '#approvals' }, t('Decide now')), h('a', { href: '#task/' + m.task, class: 'button quiet' }, t('Details')), careful(t('Stop this'), async () => { await tool('task_cancel', { id: m.task }); await news(c.id); }))));
    return box;
  }
  if (m.state === 'failed') {
    box.append(h('p', { class: 'err' }, m.text), h('div', { class: 'from' }, act(t('Try again'), () => send(asked().text, { mode: asked().mode, ai: true }), 'link'), m.task && h('a', { href: '#task/' + m.task }, t('Details'))));
    return box;
  }
  const kind = (m.source || {}).kind;
  if (m.title) box.append(h('h3', {}, m.title));
  if (kind === 'calculated' && m.text.length < 60) box.append(h('p', { class: 'big' }, m.text)); else box.append(markdown(m.text));
  if (m.steps && m.steps.length) box.append(h('details', {}, h('summary', {}, t('Show the steps')), h('ol', {}, m.steps.map((x) => h('li', { class: 'text' }, x)))));
  if ((m.source || {}).assumptions) box.append(h('p', { class: 'fine' }, t('Assumed') + ': ' + [].concat(m.source.assumptions).join('; ')));
  if (m.links && m.links.length) box.append(h('ul', { class: 'list' }, m.links.map((l) => h('li', {}, h('a', l.url && LINK.test(l.url) ? { href: l.url, target: '_blank', rel: 'noopener noreferrer' } : { href: '#' + (String(l.id).startsWith('task:') ? 'task/' + l.id.slice(5) : String(l.id).startsWith('project:') ? 'project/' + l.id.slice(8) : String(l.id).startsWith('memory:') ? 'memory/' + (l.id.split(':')[1] === 'shared' ? '' : l.id.split(':')[1]) : 'vault') }, h('b', {}, l.title), l.note && h('span', { class: 'soft' }, l.note))))));
  box.append(h('div', { class: 'from' }, origin(m) && h('span', {}, origin(m)), kind !== 'notice' && copyText(() => m.text),
    ['calculated', 'reference', 'workspace'].includes(kind) && h('button', { type: 'button', class: 'link', onclick: () => send(asked().text, { ai: true, mode: 'quick' }) }, t('Ask AI instead')),
    kind === 'ai' && !m.task && h('button', { type: 'button', class: 'link', onclick: () => send(asked().text, { mode: 'research' }) }, t('Research this')),
    m.needs === 'project' && h('a', { href: c.project ? '#project/' + c.project : '#projects' }, t('Projects')), m.task && h('a', { href: '#task/' + m.task }, t('Details'))));
  return box;
}

// ---- state of the open chat ----
let chat = null, timer = 0, thread = null;
const nearEnd = () => document.documentElement.scrollHeight - innerHeight - scrollY < 260;
const toEnd = () => requestAnimationFrame(() => window.scrollTo(0, document.documentElement.scrollHeight));
function draw(jump) {
  if (!chat || !thread || !thread.isConnected) return;
  const stay = !jump && !nearEnd();
  thread.replaceChildren(...(chat.messages.length ? chat.messages.map((m) => bubble(m, chat)) : hello()));
  const title = document.querySelector('.bar h1');
  if (title) title.textContent = chat.title || t('New chat');
  if (chat.messages.length && !stay) toEnd();
  drawRecent();
}
/** News from the engine. Messages that only this phone knows stay. */
function merge(server) {
  const mine = saved.get('c:' + server.id, null), known = new Set(server.messages.map((m) => m.id));
  const extra = ((chat && chat.id === server.id ? chat : mine) || { messages: [] }).messages.filter((m) => !known.has(m.id) && m.local && !known.has(m.local));
  const c = Object.assign({}, server, { messages: server.messages.concat(extra) });
  keep(c);
  if (chat && chat.id === c.id) { const was = JSON.stringify(chat.messages); chat = c; if (JSON.stringify(c.messages) !== was) draw(); }
  return c;
}
async function news(id) {
  try { merge(await tool('chat_read', { id })); } catch (e) {
    if (e.code === 'not_found' && chat && chat.id === id && !chat.messages.some((m) => m.local)) { saved.drop('c:' + id); saved.set('chats', heads().filter((x) => x.id !== id)); chat = null; location.hash = 'chat'; }
    else if (!offline(e)) console.warn(e.message);
  }
  watch();
}
/** Looks for results only while the page is visible, and less often the longer the work takes. */
function watch() {
  clearTimeout(timer);
  if (!chat || document.hidden || !thread || !thread.isConnected) return;
  const open = chat.messages.filter((m) => PENDING.includes(m.state) && m.state !== 'unsent').map((m) => m.state);
  if (!open.length) return;
  const id = chat.id;
  timer = setTimeout(() => chat && chat.id === id && news(id), open.includes('thinking') ? 5000 : open.includes('working') ? 20000 : 120000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && chat && chat.messages.some((m) => PENDING.includes(m.state))) { flush(); news(chat.id); } });
window.addEventListener('online', () => flush());

async function send(text, opt) {
  text = (text || '').trim();
  if (!text || !chat) return;
  const picked = (opt && opt.mode) || (document.getElementById('mode') || {}).value || 'quick';
  const mode = picked === 'large' ? 'quick' : picked, key = rnd('m');
  const args = { chat: chat.id, key, text, mode };
  if (picked === 'large') args.tier = 'large';
  if (opt && opt.ai) args.ai = true;
  if (chat.project && !chat.messages.length) args.project = chat.project;
  if (chat.open_question) args.privacy = 'public';
  const now_ = new Date().toISOString();
  // A calculation is shown before anything is sent, so it also works without a connection.
  const k = mode === 'quick' && !args.ai && typeof know === 'object' && know ? know.solve(text) : null;
  if (!chat.messages.length) Object.assign(chat, { title: text.replace(/\s+/g, ' ').slice(0, 60), created: now_ });
  chat.updated = now_; chat.last = text.slice(0, 90);
  chat.messages.push({ id: key, local: key, role: 'user', text, at: now_, state: 'unsent', mode, args },
    k ? { id: 'l' + key, local: key, role: 'assistant', at: now_, state: 'done', text: k.answer, title: k.title, steps: k.steps, source: { kind: 'calculated', name: k.source, license: k.license, assumptions: k.assumptions } } : { id: 'l' + key, local: key, role: 'assistant', at: now_, text: '', state: 'thinking' });
  keep(chat);
  saved.drop('d:' + chat.id); saved.drop('d:new');
  if (location.hash !== '#chat/' + chat.id) history.replaceState(null, '', '#chat/' + chat.id);
  draw(true);
  document.querySelectorAll('.msg.user .fine').forEach((x) => { x.hidden = navigator.onLine; });
  await flush();
}
let sending = null;
/** Sends what is not in Drive yet, one after the other. The key makes a repeated send harmless. */
function flush() {
  if (sending) return sending.then(flush);
  sending = (async () => {
    for (const head of heads()) {
      const c = chat && chat.id === head.id ? chat : saved.get('c:' + head.id, null);
      for (const m of c ? c.messages.filter((x) => x.role === 'user' && x.state === 'unsent') : []) {
        try { deliver(await tool('chat_send', m.args)); } catch (e) {
          if (offline(e)) return;
          if (e.code === 'login_required' || e.code === 'unauthorized') { start(); return; }
          if (e.code === 'engine_timeout') { mark(c.id, m.id, 'done', null); await news(c.id); continue; }
          mark(c.id, m.id, 'done', { state: 'failed', text: e.message, source: { kind: 'notice' } });
        }
      }
    }
  })().finally(() => { sending = null; watch(); });
  return sending;
}
const holder = (id) => (chat && chat.id === id ? chat : saved.get('c:' + id, null));
function mark(id, key, state, answer) {
  const c = holder(id); if (!c) return;
  c.messages.forEach((m) => { if (m.id === key) m.state = state; if (answer && m.id === 'l' + key) Object.assign(m, answer); });
  keep(c); if (c === chat) draw();
}
function deliver(r) {
  const c = holder(r.chat.id); if (!c) return;
  const key = r.messages[0].id, at = c.messages.findIndex((m) => m.id === key);
  c.messages = c.messages.filter((m) => m.local !== key || m.id === key);
  if (at >= 0) c.messages.splice(at, 1, ...r.messages);
  Object.assign(c, r.chat);
  keep(c); if (c === chat) { draw(); watch(); }
}

// ---- the page ----
const TRIES = [['quick', 'What is 18% of 2,450?'], ['quick', 'Show my tasks'], ['research', 'Compare free ways to host a small website'], ['quick', 'What is photosynthesis?']];
function hello() {
  const old = heads().slice(0, 3);
  const field_ = () => document.getElementById('say');
  return [h('div', { class: 'hello' }, h('h2', {}, t('What are you working on?')), h('p', { class: 'soft', id: 'pulse' }, pulse || t('Calculations and workspace questions need no AI.')),
    h('div', { id: 'needs' }, ...needs()),
    old.length ? h('div', { class: 'past' }, h('h2', {}, t('Continue')), chatRows(old))
      : h('div', { class: 'tries' }, TRIES.map(([m, x]) => h('button', { type: 'button', onclick: () => { document.getElementById('mode').value = m; field_().value = t(x); field_().focus(); } }, t(x)))))];
}
let pulse = '', waiting = 0;
const needs = () => (waiting ? [h('a', { class: 'button wide', href: '#approvals' }, t('Decide now') + ' (' + waiting + ')')] : []);
/** The first page says in one line whether the workspace runs, from the engine's own answer. */
async function heartbeat() {
  const s = await tool('status').catch(() => null);
  if (!s) return;
  waiting = s.approvals_waiting + ((overview && overview.gateway_approvals) || 0);
  pulse = s.emergency_stop ? t('Everything is stopped') : s.scheduler.healthy || s.scheduler.waiting_for_first_run ? t('Running on Google, even when your phone is off') : t('Google has not run the schedule in the last 15 minutes');
  const p = document.getElementById('pulse'), n = document.getElementById('needs');
  if (p) p.textContent = pulse; if (n) n.replaceChildren(...needs());
  count();
}
function count() { const a = root.querySelector('nav a[data-k=work]'); if (!a) return; const old = a.querySelector('.count'); if (old) old.remove(); if (waiting) a.append(h('i', { class: 'count', 'aria-label': waiting + ' ' + t('Waiting for you') }, waiting)); }
const chatRows = (list) => h('ul', { class: 'list' }, list.map((c) => h('li', {}, h('a', { href: '#chat/' + c.id, 'aria-current': chat && chat.id === c.id ? 'true' : null }, h('b', {}, (c.pinned ? '★ ' : '') + (c.title || t('New chat'))), c.project && h('span', { class: 'soft' }, c.project)))));
function groups(list) {
  const day = (d) => new Date(d).toDateString(), now_ = Date.now(), out = [];
  [['Pinned', (c) => c.pinned], ['Today', (c) => day(c.updated) === day(now_)], ['Yesterday', (c) => day(c.updated) === day(now_ - 864e5)], ['Last 7 days', (c) => Date.parse(c.updated) > now_ - 7 * 864e5], ['Older', () => true]].forEach(([n, f]) => {
    const part = list.filter(f); list = list.filter((c) => !part.includes(c));
    if (part.length) out.push(h('h2', {}, t(n)), chatRows(part));
  });
  return out;
}
function drawRecent() { const r = root.querySelector('nav .recent'); if (r) r.replaceChildren(h('div', { class: 'past' }, ...groups(heads().slice(0, 30)))); }
async function loadHeads() { const r = await tool('chat_list'); const mine = heads().filter((x) => !r.chats.some((y) => y.id === x.id) && (saved.get('c:' + x.id, { messages: [] }).messages.some((m) => m.state === 'unsent'))); saved.set('chats', sortHeads(r.chats.concat(mine))); drawRecent(); return heads(); }

/** A native dialog keeps the keyboard focus inside and closes with the back key. */
function sheet(cls, label, ...kids) {
  const d = h('dialog', { class: cls, 'aria-label': label }, ...kids);
  const gone = () => { d.close(); };
  d.addEventListener('click', (e) => { if (e.target === d) gone(); });
  d.addEventListener('close', () => d.remove());
  window.addEventListener('hashchange', gone, { once: true });
  root.append(d); d.showModal();
  return d;
}
function history_() {
  const list = h('div', { class: 'past' });
  const find = input({ type: 'search', placeholder: t('Search chats'), 'aria-label': t('Search chats') });
  const put = (l) => list.replaceChildren(...(l.length ? groups(l) : [empty(t('No chats found.'))]));
  let wait = 0;
  find.addEventListener('input', () => {
    clearTimeout(wait);
    const q = find.value.trim(), w = q.toLowerCase();
    put(heads().filter((c) => ((c.title || '') + ' ' + (c.last || '')).toLowerCase().includes(w)));
    if (w.length > 2) wait = setTimeout(async () => { const r = await tool('chat_list', { query: q }).catch(() => null); if (r && find.value.trim() === q) put(r.chats); }, 700);
  });
  put(heads());
  const d = sheet('side', t('Chats'), h('div', { class: 'item' }, h('h2', {}, t('Chats')), h('button', { type: 'button', class: 'quiet', onclick: () => d.close() }, t('Close'))), find, list);
  loadHeads().then((l) => { if (!find.value) put(l); }).catch(() => {});
}
function options() {
  const known = chat.messages.length > 0 && !chat.messages.some((m) => m.state === 'unsent');
  const name = input({ maxlength: 120, value: chat.title || '' }), id = chat.id;
  const change = async (v) => { Object.assign(chat, v); if (known) Object.assign(chat, await tool('chat_save', Object.assign({ id }, v))); keep(chat); draw(); };
  const open_ = h('input', { type: 'checkbox', checked: !!chat.open_question, onchange: (e) => { chat.open_question = e.target.checked; if (chat.messages.length) keep(chat); } });
  const d = sheet('', t('Chat options'), h('h2', {}, t('Chat options')),
    chat.messages.length > 0 && field(t('Title'), name), chat.messages.length > 0 && act(t('Save'), async () => { if (name.value.trim()) await change({ title: name.value.trim() }); d.close(); }),
    h('label', { class: 'pick' }, open_, h('span', {}, t('My questions here are public'), h('span', { class: 'soft' }, t('They may also go to free providers that keep or train on them. Off: only providers that do not train on them.')))),
    known && h('div', { class: 'row' }, act(chat.pinned ? t('Unpin') : t('Pin'), async () => { await change({ pinned: !chat.pinned }); d.close(); }, 'quiet'),
      act(t('Save as a file'), async () => { download((chat.title || 'chat').replace(/[^\p{L}\p{N} -]/gu, '').slice(0, 50) + '.md', '# ' + chat.title + '\n\n' + chat.messages.map((m) => '## ' + (m.role === 'user' ? 'You' : 'AXIOM') + ' · ' + m.at + '\n\n' + (m.text || m.state) + (origin(m) && m.role !== 'user' ? '\n\n_' + origin(m) + '_' : '')).join('\n\n') + '\n', 'text/markdown'); }, 'quiet'),
      careful(t('Delete chat'), async () => { await tool('chat_delete', { id }); saved.drop('c:' + id); saved.set('chats', heads().filter((x) => x.id !== id)); chat = null; d.close(); location.hash = 'chat'; if (location.hash === '#chat') route(); })),
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'quiet', onclick: () => d.close() }, t('Close'))));
}
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type })), a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}
const bar = (title, ...right) => h('header', { class: 'bar' }, h('button', { type: 'button', class: 'icon menu', 'aria-label': t('Chats'), onclick: history_ }, icon('menu')), h('h1', {}, title), ...right);

/** `project` and `draft` come from a button elsewhere, for example "Chat about this project". */
function chatPage(id, project, draft) {
  const known = id && saved.get('c:' + id, null);
  if (!chat || (id ? chat.id !== id : true)) chat = known || { id: id || rnd('chat'), title: '', project: project || null, messages: [] };
  document.documentElement.classList.remove('typing');
  thread = h('div', { class: 'thread', 'aria-live': 'off' });
  const slot = 'd:' + (id || 'new');
  const say = h('textarea', { id: 'say', rows: 1, maxlength: 20000, placeholder: t('Message AXIOM'), 'aria-label': t('Message AXIOM'), enterkeyhint: 'enter' });
  say.value = draft || saved.get(slot, '');
  const grow = () => { say.style.height = 'auto'; say.style.height = Math.min(say.scrollHeight + 2, innerHeight * 0.38) + 'px'; };
  say.addEventListener('input', () => { grow(); saved.set(slot, say.value); });
  say.addEventListener('focus', () => document.documentElement.classList.add('typing'));
  say.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== say) document.documentElement.classList.remove('typing'); }, 150));
  say.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer:fine)').matches) { e.preventDefault(); go(); } });
  const go = () => { const v = say.value; if (!v.trim()) { say.focus(); return; } say.value = ''; grow(); send(v); };
  const mode = select(MODES.map(([v, l]) => [v, t(l)]), { id: 'mode', 'aria-label': t('Kind of answer'), onchange: () => saved.set('mode', mode.value) });
  mode.value = saved.get('mode', 'quick');
  const names = saved.get('projects', []);
  const where = select([['', t('No project')]].concat(names), { id: 'where', 'aria-label': t('Project'), onchange: async () => { chat.project = where.value || null; if (chat.messages.length && where.value) { await tool('chat_save', { id: chat.id, project: where.value }).catch(() => {}); keep(chat); } } });
  if (chat.project && !names.some((x) => x[0] === chat.project)) where.append(h('option', { value: chat.project }, chat.project));
  where.value = chat.project || '';
  const file = h('input', { type: 'file', hidden: true, accept: 'text/*,.md,.csv,.json,.js,.ts,.py,.java,.kt,.html,.css,.yml,.yaml,.toml,.sql,.sh,.log', onchange: async () => {
    const f = file.files[0]; if (!f) return;
    const text = f.size > 200000 ? '' : await f.text();
    if (!text || /\u0000/.test(text)) { say.value += (say.value ? '\n' : '') + '[' + f.name + ': ' + t('This file is too large or not a text file.') + ']'; } else {
      const room = 15000 - say.value.length;
      say.value += (say.value ? '\n\n' : '') + f.name + (text.length > room ? ' (' + t('first part') + ')' : '') + ':\n```\n' + text.slice(0, Math.max(0, room)) + '\n```\n';
    }
    file.value = ''; grow(); say.focus();
  } });
  const compose = h('div', { class: 'compose' }, h('form', { onsubmit: (e) => { e.preventDefault(); go(); } }, h('div', { class: 'set' }, mode, where),
    h('div', { class: 'line' }, h('label', { class: 'icon', title: t('Add a text file') }, icon('clip'), h('span', { hidden: true }, t('Add a text file')), file), say, h('button', { class: 'send', 'aria-label': t('Send') }, icon('send')))));
  setTimeout(() => { draw(true); grow(); if (draft) say.focus(); }, 0);
  if (id) news(id); else heartbeat();
  loadHeads().catch(() => {});
  tool('project_list').then((r) => { const l = r.projects.filter((p) => !p.hidden).sort((x, y) => String(y.pushed || '').localeCompare(String(x.pushed || ''))).map((p) => [p.id, p.name]); saved.set('projects', l); if (JSON.stringify(l) !== JSON.stringify(names) && where.isConnected) { where.replaceChildren(...[['', t('No project')]].concat(l).map(([v, n]) => h('option', { value: v }, n))); where.value = chat ? chat.project || '' : ''; } }).catch(() => {});
  flush();
  return [bar(chat.title || t('New chat'), h('button', { type: 'button', class: 'icon', 'aria-label': t('Chat options'), onclick: options }, icon('more')), h('button', { type: 'button', class: 'icon', 'aria-label': t('New chat'), onclick: () => { chat = null; if (location.hash === '#chat') route(); else location.hash = 'chat'; } }, icon('plus'))), h('div', { class: 'chat' }, thread), compose];
}
