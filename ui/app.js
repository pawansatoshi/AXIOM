'use strict';
// Setup and control page. No framework: it must stay fast on a low-end 32-bit phone.
const root = document.getElementById('app');
let csrf = '';
let lang = localStorage.lang || (navigator.language.startsWith('hi') ? 'hi' : 'en');
let theme = localStorage.theme || '';
if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
const t = (en) => (lang === 'hi' && HI[en]) || en;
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

/** Render untrusted model text as DOM nodes, never HTML. */
function responseMarkup(raw) {
  const out=h('div',{class:'response-markup'});
  const inline=s=>s.split(/(\*\*[^*]+\*\*|\*[^*\n]+\*|\x60[^\x60]+\x60|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g).map(x=>{if(x.startsWith('**')&&x.endsWith('**'))return h('strong',{},x.slice(2,-2));if(x.startsWith('*')&&x.endsWith('*')&&x.length>2)return h('em',{},x.slice(1,-1));if(x.startsWith('\x60')&&x.endsWith('\x60'))return h('code',{},x.slice(1,-1));const lk=/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(x);if(lk)return h('a',{href:lk[2],target:'_blank',rel:'noopener noreferrer'},lk[1]);return x;});
  const parts=String(raw).split(/\x60\x60\x60/);
  parts.forEach((part,i)=>{
    if(i%2){const n=part.indexOf('\n'),lang=n<0?'':part.slice(0,n),code=n<0?part:part.slice(n+1);out.append(h('div',{class:'code-panel'},h('div',{class:'code-bar'},h('span',{},lang||'Code'),act('Copy code',async b=>{await navigator.clipboard.writeText(code);b.textContent='Copied';})),h('pre',{},h('code',{},code))));return;}
    let list=null, tableRows=null;
    const flushTable=()=>{if(!tableRows||!tableRows.length)return;const head=tableRows[0];const bodyRows=tableRows.slice(1).filter(r=>!r.every(c=>/^:?-+:?$/.test(c.trim())));out.append(h('div',{class:'md-table-wrap'},h('table',{class:'md-table'},h('thead',{},h('tr',{},...head.map(c=>h('th',{},...inline(c.trim()))))),h('tbody',{},...bodyRows.map(r=>h('tr',{},...r.map(c=>h('td',{},...inline(c.trim())))))))));tableRows=null;};
    for(const line of part.split('\n')){
      if(/^\s*\|.+\|\s*$/.test(line)){list=null;const cells=line.trim().replace(/^\|/,'').replace(/\|$/,'').split('|');if(!tableRows)tableRows=[];tableRows.push(cells);continue;}
      flushTable();
      const m=line.match(/^(#{1,6})\s+(.*)$/),li=line.match(/^\s*[-*]\s+(.*)$/);
      if(li){if(!list){list=h('ul',{});out.append(list);}list.append(h('li',{},...inline(li[1])));continue;}
      list=null;if(m)out.append(h('h'+Math.min(4,m[1].length+1),{},...inline(m[2])));else if(line.trim())out.append(h('p',{},...inline(line)));
    }
    flushTable();
  });return out;
}
function localAnswer(q){
  const hindiPercent=q.match(/^\s*(-?\d+(?:\.\d+)?)\s*(?:ka|ke|का|के)\s*(-?\d+(?:\.\d+)?)\s*%\s*(?:(?:kitna|kitne|कितना|कितने)\s*(?:hai|है)?)?\s*\??$/iu);
  if(hindiPercent)return String(Number(hindiPercent[1])*Number(hindiPercent[2])/100);

  const u=q.match(/^\s*(-?\d+(?:\.\d+)?)\s*(km|m|cm|mm|kg|g|mg|h|min|s)\s+(?:to|in)\s+(km|m|cm|mm|kg|g|mg|h|min|s)\s*\??$/i);
  const units={km:[0,1000],m:[0,1],cm:[0,.01],mm:[0,.001],kg:[1,1000],g:[1,1],mg:[1,.001],h:[2,3600],min:[2,60],s:[2,1]};
  if(u){const a=units[u[2].toLowerCase()],b=units[u[3].toLowerCase()];if(a[0]===b[0])return Number((Number(u[1])*a[1]/b[1]).toPrecision(12))+' '+u[3];}
  const p=q.match(/^\s*(-?\d+(?:\.\d+)?)\s*%\s+of\s+(-?\d+(?:\.\d+)?)\s*\??$/i);if(p)return String(Number(p[1])*Number(p[2])/100);
  const b=q.match(/^\s*unicode (bold|italic|bold italic):\s*(.+)$/i);if(b)return Array.from(b[2],x=>{const mode=b[1].toLowerCase(),base=mode==='bold'?0x1d400:mode==='italic'?0x1d434:0x1d468;if(mode==='italic'&&x==='h')return 'ℎ';return /[A-Z]/.test(x)?String.fromCodePoint(base+x.charCodeAt(0)-65):/[a-z]/.test(x)?String.fromCodePoint(base+26+x.charCodeAt(0)-97):mode==='bold'&&/[0-9]/.test(x)?String.fromCodePoint(0x1d7ce+x.charCodeAt(0)-48):x;}).join('');
  const g=q.match(/^\s*(?:gcd|hcf|lcm)\s*\(?\s*(\d+)\s*[, ]\s*(\d+)\s*\)?\s*\??$/i);
  if(g){let a=Number(g[1]),b=Number(g[2]);if(Number.isSafeInteger(a)&&Number.isSafeInteger(b)){const x=a,y=b;while(b){const t=a%b;a=b;b=t;}const r=/^\s*lcm/i.test(q)?(a?x/a*y:0):a;if(Number.isSafeInteger(r))return String(r);}}
  const temp=q.match(/^\s*(-?\d+(?:\.\d+)?)\s*°?\s*([cfk])\s+(?:to|in)\s+°?\s*([cfk])\s*\??$/i);
  if(temp){const x=Number(temp[1]),a=temp[2].toLowerCase(),b=temp[3].toLowerCase(),k=a==='c'?x+273.15:a==='f'?(x-32)*5/9+273.15:x;if(k<0)return 'Temperature below absolute zero is invalid.';return Number((b==='c'?k-273.15:b==='f'?(k-273.15)*9/5+32:k).toPrecision(12))+' '+b.toUpperCase();}
  const wc=q.match(/^\s*word count:\s*([\s\S]+)$/i);if(wc)return 'Words: '+wc[1].trim().split(/\s+/).length+'\nCharacters: '+Array.from(wc[1]).length;
  return null;
}

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf': csrf }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ message: 'The server answered with HTTP ' + r.status }));
  if (!r.ok) { const e = new Error(j.message || 'Request failed'); e.code = j.error; throw e; }
  if (j.csrf) csrf = j.csrf;
  return j;
}
let prodMcpStatus = null;
async function loadProdMcpStatus() {
  try {
    const r = await fetch('/__dev/mcp/status', { credentials: 'same-origin' });
    prodMcpStatus = r.ok ? await r.json() : null;
  } catch { prodMcpStatus = null; }
  return prodMcpStatus;
}
function unwrapMcpResult(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  if (raw.structuredContent && typeof raw.structuredContent === 'object') return raw.structuredContent;
  const txt = Array.isArray(raw.content) && raw.content[0] && typeof raw.content[0].text === 'string' ? raw.content[0].text : '';
  if (txt) {
    try { return JSON.parse(txt); } catch { return { text: txt }; }
  }
  return raw;
}
async function localProviderList() {
  const [wsProv, wsKeys] = await Promise.all([api('/api/workspace/providers'), api('/api/workspace/provider-keys')]);
  const hints = (wsKeys && wsKeys.keys) || {};
  return {
    providers: (wsProv.providers || []).map((p) => ({
      id: p.id,
      label: p.label,
      available: Boolean(p.available || (hints[p.id] && hints[p.id].configured)),
      connected: Boolean(p.configured || (hints[p.id] && hints[p.id].configured)),
      enabled: Boolean(p.configured || (hints[p.id] && hints[p.id].configured)),
      confidential: p.privacy === 'confidential',
      privacy: p.privacy === 'confidential' ? 'Confidential-safe' : 'Public or engineering-safe only',
      privacy_terms: 'https://ai.google.dev/gemini-api/terms',
      source: 'https://ai.google.dev/pricing',
      free_terms: p.id === 'cloudflare' ? 'Optional Cloudflare Workers AI binding (never required).' : p.id === 'local-deterministic' ? 'Runs locally with zero API quota.' : 'Free tier only — zero billing required.',
      used_today: { requests: 0 },
      daily_requests: p.id === 'local-deterministic' ? 99999 : 1000,
      hint: (hints[p.id] && hints[p.id].hint) || '',
      optional: Boolean(p.id === 'cloudflare'),
    })),
    never_available: {
      openai: 'Paid API disabled by AXIOM zero-billing policy.',
      anthropic: 'Paid API disabled by AXIOM zero-billing policy.',
    },
  };
}
async function localToolFallback(name, args) {
  if (name === 'capabilities') return { roles: (await api('/api/workspace/roles')).roles || [] };
  if (name === 'provider_list') return localProviderList();
  if (name === 'task_list') {
    const q = args && args.status ? '?status=' + encodeURIComponent(args.status) : '';
    const r = await api('/api/workspace/tasks' + q);
    return { tasks: (r.tasks || []).map((x) => Object.assign({}, x, { updated: x.updated_at, created: x.created_at, next_run: x.next_run || null })), source: r.source };
  }
  if (name === 'task_create') return api('/api/workspace/tasks', args || {});
  if (name === 'task_get') {
    const x = await api('/api/workspace/tasks/' + encodeURIComponent(args.id));
    return Object.assign({}, x, { updated: x.updated_at, created: x.created_at });
  }
  if (name === 'task_cancel') return api('/api/workspace/tasks/' + encodeURIComponent(args.id) + '/cancel', {});
  if (name === 'task_retry') return api('/api/workspace/tasks/' + encodeURIComponent(args.id) + '/retry', {});
  if (name === 'schedule_list') return api('/api/workspace/schedules');
  if (name === 'schedule_save') return api('/api/workspace/schedules/toggle', { id: args.id, enabled: args.enabled });
  if (name === 'memory_read') {
    const r = await api('/api/workspace/memories');
    if (args && args.key) {
      const m = (r.memories || []).find((x) => x.key === args.key);
      return { value: m ? m.value : '', entries: m ? [m] : [] };
    }
    return { entries: (r.memories || []).map((m) => Object.assign({}, m, { author: 'owner', updated: m.updated_at })) };
  }
  if (name === 'memory_save') return api('/api/workspace/memories', { key: args.key, value: args.value, category: args.category || 'general' });
  if (name === 'memory_delete') return api('/api/workspace/memories/delete', { key: args.key });
  if (name === 'log_read') return api('/api/owner/audit');
  if (name === 'approval_list') return { approvals: [] };
  if (name === 'project_list') return { projects: [] };
  if (name === 'backup_list') return { backups: [] };
  if (name === 'connection_status') return { connections: { github_app: false, telegram: false, google: false } };
  if (name === 'ai_ask') return api('/api/workspace/ai', args || {});
  if (name === 'status') {
    const tList = await api('/api/workspace/tasks').catch(() => ({ tasks: [] }));
    const counts = {};
    for (const x of (tList.tasks || [])) counts[x.status] = (counts[x.status] || 0) + 1;
    return {
      emergency_stop: null,
      scheduler: { healthy: false, waiting_for_first_run: false, runtime_today_min: 0, runtime_limit_min: 90, last_trigger_run: null, repositories_synced: null },
      approvals_waiting: 0,
      last_backup: null,
      tasks: counts,
      connections: { github_app: false, telegram: false },
      source: prodMcpStatus && prodMcpStatus.configured ? 'prod_mcp' : 'local_d1',
    };
  }
  throw new Error(name + ' needs the paired Google Apps Script engine or an authorized live MCP connection.');
}
const tool = async (name, args, opts) => {
  if (overview && overview.engine) return (await api('/api/v1/tools/' + name, args || {})).result;
  const allowRo = prodMcpStatus && prodMcpStatus.configured && Array.isArray(prodMcpStatus.allowed_tools) && prodMcpStatus.allowed_tools.includes(name);
  const allowWk = opts && opts.confirm === true && prodMcpStatus && prodMcpStatus.configured && !prodMcpStatus.production_writes_blocked && Array.isArray(prodMcpStatus.allowed_work_tools) && prodMcpStatus.allowed_work_tools.includes(name);
  if (allowRo || allowWk) {
    try {
      const r = await api('/__dev/mcp/call', { name, arguments: args || {}, confirm: Boolean(allowWk) });
      return unwrapMcpResult(r.result);
    } catch (err) {
      if (allowRo && ['status', 'capabilities', 'provider_list', 'task_list', 'schedule_list', 'memory_read', 'approval_list', 'project_list', 'backup_list', 'log_read'].includes(name)) {
        return localToolFallback(name, args);
      }
      throw err;
    }
  }
  return localToolFallback(name, args);
};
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

function recoveryForm(state) {
  const token=h('input',{type:'password',autocomplete:'off',placeholder:'Recovery code'}),p=h('input',{type:'password',autocomplete:'new-password'}),p2=h('input',{type:'password',autocomplete:'new-password'});
  show(h('h1',{},'Reset passphrase'),field('Saved recovery code',token),field('New passphrase',p),field('Repeat passphrase',p2),act('Reset',async()=>{if(p.value.length<12||p.value!==p2.value)throw new Error('Use matching passphrases of at least 12 characters');await api('/api/auth/recovery-reset',{code:token.value.trim(),key:await stretch(p.value,state)});start();}),act('Back to sign in',async()=>passForm(state)));
}
function passForm(state, code) {
  const p = h('input', { type: 'password', id: 'p', autocomplete: code ? 'new-password' : 'current-password', required: true, minlength: 12 });
  const p2 = code && h('input', { type: 'password', id: 'p2', autocomplete: 'new-password', required: true });
  const err = h('p', { class: 'err', role: 'alert' });
  const go = h('button', {}, code ? t('Create my login') : t('Sign in'));
  show(h('h1', {}, code ? t('Set up your workspace') : t('Sign in to your workspace')),
    code && h('p', {}, t('Choose a passphrase of at least 12 characters. Save it in your password manager. It cannot be shown again.')),
    h('form', { onsubmit: async (ev) => {
      ev.preventDefault(); err.textContent = '';
      if (code && p.value !== p2.value) { err.textContent = t('The two passphrases are different.'); return; }
      go.disabled = true; go.textContent = t('Checking…');
      try {
        const key = await stretch(p.value, state);
        await api(code ? '/api/auth/claim' : '/api/auth/login', code ? { code, key } : { key });
        const next = new URLSearchParams(location.search).get('next') || '/';
        history.replaceState(null, '', '/');
        // Only paths on this site are followed.
        if (/^\/(oauth|connect)\/[^\\]*$/.test(next)) location.href = next; else start();
      } catch (e) { err.textContent = e.message; go.disabled = false; go.textContent = code ? t('Create my login') : t('Sign in'); }
    } }, h('p', {}, h('label', { for: 'p' }, t('Passphrase')), p), code && h('p', {}, h('label', { for: 'p2' }, t('Repeat passphrase')), p2), err, go),!code&&act('Forgot passphrase?',async()=>recoveryForm(state)));
}


// ---- dashboard ----
let overview = null;
const when = (v) => (v ? new Date(v).toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : t('never'));
const STATUS = { queued: 'Queued', running: 'Running', paused: 'Paused', waiting_approval: 'Waiting for you', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' };
const badge = (s) => h('span', { class: 'badge ' + s }, t(STATUS[s] || s));
const card = (...k) => h('section', { class: 'card' }, ...k);
const fact = (k, v) => h('div', { class: 'fact' }, h('span', { class: 'soft' }, k), h('b', {}, v));
const field = (label, el) => h('label', { class: 'field' }, h('span', {}, label), el);
const input = (attrs) => h('input', Object.assign({ type: 'text' }, attrs));
const select = (opts, attrs) => h('select', attrs, opts.map(([v, l]) => h('option', { value: v }, l)));
const empty = (text) => h('p', { class: 'soft' }, text);
const back = (to, label) => h('p', {}, h('a', { href: '#' + to }, '‹ ' + label));
const code = (text) => h('pre', { class: 'code', tabindex: 0 }, text);
/** Two taps for actions that cannot be undone. The browser's own dialogs are blocked in some app views. */
function careful(label, fn) {
  let armed = false;
  return act(label, async (b) => { if (!armed) { armed = true; b.textContent = t('Tap again to confirm'); setTimeout(() => { armed = false; b.textContent = label; }, 4000); return; } await fn(b); }, 'danger');
}
const refresh = () => route();

const PERMISSIONS = [['can_code', 'Autonomous coding', 'The background AI may use the permissions below by itself.'], ['can_branch', 'Branches and commits', 'Never on the default branch.'], ['can_pr', 'Pull requests', 'Open and review them.'], ['can_deploy', 'Deployments', 'Start GitHub workflows.']];
const rights = (p) => PERMISSIONS.filter(([k]) => p[k]).map(([, n]) => t(n)).join(', ') || t('Read-only');

// ---- the team ----
let roles = null;
/** Role list from the engine or local bundled 31-role registry. It changes only with a new version, so it is read once. */
const roleList = async () => {
  if (roles) return roles;
  let list = null;
  try { list = (await tool('capabilities')).roles; } catch { /* fallback below */ }
  if (!Array.isArray(list) || !list.length) list = (await api('/api/workspace/roles')).roles || [];
  roles = Object.fromEntries(list.map((r) => [r.id, r]));
  return roles;
};
const LIVE = ['queued', 'running', 'paused', 'waiting_approval'];
const PART = { done: 'Done', working: 'Working', next: 'Next' };
/** A role counts as working only while its task really runs. */
const partState = (task, p) => (p.state !== 'working' || task.status === 'running' ? PART[p.state] || p.state : STATUS[task.status] || task.status);
const steps = (n) => n + ' ' + t(n === 1 ? 'step' : 'steps');
/** A provider can stop before its request limit, so a used-up one shows a full bar. */
const meter = (label, used, max, unit, note) => h('div', { class: 'meter' }, h('div', { class: 'fact' }, h('span', {}, label), h('b', {}, used + ' / ' + max + (unit ? ' ' + unit : ''))), h('progress', { max: max || 1, value: note ? max : used, 'aria-label': label }), note && h('p', { class: 'soft' }, note));
const liveList = (tasks) => h('ul', { class: 'list' }, tasks.map((x) => { const now = (x.team || []).find((p) => p.state === 'working'); return h('li', {}, h('a', { href: '#task/' + x.id }, h('b', {}, x.title), h('span', { class: 'soft' }, (now && roles && roles[now.role] ? roles[now.role].name + ' · ' : '') + (x.status === 'running' ? t('since') + ' ' + when(x.updated) : t('continues') + ' ' + when(x.next_run))), badge(x.status))); }));

const PAGES = {
  async engines() {
    const [registry, providers] = await Promise.all([api('/api/owner/engines'), tool('provider_list')]);
    const name = input({ maxlength: 80, placeholder: 'Engine name' });
    const kind = select([['cli','CLI'],['mcp','MCP'],['api','API'],['local','Local AI']]);
    const target = input({ maxlength: 300, placeholder: 'Package name or endpoint (no secrets)' });
    const auth = select([['oauth','OAuth / login'],['key','API key'],['env','Environment variable'],['none','None']]);
    const discovered = await api('/api/owner/free-models').catch((e) => ({ models: [], error: e.message }));
    return [h('h1', {}, 'Engine & Connector Manager'),
      card(h('h2', {}, 'Live free model discovery'), h('p', { class: 'soft' }, 'Zero-priced OpenRouter catalog entries; availability and execution are not guaranteed. Public prompts only.'), discovered.error && h('p', { class: 'err' }, discovered.error), ...discovered.models.slice(0, 40).map((m) => fact(m.name || m.id, m.id)), !discovered.models.length && empty('No verified zero-priced catalog entries returned.'), act('Refresh models', refresh)),
      card(h('h2', {}, 'Existing AI providers'), ...providers.providers.map(p => fact(p.label, p.available ? 'Available' : 'Unavailable')), h('a', {href:'#providers'}, 'Manage provider credentials')),
      card(h('h2', {}, 'Engine catalog'), ...[
      ['OpenCode','opencode','none','Promotional free models'],
      ['Kilo CLI','@kilocode/cli','oauth','Auto Free; public data only'],
      ['Freebuff','freebuff','oauth','Ad-supported; terms must be checked'],
      ['Freepi','free-pi-cli','oauth','Offer and package must be verified'],
      ['AtomCode','AtomCode','oauth','Package and offer unverified'],
      ['CCode','CCode','oauth','Package and offer unverified'],
      ['Google Antigravity','agy','oauth','Free allowance must be verified'],
      ['Gemini CLI','gemini','key','Bring own eligible quota'],
      ['Qwen Code','qwen','key','Bring own eligible quota'],
      ['Aider','aider','key','Bring own eligible quota'],
      ['Goose','goose','key','Bring own eligible quota'],
      ['Ollama','ollama','none','Requires compute']
      ].map(([n,p,a,note])=>h('div',{class:'item'},h('div',{},h('b',{},n),h('p',{class:'soft'},note)),act('Register',async()=>{await api('/api/owner/engines',{name:n,kind:n==='Ollama'?'local':'cli',target:p,auth:a});refresh();}))),h('p',{class:'soft'},'Catalog entries are not installed or authenticated. No guaranteed unlimited quota.')),
      card(h('h2', {}, 'Register any engine'), field('Name',name),field('Type',kind),field('Package or endpoint',target),field('Authentication',auth),
        h('p',{class:'soft'},'Registration only. Engines stay disabled until a trusted runner and free quota are verified. Never paste credentials here.'),
        act('Add engine',async()=>{await api('/api/owner/engines',{name:name.value,kind:kind.value,target:target.value,auth:auth.value});refresh();})),
      card(h('h2',{},'Registered engines'), ...registry.entries.map(e=>h('div',{class:'item'},h('div',{},h('b',{},e.name),h('p',{},e.kind+' · '+e.status+' · disabled'),h('p',{class:'soft'},e.target)),careful('Remove',async()=>{await api('/api/owner/engines',{remove:e.id});refresh();}))),!registry.entries.length&&empty('No custom engines registered.'))];
  },
  async home() {
    return unifiedChatPage();
  },
  // Retain the legacy Drive-backed chat for migration and recovery only.
  async legacyChat() {
    const chat = h('div',{'aria-live':'polite',class:'conversation'});
    const question = h('textarea',{rows:1,placeholder:'Ask anything…','aria-label':'Chat message',style:'width:100%;font-size:16px'});
    const welcome=h('div',{class:'chat-welcome'},h('h1',{},'How can I help you?'),h('p',{class:'soft'},'Research. Create. Build. Solve.')); chat.append(welcome);
    const publicOK = h('input',{type:'checkbox'});
    const history=[];
    // Device-local archive is not a cloud backup. Keep it opt-in on shared devices.
    // Drive is the durable archive; the in-memory cache is disposable.
    let chatId=crypto.randomUUID(), cloudChats=[], cloudQueue=Promise.resolve();
    const saveState=h('span',{class:'soft'},'Drive sync ready');
    const cloudIds=new Map();
    const persist=()=>{if(!history.length)return;const id=chatId, messages=JSON.parse(JSON.stringify(history)), title=messages[0].text.slice(0,80), updated=new Date().toISOString();const record={id,title,updated,messages};cloudChats=[record,...cloudChats.filter(x=>x.id!==id)];saveState.textContent='Drive sync pending';cloudQueue=cloudQueue.catch(()=>{}).then(async()=>{const content=JSON.stringify(record);if(content.length>180000)throw Error('Chat exceeds current Drive read limit; export before continuing');const r=await tool('drive_save',{folder:'reports',name:'axiom-thread-'+id+'.json',content,type:'application/json',...(cloudIds.has(id)?{id:cloudIds.get(id)}:{})});if(!r.id)throw Error('Drive did not return a file ID');cloudIds.set(id,r.id);saveState.textContent='Saved to Google Drive';}).catch(e=>{saveState.textContent='Drive sync failed: '+e.message;});};
    const searchBox=h('input',{type:'search',placeholder:'Search synced chats'});
    const results=h('div',{class:'chat-search-results'});
    const drawer=h('dialog',{class:'chat-settings chat-drawer'});
    const showChats=()=>{const q=searchBox.value.trim().toLowerCase();results.replaceChildren(h('p',{class:'soft'},cloudChats.length+' loaded chats'),...cloudChats.filter(x=>!q||x.title.toLowerCase().includes(q)||x.messages.some(m=>m.text.toLowerCase().includes(q))).map(x=>act(x.title,async()=>{chatId=x.id;archiveId=null;history.splice(0,history.length,...x.messages);chat.replaceChildren();for(const m of history)chat.append(m.role==='user'?h('div',{class:'chat-bubble'},m.text):responseMarkup(m.text));drawer.close();chat.scrollTop=chat.scrollHeight;},'quiet')));};
    const syncChats=async()=>{await cloudQueue;const r=await tool('drive_list',{folder:'reports',name:'axiom-thread-',limit:200});let failed=0;for(const file of r.files||[]){try{const data=JSON.parse((await tool('drive_read',{id:file.id,max_chars:200000})).content);if(!data.id||typeof data.title!=='string'||!Array.isArray(data.messages)||data.messages.some(m=>!['user','assistant'].includes(m.role)||typeof m.text!=='string'))throw Error('Invalid archive');cloudIds.set(data.id,file.id);cloudChats=[data,...cloudChats.filter(x=>x.id!==data.id)];}catch{failed++;}}cloudChats.sort((a,b)=>String(b.updated).localeCompare(String(a.updated)));saveState.textContent='Drive loaded '+cloudChats.length+' chats; '+failed+' failed. Current listing limited to 200.';showChats();};
    searchBox.addEventListener('input',showChats);
    drawer.append(h('h2',{},'Chats'),searchBox,saveState,act('Sync from Google Drive',syncChats),act('Retry current chat backup',async()=>{persist();await cloudQueue;}),results,act('Close',async()=>drawer.close()));
    let ratings={good:0,bad:0};
    const quality=h('p',{class:'soft'},'Session feedback: no ratings yet');
    const rate=(good)=>{ratings[good?'good':'bad']++;quality.textContent='Session feedback: '+ratings.good+' helpful / '+ratings.bad+' unhelpful (not measured accuracy)';};
    const feedback=(raw)=>{let done=false;return h('div',{class:'composer-actions'},act('Helpful',async b=>{if(done)return;done=true;rate(true);b.textContent='Rated';}),act('Needs improvement',async b=>{if(done)return;done=true;rate(false);b.textContent='Rated';}));};
    let archiveId=null;
    const archiveList=h('div',{});
    const restore=async id=>{const r=await tool('drive_read',{id,max_chars:200000});const data=JSON.parse(r.content);if(!Array.isArray(data)||data.some(x=>!x||!['user','assistant'].includes(x.role)||typeof x.text!=='string'))throw new Error('Invalid chat archive');history.splice(0,history.length,...data);archiveId=id;chat.replaceChildren();for(const x of history)chat.append(x.role==='user'?h('div',{class:'chat-bubble'},x.text):responseMarkup(x.text));chat.scrollTop=chat.scrollHeight;};
    const archives=h('details',{},h('summary',{},'Chat history'),act('Load history',async()=>{const r=await tool('drive_list',{folder:'reports',name:'axiom-chat-',limit:100});archiveList.replaceChildren(...r.files.filter(x=>x.name.startsWith('axiom-chat-')&&x.name.endsWith('.json')).map(x=>act(x.name,async()=>restore(x.id))));}),archiveList);
    const attachment=h('input',{type:'file',accept:'.txt,.md,.csv,.json,.log', 'aria-label':'Attach text file'});
    const memory=h('textarea',{rows:2,placeholder:'Personal instructions for this chat (private by default)'});
    const preferences=h('details',{},h('summary',{},'Personal instructions'),memory,h('p',{class:'soft'},'Saved instructions use shared AXIOM Drive memory, readable by authorized agents. Do not save secrets.'),act('Load saved',async()=>{const r=await tool('memory_read',{key:'axiom-owner-chat-instructions'});memory.value=r.value;}),act('Save to Drive',async()=>{await tool('memory_save',{key:'axiom-owner-chat-instructions',value:memory.value});}));
    const exportChat=act('Export chat',async()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(history,null,2)],{type:'application/json'}));const a=h('a',{href:url,download:'axiom-chat.json'});a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
    const provider=select([['','Auto'],['axiom','AXIOM Engine (No AI)'],['cloudflare','Cloudflare'],['gemini','Gemini'],['groq','Groq'],['openrouter','OpenRouter']]);
    const skill=select([['','General'],['writing','Writing / X posts'],['research','Research'],['code','Coding'],['education','Education'],['translate','Translation'],['dictionary','Dictionary']]);
    const send = async () => {
      let q = question.value.trim(); const file=attachment.files[0]; if(file){if(file.size>40000)throw new Error('Text attachment must be under 40 KB');if(!/\.(txt|md|csv|json|log)$/i.test(file.name))throw new Error('Only text attachments are supported');q+='\n\nAttached text ('+file.name+'):\n'+await file.text();attachment.value='';} if(!q.trim()) return;
      question.value=''; welcome.remove();
      chat.append(h('div',{class:'chat-bubble'},q)); history.push({role:'user',text:q,at:new Date().toISOString()});persist();
      const answer=h('div',{style:'padding:12px;white-space:pre-wrap;overflow-wrap:anywhere'},'Checking…');chat.append(answer); answer.scrollIntoView({block:'nearest'});
      const local=localAnswer(q);if(local!==null){history.push({role:'assistant',text:local,at:new Date().toISOString()});persist();answer.replaceChildren(responseMarkup(local),h('p',{class:'soft'},'Built-in tool · no AI quota'),act('Copy',async()=>navigator.clipboard.writeText(local)));return;}
      const m=q.match(/^\s*(-?\d+(?:\.\d+)?)\s*([+*/×÷-])\s*(-?\d+(?:\.\d+)?)\s*\??\s*$/);
      if(m){const a=Number(m[1]),b=Number(m[3]),op=m[2];const n=op==='+'?a+b:op==='-'?a-b:op==='*'||op==='×'?a*b:a/b;answer.textContent=Number.isFinite(n)?String(n)+'\nBuilt-in calculator · no AI quota used':'Cannot calculate a finite result.';return;}
      if(provider.value==='axiom'||!navigator.onLine){const msg='AXIOM Engine: this question is not supported by the current offline tools. Try arithmetic, percentages, unit conversions, GCD/LCM or word count. No external AI was called.';history.push({role:'assistant',text:msg,at:new Date().toISOString()});persist();answer.textContent=msg;return;}
      try {
        answer.textContent='Contacting free AI router…';
        const modes={translate:'Translate into the requested language, preserve meaning and formatting; ask for target language if missing. ',dictionary:'Explain meaning, pronunciation, part of speech, examples and synonyms; acknowledge uncertainty. ',writing:'Write polished, copy-ready content in the requested language and format. Respect requested Unicode styling and platform length. ',research:'Distinguish verified facts from uncertainty. Do not invent citations or claim browsing. ',code:'Provide complete usable code in fenced blocks and explain testing limits. ',education:'Explain step by step at the requested educational level. '};
        const context=publicOK.checked?'':history.slice(0,-1).slice(-6).map(x=>x.role+': '+x.text).join('\n').slice(-12000);const instructions=publicOK.checked?'':memory.value.slice(0,2000);const r=await tool('ai_ask',{prompt:(modes[skill.value]||'')+(instructions?'Personal instructions: '+instructions+'\n':'')+(context?'Earlier conversation (context only):\n'+context+'\n':'')+q,privacy:publicOK.checked?'public':'confidential',tier:'small',...(provider.value?{provider:provider.value}:{})});
        history.push({role:'assistant',text:r.text||'',at:new Date().toISOString()});persist();
        answer.replaceChildren(responseMarkup(r.text||'No text returned'),act('Copy response',async b=>{await navigator.clipboard.writeText(r.text||'');b.textContent='Copied';}),feedback(r.text),h('p',{class:'soft'},[r.provider,r.model,r.tokens!==undefined?r.tokens+' tokens':''].filter(Boolean).join(' · ')));
      }catch(e){answer.replaceChildren(h('p',{class:'err'},e.message),h('p',{class:'soft'},'For non-sensitive questions, allow public providers and try again. Private prompts are never automatically sent to public providers.'));}
    };
    
    const settings=h('dialog',{class:'chat-settings'},h('h2',{},'Chat settings'),field('AI provider',provider),field('Mode',skill),h('label',{class:'pick'},publicOK,h('span',{},'Allow public AI for non-sensitive messages')),archives,preferences,quality,exportChat,act('Save chat to Drive',async()=>{const content=JSON.stringify(history,null,2);if(!history.length)throw new Error('No conversation to save');if(content.length>180000)throw new Error('Export locally instead');const r=await tool('drive_save',{folder:'reports',name:'axiom-chat-'+Date.now()+'.json',content,type:'application/json',...(archiveId?{id:archiveId}:{})});archiveId=r.id||archiveId;}),act('Close',async()=>settings.close()));
    attachment.hidden=true;
    const fileLabel=h('span',{class:'soft chat-file'});
    attachment.addEventListener('change',()=>{fileLabel.textContent=attachment.files[0]?.name||'';});
    question.addEventListener('input',()=>{question.style.height='auto';question.style.height=Math.min(question.scrollHeight,120)+'px';});
    return [h('section',{class:'chat-shell'},h('header',{class:'chat-header'},act('☰',async()=>{showChats();drawer.showModal();await syncChats();},'quiet'),h('b',{},'AXIOM'),act('Settings',async()=>settings.showModal(),'quiet'),act('New chat',async()=>{chat.replaceChildren(welcome);question.value='';history.length=0;archiveId=null;chatId=crypto.randomUUID();})),chat,drawer,settings,h('div',{class:'composer compact-composer'},fileLabel,attachment,h('div',{class:'chat-input-row'},act('+',async()=>attachment.click(),'quiet'),question,act('↑',async()=>{await send();fileLabel.textContent=attachment.files[0]?.name||'';question.style.height='auto';})),h('div',{class:'chat-footer'},h('a',{href:'#workspace'},'Workspace'),h('a',{href:'#providers'},'AI engines'))))];
  },
  async operations() {
    const [s, p, o, list, metrics] = await Promise.all([
      tool('status'),
      tool('provider_list'),
      api('/api/owner/overview'),
      tool('task_list', { limit: 100 }),
      api('/api/workspace/metrics').catch(() => null),
    ]);
    const live = (list.tasks || []).filter((x) => LIVE.includes(x.status) && x.kind !== 'external');
    overview = o;
    const isPaired = Boolean(o && o.engine);
    const mcpLive = Boolean(prodMcpStatus && prodMcpStatus.configured);
    const who = select([['ai_agent', t('One agent, uses less quota')], ['ai_team', t('Expert team, checked')]]);
    const goal = h('textarea', { rows: 3, 'aria-label': t('Give the AI a task'), placeholder: t('For example: research free hosting options and save a report') });
    const w = o.watchdog;
    return [
      h('h1', {}, 'AXIOM Operations'),
      s.emergency_stop ? card(h('h2', {}, t('Everything is stopped')), h('p', {}, when(s.emergency_stop.at) + ' · ' + s.emergency_stop.by), act(t('Resume work'), async () => { await tool('emergency_resume'); refresh(); }))
        : h('p', { class: 'state ' + (isPaired && (s.scheduler.healthy || s.scheduler.waiting_for_first_run) ? 'good' : mcpLive ? 'good' : 'warn') },
            isPaired
              ? (s.scheduler.waiting_for_first_run ? t('Connected. Google starts the first run within 5 minutes.') : s.scheduler.healthy ? t('Running on Google, even when your phone is off') : t('Google has not run the schedule in the last 15 minutes'))
              : (mcpLive ? 'Connected to live Production MCP (' + prodMcpStatus.allowed_tool_count + ' read-only tools)' : 'Running standalone on local D1 (pair Apps Script or configure MCP token for live sync)')),
      ...(o.services || []).filter((x) => x.problem || (x.connected && x.ends_at && x.ends_at < Date.now() + 3 * 864e5)).map((x) => h('p', { class: 'err' }, x.label + ': ' + (x.problem || t('access ends') + ' ' + when(x.ends_at)) + ' ', h('a', { href: x.page }, t('Open')))),
      o.gateway_approvals > 0 && h('a', { class: 'button wide', href: '/connect/approvals' }, t('Emails waiting for you') + ' (' + o.gateway_approvals + ')'),
      s.approvals_waiting > 0 && h('a', { class: 'button wide', href: '#approvals' }, t('Decide now') + ' (' + s.approvals_waiting + ')'),
      card(h('h2', {}, t('Give the AI a task')), goal, field(t('Who does it'), who), act(t('Start'), async () => {
        if (!goal.value.trim()) throw new Error(t('Write what should be done.'));
        const r = isPaired
          ? await tool('task_create', { kind: who.value, title: goal.value.trim().split('\n')[0].slice(0, 100), input: { prompt: goal.value.trim() } })
          : await api('/api/workspace/tasks', { kind: who.value, title: goal.value.trim().split('\n')[0].slice(0, 100), input: { prompt: goal.value.trim() } });
        location.hash = 'task/' + r.id;
      }), h('p', { class: 'soft' }, isPaired ? t('It starts within 5 minutes and uses only free AI quota.') : 'Queued in local D1 workspace (zero paid quota).')),
      card(h('h2', {}, t('Working now')), live.length ? liveList(live.slice(0, 6)) : empty(t('Nothing is running. Scheduled work starts by itself.')), live.length > 6 && h('a', { href: '#tasks' }, t('Show all') + ' (' + live.length + ')')),
      metrics && card(h('h2', {}, 'Measured Workspace Metrics'),
        fact('Conversations', metrics.counts.conversations),
        fact('Messages', metrics.counts.messages),
        fact('Memories', metrics.counts.memories),
        fact('Lessons logged', metrics.counts.lessons),
        fact('Local tasks', metrics.counts.tasks),
        fact('Holdout benchmark', metrics.benchmark.passed + '/' + metrics.benchmark.total + ' (' + Math.round(metrics.benchmark.accuracy * 100) + '%)'),
        fact('Providers ready', Object.entries(metrics.providers_configured || {}).filter(([, v]) => v).map(([k]) => k).join(', ') || 'local_deterministic')),
      card(h('h2', {}, t('Free limits today')), meter(t('Google run time'), (s.scheduler && s.scheduler.runtime_today_min) || 0, (s.scheduler && s.scheduler.runtime_limit_min) || 90, 'min'), ...(p.providers || []).filter((x) => x.enabled).map((x) => meter(x.label, (x.used_today && x.used_today.requests) || 0, x.daily_requests || 1000, t('requests'), x.blocked_until && t('Used up. Returns') + ' ' + when(x.blocked_until))),
        h('div', { class: 'row' }, h('a', { href: '#providers' }, t('Manage providers')), h('a', { href: '#engines' }, 'CLI & MCP engines'), h('a', { href: '#mcphub' }, 'MCP Hub'))),
      card(h('h2', {}, t('Health')), fact('Mode', isPaired ? 'Paired Apps Script' : mcpLive ? 'Live Production MCP' : 'Standalone Local D1'), fact(t('Last scheduled run'), when(s.scheduler && s.scheduler.last_trigger_run)), fact(t('Last backup'), when(s.last_backup)), ...Object.entries(s.tasks || {}).map(([k, v]) => fact(t(STATUS[k] || k), v))),
      w && w.ok === false && h('p', { class: 'err' }, t('The last check of the Google engine failed') + ': ' + w.error),
      isPaired && !s.emergency_stop && careful(t('Emergency stop'), async () => { await tool('emergency_stop', { reason: 'dashboard' }); refresh(); }),
    ];
  },
  /** Every number here comes from tasks of the last 14 days. A role that never worked says so. */
  async team() {
    const [list, all] = await Promise.all([tool('task_list', { limit: 200 }), roleList()]);
    const done = {}, live = {};
    list.tasks.forEach((x) => (x.team || []).forEach((p) => {
      if (p.state === 'done') { const d = done[p.role] = done[p.role] || { parts: 0, steps: 0, last: '' }; d.parts++; d.steps += p.steps; if (p.ended > d.last) d.last = p.ended; }
      if (p.state === 'working' && LIVE.includes(x.status)) live[p.role] = live[p.role] || x;
    }));
    const row = (r) => { const d = done[r.id], x = live[r.id]; return h('li', { class: 'role' + (x ? ' on' : '') }, h('div', {}, h('b', {}, r.name), h('p', { class: 'soft' }, r.duty), h('p', { class: 'fine' }, d ? d.parts + ' ' + t(d.parts === 1 ? 'part finished' : 'parts finished') + ', ' + steps(d.steps) + ', ' + t('last') + ' ' + when(d.last) : t('Not used yet'))), x && h('a', { class: 'badge ' + x.status, href: '#task/' + x.id }, x.status === 'running' ? t('Working') : t(STATUS[x.status]))); };
    const list_ = Object.values(all), chiefs = list_.filter((r) => r.chief === 'coordinator'), of = (c) => list_.filter((r) => r.chief === c.id);
    const goals = list.tasks.filter((x) => x.kind === 'ai_team');
    return [h('h1', {}, t('Team')), h('p', { class: 'lead' }, t('The coordinator picks only the roles a goal needs. Roles rest until then and cost nothing.')),
      h('dl', { class: 'stats' }, [[list_.length, 'roles'], [Object.keys(done).length, 'have worked'], [Object.values(live).filter((x) => x.status === 'running').length, 'working now']].map(([n, l]) => h('div', {}, h('dd', {}, n), h('dt', {}, t(l))))),
      h('ul', { class: 'roles top' }, row(all.coordinator)),
      h('div', { class: 'grid' }, ...chiefs.map((c) => h('details', { class: 'card', open: innerWidth > 900 || [c].concat(of(c)).some((r) => live[r.id] || done[r.id]) }, h('summary', {}, t(c.id[0].toUpperCase() + c.id.slice(1))), h('ul', { class: 'roles' }, [c].concat(of(c)).map(row))))),
      card(h('h2', {}, t('Goals of the team')), goals.length ? h('ul', { class: 'list' }, goals.slice(0, 15).map((x) => h('li', {}, h('a', { href: '#task/' + x.id }, h('b', {}, x.title), h('span', { class: 'soft' }, when(x.updated)), badge(x.status))))) : empty(t('The team has not had a goal yet. Give it one on the first page.')))];
  },
  async tasks(status) {
    const r = await tool('task_list', Object.assign({ limit: 100 }, status ? { status } : {}));
    return [h('h1', {}, t('Tasks')),
      select([['', t('All')]].concat(Object.keys(STATUS).map((k) => [k, t(STATUS[k])])), { 'aria-label': t('Status'), onchange: (e) => { location.hash = 'tasks/' + e.target.value; } }),
      h('ul', { class: 'list' }, r.tasks.map((x) => h('li', {}, h('a', { href: '#task/' + x.id }, h('b', {}, x.title), h('span', { class: 'soft' }, x.kind + ' · ' + when(x.updated)), badge(x.status))))),
      !r.tasks.length && empty(t('No tasks here yet.')), h('p', {}, h('a', { href: '#schedules' }, t('Recurring work')))];
  },
  async task(id) {
    const x = await tool('task_get', { id });
    if (x.team) await roleList();
    const live = LIVE.includes(x.status), last = x.checkpoints[x.checkpoints.length - 1], work = (last && last.state && last.state.work) || [];
    const activity = h('div', { 'aria-live': 'polite' }, h('p', { class: 'soft' }, 'Checking live scheduler…'));
    const started = Date.parse(x.created);
    const updateActivity = async () => {
      if (!activity.isConnected) return;
      try {
        const [fresh, s] = await Promise.all([tool('task_get', { id }), tool('status')]);
        if (!activity.isConnected) return;
        const age = Number.isFinite(started) ? Math.max(0, Math.floor((Date.now() - started) / 1000)) : 0;
        const sched = s && s.scheduler;
        activity.replaceChildren(
          fact('Live status', fresh.status),
          fact('Elapsed', Math.floor(age / 60) + 'm ' + (age % 60) + 's'),
          sched ? fact('Last scheduler run', when(sched.last_run)) : null,
          sched ? fact('Scheduler runtime', sched.runtime_today_min + ' / ' + sched.runtime_limit_min + ' min') : null,
          fact('Last checked', new Date().toLocaleTimeString()),
          h('p', { class: 'soft' }, fresh.status === 'queued' ? 'Waiting for scheduler; AI has not started.' : fresh.status === 'running' ? 'Worker is executing.' : 'Current state: ' + fresh.status),
          ...(fresh.checkpoints || []).slice(-3).map((c) => h('p', { class: 'text' }, when(c.ts) + ' · ' + c.summary)),
          fresh.error && h('p', { class: 'err' }, String(fresh.error.message || fresh.error)),
        );
        if (fresh.status !== x.status || fresh.updated !== x.updated) { refresh(); return; }
      } catch (e) {
        if (activity.isConnected) activity.replaceChildren(h('p', { class: 'err' }, 'Live check failed: ' + (e && e.message || e)));
      }
      if (activity.isConnected && live) setTimeout(updateActivity, 15000);
    };
    if (overview && overview.engine) setTimeout(updateActivity, 1000);
    return [back('tasks', t('Tasks')), h('h1', {}, x.title), badge(x.status),
      overview && overview.engine ? card(h('h2', {}, 'Live activity'), activity) : null,
      card(fact(t('Created by'), x.created_by), fact(t('Updated'), when(x.updated)), fact(t('Attempts'), x.attempts + ' / ' + x.max_attempts), live && x.next_run && x.status !== 'running' && fact(t('Next run'), when(x.next_run)), x.worker && fact(t('Worker'), x.worker), x.ai_tokens > 0 && fact(t('AI tokens used'), x.ai_tokens.toLocaleString('en-IN'))),
      x.team && card(h('h2', {}, t('Team')), h('ol', { class: 'parts' }, x.team.map((p, i) => { const w = p.state === 'done' && work[i]; return h('li', { class: p.state }, h('div', { class: 'fact' }, h('b', {}, roles[p.role] ? roles[p.role].name : p.role), h('span', { class: 'badge ' + (p.state === 'done' ? 'done' : p.state === 'working' ? x.status : '') }, t(partState(x, p)))), p.steps > 0 && h('p', { class: 'fine' }, steps(p.steps) + (w && Object.keys(w.tools || {}).length ? ': ' + Object.entries(w.tools).map(([k, n]) => k + ' ' + n).join(', ') : '')), w && h('details', {}, h('summary', {}, t('Task and result')), h('p', { class: 'soft text' }, w.task), h('p', { class: 'text' }, w.result))); }))),
      x.error && h('p', { class: x.status === 'failed' ? 'err' : 'soft' }, x.error), x.result && card(h('h2', {}, t('Result')), h('p', { class: 'text' }, x.result)),
      x.checkpoints.length > 0 && card(h('h2', {}, t('Checkpoints')), h('ol', { class: 'log' }, x.checkpoints.slice().reverse().map((c) => h('li', { value: c.seq }, h('span', { class: 'soft' }, when(c.ts) + ' · ' + c.actor), h('p', { class: 'text' }, c.summary))))),
      h('details', {}, h('summary', {}, t('Input')), code(JSON.stringify(x.input, null, 2))),
      h('div', { class: 'row' }, act(t('Refresh'), refresh, 'quiet'), live && careful(t('Cancel task'), async () => { await tool('task_cancel', { id }); refresh(); }), ['failed', 'cancelled'].includes(x.status) && act(t('Run again'), async () => { await tool('task_retry', { id }); refresh(); }))];
  },
  async schedules() {
    const r = await tool('schedule_list');
    const items = r.schedules || [];
    return [back('tasks', t('Tasks')), h('h1', {}, t('Recurring work')),
      !items.length && empty('No schedules configured.'),
      ...items.map((x) => card(h('h2', {}, x.title), fact(t('Every'), x.every_minutes >= 60 ? (x.every_minutes / 60).toFixed(x.every_minutes % 60 ? 1 : 0) + ' h' : x.every_minutes + ' min'), fact(t('Last run'), when(x.last_run)), fact(t('Next run'), x.enabled ? when(x.next_run) : t('Off')),
        act(x.enabled ? t('Turn off') : t('Turn on'), async () => { await tool('schedule_save', { id: x.id, enabled: !x.enabled }); refresh(); }, 'quiet')))];
  },
  async approvals() {
    const [r, o] = await Promise.all([tool('approval_list'), api('/api/owner/overview')]);
    return [h('h1', {}, t('Approvals')), o.gateway_approvals > 0 && h('a', { class: 'button wide', href: '/connect/approvals' }, t('Emails waiting for you') + ' (' + o.gateway_approvals + ')'), !r.approvals.length && !o.gateway_approvals && empty(t('Nothing is waiting for you.')), ...r.approvals.map((a) => {
      const decide = (approve) => async () => { await tool('approval_decide', { id: a.id, approve }); refresh(); };
      return card(h('h2', {}, a.tool), h('p', {}, a.by + ' · ' + when(a.created)), ...Object.entries(a.args).map(([k, v]) => h('div', {}, h('span', { class: 'soft' }, k), h('p', { class: 'text' }, typeof v === 'string' ? v : JSON.stringify(v, null, 2)))),
        h('div', { class: 'row' }, act(t('Approve'), decide(true)), act(t('Deny'), decide(false), 'quiet')), h('p', { class: 'soft' }, t('Expires') + ' ' + when(a.expires)));
    })];
  },
  async projects() {
    const [{ projects }, s] = await Promise.all([tool('project_list'), tool('status')]);
    if (!s.connections.github_app && !projects.length) return [h('h1', {}, t('Projects')), card(h('h2', {}, 'GitHub'), h('p', {}, t('GitHub creates a private app for you. You choose which repositories it sees.')), h('a', { class: 'button', href: '/connect/github' }, t('Connect GitHub')))];
    const chosen = new Set(), list = h('ul', { class: 'list' }), count = h('p', { class: 'soft', 'aria-live': 'polite' }), bar = h('div', {}), note = h('p', { 'aria-live': 'polite' });
    const find = input({ type: 'search', placeholder: t('Search repositories'), 'aria-label': t('Search repositories'), autocapitalize: 'off' });
    const views = { all: (p) => !p.hidden, private: (p) => !p.hidden && p.private, changeable: (p) => !p.hidden && PERMISSIONS.some(([k]) => p[k]), backup: (p) => !p.hidden && p.backup, unreachable: (p) => !p.hidden && p.unreachable, hidden: (p) => p.hidden };
    const view = select([['all', t('All')], ['private', t('Private')], ['changeable', t('Agents may change')], ['backup', t('Backed up')], ['unreachable', t('No longer reachable')], ['hidden', t('Removed')]], { 'aria-label': t('Show') });
    const shown = () => { const words = find.value.toLowerCase().split(/\s+/).filter(Boolean); return projects.filter((p) => views[view.value](p) && words.every((w) => [p.name, p.repo, p.description, p.language].join(' ').toLowerCase().includes(w))).sort((x, y) => String(y.pushed || '').localeCompare(String(x.pushed || ''))); };
    const draw = () => {
      const rows = shown();
      count.textContent = rows.length + ' / ' + projects.filter((p) => !p.hidden).length + ' ' + t('repositories') + (chosen.size ? ' · ' + chosen.size + ' ' + t('selected') : '');
      list.replaceChildren(...rows.map((p) => h('li', { class: 'choose' }, h('input', { type: 'checkbox', checked: chosen.has(p.id), 'aria-label': p.name, onchange: (e) => { if (e.target.checked) chosen.add(p.id); else chosen.delete(p.id); draw(); } }),
        h('a', { href: '#project/' + p.id }, h('b', {}, p.name), h('span', { class: 'soft' }, [p.repo && t(p.private ? 'Private' : 'Public'), rights(p), p.backup && t('Backed up'), p.archived && t('Archived'), p.unreachable && t('No longer reachable')].filter(Boolean).join(' · '))))));
      bar.hidden = !chosen.size;
      picked.textContent = t('This changes') + ': ' + projects.filter((p) => chosen.has(p.id)).slice(0, 3).map((p) => p.name).join(', ') + (chosen.size > 3 ? ' + ' + (chosen.size - 3) : '');
    };
    find.addEventListener('input', draw); view.addEventListener('change', () => { chosen.clear(); draw(); });
    const change = select([['can_code:1', t('Allow') + ': ' + t('Autonomous coding')], ['can_branch:1', t('Allow') + ': ' + t('Branches and commits')], ['can_pr:1', t('Allow') + ': ' + t('Pull requests')], ['can_deploy:1', t('Allow') + ': ' + t('Deployments')], ['can_code:0', t('Stop') + ': ' + t('Autonomous coding')], ['can_branch:0', t('Stop') + ': ' + t('Branches and commits')], ['can_pr:0', t('Stop') + ': ' + t('Pull requests')], ['can_deploy:0', t('Stop') + ': ' + t('Deployments')], ['read', t('Make read-only')], ['backup:1', t('Back up to Drive every day')], ['backup:0', t('Stop backups')], ['hidden:1', t('Remove from workspace')], ['hidden:0', t('Add back')]], { 'aria-label': t('Change') });
    const picked = h('p', { class: 'soft' });
    bar.append(card(h('h2', {}, t('Change the selected repositories')), picked, change, careful(t('Apply'), async () => {
      const [k, v] = change.value.split(':');
      await tool('project_bulk', Object.assign({ ids: [...chosen] }, k === 'read' ? Object.fromEntries(PERMISSIONS.map(([x]) => [x, false])) : { [k]: v === '1' })); refresh();
    })));
    const sync = act(t(projects.some((p) => p.github_id) ? 'Sync now' : 'Import all repositories'), async () => {
      const r = await tool('github_sync');
      if (!r.connected) throw new Error(t('Connect GitHub first.'));
      if (r.added.length || r.renamed.length || r.unreachable.length) return refresh();
      note.textContent = t('Everything is up to date.');
    });
    draw();
    return [h('h1', {}, t('Projects')), h('p', { class: 'soft' }, t('New repositories appear here by themselves within an hour. They are read-only until you allow more.') + (s.scheduler.repositories_synced ? ' ' + t('Last sync') + ': ' + when(s.scheduler.repositories_synced) + '.' : '')),
      sync, note, find, view, h('div', { class: 'row' }, h('button', { class: 'quiet', type: 'button', onclick: () => { shown().forEach((p) => chosen.add(p.id)); draw(); } }, t('Select all shown')), h('button', { class: 'quiet', type: 'button', onclick: () => { chosen.clear(); draw(); } }, t('Clear selection'))), count, bar, list, !projects.length && empty(t('No projects yet.'))];
  },
  async project(id) {
    const p = (await tool('project_list')).projects.find((x) => x.id === id);
    if (!p) return [back('projects', t('Projects')), empty(t('No projects yet.'))];
    const rules = h('textarea', { rows: 4, maxlength: 8000 }); rules.value = p.instructions;
    const boxes = PERMISSIONS.concat([['public_ai', 'Public AI questions', 'Questions marked public may go to free providers that keep or train on them.'], ['backup', 'Back up to Drive every day']]).map(([k, label, hint]) => { const i = h('input', { type: 'checkbox', checked: !!p[k] }); return [k, i, h('label', { class: 'pick' }, i, h('span', {}, t(label), hint && h('span', { class: 'soft' }, t(hint))))]; });
    return [back('projects', t('Projects')), h('h1', {}, p.name), p.description && h('p', {}, p.description), p.unreachable && h('p', { class: 'err' }, t('GitHub no longer shows this repository to the workspace. It was deleted, or access was removed.')),
      p.repo && card(fact(t('Repository'), p.repo), fact(t('Visibility'), t(p.private ? 'Private' : 'Public')), p.language && fact(t('Language'), p.language), p.pushed && fact(t('Last change'), when(p.pushed)), !p.hidden && !p.unreachable && h('a', { class: 'button', href: '#repo/' + p.repo }, t('Open the repository'))),
      p.hidden ? act(t('Add back'), async () => { await tool('project_bulk', { ids: [id], hidden: false }); refresh(); })
        : [card(h('h2', {}, t('What agents may do')), h('p', { class: 'soft' }, t('Reading is always allowed. Merging and deployments also ask you each time.')), ...boxes.map((b) => b[2]), field(t('Rules for every agent'), rules), act(t('Save'), async (b) => { await tool('project_save', Object.assign({ id, instructions: rules.value }, Object.fromEntries(boxes.map(([k, i]) => [k, i.checked])))); b.textContent = t('Saved'); })),
          careful(t('Remove from workspace'), async () => { await tool('project_bulk', { ids: [id], hidden: true }); location.hash = 'projects'; }), h('p', { class: 'soft' }, t('This only hides it from agents here. Nothing changes on GitHub.'))]];
  },
  async repo(...path) {
    const repo = path.slice(0, 2).join('/'), dir = path.slice(2).join('/');
    if (!dir) {
      const [prs, runs] = await Promise.all([tool('github_prs', { repo }), tool('github_runs', { repo })]);
      return [back('projects', t('Projects')), h('h1', {}, repo), h('a', { class: 'button', href: '#repo/' + repo + '/.' }, t('Browse files')),
        card(h('h2', {}, t('Open pull requests')), h('ul', { class: 'list' }, prs.pull_requests.map((p) => h('li', {}, h('a', { href: p.url, rel: 'noopener', target: '_blank' }, h('b', {}, '#' + p.number + ' ' + p.title), h('span', { class: 'soft' }, p.author + ' · ' + when(p.updated)))))), !prs.pull_requests.length && empty(t('None'))),
        card(h('h2', {}, 'GitHub Actions'), h('ul', { class: 'list' }, runs.runs.slice(0, 10).map((r) => h('li', {}, h('a', { href: r.url, rel: 'noopener', target: '_blank' }, h('b', {}, r.name), h('span', { class: 'soft' }, r.branch + ' · ' + when(r.created)), badge(r.conclusion === 'success' ? 'done' : r.conclusion === 'failure' ? 'failed' : r.status === 'completed' ? 'cancelled' : 'running'))))), !runs.runs.length && empty(t('None')))];
    }
    const r = await tool('github_read', { repo, path: dir });
    const up = dir === '.' ? repo : repo + '/' + (dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '.');
    return [back('repo/' + up, up), h('h1', {}, dir === '.' ? repo : dir), r.entries ? h('ul', { class: 'list' }, r.entries.sort((a, b) => (a.type < b.type ? -1 : 1)).map((e) => h('li', {}, h('a', { href: '#repo/' + repo + '/' + e.path }, h('b', {}, e.path.split('/').pop() + (e.type === 'dir' ? '/' : '')), e.type === 'file' && h('span', { class: 'soft' }, e.size + ' B'))))) : code(r.content)];
  },
  async files(folder) {
    folder = folder || 'reports';
    const r = await tool('drive_list', { folder });
    const pick = select(['reports', 'research', 'datasets', 'projects', 'archive', 'backups', 'memory', 'checkpoints', 'logs', 'state'].map((x) => [x, x]), { 'aria-label': t('Folder'), onchange: (e) => { location.hash = 'files/' + e.target.value; } });
    pick.value = folder;
    return [h('h1', {}, 'Google Drive'), pick, h('ul', { class: 'list' }, r.files.map((x) => h('li', {}, h('a', { href: '#file/' + x.id }, h('b', {}, x.name), h('span', { class: 'soft' }, when(x.modifiedTime) + (x.size ? ' · ' + Math.ceil(x.size / 1024) + ' KB' : '')))))), !r.files.length && empty(t('This folder is empty.'))];
  },
  async file(id) { const f = await tool('drive_read', { id }); return [back('files/' + f.folder, f.folder), h('h1', {}, f.name), h('p', {}, h('a', { href: f.url, target: '_blank', rel: 'noopener' }, t('Open in Google Drive'))), code(f.content)]; },
  async studio() {
    const p = await tool('provider_list');
    const model = select([['', 'Auto (Free Failover)'], ...(p.providers || []).map((x) => [x.id, x.label])]);
    const modeSel = select([['quick', 'Quick'], ['research', 'Research'], ['coding', 'Coding'], ['team', 'Team'], ['writing', 'Writing'], ['education', 'Education'], ['translate', 'Translate'], ['dictionary', 'Dictionary']]);
    const privacySel = select([['confidential', 'Confidential (default)'], ['public', 'Public (non-sensitive only)']]);
    const prompt = h('textarea', { rows: 5, placeholder: 'Enter a prompt to test free-tier routing and failover' });
    const result = h('div', { 'aria-live': 'polite' });
    return [back('more', t('More')), h('h1', {}, 'AI Studio'),
      h('p', { class: 'soft' }, 'Free-provider playground with deterministic local math first, then privacy-gated free failover. Zero billing enforced.'),
      card(...(p.providers || []).map((x) => fact(x.label + (x.optional ? ' (optional)' : ''), (x.available ? 'Configured' : 'Unset') + (x.hint ? ' · ' + x.hint : '')))),
      card(field('Provider', model), field('Mode', modeSel), field('Privacy', privacySel), prompt,
        act('Run test', async () => {
          if (!prompt.value.trim()) throw new Error('Enter a test prompt');
          const start = Date.now();
          result.textContent = 'Running…';
          try {
            const local = (await api('/api/workspace/intel', { query: prompt.value })).kind !== 'requires_provider'
              ? await api('/api/workspace/intel', { query: prompt.value })
              : null;
            const r = local && (!model.value || model.value === 'local-deterministic')
              ? { text: local.answer, provider: 'local-deterministic', model: local.source, tokens: 0, live: true, elapsed_ms: Date.now() - start }
              : (overview && overview.engine
                ? await tool('ai_ask', { prompt: prompt.value, provider: model.value || undefined, privacy: privacySel.value, tier: 'small' })
                : await api('/api/workspace/ai', { prompt: prompt.value, provider: model.value, mode: modeSel.value, privacy: privacySel.value, engineering_scope: modeSel.value === 'coding' }));
            result.replaceChildren(responseMarkup(r.text || ''), fact('Provider', r.provider || 'local'), fact('Model', r.model || '—'), fact('Elapsed', (r.elapsed_ms || (Date.now() - start)) + ' ms'), fact('Tokens', String(r.tokens ?? 0)), Array.isArray(r.skipped) && r.skipped.length ? h('p', { class: 'fine' }, 'Skipped: ' + r.skipped.map((s) => s.id + ' (' + s.reason + ')').join(', ')) : null);
          } catch (e) { result.textContent = e.message; }
        }), result)];
  },
  async missions() {
    const r = await tool('task_list', { limit: 100 });
    const goal = h('textarea', { rows: 4, placeholder: 'Describe the entire outcome, constraints and acceptance criteria' });
    const result = h('p', { 'aria-live': 'polite' });
    const isPaired = Boolean(overview && overview.engine);
    return [back('more', t('More')), h('h1', {}, 'Mission control'),
      h('p', { class: 'soft' }, isPaired ? 'Queue a complete goal for the existing background specialist team.' : 'Queue a goal into your local D1 workspace task board across the 31-role plan (syncs to Apps Script when paired).'),
      card(goal, act('Start mission', async () => {
        const q = goal.value.trim();
        if (!q) throw new Error('Enter a mission');
        const task = isPaired
          ? await tool('task_create', { kind: 'ai_team', title: q.slice(0, 150), input: { goal: q, privacy: 'confidential' } })
          : await api('/api/workspace/tasks', { kind: 'ai_team', title: q.slice(0, 150), input: { goal: q, privacy: 'confidential' } });
        result.replaceChildren(h('a', { href: '#task/' + task.id }, 'Open mission ' + task.id));
      }), result),
      act('Refresh status', refresh, 'quiet'),
      ...(r.tasks || []).map((x) => card(h('a', { href: '#task/' + x.id }, h('b', {}, x.title)), fact('Status', x.status), fact('Updated', when(x.updated || x.updated_at)), x.error && h('p', { class: 'err' }, String(x.error.message || x.error))))];
  },
  async workspace() {
    const modules = [
      ['home', 'Chat & Creative Studio'],
      ['operations', 'Operations Dashboard'],
      ['search', 'Global FTS5 Search'],
      ['brain', 'Agent Brain & Mistake Journal'],
      ['tasks', 'Tasks'],
      ['schedules', 'Recurring Schedules'],
      ['team', 'Specialist Team (31 Roles)'],
      ['missions', 'Mission Control'],
      ['approvals', 'Approvals Queue'],
      ['projects', 'Projects & GitHub'],
      ['studio', 'AI Studio Playground'],
      ['engines', 'CLI & MCP Engines'],
      ['mcphub', 'Personal MCP Hub'],
      ['accounts', 'Public Edition Accounts'],
      ['files', 'Google Drive Files'],
      ['memory', 'Shared Memory'],
      ['backups', 'Backup & Restore'],
      ['providers', 'AI Providers (Zero-Cost)'],
      ['connect', 'Connect AI Apps (OAuth / API Keys)'],
      ['services', 'GitHub, Telegram & Google Cloud'],
      ['check', 'System Test & 18/18 Benchmark'],
      ['reconnect', 'Reconnect Google Engine'],
      ['recovery', 'Account Recovery'],
      ['log', 'Activity Log'],
      ['security', 'Security Log'],
      ['system', 'System & Theme'],
    ];
    return [back('more', t('More')), h('h1', {}, 'AXIOM Workspace'), h('p', { class: 'soft' }, 'Complete unified control surface — every module accessible on mobile and desktop.'),
      h('ul', { class: 'list' }, modules.map(([k, n]) => h('li', {}, h('a', { href: '#' + k }, h('b', {}, n)))))];
  },
  async recovery() {
    const state = await api('/api/auth/state');
    const pass = h('input', { type: 'password', autocomplete: 'current-password' }), out = h('div', {});
    return [back('more', t('More')), h('h1', {}, 'Account recovery'), h('p', {}, 'Create a single-use recovery code. Store it offline; generating another invalidates the previous code.'), field('Current passphrase', pass), act('Generate recovery code', async () => { const r = await api('/api/auth/recovery-create', { key: await stretch(pass.value, state) }); pass.value = ''; out.replaceChildren(h('pre', {}, r.code), act('Copy code', async () => navigator.clipboard.writeText(r.code))); }), out];
  },
  async more() {
    const l = [
      ['operations', 'Operations dashboard'],
      ['workspace', 'Unified workspace'],
      ['search', 'Global search (FTS5)'],
      ['brain', 'Agent brain & mistake journal'],
      ['mcphub', 'MCP Hub (personal endpoint & servers)'],
      ['accounts', 'Public Edition accounts'],
      ['studio', 'AI Studio'],
      ['missions', 'Mission control'],
      ['engines', 'CLI & MCP engines'],
      ['files', 'Files in Google Drive'],
      ['memory', 'Memory'],
      ['backups', 'Backups'],
      ['providers', 'AI providers'],
      ['connect', 'Connect AI apps'],
      ['services', 'GitHub, Telegram and Google Cloud'],
      ['check', 'System test & benchmark'],
      ['reconnect', 'Reconnect Google'],
      ['recovery', 'Account recovery'],
      ['log', 'Activity log'],
      ['security', 'Security log'],
      ['system', 'System & theme'],
    ];
    return [h('h1', {}, t('More')), h('ul', { class: 'list' }, l.map(([k, n]) => h('li', {}, h('a', { href: '#' + k }, h('b', {}, t(n)))))),
      h('div', { class: 'row' }, h('button', { class: 'quiet', type: 'button', onclick: () => { lang = lang === 'hi' ? 'en' : 'hi'; localStorage.lang = lang; frame(); route(); } }, lang === 'hi' ? 'English' : 'हिन्दी'),
        act(t('Sign out'), async () => { await api('/api/auth/logout', {}); location.hash = ''; start(); }, 'quiet'), careful(t('Sign out everywhere'), async () => { await api('/api/auth/logout', { everywhere: true }); location.hash = ''; start(); }))];
  },
  async memory(project) {
    const [r, all] = await Promise.all([tool('memory_read', project ? { project } : {}), tool('project_list')]);
    const pick = select([['', t('Shared by all projects')]].concat(all.projects.filter((p) => !p.hidden).map((p) => [p.id, p.name])), { 'aria-label': t('Project'), onchange: (e) => { location.hash = 'memory/' + e.target.value; } });
    pick.value = project || '';
    const k = input({ maxlength: 120 }), v = h('textarea', { rows: 4 });
    return [back('more', t('More')), h('h1', {}, t('Memory')), pick, ...r.entries.map((e) => card(h('h2', {}, e.key), h('p', { class: 'text' }, e.value), h('p', { class: 'soft' }, e.author + ' · ' + when(e.updated)), careful(t('Delete'), async () => { await tool('memory_delete', Object.assign({ key: e.key }, project && { project })); refresh(); }))), !r.entries.length && empty(t('Nothing saved yet.')),
      card(h('h2', {}, t('Add')), field(t('Name'), k), field(t('Text'), v), act(t('Save'), async () => { await tool('memory_save', Object.assign({ key: k.value.trim(), value: v.value }, project && { project })); refresh(); }))];
  },
  async backups() {
    const r = await tool('backup_list');
    const vaultOut = h('p', { class: 'soft' }, 'Portable vault bundles exclude all credentials and API keys (contains_credentials: false). Imports are idempotent and never resurrect deleted chats.');
    const vaultFile = h('input', { type: 'file', accept: '.json,application/json', hidden: true, 'aria-label': 'Import vault JSON' });
    vaultFile.addEventListener('change', async () => {
      const f = vaultFile.files[0];
      if (!f) return;
      try {
        const text = await f.text();
        const bundle = JSON.parse(text);
        const res = await api('/api/workspace/import', bundle);
        vaultOut.textContent = 'Imported: ' + res.imported.conversations + ' chats, ' + res.imported.messages + ' messages, ' + res.imported.memories + ' memories, ' + res.imported.lessons + ' lessons (skipped deleted: ' + res.skipped_tombstoned + ').';
      } catch (e) {
        vaultOut.textContent = 'Import failed: ' + (e.message || String(e));
      } finally {
        vaultFile.value = '';
      }
    });
    return [
      back('more', t('More')),
      h('h1', {}, t('Backups')),
      card(h('h2', {}, 'Portable Workspace Vault (axiom-vault-v1)'),
        h('div', { class: 'row' },
          act('Export vault JSON', async () => {
            const data = await api('/api/workspace/export');
            const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
            const a = h('a', { href: url, download: 'axiom-vault-' + new Date().toISOString().slice(0, 10) + '.json' });
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            vaultOut.textContent = 'Exported ' + (data.conversations || []).length + ' chats, ' + (data.messages || []).length + ' messages, ' + (data.memories || []).length + ' memories.';
          }),
          act('Import vault JSON', async () => { vaultFile.click(); }, 'quiet')),
        vaultFile,
        vaultOut),
      act(t('Back up now'), async (b) => { await tool('task_create', { kind: 'state_backup', title: 'Manual backup' }); b.textContent = t('Queued'); }),
      ...r.backups.map((x) => card(h('h2', {}, x.kind === 'state' ? t('Workspace') : x.source), fact(t('Created'), when(x.created)), fact(t('Checked'), x.verified ? when(x.verified) : t('not yet')), fact(t('Size'), Math.ceil(x.size / 1024) + ' KB'),
        h('div', { class: 'row' }, act(t('Check'), async () => { await tool('backup_verify', { id: x.id }); refresh(); }, 'quiet'), careful(t('Restore'), async (b) => { const d = await tool('backup_restore', { id: x.id }); b.textContent = d.url ? t('Restored to a new branch') : t('Restored'); })))),
      !r.backups.length && empty(t('No engine backups listed yet. Portable Vault export works immediately above.')),
    ];
  },
  async providers() {
    if (overview && overview.engine) {
      const r = await tool('provider_list');
      const probe = async (p) => tool('task_create', { kind: 'ai_prompt', title: 'Live test: ' + p.label, input: { prompt: 'Public synthetic provider test', privacy: 'public', provider_test: p.id }, priority: 10, max_attempts: 1 });
      return [back('more', t('More')), h('h1', {}, t('AI providers')), act('Test all available providers', async () => { for (const p of r.providers.filter((x) => x.available)) await probe(p); location.hash = 'tasks'; }), h('p', {}, t('Only free quota is used. When it runs out, work pauses and continues after the reset.')), ...r.providers.map((p) => {
        const key = input({ type: 'password', autocomplete: 'off' }), ok = h('input', { type: 'checkbox' });
        return card(h('h2', {}, p.label), h('p', {}, p.free_terms + ' ', h('a', { href: p.source, target: '_blank', rel: 'noopener' }, t('Source'))), h('p', {}, t(p.confidential ? 'Approved for confidential work' : 'Only for public questions') + '. ' + p.privacy + ' ', h('a', { href: p.privacy_terms, target: '_blank', rel: 'noopener' }, t('Source'))), fact(t('Today'), p.used_today.requests + ' / ' + p.daily_requests), p.last_error && h('p', { class: 'err' }, p.last_error),
          p.available && act('Test connection', async () => { const job = await probe(p); location.hash = 'task/' + job.id; }, 'quiet'),
          p.connected ? act(p.enabled ? t('Turn off') : t('Turn on'), async () => { await tool('provider_set', { id: p.id, enabled: !p.enabled }); refresh(); }, 'quiet')
            : h('details', {}, h('summary', {}, t('Add a key')), field(t('API key'), key), h('label', { class: 'pick' }, ok, h('span', {}, t('This key belongs to an account without billing, so it can never cost money.'))), act(t('Save'), async () => {
              if (!ok.checked) throw new Error(t('Please confirm that no billing is linked.'));
              await tool('connector_set', { name: p.id, value: { key: key.value.trim() } }); await tool('provider_set', { id: p.id, enabled: true, no_billing_confirmed: true }); refresh();
            })));
      }), ...Object.entries(r.never_available).map(([k, why]) => card(h('h2', {}, k === 'openai' ? 'OpenAI API' : 'Anthropic API'), h('p', {}, why)))];
    }
    const r = await api('/api/workspace/provider-keys');
    const keys = r.keys || {};
    const specs = [
      ['gemini', 'Google Gemini (Free tier)', 'Confidential-eligible free tier. Keys are encrypted at rest with AES-256-GCM.', 'https://aistudio.google.com/apikey'],
      ['groq', 'Groq (Free tier)', 'Public or engineering-safe prompts only. Ultra-fast Llama failover.', 'https://console.groq.com/keys'],
      ['openrouter', 'OpenRouter (:free models)', 'Public or engineering-safe prompts only. Zero-cost :free model failover.', 'https://openrouter.ai/keys'],
    ];
    return [back('more', t('More')), h('h1', {}, t('AI providers')),
      h('p', { class: 'soft' }, 'Zero-billing enforced. Deterministic math runs locally first; open-ended queries route automatically across your configured free keys.'),
      card(h('h2', {}, 'Local Deterministic Engine'), fact('Status', 'Always ready (zero quota)'), h('p', { class: 'soft' }, 'Exact fractions, algebra, calculus, chemistry, geography, Hindi/English percentages, unit conversions, and cron validation.')),
      ...specs.map(([id, label, desc, link]) => {
        const info = keys[id] || { configured: false, hint: '' };
        const keyIn = input({ type: 'password', autocomplete: 'off', placeholder: 'Paste free-tier API key' });
        const ok = h('input', { type: 'checkbox' });
        return card(h('h2', {}, label), h('p', { class: 'soft' }, desc, ' ', h('a', { href: link, target: '_blank', rel: 'noopener' }, 'Get key')),
          fact('Status', info.configured ? 'Configured (' + info.hint + ')' : 'Not set'),
          h('details', {}, h('summary', {}, info.configured ? 'Replace key' : 'Add free-tier key'),
            field(t('API key'), keyIn),
            h('label', { class: 'pick' }, ok, h('span', {}, 'No billing is linked to this API key.')),
            act(t('Save'), async () => {
              if (!ok.checked) throw new Error('Please confirm no billing is linked.');
              await api('/api/workspace/provider-keys', { provider: id, key: keyIn.value.trim(), no_billing_confirmed: true });
              keyIn.value = '';
              refresh();
            })),
          info.configured && info.hint !== 'env' && careful('Remove key', async () => { await api('/api/workspace/provider-keys', { provider: id, delete: true }); refresh(); }));
      }),
      card(h('h2', {}, 'Cloudflare Workers AI (Optional)'), fact('Status', r.cloudflare_bound ? 'Bound (optional)' : 'Not bound (not required)'), h('p', { class: 'soft' }, 'Optional fallback only. AXIOM runs cleanly without Cloudflare Workers AI.')),
      card(h('h2', {}, 'OpenAI / Anthropic paid APIs'), h('p', { class: 'soft' }, 'Disabled by AXIOM zero-billing policy.'))];
  },
  async connect() {
    const o = overview = await api('/api/owner/overview');
    const name = input({ placeholder: 'Codex' }), role = select([['agent', t('Can work')], ['reader', t('Can only read')]]), out = h('div', {});
    const grants = [['youtube:read', 'YouTube: see channel and audience numbers'], ['gmail:read', 'Gmail: search and read your mail'], ['gmail:draft', 'Gmail: write drafts, and ask you before sending']].map(([g, label]) => { const i = h('input', { type: 'checkbox', value: g }); return [i, h('label', { class: 'pick' }, i, h('span', {}, t(label)))]; });
    return [back('more', t('More')), h('h1', {}, t('Connect AI apps')), card(h('p', {}, t('Add this address as a remote MCP server or custom connector in Claude, ChatGPT or another MCP app. Then sign in and allow it.')), code(o.mcp_url), act(t('Copy address'), async (b) => { await navigator.clipboard.writeText(o.mcp_url); b.textContent = t('Copied'); }, 'quiet')),
      card(h('h2', {}, t('Create an API key')), h('p', { class: 'soft' }, t('For tools without sign-in, such as command-line agents and scripts. Valid for 90 days.')), field(t('Name'), name), field(t('Access'), role), ...grants.map((g) => g[1]), act(t('Create'), async () => { const k = await api('/api/owner/identities', { name: name.value, role: role.value, grants: grants.filter((g) => g[0].checked).map((g) => g[0].value) }); out.replaceChildren(h('p', {}, t('Copy it now. It is not shown again.')), code(k.token)); }), out),
      card(h('h2', {}, t('Connected')), ...o.identities.filter((i) => !i.disabled).map((i) => h('div', { class: 'item' }, h('div', {}, h('b', {}, i.name), h('p', { class: 'soft' }, i.role + ' · ' + t('last used') + ' ' + when(i.last_used_at))), careful(t('Remove'), async () => { await api('/api/owner/identities/remove', { id: i.id }); refresh(); }))), !o.identities.some((i) => !i.disabled) && empty(t('No app is connected yet.')))];
  },
  async check() {
    const benchOut = h('pre', { class: 'code' }, 'Run the fixed 18-case holdout benchmark to measure exact local accuracy.');
    const mcpOut = h('pre', { class: 'code' }, prodMcpStatus ? JSON.stringify(prodMcpStatus, null, 2) : 'Standalone gateway (no dev MCP status route).');
    const items = [back('more', t('More')), h('h1', {}, t('System test')),
      card(h('h2', {}, 'Local Holdout Benchmark (18 cases)'),
        act('Run holdout benchmark', async () => {
          const b = await api('/api/workspace/benchmark', {});
          benchOut.textContent = 'Suite: ' + b.suite + '\nPassed: ' + b.passed + '/' + b.total + ' (' + Math.round(b.accuracy * 100) + '%)\nDuration: ' + b.duration_ms + ' ms\nFailed: ' + b.failed;
        }), benchOut),
      card(h('h2', {}, 'Production MCP Adapter Status'),
        act('Refresh MCP status', async () => { await loadProdMcpStatus(); mcpOut.textContent = prodMcpStatus ? JSON.stringify(prodMcpStatus, null, 2) : 'Not available'; }, 'quiet'),
        mcpOut)];
    if (overview && overview.engine) {
      const { projects } = await tool('project_list');
      const repo = select([['', t('Without GitHub')]].concat(projects.filter((p) => p.repo && p.can_branch && p.can_pr && !p.hidden).map((p) => [p.repo, p.repo])));
      items.push(card(h('h2', {}, 'Live Google Engine Self-Test'), field(t('Repository'), repo), h('p', { class: 'soft' }, t('With a repository it makes a test branch and a pull request, then closes and deletes them. Your default branch is not touched.')),
        act(t('Start'), async () => { const r = await tool('task_create', { kind: 'self_test', title: 'System test', input: repo.value ? { repo: repo.value } : {}, max_attempts: 1 }); location.hash = 'task/' + r.id; })));
    }
    return items;
  },
  async reconnect() { overview = await api('/api/owner/overview'); return [back('more', t('More')), ...engineSetup()]; },
  async services() {
    const s = await tool('status'), c = s.connections, token = input({ type: 'password', autocomplete: 'off' }), out = h('div', {});
    const link = h('div', {});
    return [back('more', t('More')), h('h1', {}, t('Services')), card(h('h2', {}, 'YouTube, Gmail'), h('a', { class: 'button', href: '/connect/google' }, t('Open'))), card(h('h2', {}, 'GitHub'), c.github_app ? h('p', {}, t('Connected')) : h('a', { class: 'button', href: '/connect/github' }, t('Connect GitHub'))),
      card(h('h2', {}, 'Telegram'), c.telegram ? h('p', {}, t('Connected')) : [h('p', {}, t('In Telegram, open @BotFather, send /newbot and copy the token it gives you.')), field(t('Bot token'), token), act(t('Connect'), async () => { const r = await api('/api/owner/telegram', { token: token.value.trim() }); token.value = ''; link.replaceChildren(h('p', {}, h('a', { class: 'button', href: r.open, target: '_blank', rel: 'noopener' }, t('Open the bot and tap Start')))); }), link]),
      card(h('h2', {}, 'Google Cloud'), act(t('Check now'), async () => { const r = await tool('cloud_overview'); out.replaceChildren(...r.projects.map((p) => h('div', {}, fact(t('Project'), p.id), fact(t('Billing'), p.billing_enabled === null ? t('unknown') : p.billing_enabled ? t('LINKED: costs are possible') : t('not linked')), fact(t('Enabled services'), p.services.length), p.billable_services.length > 0 && h('p', {}, t('Could cost money if billing is linked') + ': ' + p.billable_services.join(', ')), ...p.notes.map((n) => h('p', { class: 'err' }, n))))); }, 'quiet'), out)];
  },
  async log() { const r = await tool('log_read', { limit: 200 }); return [back('more', t('More')), h('h1', {}, t('Activity log')), logList(r.entries.map((e) => [e.ts, e.actor, e.action + ' ' + e.target, e.outcome, e.detail])), !r.entries.length && empty(t('Nothing today.'))]; },
  async security() { const r = await api('/api/owner/audit'); return [back('more', t('More')), h('h1', {}, t('Security log')), logList(r.entries.map((e) => [e.ts, e.actor, e.action + ' ' + e.target, e.outcome, e.detail]))]; },
  search() { return unifiedSearchPage(); },
  brain() { return unifiedBrainPage(); },
  system() { return unifiedSystemPage(); },
  mcphub() { return mcpHubPage(); },
  accounts() { return publicAccountsPage(); },
};
const logList = (rows) => h('ul', { class: 'list' }, rows.map(([ts, who, what, outcome, detail]) => h('li', { class: 'item' }, h('div', {}, h('b', {}, what), h('p', { class: 'soft' }, when(ts) + ' · ' + who + ' · ' + outcome), detail && h('p', { class: 'text soft' }, detail)))));

let activeWsChatId = null;
let useMemberWs = false;
const OUTBOX_KEY = 'axiom_outbox_v1';
function readOutbox() { try { const a = JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } }
function writeOutbox(items) { try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(items.slice(0, 50))); } catch {} }
function newIdemKey() { return 'idem_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10); }
async function wsApi(path, body) { return (useMemberWs && pubToken) ? pubApi(path, body) : api(path, body); }

async function unifiedChatPage() {
  if (useMemberWs && !pubToken) useMemberWs = false;
  let showArchived = false;
  const list = await wsApi('/api/workspace/chats?archived=0');
  let chats = list.conversations || [];
  if (!chats.length) {
    const c = await wsApi('/api/workspace/chats', { title: 'Main workspace chat', mode: 'auto' });
    chats = [c];
  }
  if (!activeWsChatId || !chats.some((c) => c.id === activeWsChatId)) activeWsChatId = chats[0].id;
  let full = await wsApi('/api/workspace/chats/' + activeWsChatId);
  let msgs = full.messages || [];
  let chosenProvider = '';
  let privacyMode = 'auto';
  let engSafe = false;
  let activeAbort = null;
  let isGenerating = false;
  let recognition = null;
  let isListening = false;

  const chipRow = h('div', { class: 'chip-row' });
  const msgBox = h('div', { class: 'conversation', role: 'log', 'aria-live': 'polite' });
  const outboxBar = h('div', { class: 'chat-meta', hidden: true });
  const errEl = h('p', { class: 'err', role: 'alert' });
  const fmtBytes = (b) => b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';

  const renderCitations = (citations) => {
    if (!Array.isArray(citations) || !citations.length) return null;
    return h('div', { class: 'citations' },
      h('span', { class: 'fine' }, 'Sources'),
      ...citations.map((c) => h('a', { href: c.url, target: '_blank', rel: 'noopener noreferrer' }, (c.title || c.source_name || c.url) + (c.source_name ? ' · ' + c.source_name : ''))));
  };

  const renderOutbox = () => {
    const q = readOutbox().filter((x) => x.member === Boolean(useMemberWs && pubToken));
    outboxBar.hidden = q.length === 0;
    if (!q.length) return;
    outboxBar.replaceChildren(
      h('span', { class: 'mcp-badge soft' }, q.length + ' queued offline'),
      act('Retry queue', async () => { await flushOutbox(); }, 'quiet'),
    );
  };

  const sendBtn = h('button', { type: 'submit', class: 'icon-btn send-btn', 'aria-label': t('Send'), title: t('Send') }, '↑');
  const setGenerating = (on) => {
    isGenerating = on;
    if (on) {
      sendBtn.type = 'button';
      sendBtn.textContent = '■';
      sendBtn.setAttribute('aria-label', 'Stop generating');
      sendBtn.title = 'Stop generating';
      sendBtn.classList.add('stop-btn');
    } else {
      sendBtn.type = 'submit';
      sendBtn.textContent = '↑';
      sendBtn.setAttribute('aria-label', t('Send'));
      sendBtn.title = t('Send');
      sendBtn.classList.remove('stop-btn');
    }
  };
  sendBtn.addEventListener('click', (ev) => {
    if (isGenerating && activeAbort) {
      ev.preventDefault();
      try { activeAbort.abort(); } catch {}
    }
  });

  let submit = async () => {};
  const renderMsgs = () => {
    chipRow.hidden = msgs.length > 0;
    if (!msgs.length) {
      msgBox.replaceChildren(
        h('div', { class: 'chat-welcome' },
          h('h1', {}, 'AXIOM'),
          h('p', { class: 'soft' }, useMemberWs ? 'Isolated member workspace' : 'One chat. Any question.')),
      );
      return;
    }
    msgBox.replaceChildren(...msgs.map((m, idx) => {
      if (m.role === 'user') return h('div', { class: 'chat-bubble' }, m.content);
      const prevUser = [...msgs.slice(0, idx)].reverse().find((x) => x.role === 'user');
      const bodyNodes = [];
      if (m.streaming && !m.content) {
        bodyNodes.push(h('p', { class: 'chat-reply-status' }, m.statusLabel || 'Thinking…'));
      } else {
        bodyNodes.push(responseMarkup(m.content || ''));
        if (m.streaming && m.statusLabel) {
          bodyNodes.push(h('p', { class: 'chat-reply-status' }, m.statusLabel));
        }
      }
      if (!m.streaming && !(m.content || '').includes('\n\nSources:\n')) {
        const cNode = renderCitations(m.citations);
        if (cNode) bodyNodes.push(cNode);
      }
      if (!m.streaming) {
        bodyNodes.push(h('div', { class: 'row' },
          m.content && act(t('Copy'), async (b) => { await navigator.clipboard.writeText(m.content); b.textContent = t('Copied'); }, 'quiet'),
          prevUser && act(t('Retry'), async () => { await submit(prevUser.content); }, 'quiet')));
      }
      return h('div', { class: 'chat-reply' }, ...bodyNodes);
    }));
    msgBox.scrollTop = msgBox.scrollHeight;
  };
  renderMsgs();
  renderOutbox();

  const reloadList = async () => {
    const res = await wsApi('/api/workspace/chats?archived=' + (showArchived ? '1' : '0'));
    chats = res.conversations || [];
  };

  const drawer = h('dialog', { class: 'chat-settings' });
  const drawSearch = h('input', { type: 'search', placeholder: 'Filter conversations…' });
  const drawDrawer = () => {
    const q = drawSearch.value.trim().toLowerCase();
    const shown = chats.filter((c) => !q || String(c.title || '').toLowerCase().includes(q));
    drawer.replaceChildren(
      h('h2', {}, showArchived ? 'Archived conversations' : t('Conversations')),
      drawSearch,
      h('div', { class: 'row' },
        act('+ ' + t('New chat'), async () => {
          const c = await wsApi('/api/workspace/chats', { title: 'New chat', mode: 'auto' });
          showArchived = false;
          await reloadList();
          if (!chats.some((x) => x.id === c.id)) chats.unshift(c);
          activeWsChatId = c.id;
          msgs = [];
          renderMsgs();
          drawer.close();
        }),
        act(showArchived ? 'Show active' : 'Show archived', async () => {
          showArchived = !showArchived;
          await reloadList();
          drawDrawer();
        }, 'quiet'),
        act('Export JSON', async () => {
          const data = await wsApi('/api/workspace/chats/' + activeWsChatId + '/export');
          const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
          const a = h('a', { href: url, download: 'axiom-' + activeWsChatId + '.json' });
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }, 'quiet')),
      shown.length ? h('ul', { class: 'list' }, shown.map((c) => h('li', { class: 'item' },
        act(c.title, async () => {
          if (activeAbort) { try { activeAbort.abort(); } catch {} }
          activeWsChatId = c.id;
          full = await wsApi('/api/workspace/chats/' + c.id);
          msgs = full.messages || [];
          renderMsgs();
          drawer.close();
        }, 'quiet'),
        h('div', { class: 'row' },
          act(c.archived ? 'Unarchive' : 'Archive', async () => {
            await wsApi('/api/workspace/chats/' + c.id + '/archive', { archived: !c.archived });
            await reloadList();
            drawDrawer();
          }, 'quiet'),
          careful(t('Delete'), async () => {
            await wsApi('/api/workspace/chats/' + c.id + '/delete', {});
            chats = chats.filter((x) => x.id !== c.id);
            if (activeWsChatId === c.id) activeWsChatId = null;
            drawer.close();
            refresh();
          }))))) : empty(showArchived ? 'No archived conversations.' : 'No active conversations.'),
      h('div', { class: 'row' },
        act('Rename current', async () => {
          const inp = h('input', { type: 'text', value: (chats.find((x) => x.id === activeWsChatId) || {}).title || '' });
          drawer.replaceChildren(h('h2', {}, 'Rename chat'), inp, h('div', { class: 'row' },
            act('Save', async () => {
              const title = inp.value.trim();
              if (!title) return;
              await wsApi('/api/workspace/chats/' + activeWsChatId + '/rename', { title });
              const cur = chats.find((x) => x.id === activeWsChatId);
              if (cur) cur.title = title;
              drawDrawer();
            }),
            act('Cancel', async () => drawDrawer(), 'quiet')));
        }, 'quiet'),
        act(t('Close'), async () => drawer.close(), 'quiet')),
    );
  };
  drawSearch.addEventListener('input', drawDrawer);

  const provSel = select([
    ['', 'Auto (Free Failover)'],
    ['local-deterministic', 'Local Engine (No AI)'],
    ['gemini', 'Gemini (Free Tier)'],
    ['groq', 'Groq (Free Tier)'],
    ['openrouter', 'OpenRouter (:free)'],
    ['cloudflare', 'Cloudflare AI (Optional)'],
    ['axiom-engine', 'AXIOM Live Engine'],
  ], { onchange: (e) => { chosenProvider = e.target.value; } });
  const privSel = select([
    ['auto', 'Auto (Privacy-aware, default)'],
    ['confidential', 'Confidential (local/approved only)'],
    ['public', 'Public (non-sensitive only)'],
  ], { onchange: (e) => { privacyMode = e.target.value; } });
  const engCheck = h('input', { type: 'checkbox', onchange: (e) => { engSafe = e.target.checked; } });
  const healthList = h('ul', { class: 'act-log' }, h('li', { class: 'fine' }, 'Loading provider health…'));
  const actList = h('ul', { class: 'act-log' }, h('li', { class: 'fine' }, 'Loading activity…'));
  const actDetails = h('details', { class: 'act-details' },
    h('summary', {}, 'Recent activity & failover log'),
    h('p', { class: 'fine' }, 'Provider health (automatic failover order)'),
    healthList,
    h('p', { class: 'fine' }, 'Routing & failover events'),
    actList);
  const loadActivity = async () => {
    try {
      const [pr, r] = await Promise.all([
        wsApi('/api/workspace/providers?live=1').catch(() => null),
        wsApi('/api/workspace/activity?limit=25').catch(() => ({ entries: [] })),
      ]);
      if (pr && Array.isArray(pr.providers)) {
        const rows = pr.providers.map((p) => {
          const st = !p.configured ? 'not configured' : p.available ? 'ready' : 'cooldown';
          const hl = p.health;
          const meta = [st];
          if (hl && hl.avg_ms) meta.push(hl.avg_ms + 'ms');
          if (p.used_today && p.used_today.requests) meta.push(p.used_today.requests + ' req today');
          if (hl && hl.last_status && hl.last_status !== 'ok') meta.push(hl.last_status);
          return h('li', {}, h('b', {}, p.label || p.id), h('span', { class: 'fine' }, ' — ' + meta.join(' · ')));
        });
        if (pr.live_engine && pr.live_engine.ok && Array.isArray(pr.live_engine.providers)) {
          const avail = pr.live_engine.providers.filter((x) => x.available).map((x) => x.id);
          rows.push(h('li', {}, h('b', {}, 'Live engine upstream'), h('span', { class: 'fine' }, ' — ' + (avail.length ? avail.join(', ') : 'none available'))));
        } else if (pr.live_engine_connected && pr.live_engine && pr.live_engine.error) {
          rows.push(h('li', {}, h('b', {}, 'Live engine upstream'), h('span', { class: 'fine' }, ' — unavailable')));
        }
        healthList.replaceChildren(...rows);
      } else {
        healthList.replaceChildren(h('li', { class: 'fine' }, 'Provider health unavailable right now.'));
      }
      const items = r.entries || [];
      if (!items.length) {
        actList.replaceChildren(h('li', { class: 'fine' }, 'No background routing events recorded yet.'));
        return;
      }
      actList.replaceChildren(...items.map((e) => h('li', {},
        h('b', {}, (e.event || 'route') + ' · ' + (e.provider || e.stage || 'auto')),
        e.detail ? h('span', { class: 'fine' }, ' — ' + e.detail) : null)));
    } catch {
      actList.replaceChildren(h('li', { class: 'fine' }, 'Activity log unavailable right now.'));
    }
  };
  actDetails.addEventListener('toggle', () => { if (actDetails.open) loadActivity(); });

  const mcpStatusLine = !useMemberWs && prodMcpStatus && prodMcpStatus.configured
    ? h('p', { class: 'fine' }, 'Live MCP: ' + prodMcpStatus.allowed_tool_count + ' read-only tools connected.')
    : null;

  const settingsDlg = h('dialog', { class: 'chat-settings' },
    h('h2', {}, 'Settings'),
    field('AI Provider', provSel),
    field('Privacy policy', privSel),
    h('label', { class: 'pick' }, engCheck, h('span', {}, 'Allow engineering-safe code prompts on free failover providers')),
    h('p', { class: 'fine' }, 'Intents, languages, specialist roles, live web sources, and free AI failover are selected automatically.'),
    mcpStatusLine,
    h('div', { class: 'row settings-links' },
      h('a', { href: '#providers', class: 'button quiet', onclick: () => settingsDlg.close() }, 'AI Providers'),
      h('a', { href: '#brain', class: 'button quiet', onclick: () => settingsDlg.close() }, 'Memory & Brain'),
      h('a', { href: '#team', class: 'button quiet', onclick: () => settingsDlg.close() }, '31 Specialist Roles'),
      h('a', { href: '#mcphub', class: 'button quiet', onclick: () => settingsDlg.close() }, 'MCP Hub'),
      h('a', { href: '#workspace', class: 'button quiet', onclick: () => settingsDlg.close() }, 'Workspace')),
    actDetails,
    h('div', { class: 'row' }, act(t('Close'), async () => settingsDlg.close())),
  );

  const qIn = h('textarea', {
    rows: 1,
    id: 'axiom-chat-input',
    'aria-label': t('Ask AXIOM'),
    placeholder: t('Ask AXIOM…'),
  });
  qIn.addEventListener('input', () => { qIn.style.height = 'auto'; qIn.style.height = Math.min(qIn.scrollHeight, 120) + 'px'; });
  qIn.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && !window.matchMedia('(pointer: coarse)').matches) {
      ev.preventDefault();
      if (!isGenerating) submit(qIn.value);
    }
  });

  // Optional browser-native voice input (rendered only when supported)
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  let micBtn = null;
  if (SpeechRec) {
    micBtn = h('button', {
      type: 'button',
      class: 'quiet icon-btn',
      'aria-label': 'Voice input',
      title: 'Voice input',
      onclick: () => {
        if (isListening && recognition) {
          try { recognition.stop(); } catch {}
          return;
        }
        try {
          recognition = new SpeechRec();
          recognition.interimResults = true;
          recognition.maxAlternatives = 1;
          const base = qIn.value ? qIn.value.trimEnd() + ' ' : '';
          recognition.onstart = () => {
            isListening = true;
            micBtn.classList.add('mic-on');
            micBtn.setAttribute('aria-pressed', 'true');
            micBtn.setAttribute('aria-label', 'Stop listening');
          };
          recognition.onresult = (ev) => {
            let transcript = '';
            for (let i = 0; i < ev.results.length; i++) transcript += ev.results[i][0].transcript;
            qIn.value = base + transcript;
            qIn.style.height = 'auto';
            qIn.style.height = Math.min(qIn.scrollHeight, 120) + 'px';
          };
          recognition.onerror = () => {
            errEl.textContent = 'Voice input could not start. Check microphone permission.';
          };
          recognition.onend = () => {
            isListening = false;
            micBtn.classList.remove('mic-on');
            micBtn.setAttribute('aria-pressed', 'false');
            micBtn.setAttribute('aria-label', 'Voice input');
          };
          recognition.start();
        } catch {
          errEl.textContent = 'Voice input is unavailable in this browser.';
        }
      },
    }, icon('mic'));
  }

  // Multi-file chunked attachment manager (removes arbitrary 40 KB cap; full P7.1 UX)
  const attIn = h('input', { type: 'file', hidden: true, multiple: true, accept: '*/*', 'aria-label': 'Attach files or images' });
  const attTray = h('div', { class: 'att-tray', hidden: true, role: 'region', 'aria-label': 'Pending attachments' });
  const pendingAtts = [];

  const chunkAuthHeaders = (extra = {}) => {
    const hdrs = { ...extra };
    if (useMemberWs && pubToken) {
      hdrs.authorization = 'Bearer ' + pubToken;
      if (pubCsrf) hdrs['x-csrf'] = pubCsrf;
    } else if (typeof csrf !== 'undefined' && csrf) {
      hdrs['x-csrf'] = csrf;
    }
    return hdrs;
  };

  const renderTray = () => {
    attTray.hidden = pendingAtts.length === 0;
    if (!pendingAtts.length) { attTray.replaceChildren(); return; }
    const chips = pendingAtts.map((item) => {
      const thumb = item.previewUrl
        ? h('img', { class: 'att-thumb', src: item.previewUrl, alt: item.file.name })
        : h('span', { class: 'att-thumb', 'aria-hidden': 'true' }, /^application\/pdf/i.test(item.file.type) ? 'PDF' : 'FILE');
      const niceStatus = (st) => st === 'image_stored_preview_ready' ? 'Image ready' : st === 'pdf_text_extracted' ? 'PDF indexed' : st === 'pdf_needs_ocr_or_vision' ? 'PDF stored' : st === 'stored_binary' ? 'Stored' : 'Ready';
      const subText = item.status === 'error'
        ? (item.error || 'Upload failed')
        : item.status === 'uploading'
          ? 'Uploading ' + item.progress + '% · ' + fmtBytes(item.file.size)
          : fmtBytes(item.file.size) + ' · ' + niceStatus(item.analyzedStatus);
      return h('div', { class: 'att-chip' },
        thumb,
        h('div', { class: 'att-info' },
          h('span', { class: 'att-name', title: item.file.name }, item.file.name),
          h('span', { class: item.status === 'error' ? 'att-err' : 'att-sub' }, subText),
          item.status === 'uploading' && h('div', { class: 'att-prog' }, h('i', { style: 'width:' + item.progress + '%' })),
          item.status === 'error' && act('Retry', async () => { await uploadOne(item); }, 'quiet')),
        h('button', {
          type: 'button',
          class: 'att-rm',
          'aria-label': 'Remove ' + item.file.name,
          title: 'Remove ' + item.file.name,
          onclick: () => removePendingAtt(item.localId),
        }, '×'));
    });
    if (pendingAtts.length >= 2) {
      chips.push(h('button', {
        type: 'button',
        class: 'quiet att-clear',
        onclick: () => {
          const ids = pendingAtts.map((a) => a.localId);
          for (const lid of ids) removePendingAtt(lid);
        },
      }, 'Clear all'));
    }
    attTray.replaceChildren(...chips);
  };

  const removePendingAtt = (localId) => {
    const idx = pendingAtts.findIndex((x) => x.localId === localId);
    if (idx < 0) return;
    const item = pendingAtts[idx];
    pendingAtts.splice(idx, 1);
    if (item.abortCtrl) { try { item.abortCtrl.abort(); } catch {} }
    if (item.previewUrl) { try { URL.revokeObjectURL(item.previewUrl); } catch {} }
    if (item.serverId) {
      fetch('/api/workspace/attachments/' + item.serverId, { method: 'DELETE', credentials: 'same-origin', headers: chunkAuthHeaders() }).catch(() => {});
    }
    renderTray();
  };

  const uploadOne = async (item) => {
    item.status = 'uploading';
    item.progress = 5;
    item.error = '';
    item.abortCtrl = new AbortController();
    renderTray();
    try {
      let sha = '';
      if (crypto && crypto.subtle && item.file.size <= 10 * 1024 * 1024) {
        try {
          const dig = await crypto.subtle.digest('SHA-256', await item.file.slice(0, Math.min(item.file.size, 2 * 1024 * 1024)).arrayBuffer());
          sha = [...new Uint8Array(dig)].map((b) => b.toString(16).padStart(2, '0')).join('') + '_' + item.file.size;
        } catch {}
      }
      const initRes = await wsApi('/api/workspace/attachments/init', {
        name: item.file.name,
        mime: item.file.type || 'application/octet-stream',
        size: item.file.size,
        sha256: sha,
        conversation_id: activeWsChatId,
      });
      if (!pendingAtts.includes(item)) {
        if (!initRes.deduped && initRes.id) fetch('/api/workspace/attachments/' + initRes.id, { method: 'DELETE', credentials: 'same-origin', headers: chunkAuthHeaders() }).catch(() => {});
        return;
      }
      item.serverId = initRes.id;
      if (initRes.deduped) {
        item.status = 'ready';
        item.progress = 100;
        item.analyzedStatus = initRes.analyzed_status;
        renderTray();
        return;
      }
      const chunkSize = initRes.chunk_size || 262144;
      const totalChunks = Math.max(1, Math.ceil(item.file.size / chunkSize));
      for (let i = 0; i < totalChunks; i++) {
        if (!pendingAtts.includes(item)) return;
        const blob = item.file.slice(i * chunkSize, (i + 1) * chunkSize);
        const res = await fetch('/api/workspace/attachments/' + item.serverId + '/chunk', {
          method: 'POST',
          credentials: 'same-origin',
          headers: chunkAuthHeaders({ 'x-chunk-index': String(i), 'content-type': 'application/octet-stream' }),
          body: blob,
          signal: item.abortCtrl.signal,
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw new Error(j.message || ('Chunk HTTP ' + res.status));
        }
        item.progress = Math.min(95, Math.round(((i + 1) / totalChunks) * 90) + 5);
        renderTray();
      }
      const done = await wsApi('/api/workspace/attachments/' + item.serverId + '/complete', {});
      if (!pendingAtts.includes(item)) return;
      item.status = 'ready';
      item.progress = 100;
      item.analyzedStatus = done.analyzed_status;
      renderTray();
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      item.status = 'error';
      item.error = (e && e.message) ? e.message : 'Upload failed';
      renderTray();
    }
  };

  attIn.addEventListener('change', () => {
    const files = Array.from(attIn.files || []);
    attIn.value = '';
    for (const file of files) {
      const previewUrl = /^image\//i.test(file.type) ? URL.createObjectURL(file) : '';
      const item = { localId: newIdemKey(), file, previewUrl, status: 'uploading', progress: 0, serverId: '', error: '', abortCtrl: null, analyzedStatus: '' };
      pendingAtts.push(item);
      uploadOne(item);
    }
    renderTray();
  });

  const flushOutbox = async () => {
    const all = readOutbox();
    const isMem = Boolean(useMemberWs && pubToken);
    const remaining = [];
    for (const item of all) {
      if (item.member !== isMem) { remaining.push(item); continue; }
      try {
        const r = await wsApi('/api/workspace/chats/' + item.chatId + '/messages', item.payload);
        if (item.chatId === activeWsChatId) {
          if (r.user && !r.duplicate) msgs.push(r.user);
          if (r.assistant) msgs.push(Object.assign({}, r.assistant, { citations: r.citations || [] }));
        }
      } catch (e) {
        if (!e || !e.code) remaining.push(item);
      }
    }
    writeOutbox(remaining);
    renderOutbox();
    renderMsgs();
  };

  const clearSentAttachments = (readyAtts) => {
    for (const sent of readyAtts) {
      const idx = pendingAtts.indexOf(sent);
      if (idx >= 0) pendingAtts.splice(idx, 1);
      if (sent.previewUrl) { try { URL.revokeObjectURL(sent.previewUrl); } catch {} }
    }
    renderTray();
  };

  submit = async (text) => {
    if (isGenerating) return;
    let clean = String(text || '').trim();
    if (pendingAtts.some((a) => a.status === 'uploading')) {
      errEl.textContent = 'Wait for attachments to finish uploading (or remove pending file with ×).';
      return;
    }
    const readyAtts = pendingAtts.filter((a) => a.status === 'ready' && a.serverId);
    if (!clean && !readyAtts.length) return;
    if (!clean && readyAtts.length) clean = 'Please summarize and analyze the attached file(s).';
    errEl.textContent = '';

    const payload = {
      content: clean,
      mode: 'auto',
      provider: chosenProvider,
      privacy: privacyMode,
      engineering_scope: engSafe,
      idempotency_key: newIdemKey(),
      attachment_ids: readyAtts.map((a) => a.serverId),
    };

    const userTemp = { role: 'user', content: readyAtts.length ? clean + '\n\n[Attached: ' + readyAtts.map((a) => a.file.name).join(', ') + ']' : clean };
    const asstTemp = { role: 'assistant', content: '', streaming: true, statusLabel: 'Thinking…', citations: [] };
    msgs.push(userTemp, asstTemp);
    qIn.value = '';
    qIn.style.height = 'auto';
    renderMsgs();

    activeAbort = new AbortController();
    setGenerating(true);
    let streamStarted = false;
    try {
      const hdrs = chunkAuthHeaders({ 'content-type': 'application/json', accept: 'text/event-stream' });
      const res = await fetch('/api/workspace/chats/' + activeWsChatId + '/messages/stream', {
        method: 'POST',
        credentials: 'same-origin',
        headers: hdrs,
        body: JSON.stringify(payload),
        signal: activeAbort.signal,
      });
      if (!res.ok || !res.body) {
        if (res.status >= 400 && res.status < 500) {
          const j = await res.json().catch(() => ({}));
          throw new Error(j.message || ('Request failed (' + res.status + ')'));
        }
        throw new Error('__fallback_json__');
      }
      streamStarted = true;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let doneData = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let sep;
        while ((sep = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          let evName = 'message';
          const dataLines = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) evName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (!dataLines.length) continue;
          let d;
          try { d = JSON.parse(dataLines.join('\n')); } catch { continue; }
          if (evName === 'status' && d.label) {
            asstTemp.statusLabel = d.label;
            renderMsgs();
          } else if (evName === 'delta' && d.text) {
            asstTemp.statusLabel = '';
            asstTemp.content += d.text;
            renderMsgs();
          } else if (evName === 'error' && d.message) {
            errEl.textContent = d.message;
          } else if (evName === 'done') {
            doneData = d;
          }
        }
      }
      if (doneData) {
        const uIdx = msgs.indexOf(userTemp);
        if (uIdx >= 0 && doneData.user) msgs[uIdx] = doneData.user;
        const aIdx = msgs.indexOf(asstTemp);
        if (aIdx >= 0 && doneData.assistant) {
          msgs[aIdx] = Object.assign({}, doneData.assistant, { citations: doneData.citations || [] });
        }
      } else {
        asstTemp.streaming = false;
        asstTemp.statusLabel = '';
      }
      const cur = chats.find((c) => c.id === activeWsChatId);
      if (cur && cur.title === 'New chat') cur.title = clean.split('\n')[0].slice(0, 80);
      clearSentAttachments(readyAtts);
      renderMsgs();
    } catch (e) {
      if (e && e.name === 'AbortError') {
        asstTemp.streaming = false;
        asstTemp.statusLabel = '';
        if (!asstTemp.content) {
          const aIdx = msgs.indexOf(asstTemp);
          if (aIdx >= 0) msgs.splice(aIdx, 1);
        }
        renderMsgs();
      } else if (!streamStarted && e && e.message === '__fallback_json__') {
        try {
          const r = await wsApi('/api/workspace/chats/' + activeWsChatId + '/messages', payload);
          const uIdx = msgs.indexOf(userTemp);
          if (uIdx >= 0 && r.user) msgs[uIdx] = r.user;
          const aIdx = msgs.indexOf(asstTemp);
          if (aIdx >= 0 && r.assistant) msgs[aIdx] = Object.assign({}, r.assistant, { citations: r.citations || [] });
          clearSentAttachments(readyAtts);
          renderMsgs();
        } catch (err2) {
          const uIdx = msgs.indexOf(userTemp);
          if (uIdx >= 0) msgs.splice(uIdx, 1);
          const aIdx = msgs.indexOf(asstTemp);
          if (aIdx >= 0) msgs.splice(aIdx, 1);
          errEl.textContent = (err2 && err2.message) ? err2.message : 'Unable to send right now.';
          renderMsgs();
        }
      } else {
        const offline = !navigator.onLine || (e instanceof TypeError && !streamStarted);
        if (offline) {
          const items = readOutbox();
          items.push({ chatId: activeWsChatId, member: Boolean(useMemberWs && pubToken), payload, queued_at: Date.now() });
          writeOutbox(items);
          const uIdx = msgs.indexOf(userTemp);
          if (uIdx >= 0) msgs.splice(uIdx, 1);
          const aIdx = msgs.indexOf(asstTemp);
          if (aIdx >= 0) msgs.splice(aIdx, 1);
          renderOutbox();
          renderMsgs();
          errEl.textContent = 'Offline: message saved to retry queue and will send when online.';
        } else {
          asstTemp.streaming = false;
          asstTemp.statusLabel = '';
          if (!asstTemp.content) {
            const aIdx = msgs.indexOf(asstTemp);
            if (aIdx >= 0) msgs.splice(aIdx, 1);
          }
          errEl.textContent = (e && e.message) ? e.message : 'Unable to finish reply. Tap Retry.';
          renderMsgs();
        }
      }
    } finally {
      activeAbort = null;
      setGenerating(false);
    }
  };

  if (navigator.onLine && readOutbox().some((x) => x.member === Boolean(useMemberWs && pubToken))) {
    setTimeout(() => { flushOutbox().catch(() => {}); }, 200);
  }
  window.addEventListener('online', () => { flushOutbox().catch(() => {}); }, { once: true });

  const chips = [
    'Explore a science topic',
    'Research recent developments',
    'Draft a clear letter or note',
    'Solve an equation step by step',
    'Check live weather anywhere',
    'Plan a multi-step project',
  ];

  chipRow.replaceChildren(...chips.map((c) => h('button', { type: 'button', class: 'quiet', onclick: () => { qIn.value = c; qIn.focus(); } }, c)));

  const memberBar = useMemberWs
    ? h('div', { class: 'chat-meta' },
        h('span', { class: 'mcp-badge' }, 'Isolated Member Space'),
        act('Owner chat', async () => { useMemberWs = false; activeWsChatId = null; refresh(); }, 'quiet'))
    : null;

  return [
    h('section', { class: 'chat-shell' },
      h('header', { class: 'chat-header' },
        act('☰', async () => { await reloadList(); drawDrawer(); drawer.showModal(); }, 'quiet'),
        h('b', {}, 'AXIOM'),
        h('a', { href: '#search', class: 'button quiet' }, t('Search')),
        act(t('New'), async () => {
          if (activeAbort) { try { activeAbort.abort(); } catch {} }
          const c = await wsApi('/api/workspace/chats', { title: 'New chat', mode: 'auto' });
          showArchived = false;
          chats.unshift(c);
          activeWsChatId = c.id;
          msgs = [];
          renderMsgs();
        }, 'quiet'),
        act('⚙', async () => { settingsDlg.showModal(); }, 'quiet')),
      memberBar,
      outboxBar,
      msgBox,
      chipRow,
      drawer,
      settingsDlg,
      errEl,
      h('form', { class: 'composer compact-composer', onsubmit: (ev) => { ev.preventDefault(); submit(qIn.value); } },
        attTray,
        attIn,
        h('div', { class: 'chat-input-row' },
          h('button', { type: 'button', class: 'quiet icon-btn', 'aria-label': 'Attach files or photos', title: 'Attach', onclick: () => attIn.click() }, '+'),
          qIn,
          micBtn,
          sendBtn))),
  ];
}

