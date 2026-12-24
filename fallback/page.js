// The phone page of the relay. Everything from the engine is shown as text, never as HTML.
const box = document.getElementById('app');
let key = sessionStorage.getItem('axiom-key') || '';
const h = (tag, attrs, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v); e.append(...kids.flat().filter((x) => x != null && x !== false && x !== '')); return e; };
async function tool(name, args) {
  const r = await fetch('/api/v1/tools/' + name, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify(args || {}) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw Object.assign(new Error(j.message || 'No answer (HTTP ' + r.status + ')'), { status: r.status });
  return j.result;
}
const say = h('p', { class: 'err', role: 'alert' });
/** A button that shows what went wrong and cannot be pressed twice. */
const act = (label, fn, cls) => h('button', { type: 'button', class: cls || '', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; say.textContent = ''; try { await fn(); } catch (x) { say.textContent = x.message; if (x.status === 401) forget(); } b.disabled = false; } }, label);
const card = (...k) => h('section', { class: 'card' }, ...k);
function forget() { key = ''; sessionStorage.removeItem('axiom-key'); signIn(); }
function signIn() {
  const i = h('input', { type: 'password', autocomplete: 'off', id: 'key', 'aria-label': 'Emergency key' });
  box.replaceChildren(card(h('label', { class: 'field' }, h('span', {}, 'Emergency key'), i), act('Open', async () => { key = i.value.trim(); sessionStorage.setItem('axiom-key', key); try { await home(); } catch (e) { key = ''; sessionStorage.removeItem('axiom-key'); throw e; } }), say));
}
async function home() {
  const s = await tool('status');
  const [list, wait] = await Promise.all([tool('task_list', { limit: 15 }), tool('approval_list')]);
  const goal = h('textarea', { rows: 3, 'aria-label': 'Task for the AI', placeholder: 'What should be done?' });
  box.replaceChildren(...[
    h('p', { class: s.emergency_stop ? 'state warn' : 'state' }, s.emergency_stop ? 'Stopped' : 'The Google engine is running'),
    h('p', { class: 'soft' }, 'Last scheduled run: ' + (s.scheduler.last_trigger_run ? new Date(s.scheduler.last_trigger_run).toLocaleString() : 'never')), say,
    wait.approvals.length > 0 && card(h('h2', {}, 'Waiting for you'), ...wait.approvals.map((a) => h('div', {}, h('p', {}, a.by + ': ' + a.tool), h('p', { class: 'text soft' }, typeof a.args === 'string' ? a.args : JSON.stringify(a.args)), h('div', { class: 'row' }, act('Approve', async () => { await tool('approval_decide', { id: a.id, approve: true }); await home(); }), act('Deny', async () => { await tool('approval_decide', { id: a.id, approve: false }); await home(); }, 'quiet'))))),
    card(h('h2', {}, 'Give the AI a task'), goal, act('Start', async () => { const p = goal.value.trim(); if (!p) throw new Error('Write what should be done.'); await tool('task_create', { kind: 'ai_agent', title: p.split('\n')[0].slice(0, 100), input: { prompt: p } }); await home(); })),
    card(h('h2', {}, 'Tasks'), h('ul', { class: 'list' }, ...list.tasks.map((t) => h('li', {}, h('a', { href: '#', onclick: async (e) => { e.preventDefault(); try { await show(t.id); } catch (x) { say.textContent = x.message; } } }, h('b', {}, t.title), h('span', { class: 'soft' }, new Date(t.updated).toLocaleString()), h('span', { class: 'badge ' + t.status }, t.status.replace(/_/g, ' '))))))),
    h('div', { class: 'row' }, act('Refresh', home, 'quiet'), s.emergency_stop ? act('Resume work', async () => { await tool('emergency_resume'); await home(); }) : act('Stop all work', async () => { await tool('emergency_stop', { reason: 'from the emergency page' }); await home(); }, 'danger'), act('Forget the key', async () => forget(), 'quiet'))].filter(Boolean));
}
async function show(id) {
  const t = await tool('task_get', { id });
  box.replaceChildren(...[act('Back', home, 'quiet'), say, h('h2', {}, t.title), h('p', { class: 'soft' }, t.status.replace(/_/g, ' ')), t.error && h('p', { class: 'err' }, t.error), t.result && h('p', { class: 'text' }, typeof t.result === 'string' ? t.result : JSON.stringify(t.result, null, 1)),
    h('ol', { class: 'log' }, ...(t.checkpoints || []).map((c) => h('li', {}, h('p', {}, c.summary))))].filter(Boolean));
  scrollTo(0, 0);
}
if (key) home().catch(forget); else signIn();
