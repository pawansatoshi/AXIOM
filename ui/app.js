'use strict';
// Setup and control page. No framework: it must stay fast on a low-end 32-bit phone.
const root = document.getElementById('app');
let csrf = '';
/** Builds elements. Text always goes in as text, never as HTML. */
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
}
async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf': csrf }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ message: 'The server answered with HTTP ' + r.status }));
  if (!r.ok) { const e = new Error(j.message || 'Request failed'); e.code = j.error; throw e; }
  if (j.csrf) csrf = j.csrf;
  return j;
}
const tool = async (name, args) => (await api('/api/v1/tools/' + name, args || {})).result;
async function stretch(pass, state) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const b = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(state.salt), iterations: state.iterations }, k, 256);
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const show = (...kids) => root.replaceChildren(...kids.flat().filter(Boolean));
/** Runs an action with the button disabled and its error shown next to it. */
function act(label, fn, cls) {
  const err = h('span', { class: 'err', role: 'alert' });
  const b = h('button', { type: 'button', class: cls, onclick: async () => { b.disabled = true; err.textContent = ''; try { await fn(b); } catch (e) { err.textContent = ' ' + e.message; } b.disabled = false; } }, label);
  return h('span', {}, b, err);
}

function passForm(state, code) {
  const p = h('input', { type: 'password', id: 'p', autocomplete: code ? 'new-password' : 'current-password', required: true, minlength: 12 });
  const p2 = code && h('input', { type: 'password', id: 'p2', autocomplete: 'new-password', required: true });
  const err = h('p', { class: 'err', role: 'alert' });
  const go = h('button', {}, code ? 'Create my login' : 'Sign in');
  show(h('h1', {}, code ? 'Set up your workspace' : 'Sign in to your workspace'),
    code && h('p', {}, 'Choose a passphrase of at least 12 characters. Save it in your password manager. It cannot be shown again.'),
    h('form', { onsubmit: async (ev) => {
      ev.preventDefault(); err.textContent = '';
      if (code && p.value !== p2.value) { err.textContent = 'The two passphrases are different.'; return; }
      go.disabled = true; go.textContent = 'Checking…';
      try {
        const key = await stretch(p.value, state);
        await api(code ? '/api/auth/claim' : '/api/auth/login', code ? { code, key } : { key });
        const next = new URLSearchParams(location.search).get('next') || '/';
        history.replaceState(null, '', '/');
        // Only paths on this site are followed.
        if (/^\/(oauth|connect)\/[^\\]*$/.test(next)) location.href = next; else start();
      } catch (e) { err.textContent = e.message; go.disabled = false; go.textContent = code ? 'Create my login' : 'Sign in'; }
    } }, h('p', {}, h('label', { for: 'p' }, 'Passphrase'), p), code && h('p', {}, h('label', { for: 'p2' }, 'Repeat passphrase'), p2), err, go));
}

async function home() {
  const o = await api('/api/owner/overview');
  if (!o.engine) return engineSetup();
  show(h('h1', {}, 'AI Workspace'), h('p', { class: 'soft' }, 'Asking the Google engine…'));
  const s = await tool('status');
  show(h('h1', {}, 'AI Workspace'),
    h('p', {}, s.emergency_stop ? 'Stopped. ' : 'Running. ', 'Last scheduled run: ' + (s.scheduler.last_trigger_run ? new Date(s.scheduler.last_trigger_run).toLocaleString() : 'none yet')),
    h('pre', {}, JSON.stringify(s, null, 2)), h('p', {}, 'MCP address: ', h('b', {}, o.mcp_url)),
    h('div', { class: 'row' }, !s.connections.github_app && h('a', { class: 'button', href: '/connect/github' }, 'Connect GitHub'), act('Sign out', async () => { await api('/api/auth/logout', {}); start(); }, 'quiet')));
}
function engineSetup() {
  const step = (text, ...t) => h('li', {}, text, ...t);
  const copy = (name) => act('Copy ' + (name === 'Code' ? 'the code' : 'the manifest'), async (b) => {
    copy.files = copy.files || (await api('/api/owner/engine-files', {})).files;
    await navigator.clipboard.writeText(copy.files.find((f) => f.name === name).source); b.textContent = 'Copied';
  });
  show(h('h1', {}, 'Connect your Google account'),
    h('p', {}, 'The engine runs in your own Google account. It stores everything in your Drive and keeps working when your phone is off.'),
    h('ol', { class: 'steps' },
      step('Open ', h('a', { href: 'https://script.google.com/home/projects/create', target: '_blank', rel: 'noopener' }, 'a new Apps Script project'), ' with your Google account. If the editor looks cut off, choose “Desktop site” in the Chrome menu.'),
      step('Copy the code. In Code.gs, select everything, paste, and save.', copy('Code')),
      step('Open Project Settings (the gear) and tick “Show "appsscript.json" manifest file in editor”.'),
      step('Copy the manifest. In appsscript.json, select everything, paste, and save.', copy('appsscript')),
      step('Tap Deploy, then New deployment. Choose the type Web app. Keep “Execute as: Me” and “Anyone”. Tap Deploy and allow access.'),
      step('If Google says it has not verified the app: this is your own script. Tap Advanced, then continue to it.'),
      step('Open the Web app URL that Google shows. It says “connected and running”.')),
    h('p', { class: 'soft' }, '“Anyone” only means that this workspace can reach the script. It refuses every request without your workspace\'s signature.'),
    act('Check connection', async () => { const o = await api('/api/owner/overview'); if (!o.engine) throw new Error('Not connected yet.'); home(); }));
}
async function start() {
  try {
    const s = await api('/api/auth/state');
    const code = location.pathname === '/setup' && location.hash.slice(1);
    if (!s.claimed && code) return passForm(s, code);
    if (!s.claimed) return show(h('h1', {}, 'AI Workspace'), h('p', {}, 'This workspace waits for its owner. Open the setup link you received.'));
    if (!s.signed_in) return passForm(s);
    await home();
  } catch (e) { show(h('h1', {}, 'AI Workspace'), h('p', { class: 'err' }, e.message), act('Try again', start)); }
}
start();