function unifiedSearchPage() {
  const qIn = h('input', { type: 'search', id: 'axiom-search-q', placeholder: t('Search all chats (exact phrase with "quotes")') });
  const fromIn = h('input', { type: 'text', id: 'axiom-search-from', placeholder: 'From UTC date (YYYY-MM-DD)' });
  const out = h('div', {});
  const form = h('form', {
    onsubmit: async (ev) => {
      ev.preventDefault();
      const params = new URLSearchParams({ q: qIn.value });
      if (fromIn.value.trim()) params.set('from', fromIn.value.trim());
      try {
        const r = await api('/api/workspace/search?' + params.toString());
        const cov = r.coverage || {};
        const meta = h('p', { class: 'soft' }, 'Coverage: ' + (cov.total_conversations || 0) + ' chats, ' + (cov.total_messages || 0) + ' messages · ' + (cov.returned || 0) + ' matches (' + (cov.exhaustive ? 'exhaustive' : 'top results') + ')');
        if (!r.results || !r.results.length) { out.replaceChildren(meta, empty(t('No matching messages found.'))); return; }
        out.replaceChildren(meta, h('ul', { class: 'list' }, r.results.map((item) => h('li', {},
          h('a', { href: '#home', onclick: (ev2) => { ev2.preventDefault(); activeWsChatId = item.conversation_id; location.hash = 'home'; route(); } },
            h('b', {}, item.title), h('span', { class: 'soft' }, item.excerpt), h('span', { class: 'badge' }, new Date(item.created_at).toLocaleDateString()))))));
      } catch (e) { out.replaceChildren(h('p', { class: 'err' }, e.message)); }
    },
  }, field(t('Global full-text search (FTS5)'), qIn), field(t('From date (optional)'), fromIn), h('button', { type: 'submit' }, t('Search')));
  return [h('h1', {}, t('Search')), card(form, out)];
}

async function unifiedBrainPage() {
  const [memData, lsnData, provData] = await Promise.all([api('/api/workspace/memories'), api('/api/workspace/lessons'), api('/api/workspace/providers')]);
  const keyIn = h('input', { type: 'text', placeholder: 'e.g. device_target' });
  const valIn = h('input', { type: 'text', placeholder: 'e.g. POCO C51 mobile-first' });
  const memErr = h('p', { class: 'err', role: 'alert' });
  const memList = h('ul', { class: 'list' });
  const drawMem = (rows) => {
    memList.replaceChildren(...(rows.length ? rows.map((m) => h('li', { class: 'item' }, h('div', {}, h('b', {}, m.key + ' (v' + m.version + ')'), h('p', { class: 'soft' }, m.value)), act(t('Delete'), async () => { await api('/api/workspace/memories/delete', { key: m.key }); drawMem((await api('/api/workspace/memories')).memories || []); }, 'quiet'))) : [h('li', {}, empty(t('No saved memory entries yet.')))]));
  };
  drawMem(memData.memories || []);

  const routeOut = h('pre', { class: 'code' }, 'Test zero-cost privacy & engineering-scope failover routing.');
  const lsnTitle = h('input', { type: 'text', placeholder: 'Defect summary' });
  const lsnCause = h('input', { type: 'text', placeholder: 'Root cause' });
  const lsnFix = h('input', { type: 'text', placeholder: 'Verified fix' });
  const lsnList = h('ul', { class: 'list' });
  const drawLsn = (rows) => {
    lsnList.replaceChildren(...(rows.length ? rows.map((l) => h('li', { class: 'item' }, h('div', {}, h('b', {}, l.title), h('p', { class: 'soft' }, l.root_cause + ' — ' + l.fix)))) : [h('li', {}, empty(t('No mistake-journal lessons yet.')))]));
  };
  drawLsn(lsnData.lessons || []);

  return [
    h('h1', {}, t('Brain')),
    card(h('h2', {}, t('Explicit memory (secret-filtered)')),
      h('form', { onsubmit: async (ev) => { ev.preventDefault(); memErr.textContent = ''; try { await api('/api/workspace/memories', { key: keyIn.value, value: valIn.value }); keyIn.value = ''; valIn.value = ''; drawMem((await api('/api/workspace/memories')).memories || []); } catch (e) { memErr.textContent = e.message; } } },
        field(t('Key'), keyIn), field(t('Value'), valIn), memErr, h('button', { type: 'submit' }, t('Save'))),
      memList),
    card(h('h2', {}, t('Zero-cost provider router')),
      ...(provData.providers || []).map((p) => fact(p.label, (p.available ? 'Ready' : 'Optional/Unset') + ' · ' + p.privacy)),
      h('div', { class: 'row' },
        act('Route math (local)', async () => { routeOut.textContent = JSON.stringify(await api('/api/workspace/providers/route', { task_kind: 'deterministic', privacy: 'confidential' }), null, 2); }, 'quiet'),
        act('Route coding (engineering)', async () => { routeOut.textContent = JSON.stringify(await api('/api/workspace/providers/route', { task_kind: 'coding', privacy: 'confidential', engineering_scope: true }), null, 2); }, 'quiet')),
      routeOut),
    card(h('h2', {}, t('Mistake journal')),
      h('form', { onsubmit: async (ev) => { ev.preventDefault(); try { await api('/api/workspace/lessons', { title: lsnTitle.value, root_cause: lsnCause.value, fix: lsnFix.value, verified: true }); lsnTitle.value = ''; lsnCause.value = ''; lsnFix.value = ''; drawLsn((await api('/api/workspace/lessons')).lessons || []); } catch (e) { routeOut.textContent = e.message; } } },
        field(t('Title'), lsnTitle), field(t('Root cause'), lsnCause), field(t('Fix'), lsnFix), h('button', { type: 'submit' }, t('Log lesson'))),
      lsnList),
  ];
}

async function unifiedSystemPage() {
  const metrics = await api('/api/workspace/metrics').catch(() => null);
  const benchOut = h('pre', { class: 'code' }, 'Run the fixed 18-case holdout suite to measure real local accuracy.');
  const themeSel = select([['', 'System default'], ['light', 'Light'], ['dark', 'Dark']], {
    onchange: () => { theme = themeSel.value; localStorage.theme = theme; if (theme) document.documentElement.dataset.theme = theme; else delete document.documentElement.dataset.theme; },
  });
  themeSel.value = theme;
  const langSel = select([['en', 'English'], ['hi', 'हिन्दी']], {
    onchange: () => { lang = langSel.value; localStorage.lang = lang; body = null; route(); },
  });
  langSel.value = lang;
  const mcpOut = h('pre', { class: 'code' }, 'Optional: check read-only production MCP status if configured.');

  return [
    h('h1', {}, t('System')),
    metrics && card(h('h2', {}, 'Measured Metrics (D1)'),
      fact('Conversations', metrics.counts.conversations),
      fact('Messages', metrics.counts.messages),
      fact('Memories', metrics.counts.memories),
      fact('Lessons logged', metrics.counts.lessons),
      fact('Tasks', metrics.counts.tasks),
      fact('Holdout benchmark', metrics.benchmark.passed + '/' + metrics.benchmark.total + ' (' + Math.round(metrics.benchmark.accuracy * 100) + '%)'),
      fact('Providers configured', Object.entries(metrics.providers_configured || {}).filter(([, v]) => v).map(([k]) => k).join(', ') || 'local_deterministic'),
      fact('Measured at', when(metrics.measured_at))),
    card(h('h2', {}, t('Holdout benchmark')),
      act(t('Run holdout benchmark'), async () => {
        const b = await api('/api/workspace/benchmark', {});
        benchOut.textContent = 'Suite: ' + b.suite + '\nPassed: ' + b.passed + '/' + b.total + ' (' + Math.round(b.accuracy * 100) + '%)\nDuration: ' + b.duration_ms + ' ms\nFailed: ' + b.failed;
      }),
      benchOut),
    card(h('h2', {}, t('Appearance & language')), field(t('Theme'), themeSel), field(t('Language'), langSel)),
    card(h('h2', {}, t('Gateway status')),
      fact('Version', (overview && overview.version) || '1.0.0'),
      fact('Apps Script engine', overview && overview.engine ? 'Connected' : 'Standalone mode (optional)'),
      fact('Cloudflare Workers AI', 'Optional (never mandatory)'),
      fact('MCP URL', (overview && overview.mcp_url) || ''),
      act('Check dev MCP status', async () => {
        const r = await fetch('/__dev/mcp/status', { credentials: 'same-origin' });
        mcpOut.textContent = r.ok ? JSON.stringify(await r.json(), null, 2) : 'Standalone gateway (HTTP ' + r.status + ')';
      }, 'quiet'),
      mcpOut),
    !(overview && overview.engine) && h('details', { class: 'card' },
      h('summary', {}, 'Connect or pair Google Apps Script engine (optional — not required for existing production)'),
      h('div', {}, ...engineSetup())),
    card(act(t('Sign out'), async () => { await api('/api/auth/logout', {}); location.replace('/'); }, 'quiet')),
  ];
}

let pubToken = '';
let pubCsrf = '';
async function pubApi(path, body) {
  const headers = { 'content-type': 'application/json' };
  if (pubToken) headers.authorization = 'Bearer ' + pubToken;
  if (body !== undefined && pubCsrf) headers['x-csrf'] = pubCsrf;
  const r = await fetch(path, body === undefined ? { headers: pubToken ? { authorization: 'Bearer ' + pubToken } : {} } : { method: 'POST', headers, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ message: 'HTTP ' + r.status }));
  if (!r.ok) { const e = new Error(j.message || 'Request failed'); e.code = j.error; throw e; }
  return j;
}

async function mcpHubPage() {
  const data = await (pubToken ? pubApi('/api/mcphub/overview') : api('/api/mcphub/overview'));
  const callHub = (path, body) => (pubToken ? pubApi(path, body) : api(path, body));
  const tokName = input({ placeholder: 'e.g. Claude Mobile / CLI Agent', maxlength: 80 });
  const tokMode = select([['readonly', 'Read-only (recommended)'], ['working', 'Working (create chat/memory/task)'], ['granular', 'Granular tool selection']]);
  const tokDays = input({ type: 'number', value: '30', min: '1', max: '365' });
  const granWrap = h('div', { class: 'inline-checks', hidden: true });
  const allToolNames = Array.from(new Set([...(data.available_hub_tools.working || []), ...(data.custom_tools || []).map((c) => c.name)]));
  const granBoxes = allToolNames.map((tn) => {
    const cb = h('input', { type: 'checkbox', value: tn });
    return [cb, h('label', { class: 'pick' }, cb, h('span', {}, tn))];
  });
  granWrap.append(...granBoxes.map((x) => x[1]));
  tokMode.addEventListener('change', () => { granWrap.hidden = tokMode.value !== 'granular'; });
  const tokOut = h('div', {});

  const srvName = input({ placeholder: 'Server name', maxlength: 80 });
  const srvUrl = input({ type: 'text', placeholder: 'https://example.com/mcp' });
  const srvAuth = select([['none', 'No authentication'], ['api_key', 'Bearer API key (AES-GCM encrypted)'], ['oauth', 'OAuth metadata']]);
  const srvKey = input({ type: 'password', autocomplete: 'off', placeholder: 'Optional API key / token' });
  const srvMarket = { id: '' };

  const ctName = input({ placeholder: 'e.g. summarize_spec', maxlength: 48 });
  const ctDesc = input({ placeholder: 'Short description of what this tool does', maxlength: 240 });
  const ctPerm = select([['readonly', 'Read-only'], ['working', 'Working']]);
  const ctType = select([['template', 'Prompt template'], ['intel', 'Local math / intel'], ['webhook', 'HTTPS webhook']]);
  const ctBody = h('textarea', { rows: 2, placeholder: 'Template with {{input}} or https:// endpoint for webhook' });

  return [
    back('more', t('More')),
    h('h1', {}, 'MCP Hub'),
    h('p', { class: 'soft' }, 'Your tenant-scoped MCP endpoint (' + data.tenant_id + '). Manage scoped tokens, external HTTPS MCP servers, verified marketplace entries, custom tools, and audit history.'),
    card(h('h2', {}, 'Personal MCP Endpoint'),
      code(data.personal_endpoint),
      act('Copy endpoint', async (b) => { await navigator.clipboard.writeText(data.personal_endpoint); b.textContent = 'Copied'; }, 'quiet'),
      h('p', { class: 'fine' }, 'Authenticate with Authorization: Bearer amh_… using a scoped token created below.')),
    card(h('h2', {}, 'Create Scoped Hub Token'),
      field('Token name', tokName),
      field('Permission mode', tokMode),
      granWrap,
      field('Expires in (days)', tokDays),
      act('Create token', async () => {
        const chosen = tokMode.value === 'granular' ? granBoxes.filter((x) => x[0].checked).map((x) => x[0].value) : [];
        const k = await callHub('/api/mcphub/tokens', { name: tokName.value.trim(), mode: tokMode.value, days: Number(tokDays.value) || 30, allowed_tools: chosen });
        tokOut.replaceChildren(h('p', { class: 'soft' }, 'Copy this token now — it is hashed with SHA-256 and never shown again:'), code(k.token), act('Copy token', async (b) => { await navigator.clipboard.writeText(k.token); b.textContent = 'Copied'; }, 'quiet'));
        tokName.value = '';
      }),
      tokOut),
    card(h('h2', {}, 'Active & Revoked Tokens (' + (data.tokens || []).length + ')'),
      ...(data.tokens || []).map((tk) => h('div', { class: 'item' },
        h('div', {}, h('b', {}, tk.name + ' (' + tk.token_hint + ')'),
          h('p', { class: 'soft' }, tk.mode + ' · ' + tk.call_count + ' calls · ' + (tk.revoked ? 'Revoked' : 'Active until ' + when(tk.expires_at)))),
        !tk.revoked && careful('Revoke', async () => { await callHub('/api/mcphub/tokens/revoke', { id: tk.id }); refresh(); }))),
      !(data.tokens || []).length && empty('No hub tokens created yet.')),
    card(h('h2', {}, 'Verified MCP Marketplace'),
      ...(data.marketplace || []).map((m) => h('div', { class: 'item' },
        h('div', {}, h('b', {}, m.name + (m.verified ? ' ✓' : '')),
          h('p', { class: 'soft' }, m.category + ' · ' + m.description)),
        act('Use', async () => { srvName.value = m.name; srvUrl.value = m.url; srvAuth.value = m.auth_type; srvMarket.id = m.id; srvName.scrollIntoView({ behavior: 'smooth' }); }, 'quiet')))),
    card(h('h2', {}, 'Add External HTTPS MCP Server'),
      field('Name', srvName),
      field('HTTPS URL', srvUrl),
      field('Authentication', srvAuth),
      field('API Key (stored encrypted, optional)', srvKey),
      act('Save server', async () => {
        await callHub('/api/mcphub/servers', { name: srvName.value.trim(), url: srvUrl.value.trim(), auth_type: srvAuth.value, api_key: srvKey.value.trim(), marketplace_id: srvMarket.id });
        srvKey.value = '';
        refresh();
      }),
      h('p', { class: 'fine' }, 'Private IPs, http://, credentials in URLs, and redirects are blocked automatically.')),
    card(h('h2', {}, 'Connected External Servers (' + (data.servers || []).length + ')'),
      ...(data.servers || []).map((sv) => h('div', { class: 'card' },
        h('b', {}, sv.name),
        h('p', { class: 'soft' }, sv.url),
        fact('Status', sv.last_status + (sv.secret_hint ? ' · key ' + sv.secret_hint : '')),
        sv.last_error && h('p', { class: 'err' }, sv.last_error),
        Array.isArray(sv.discovered_tools) && sv.discovered_tools.length > 0 && h('div', { class: 'tool-tags' }, ...sv.discovered_tools.map((dt) => h('span', { class: 'tool-tag' }, dt.name))),
        h('div', { class: 'row' },
          act('Test & Discover Tools', async () => { await callHub('/api/mcphub/servers/test', { id: sv.id }); refresh(); }, 'quiet'),
          careful('Delete', async () => { await callHub('/api/mcphub/servers/delete', { id: sv.id }); refresh(); })))),
      !(data.servers || []).length && empty('No external MCP servers connected yet.')),
    card(h('h2', {}, 'Register Custom Tool'),
      field('Tool name (lowercase_underscores)', ctName),
      field('Description', ctDesc),
      field('Permission', ctPerm),
      field('Handler type', ctType),
      field('Template or HTTPS webhook URL', ctBody),
      act('Add custom tool', async () => {
        const isHook = ctType.value === 'webhook';
        await callHub('/api/mcphub/custom-tools', { name: ctName.value.trim(), description: ctDesc.value.trim(), permission: ctPerm.value, handler_type: ctType.value, endpoint: isHook ? ctBody.value.trim() : '', template: isHook ? '' : ctBody.value });
        refresh();
      }),
      ...(data.custom_tools || []).map((ct) => h('div', { class: 'item' },
        h('div', {}, h('b', {}, ct.name), h('p', { class: 'soft' }, ct.handler_type + ' · ' + ct.permission + ' · ' + ct.call_count + ' calls — ' + ct.description)),
        careful('Delete', async () => { await callHub('/api/mcphub/custom-tools/delete', { id: ct.id }); refresh(); })))),
    card(h('h2', {}, 'MCP Hub Audit Log'),
      (data.audit || []).length ? logList((data.audit || []).map((a) => [a.ts, a.actor, a.action + ' ' + a.target, a.outcome, a.detail])) : empty('No MCP Hub events logged yet.')),
  ];
}

async function publicAccountsPage() {
  const [adminData, gStatus] = await Promise.all([
    api('/api/public/invites').catch(() => null),
    fetch('/api/public/auth/google/status').then((r) => r.json()).catch(() => ({ configured: false, setup_steps: [] })),
  ]);
  const invLabel = input({ placeholder: 'e.g. Research colleague', maxlength: 80 });
  const invDays = input({ type: 'number', value: '7', min: '1', max: '90' });
  const invOut = h('div', {});

  const regCode = input({ placeholder: 'inv_…' });
  const regEmail = input({ type: 'email', placeholder: 'member@example.com' });
  const regName = input({ placeholder: 'Display name' });
  const regPass = input({ type: 'password', autocomplete: 'new-password', placeholder: 'Min 10 characters' });
  const logEmail = input({ type: 'email', placeholder: 'member@example.com' });
  const logPass = input({ type: 'password', autocomplete: 'current-password' });
  const authOut = h('div', {});

  let me = null;
  if (pubToken) {
    try { me = await pubApi('/api/public/me'); } catch { pubToken = ''; }
  }

  const out = [
    back('more', t('More')),
    h('h1', {}, 'Public Edition Accounts'),
    h('p', { class: 'soft' }, 'Invite-only, strictly isolated multi-tenant accounts. Member accounts have personal chats, memories, encrypted BYOK keys, and a personal MCP Hub — zero access to owner secrets or production MCP.'),
    card(h('h2', {}, 'Continue with Google (OIDC)'),
      gStatus && gStatus.configured
        ? h('a', { class: 'button wide', href: '/api/public/auth/google/start' }, 'Continue with Google')
        : h('div', {},
            h('p', { class: 'soft' }, 'Google OIDC sign-in is wired (state, nonce, PKCE, issuer/audience/expiry checks) and awaits server OAuth credentials. Login stays strictly separate from Gmail/Drive scopes.'),
            Array.isArray(gStatus.setup_steps) && gStatus.setup_steps.length > 0 && h('ol', { class: 'steps' }, ...gStatus.setup_steps.map((s) => h('li', {}, s))))),
  ];

  if (adminData) {
    out.push(
      card(h('h2', {}, 'Owner: Generate Invite Code'),
        field('Label', invLabel),
        field('Valid for (days)', invDays),
        act('Create invite', async () => {
          const r = await api('/api/public/invites', { label: invLabel.value.trim(), days: Number(invDays.value) || 7 });
          invOut.replaceChildren(h('p', { class: 'soft' }, 'Single-use invite code (copy now):'), code(r.invite_code), act('Copy invite', async (b) => { await navigator.clipboard.writeText(r.invite_code); b.textContent = 'Copied'; }, 'quiet'));
          invLabel.value = '';
        }),
        invOut),
      card(h('h2', {}, 'Member Directory (' + (adminData.members || []).length + ')'),
        h('p', { class: 'fine' }, 'Aggregate account metadata only. Member chats, memories, and API keys are strictly isolated.'),
        ...(adminData.members || []).map((m) => h('div', { class: 'item' },
          h('div', {}, h('b', {}, m.display_name + ' (' + m.email + ')'), h('p', { class: 'soft' }, (m.disabled ? 'Disabled' : 'Active') + ' · joined ' + when(m.created_at))),
          act(m.disabled ? 'Enable' : 'Disable', async () => { await api('/api/public/accounts/disable', { account_id: m.id, disabled: !m.disabled }); refresh(); }, 'quiet'))),
        !(adminData.members || []).length && empty('No Public Edition member accounts yet.')),
    );
  }

  if (me && me.account) {
    pubCsrf = me.csrf || pubCsrf;
    const pName = input({ value: me.account.display_name || '' });
    const pDrive = input({ value: me.account.drive_folder_hint || '', placeholder: 'Optional personal Drive folder ID' });
    const pGh = input({ value: me.account.github_repo_hint || '', placeholder: 'Optional owner/repo hint' });
    const curPw = input({ type: 'password', autocomplete: 'current-password', placeholder: 'Current password' });
    const nextPw = input({ type: 'password', autocomplete: 'new-password', placeholder: 'New password (min 10 chars)' });
    const pwOut = h('p', { class: 'soft' });
    const keyName = select([['gemini', 'Gemini Free API Key'], ['groq', 'Groq Free API Key'], ['openrouter', 'OpenRouter :free API Key'], ['github_token', 'Personal GitHub Token'], ['telegram_bot', 'Personal Telegram Bot Token']]);
    const keyVal = input({ type: 'password', autocomplete: 'off', placeholder: 'Secret stored AES-256-GCM encrypted' });
    const noBill = h('input', { type: 'checkbox' });
    const memK = input({ placeholder: 'Memory key' }), memV = input({ placeholder: 'Memory value' });
    out.push(
      card(h('h2', {}, 'Signed in as Member: ' + me.account.email),
        fact('Tenant ID', me.account.id),
        fact('Isolated Chats', me.counts.chats),
        fact('Isolated Memories', me.counts.memories),
        h('div', { class: 'row' },
          act('Open Isolated Chat', async () => { useMemberWs = true; activeWsChatId = null; location.hash = 'home'; }),
          h('a', { href: '#mcphub', class: 'button quiet' }, 'Open Personal MCP Hub'),
          act('Sign out member', async () => { await pubApi('/api/public/logout', {}); pubToken = ''; pubCsrf = ''; useMemberWs = false; refresh(); }, 'quiet'))),
      card(h('h2', {}, 'Personal Profile & Integration Hints'),
        field('Display name', pName), field('Google Drive folder hint', pDrive), field('GitHub repo hint', pGh),
        act('Save profile', async () => { await pubApi('/api/public/profile', { display_name: pName.value, drive_folder_hint: pDrive.value, github_repo_hint: pGh.value }); refresh(); })),
      card(h('h2', {}, 'Change Password'),
        field('Current password', curPw), field('New password (min 10 chars)', nextPw),
        act('Update password', async () => {
          const r = await pubApi('/api/public/password', { current_password: curPw.value, new_password: nextPw.value });
          pubToken = r.token;
          pubCsrf = r.csrf;
          curPw.value = '';
          nextPw.value = '';
          pwOut.textContent = 'Password updated and prior member sessions revoked.';
        }),
        pwOut),
      card(h('h2', {}, 'Personal Encrypted BYOK Keys'),
        field('Integration', keyName), field('Value', keyVal),
        h('label', { class: 'pick' }, noBill, h('span', {}, 'For AI keys: confirm no billing is linked.')),
        act('Save key', async () => { await pubApi('/api/public/keys', { name: keyName.value, value: keyVal.value.trim(), no_billing_confirmed: noBill.checked }); keyVal.value = ''; refresh(); }),
        ...Object.entries(me.integrations || {}).map(([k, v]) => fact(k, v.hint))),
      card(h('h2', {}, 'Save Personal Isolated Memory'),
        field('Key', memK), field('Value', memV),
        act('Save', async () => { await pubApi('/api/public/memories', { key: memK.value, value: memV.value }); refresh(); })),
    );
  } else {
    out.push(
      card(h('h2', {}, 'Member Sign-Up (Invite-Only)'),
        field('Invite code', regCode), field('Email', regEmail), field('Display name', regName), field('Password (min 10 chars)', regPass),
        act('Create member account', async () => {
          const r = await pubApi('/api/public/register', { invite_code: regCode.value.trim(), email: regEmail.value.trim(), display_name: regName.value.trim(), password: regPass.value });
          pubToken = r.token;
          pubCsrf = r.csrf || '';
          refresh();
        })),
      card(h('h2', {}, 'Member Sign-In'),
        field('Email', logEmail), field('Password', logPass),
        act('Sign in as member', async () => {
          const r = await pubApi('/api/public/login', { email: logEmail.value.trim(), password: logPass.value });
          pubToken = r.token;
          pubCsrf = r.csrf || '';
          refresh();
        }), authOut),
    );
  }
  return out;
}

const ICONS = {
  home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
  tasks: 'M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2',
  team: 'M12 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM12 8v4M5 16v-4h14v4M5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM19 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  approvals: 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6zM9 12l2 2 4-4',
  projects: 'M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm5 12l4 4',
  brain: 'M12 4a4 4 0 0 0-4 4v8a4 4 0 0 0 8 0V8a4 4 0 0 0-4-4zm-6 8h12',
  system: 'M12 3v3m0 12v3M4.9 4.9l2.1 2.1m10 10l2.1 2.1M3 12h3m12 0h3',
  mic: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zm-7 8a7 7 0 0 0 14 0M12 18v3M8 21h8',
};
function icon(k) {
  const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', ICONS[k] || ICONS.more); s.append(p);
  return s;
}
let body = null, visit = 0;
function frame() {
  document.documentElement.lang = lang;
  body = h('div', { id: 'page', 'aria-live': 'polite' });
  const navItems = [['home', 'Home'], ['tasks', 'Tasks'], ['team', 'Team'], ['approvals', 'Approvals'], ['projects', 'Projects'], ['more', 'More']];
  show(body, h('nav', { 'aria-label': 'Workspace navigation' }, navItems.map(([k, n]) => h('a', { href: '#' + k, 'data-k': k }, icon(k), h('span', {}, t(n))))));
}
async function route() {
  if (!body || !body.isConnected) frame();
  const mine = ++visit;
  const [name, ...rest] = (location.hash.slice(1) || 'home').split('/').map(decodeURIComponent);
  const key = Object.hasOwn(PAGES, name) ? name : 'home';
  const tab = ({ task: 'tasks', schedules: 'tasks', repo: 'projects', project: 'projects' }[key] || (['home', 'tasks', 'team', 'approvals', 'projects'].includes(key) ? key : 'more'));
  for (const a of root.querySelectorAll('nav a')) if (a.dataset.k === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  body.classList.add('busy');
  if (!body.firstChild) body.append(h('p', { class: 'soft' }, t('Loading…')));
  let kids;
  try { kids = await PAGES[key](...rest.filter(Boolean)); } catch (e) {
    if (e.code === 'login_required' || e.code === 'unauthorized') { body = null; return start(); }
    kids = [h('h1', {}, t('This did not load')), h('p', { class: 'err' }, e.message), act(t('Try again'), refresh), overview && overview.engine && h('p', {}, h('a', { href: '#reconnect' }, t('Reconnect Google')))];
  }
  if (mine !== visit) return;
  body.classList.remove('busy');
  body.classList.toggle('home', key === 'home');
  body.replaceChildren(...kids.flat(2).filter(Boolean));
  if (key === 'tasks') { const sel = body.querySelector('select'); if (sel) sel.value = rest[0] || ''; }
}
window.addEventListener('hashchange', () => { if (body && overview) { window.scrollTo(0, 0); route(); } });

function engineSetup() {
  const again = !!(overview && overview.engine);
  const step = (text, ...more) => h('li', {}, t(text), ...more);
  const copy = (name, label) => act(t(label), async (b) => {
    copy.files = copy.files || (await api('/api/owner/engine-files', {})).files;
    await navigator.clipboard.writeText(copy.files.find((f) => f.name === name).source); b.textContent = t('Copied');
  });
  return [!again && card(h('h2', {}, 'YouTube, Gmail'), h('p', {}, t('These work without the steps below.')), h('a', { class: 'button', href: '/connect/google' }, t('Open'))),
    h('h1', {}, t(again ? 'Reconnect Google' : 'Connect your Google account')),
    h('p', {}, t(again ? 'Use the same Apps Script project as before. A new project cannot open the files of the old one.' : 'The engine runs in your own Google account. It stores everything in your Drive and keeps working when your phone is off.')),
    h('ol', { class: 'steps' },
      step('Open Apps Script with your Google account. If the editor looks cut off, choose “Desktop site” in the Chrome menu.', ' ', h('a', { href: again ? 'https://script.google.com/home' : 'https://script.google.com/home/projects/create', target: '_blank', rel: 'noopener' }, t(again ? 'Open my projects' : 'Open a new project'))),
      step('Copy the code. In Code.gs, select everything, paste, and save.', copy('Code', 'Copy the code')),
      step('Open Project Settings (the gear) and tick “Show "appsscript.json" manifest file in editor”.'),
      step('Copy the manifest. In appsscript.json, select everything, paste, and save.', copy('appsscript', 'Copy the manifest')),
      again && step('Above the code, choose the function onSchedule and tap Run. Allow access if Google asks.'),
      again ? step('Tap Deploy, then Manage deployments. Tap the pencil, choose “New version”, then Deploy.')
        : step('Tap Deploy, then New deployment. Choose the type Web app. Keep “Execute as: Me” and “Anyone”. Tap Deploy and allow access.'),
      step('If Google says it has not verified the app: this is your own script. Tap Advanced, then continue to it.'),
      step('Open the Web app URL that Google shows. It says “connected and running”.')),
    h('p', { class: 'soft' }, t('“Anyone” only means that this workspace can reach the script. It refuses every request without your workspace\'s signature.')),
    act(t('Check connection'), async () => { const before = again && overview.engine.paired; overview = await api('/api/owner/overview'); if (!overview.engine || overview.engine.paired === before) throw new Error(t('Not connected yet.')); location.hash = ''; body = null; route(); })];
}
async function start() {
  try {
    const s = await api('/api/auth/state');
    const code = location.pathname === '/setup' && location.hash.slice(1);
    if (!s.claimed && code) return passForm(s, code);
    if (!s.claimed) return show(h('h1', {}, 'AI Workspace'), h('p', {}, t('This workspace waits for its owner. Open the setup link you received.')));
    if (!s.signed_in) return passForm(s);
    overview = await api('/api/owner/overview');
    await loadProdMcpStatus();
    route();
  } catch (e) { show(h('h1', {}, 'AI Workspace'), h('p', { class: 'err' }, e.message), act(t('Try again'), start)); }
}

const HI = {
  "since": "शुरू", "continues": "फिर चलेगा", "step": "चरण", "steps": "चरण", "Next": "आगे", "Working": "काम जारी", "Team": "टीम",
  "Expert team, checked": "विशेषज्ञ टीम, जाँच के साथ", "Research": "शोध", "Engineering": "इंजीनियरिंग", "Strategy": "रणनीति", "Optimization": "अनुकूलन", "Operations": "संचालन", "Quality": "गुणवत्ता", "One agent, uses less quota": "एक एजेंट, कम कोटा", "Who does it": "काम कौन करेगा",
  "Working now": "अभी चल रहा काम", "Nothing is running. Scheduled work starts by itself.": "अभी कुछ नहीं चल रहा। तय काम अपने आप शुरू होता है।", "Show all": "सब देखें",
  "Free limits today": "आज की मुफ़्त सीमाएँ", "Google run time": "Google पर चलने का समय", "requests": "अनुरोध", "Used up. Returns": "ख़त्म। वापस आएगा", "Health": "स्थिति",
  "The coordinator picks only the roles a goal needs. Roles rest until then and cost nothing.": "समन्वयक केवल ज़रूरी भूमिकाएँ चुनता है। बाकी भूमिकाएँ तब तक रुकी रहती हैं और कुछ ख़र्च नहीं करतीं।",
  "roles": "भूमिकाएँ", "have worked": "काम कर चुकीं", "working now": "अभी सक्रिय", "part finished": "हिस्सा पूरा", "parts finished": "हिस्से पूरे", "last": "आख़िरी", "Not used yet": "अभी इस्तेमाल नहीं हुई",
  "Goals of the team": "टीम के लक्ष्य", "The team has not had a goal yet. Give it one on the first page.": "टीम को अभी कोई लक्ष्य नहीं मिला। पहले पेज पर दें।",
  "AI tokens used": "AI टोकन", "Task and result": "काम और नतीजा", "Files in Google Drive": "Google Drive की फ़ाइलें", "Memory": "याददाश्त", "Shared by all projects": "सभी प्रोजेक्ट के लिए साझा",
  "Open": "खोलें",
  "access ends": "पहुँच समाप्त होगी",
  "Emails waiting for you": "आपकी मंज़ूरी का इंतज़ार करते ईमेल",
  "These work without the steps below.": "ये नीचे दिए चरणों के बिना भी काम करते हैं।",
  "YouTube: see channel and audience numbers": "YouTube: चैनल और दर्शकों के आँकड़े देखना",
  "Gmail: search and read your mail": "Gmail: आपके ईमेल खोजना और पढ़ना",
  "Gmail: write drafts, and ask you before sending": "Gmail: ड्राफ़्ट लिखना, और भेजने से पहले आपसे पूछना",
  "Above the code, choose the function onSchedule and tap Run. Allow access if Google asks.": "कोड के ऊपर onSchedule फ़ंक्शन चुनें और Run दबाएँ। Google पूछे तो अनुमति दें।",
  "Search repositories": "रिपॉज़िटरी खोजें",
  "Private": "निजी",
  "Public": "सार्वजनिक",
  "Agents may change": "एजेंट बदल सकते हैं",
  "Backed up": "बैकअप चालू",
  "No longer reachable": "अब पहुँच में नहीं",
  "Removed": "हटाए गए",
  "Show": "दिखाएँ",
  "repositories": "रिपॉज़िटरी",
  "selected": "चुने गए",
  "Archived": "आर्काइव",
  "Allow": "अनुमति दें",
  "Autonomous coding": "अपने आप कोडिंग",
  "Branches and commits": "ब्रांच और कमिट",
  "Pull requests": "पुल रिक्वेस्ट",
  "Deployments": "डिप्लॉयमेंट",
  "Stop": "बंद करें",
  "This changes": "यह बदलेगा",
  "Make read-only": "सिर्फ़ पढ़ने योग्य बनाएँ",
  "Stop backups": "बैकअप बंद करें",
  "Remove from workspace": "वर्कस्पेस से हटाएँ",
  "Add back": "वापस जोड़ें",
  "Change": "बदलाव",
  "Change the selected repositories": "चुनी हुई रिपॉज़िटरी बदलें",
  "Apply": "लागू करें",
  "Sync now": "अभी सिंक करें",
  "Import all repositories": "सभी रिपॉज़िटरी जोड़ें",
  "Connect GitHub first.": "पहले GitHub जोड़ें।",
  "Everything is up to date.": "सब कुछ अद्यतन है।",
  "New repositories appear here by themselves within an hour. They are read-only until you allow more.": "नई रिपॉज़िटरी एक घंटे के अंदर अपने आप यहाँ आ जाती हैं। आपकी अनुमति तक वे सिर्फ़ पढ़ी जा सकती हैं।",
  "Last sync": "पिछला सिंक",
  "Select all shown": "दिख रही सभी चुनें",
  "Clear selection": "चयन हटाएँ",
  "GitHub no longer shows this repository to the workspace. It was deleted, or access was removed.": "GitHub अब यह रिपॉज़िटरी वर्कस्पेस को नहीं दिखाता। यह हटा दी गई है या पहुँच बंद कर दी गई है।",
  "Visibility": "दृश्यता",
  "Language": "भाषा",
  "Last change": "पिछला बदलाव",
  "Open the repository": "रिपॉज़िटरी खोलें",
  "What agents may do": "एजेंट क्या कर सकते हैं",
  "Reading is always allowed. Merging and deployments also ask you each time.": "पढ़ने की अनुमति हमेशा है। मर्ज और डिप्लॉयमेंट के लिए हर बार आपसे पूछा जाता है।",
  "This only hides it from agents here. Nothing changes on GitHub.": "यह इसे सिर्फ़ यहाँ के एजेंटों से छिपाता है। GitHub पर कुछ नहीं बदलता।",
  "The background AI may use the permissions below by itself.": "बैकग्राउंड AI नीचे की अनुमतियाँ अपने आप इस्तेमाल कर सकता है।",
  "Never on the default branch.": "मुख्य ब्रांच पर कभी नहीं।",
  "Open and review them.": "उन्हें खोलना और उनकी समीक्षा करना।",
  "Start GitHub workflows.": "GitHub वर्कफ़्लो शुरू करना।",
  "Read-only": "सिर्फ़ पढ़ना",
  "System test": "सिस्टम जाँच",
  "Without GitHub": "GitHub के बिना",
  "Tests Drive, backup and restore, and Google Cloud with your real account. It also runs by itself every week.": "आपके असली खाते से Drive, बैकअप, रीस्टोर और Google Cloud की जाँच करता है। यह हर हफ़्ते अपने आप भी चलता है।",
  "With a repository it makes a test branch and a pull request, then closes and deletes them. Your default branch is not touched.": "रिपॉज़िटरी चुनने पर यह एक टेस्ट ब्रांच और पुल रिक्वेस्ट बनाता है, फिर उन्हें बंद करके हटा देता है। आपकी मुख्य ब्रांच नहीं बदलती।",
  "Connected. Google starts the first run within 5 minutes.": "जुड़ गया। Google 5 मिनट के अंदर पहली बार चलाएगा।",
  "Reconnect Google": "Google दोबारा जोड़ें",
  "Use the same Apps Script project as before. A new project cannot open the files of the old one.": "पहले वाला ही Apps Script प्रोजेक्ट इस्तेमाल करें। नया प्रोजेक्ट पुराने की फ़ाइलें नहीं खोल सकता।",
  "Open my projects": "मेरे प्रोजेक्ट खोलें",
  "Open a new project": "नया प्रोजेक्ट खोलें",
  "Copy the code": "कोड कॉपी करें",
  "Copy the manifest": "मैनिफ़ेस्ट कॉपी करें",
  "Open Apps Script with your Google account. If the editor looks cut off, choose “Desktop site” in the Chrome menu.": "अपने Google खाते से Apps Script खोलें। एडिटर कटा हुआ दिखे तो Chrome मेनू में “Desktop site” चुनें।",
  "Copy the code. In Code.gs, select everything, paste, and save.": "कोड कॉपी करें। Code.gs में सब कुछ चुनें, पेस्ट करें और सेव करें।",
  "Open Project Settings (the gear) and tick “Show \"appsscript.json\" manifest file in editor”.": "Project Settings (गियर) खोलें और “Show \"appsscript.json\" manifest file in editor” पर टिक करें।",
  "Copy the manifest. In appsscript.json, select everything, paste, and save.": "मैनिफ़ेस्ट कॉपी करें। appsscript.json में सब कुछ चुनें, पेस्ट करें और सेव करें।",
  "Tap Deploy, then Manage deployments. Tap the pencil, choose “New version”, then Deploy.": "Deploy दबाएँ, फिर Manage deployments। पेंसिल दबाएँ, “New version” चुनें, फिर Deploy दबाएँ।",
  "Tap Deploy, then New deployment. Choose the type Web app. Keep “Execute as: Me” and “Anyone”. Tap Deploy and allow access.": "Deploy दबाएँ, फिर New deployment। प्रकार Web app चुनें। “Execute as: Me” और “Anyone” रहने दें। Deploy दबाएँ और अनुमति दें।",
  "If Google says it has not verified the app: this is your own script. Tap Advanced, then continue to it.": "अगर Google कहे कि ऐप सत्यापित नहीं है: यह आपकी अपनी स्क्रिप्ट है। Advanced दबाएँ, फिर आगे बढ़ें।",
  "Open the Web app URL that Google shows. It says “connected and running”.": "Google जो Web app URL दिखाए उसे खोलें। वहाँ “connected and running” लिखा होगा।",
  "“Anyone” only means that this workspace can reach the script. It refuses every request without your workspace's signature.": "“Anyone” का मतलब सिर्फ़ यह है कि यह वर्कस्पेस स्क्रिप्ट तक पहुँच सके। वर्कस्पेस के हस्ताक्षर के बिना हर अनुरोध ठुकरा दिया जाता है।",
  "Create my login": "मेरा लॉगिन बनाएँ",
  "Sign in": "साइन इन करें",
  "Set up your workspace": "अपना वर्कस्पेस सेट करें",
  "Sign in to your workspace": "अपने वर्कस्पेस में साइन इन करें",
  "Choose a passphrase of at least 12 characters. Save it in your password manager. It cannot be shown again.": "कम से कम 12 अक्षरों का पासफ़्रेज़ चुनें। इसे पासवर्ड मैनेजर में सेव करें। यह दोबारा नहीं दिखाया जा सकता।",
  "The two passphrases are different.": "दोनों पासफ़्रेज़ अलग हैं।",
  "Checking…": "जाँच हो रही है…",
  "Passphrase": "पासफ़्रेज़",
  "Repeat passphrase": "पासफ़्रेज़ दोबारा लिखें",
  "Connect your Google account": "अपना Google खाता जोड़ें",
  "The engine runs in your own Google account. It stores everything in your Drive and keeps working when your phone is off.": "इंजन आपके अपने Google खाते में चलता है। यह सब कुछ आपकी Drive में रखता है और फ़ोन बंद होने पर भी काम करता है।",
  "Check connection": "कनेक्शन जाँचें",
  "Not connected yet.": "अभी कनेक्ट नहीं हुआ।",
  "This workspace waits for its owner. Open the setup link you received.": "यह वर्कस्पेस अपने मालिक का इंतज़ार कर रहा है। मिला हुआ सेटअप लिंक खोलें।",
  "Try again": "फिर कोशिश करें",
  "never": "कभी नहीं",
  "Queued": "कतार में",
  "Running": "चल रहा है",
  "Paused": "रुका हुआ",
  "Waiting for you": "आपका इंतज़ार",
  "Done": "पूरा",
  "Failed": "असफल",
  "Cancelled": "रद्द",
  "Tap again to confirm": "पक्का करने के लिए फिर टैप करें",
  "For example: research free hosting options and save a report": "जैसे: मुफ़्त होस्टिंग विकल्प खोजें और रिपोर्ट सेव करें",
  "Everything is stopped": "सब कुछ रुका हुआ है",
  "Resume work": "काम फिर शुरू करें",
  "Running on Google, even when your phone is off": "Google पर चल रहा है, फ़ोन बंद होने पर भी",
  "Google has not run the schedule in the last 15 minutes": "पिछले 15 मिनट में Google ने शेड्यूल नहीं चलाया",
  "Decide now": "अभी फ़ैसला करें",
  "Give the AI a task": "AI को काम दें",
  "Start": "शुरू करें",
  "Write what should be done.": "लिखें कि क्या करना है।",
  "It starts within 5 minutes and uses only free AI quota.": "यह 5 मिनट में शुरू होता है और सिर्फ़ मुफ़्त AI कोटा इस्तेमाल करता है।",
  "Now": "अभी",
  "Last scheduled run": "पिछला तय रन",
  "Google run time today": "आज Google पर चलने का समय",
  "Last backup": "पिछला बैकअप",
  "Free AI quota today": "आज का मुफ़्त AI कोटा",
  "Returns": "वापस मिलेगा",
  "Public AI questions": "सार्वजनिक AI सवाल",
  "Questions marked public may go to free providers that keep or train on them.": "सार्वजनिक बताए गए सवाल ऐसे मुफ़्त प्रोवाइडर को जा सकते हैं जो उन्हें रखते हैं या उनसे ट्रेनिंग करते हैं।",
  "Approved for confidential work": "गोपनीय काम के लिए मंज़ूर",
  "Only for public questions": "सिर्फ़ सार्वजनिक सवालों के लिए",
  "Manage providers": "प्रोवाइडर सँभालें",
  "The last check of the Google engine failed": "Google इंजन की पिछली जाँच असफल रही",
  "Emergency stop": "आपातकालीन रोक",
  "Tasks": "काम",
  "All": "सभी",
  "Status": "स्थिति",
  "No tasks here yet.": "यहाँ अभी कोई काम नहीं है।",
  "Recurring work": "बार-बार होने वाले काम",
  "Created by": "बनाने वाला",
  "Updated": "अपडेट",
  "Attempts": "कोशिशें",
  "Next run": "अगला रन",
  "Worker": "काम करने वाला",
  "Result": "नतीजा",
  "Checkpoints": "चेकपॉइंट",
  "Input": "इनपुट",
  "Refresh": "रीफ़्रेश",
  "Cancel task": "काम रद्द करें",
  "Run again": "फिर चलाएँ",
  "Every": "हर",
  "Last run": "पिछला रन",
  "Off": "बंद",
  "Turn off": "बंद करें",
  "Turn on": "चालू करें",
  "Approvals": "मंज़ूरी",
  "Nothing is waiting for you.": "आपके लिए कुछ बाकी नहीं है।",
  "Approve": "मंज़ूर करें",
  "Deny": "मना करें",
  "Expires": "समाप्ति",
  "Projects": "प्रोजेक्ट",
  "Agents may create branches and pull requests": "एजेंट ब्रांच और पुल रिक्वेस्ट बना सकते हैं",
  "Back up to Drive every day": "हर दिन Drive में बैकअप लें",
  "Settings": "सेटिंग",
  "Rules for every agent": "हर एजेंट के लिए नियम",
  "Save": "सेव करें",
  "Saved": "सेव हो गया",
  "No projects yet.": "अभी कोई प्रोजेक्ट नहीं है।",
  "GitHub creates a private app for you. You choose which repositories it sees.": "GitHub आपके लिए एक निजी ऐप बनाता है। आप चुनते हैं कि वह कौन सी रिपॉज़िटरी देखे।",
  "Connect GitHub": "GitHub जोड़ें",
  "Add a repository": "रिपॉज़िटरी जोड़ें",
  "Repository": "रिपॉज़िटरी",
  "New projects are read-only until you allow changes.": "जब तक आप बदलाव की अनुमति न दें, नए प्रोजेक्ट सिर्फ़ पढ़े जा सकते हैं।",
  "Add": "जोड़ें",
  "Show my repositories": "मेरी रिपॉज़िटरी दिखाएँ",
  "Browse files": "फ़ाइलें देखें",
  "Open pull requests": "खुली पुल रिक्वेस्ट",
  "None": "कोई नहीं",
  "Folder": "फ़ोल्डर",
  "This folder is empty.": "यह फ़ोल्डर खाली है।",
  "Open in Google Drive": "Google Drive में खोलें",
  "More": "और",
  "Shared memory": "साझा मेमोरी",
  "Backups": "बैकअप",
  "AI providers": "AI प्रोवाइडर",
  "Connect AI apps": "AI ऐप जोड़ें",
  "GitHub, Telegram and Google Cloud": "GitHub, Telegram और Google Cloud",
  "Activity log": "गतिविधि लॉग",
  "Security log": "सुरक्षा लॉग",
  "Sign out": "साइन आउट",
  "Sign out everywhere": "हर जगह से साइन आउट",
  "Delete": "मिटाएँ",
  "Nothing saved yet.": "अभी कुछ सेव नहीं है।",
  "Name": "नाम",
  "Text": "टेक्स्ट",
  "Back up now": "अभी बैकअप लें",
  "Workspace": "वर्कस्पेस",
  "Created": "बनाया गया",
  "Checked": "जाँचा गया",
  "not yet": "अभी नहीं",
  "Size": "आकार",
  "Check": "जाँचें",
  "Restore": "वापस लाएँ",
  "Restored to a new branch": "नई ब्रांच में वापस लाया गया",
  "Restored": "वापस लाया गया",
  "No backups yet. The first one runs with the schedule.": "अभी कोई बैकअप नहीं है। पहला बैकअप शेड्यूल के साथ चलेगा।",
  "Only free quota is used. When it runs out, work pauses and continues after the reset.": "सिर्फ़ मुफ़्त कोटा इस्तेमाल होता है। ख़त्म होने पर काम रुकता है और रीसेट के बाद जारी रहता है।",
  "Source": "स्रोत",
  "Today": "आज",
  "Add a key": "की (key) जोड़ें",
  "API key": "API की",
  "This key belongs to an account without billing, so it can never cost money.": "यह की ऐसे खाते की है जिसमें बिलिंग नहीं है, इसलिए इससे कभी पैसे नहीं कटेंगे।",
  "Please confirm that no billing is linked.": "कृपया पुष्टि करें कि बिलिंग नहीं जुड़ी है।",
  "Can work": "काम कर सकता है",
  "Can only read": "सिर्फ़ पढ़ सकता है",
  "Add this address as a remote MCP server or custom connector in Claude, ChatGPT or another MCP app. Then sign in and allow it.": "Claude, ChatGPT या किसी MCP ऐप में यह पता रिमोट MCP सर्वर या कस्टम कनेक्टर के रूप में जोड़ें। फिर साइन इन करके अनुमति दें।",
  "Copy address": "पता कॉपी करें",
  "Copied": "कॉपी हो गया",
  "Create an API key": "API की बनाएँ",
  "For tools without sign-in, such as command-line agents and scripts. Valid for 90 days.": "उन टूल के लिए जिनमें साइन इन नहीं है, जैसे कमांड-लाइन एजेंट और स्क्रिप्ट। 90 दिन तक मान्य।",
  "Access": "पहुँच",
  "Create": "बनाएँ",
  "Copy it now. It is not shown again.": "अभी कॉपी करें। यह दोबारा नहीं दिखेगी।",
  "Connected": "जुड़ा हुआ",
  "last used": "पिछला उपयोग",
  "Remove": "हटाएँ",
  "No app is connected yet.": "अभी कोई ऐप नहीं जुड़ा है।",
  "Services": "सेवाएँ",
  "In Telegram, open @BotFather, send /newbot and copy the token it gives you.": "Telegram में @BotFather खोलें, /newbot भेजें और मिला हुआ टोकन कॉपी करें।",
  "Bot token": "बॉट टोकन",
  "Connect": "जोड़ें",
  "Open the bot and tap Start": "बॉट खोलें और Start दबाएँ",
  "Check now": "अभी जाँचें",
  "Project": "प्रोजेक्ट",
  "Billing": "बिलिंग",
  "unknown": "पता नहीं",
  "LINKED: costs are possible": "जुड़ी है: खर्च हो सकता है",
  "not linked": "नहीं जुड़ी",
  "Enabled services": "चालू सेवाएँ",
  "Could cost money if billing is linked": "बिलिंग जुड़ी हो तो पैसे लग सकते हैं",
  "Nothing today.": "आज कुछ नहीं।",
  "This did not load": "यह लोड नहीं हुआ",
  "Loading from Google…": "Google से लोड हो रहा है…",
  "Home": "होम",
  "Files": "फ़ाइलें"
  };
start();
