// ---- connector credentials: kept in Script Properties, readable only by the script's owner ----
function credential(name) {
  const raw = props().getProperty('cred:' + name);
  if (!raw) throw new AppError('not_connected', name + ' is not connected yet');
  return JSON.parse(raw);
}
const connected = (name) => props().getProperty('cred:' + name) !== null;

// ---- signed calls to the gateway ----
function gatewayCall(path, payload) {
  const base = props().getProperty('gateway');
  const key = props().getProperty('key');
  if (!base || !key) throw new AppError('not_connected', 'The gateway is not paired');
  const body = JSON.stringify(payload);
  const ts = String(now());
  const nonce = Utilities.getUuid();
  const r = http('POST', base + path, { body, type: 'application/json', headers: { 'x-ts': ts, 'x-nonce': nonce, 'x-sig': hmac(['engine', path, ts, nonce, body].join('\n'), key) } });
  if (r.status >= 400) throw new AppError((r.json && r.json.error) || 'gateway_' + r.status, clip((r.json && r.json.message) || r.text, 300), { status: r.status, resume_at: r.json && r.json.resume_at });
  return r.json;
}

// ---- Telegram ----
function telegram(method, payload) {
  const c = credential('telegram');
  const r = http('POST', 'https://api.telegram.org/bot' + c.token + '/' + method, { json: payload });
  // The error text never includes the URL, because the URL holds the token.
  if (!r.json || !r.json.ok) throw new AppError('telegram_error', 'Telegram: ' + clip((r.json && r.json.description) || 'request failed', 200));
  return r.json.result;
}
/** Best-effort owner notification. A dedupe key silences repeats for six hours. */
function tell(message, dedupe, buttons) {
  try {
    const c = connected('telegram') && credential('telegram');
    if (!c || !c.chat) return false;
    if (dedupe) {
      const cache = CacheService.getScriptCache();
      if (cache.get('told:' + dedupe)) return false;
      cache.put('told:' + dedupe, '1', 21600);
    }
    telegram('sendMessage', { chat_id: c.chat, text: clip(redact(message), 3800), disable_web_page_preview: true, reply_markup: buttons ? { inline_keyboard: [buttons] } : undefined });
    return true;
  } catch (e) { log('engine', 'telegram_send', '', 'error', e.message); return false; }
}

// ---- GitHub App ----
const GH = 'https://api.github.com';
/** GitHub issues PKCS#1 keys; Apps Script signs with PKCS#8, which is the same key in a fixed wrapper. */
function pkcs8(pem) {
  if (pem.includes('BEGIN PRIVATE KEY')) return pem;
  const body = Utilities.base64Decode(pem.replace(/-----[^-]+-----|\s/g, ''));
  const len = (n) => (n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]);
  const octets = [0x04].concat(len(body.length), body);
  const inner = [0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00].concat(octets);
  const der = [0x30].concat(len(inner.length), inner).map((b) => (b > 127 ? b - 256 : b));
  return '-----BEGIN PRIVATE KEY-----\n' + Utilities.base64Encode(der).replace(/(.{64})/g, '$1\n') + '\n-----END PRIVATE KEY-----\n';
}
const b64web = (v) => Utilities.base64EncodeWebSafe(v).replace(/=+$/, '');
const GH_HEADERS = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
function appJwt() {
  const c = credential('github_app');
  const at = Math.floor(now() / 1000);
  const head = b64web(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64web(JSON.stringify({ iat: at - 30, exp: at + 480, iss: String(c.id) }));
  return head + '.' + b64web(Utilities.computeRsaSha256Signature(head, pkcs8(c.pem)));
}
function ghRaw(method, url, token, opt) {
  opt = opt || {};
  const r = http(method, url.startsWith('https://') ? url : GH + url, Object.assign({}, opt, { headers: Object.assign({ Authorization: 'Bearer ' + token }, GH_HEADERS, opt.headers) }));
  if (r.status >= 400 && !(opt.allow || []).includes(r.status)) throw new AppError('github_' + r.status, 'GitHub: ' + clip((r.json && r.json.message) || 'request failed', 300), { status: r.status });
  return r;
}
/** A token limited to one repository and to reading unless `write`. */
function repoToken(repo, write) {
  const key = 'ght:' + (write ? 'w:' : 'r:') + repo.toLowerCase();
  const cache = CacheService.getScriptCache();
  const hit = cache.get(key);
  if (hit) return hit;
  const jwt = appJwt();
  const inst = ghRaw('GET', '/repos/' + repo + '/installation', jwt, { allow: [404] });
  if (inst.status === 404) throw new AppError('not_connected', 'The GitHub App is not installed on ' + repo);
  const permissions = write ? { contents: 'write', pull_requests: 'write', actions: 'write', checks: 'read', metadata: 'read' }
    : { contents: 'read', pull_requests: 'read', actions: 'read', checks: 'read', metadata: 'read' };
  const t = ghRaw('POST', '/app/installations/' + inst.json.id + '/access_tokens', jwt, { json: { repositories: [repo.split('/')[1]], permissions } }).json;
  cache.put(key, t.token, 3000);
  return t.token;
}
const gh = (method, repo, path, opt) => ghRaw(method, '/repos/' + repo + path, repoToken(repo, method !== 'GET'), opt);
const ghPath = (p) => p.split('/').map(encodeURIComponent).join('/');
const defaultBranch = (repo) => gh('GET', repo, '').json.default_branch;

/** One commit from many files. entries: [{path, content}|{path, base64}|{path, delete}] */
function commitFiles(repo, branch, message, entries) {
  const main = defaultBranch(repo);
  if (branch === main) throw new AppError('forbidden', 'Direct commits to ' + main + ' are not allowed. Use a branch and open a pull request.');
  let ref = gh('GET', repo, '/git/ref/heads/' + ghPath(branch), { allow: [404] });
  const isNew = ref.status === 404;
  if (isNew) ref = gh('GET', repo, '/git/ref/heads/' + ghPath(main));
  const parent = ref.json.object.sha;
  const base = gh('GET', repo, '/git/commits/' + parent).json.tree.sha;
  const tree = entries.map((f) => {
    if (/(^|\/)\.\.?(\/|$)|^\/|^\.git(\/|$)/.test(f.path)) throw new AppError('invalid_arguments', 'Unsafe path ' + clip(f.path, 80));
    const item = { path: f.path, mode: f.mode || '100644', type: 'blob' };
    if (f.delete) item.sha = null;
    else if (f.base64 !== undefined) item.sha = gh('POST', repo, '/git/blobs', { json: { content: f.base64, encoding: 'base64' } }).json.sha;
    else item.content = f.content || '';
    return item;
  });
  // GitHub refuses an empty list, which a restore without any difference has.
  const newTree = tree.length ? gh('POST', repo, '/git/trees', { json: { base_tree: base, tree } }).json.sha : base;
  const commit = gh('POST', repo, '/git/commits', { json: { message, tree: newTree, parents: [parent] } }).json;
  if (isNew) gh('POST', repo, '/git/refs', { json: { ref: 'refs/heads/' + branch, sha: commit.sha } });
  else gh('PATCH', repo, '/git/refs/heads/' + ghPath(branch), { json: { sha: commit.sha, force: false } });
  return { branch, commit: commit.sha, files: entries.length, url: 'https://github.com/' + repo + '/commit/' + commit.sha };
}

// ---- importing repositories ----
/** Every repository of every installation of the App, private ones included. */
function listRepos() {
  const jwt = appJwt();
  const out = [];
  ghRaw('GET', '/app/installations?per_page=100', jwt).json.filter((i) => !i.suspended_at).forEach((i) => {
    const token = ghRaw('POST', '/app/installations/' + i.id + '/access_tokens', jwt, { json: { permissions: { metadata: 'read' } } }).json.token;
    for (let page = 1; page <= 50; page++) {
      const r = ghRaw('GET', '/installation/repositories?per_page=100&page=' + page, token).json.repositories;
      r.forEach((x) => out.push({ github_id: x.id, repo: x.full_name, private: x.private, archived: x.archived, fork: x.fork, default_branch: x.default_branch, description: clip(x.description || '', 200), language: x.language, size: x.size, pushed: x.pushed_at }));
      if (r.length < 100) break;
    }
  });
  return out;
}
/** Adds new repositories read-only, follows renames by GitHub's own id, and marks the ones that are no longer reachable. */
function syncRepos() {
  if (!connected('github_app')) return { connected: false, message: 'GitHub is not connected yet' };
  const repos = listRepos();
  const out = tx((s) => {
    upgradeProjects(s);
    const all = Object.values(s.projects);
    const first = !all.some((p) => p.github_id);
    const r = { connected: true, total: repos.length, private: repos.filter((x) => x.private).length, added: [], renamed: [], unreachable: [], first };
    const seen = new Set(repos.map((x) => x.github_id));
    for (const x of repos) {
      const name = x.repo.split('/')[1];
      let p = all.find((y) => y.github_id === x.github_id) || all.find((y) => !y.github_id && y.repo && y.repo.toLowerCase() === x.repo.toLowerCase());
      if (!p) {
        // A deleted repository whose name was used again is a different one, so it does not inherit permissions.
        const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'repo';
        let id = base;
        for (let n = 2; s.projects[id]; n++) id = base + '-' + n;
        p = s.projects[id] = { id, name, instructions: '', can_code: false, can_branch: false, can_pr: false, can_deploy: false, backup: true, created: iso() };
        r.added.push(x.repo);
      } else if (p.repo !== x.repo) {
        r.renamed.push(p.repo + ' is now ' + x.repo);
        if (p.name === p.repo.split('/')[1]) p.name = name;
      }
      delete p.unreachable;
      Object.assign(p, x);
    }
    all.forEach((p) => { if (p.github_id && !seen.has(p.github_id)) { if (!p.unreachable) r.unreachable.push(p.repo); p.unreachable = true; } });
    return r;
  });
  props().setProperty('repos_synced', iso());
  if (out.added.length) tell(out.first ? '📦 Imported ' + out.added.length + ' repositories. All are read-only.' : '📦 New repositories, read-only: ' + out.added.slice(0, 20).join(', '));
  delete out.first;
  return out;
}

// ---- AI providers: free allowances only ----
// Confidential prompts go only to providers with `confidential: true`. Set it only when the provider's own terms rule
// out training on prompts. Terms read on 2026-12-23.
const PROVIDERS = {
  cloudflare: { label: 'Cloudflare Workers AI', needsKey: false, rank: 1, confidential: true,
    privacy: 'Does not train on prompts and does not keep them after use.', terms: 'https://developers.cloudflare.com/workers-ai/platform/data-usage/', requests: 300, reset: 'midnight UTC',
    free: '10,000 neurons a day. On the Workers Free plan further calls fail instead of being billed.', source: 'https://developers.cloudflare.com/workers-ai/platform/pricing/' },
  gemini: { label: 'Google Gemini API', needsKey: true, rank: 0, confidential: false,
    privacy: 'The free tier uses prompts to improve Google products, and people may read them.', terms: 'https://ai.google.dev/gemini-api/terms', requests: 100, reset: 'midnight Pacific time',
    free: 'Free tier of a project without a billing account. Limits per model are shown in Google AI Studio.', source: 'https://ai.google.dev/gemini-api/docs/billing',
    models: { small: 'gemini-flash-lite-latest', large: 'gemini-flash-latest' } },
  // 8,000 tokens a minute, so a longer prompt can never be answered there.
  groq: { label: 'Groq', needsKey: true, rank: 2, confidential: false, mayBePrivate: true, tokens: 8000, jsonMode: true,
    privacy: 'Its agreement (4.2) rules out training on prompts. It may keep them for up to 30 days to investigate errors or abuse, unless you turn on Zero Data Retention there.', terms: 'https://console.groq.com/docs/legal/services-agreement', requests: 100, reset: 'rolling, given by the API', free: 'Free plan without a payment method.', source: 'https://console.groq.com/docs/rate-limits',
    url: 'https://api.groq.com/openai/v1/chat/completions', models: { small: 'openai/gpt-oss-20b', large: 'openai/gpt-oss-120b' } },
  openrouter: { label: 'OpenRouter free models', needsKey: true, rank: 3, confidential: false,
    privacy: 'Passes prompts to changing providers, which may keep or train on them.', terms: 'https://openrouter.ai/docs/guides/privacy/logging', requests: 45, reset: 'midnight UTC', free: 'Only the free router. Other models are refused in code.', source: 'https://openrouter.ai/docs/api-reference/limits',
    url: 'https://openrouter.ai/api/v1/chat/completions', models: { small: 'openrouter/free', large: 'openrouter/free' } },
  // Optional endpoints that speak the OpenAI format. AXIOM works without them. The first two pass prompts on to many
  // providers, so they never get private work. The third can be the owner's own model, so the owner decides.
  freellmapi: { label: 'FreeLLMAPI', needsKey: true, own: true, rank: 4, confidential: false,
    privacy: 'Passes prompts to many free providers, which may keep or train on them.', terms: 'https://github.com/tashfeenahmed/freellmapi', requests: 100, reset: 'set by your server', free: 'Your own copy of this open-source router. Connect only free accounts in it.', source: 'https://github.com/tashfeenahmed/freellmapi' },
  omniroute: { label: 'OmniRoute', needsKey: true, own: true, rank: 5, confidential: false,
    privacy: 'Passes prompts to many providers, which may keep or train on them.', terms: 'https://github.com/cheaper-inference/OmniRoute', requests: 100, reset: 'set by your server', free: 'Your own copy of this open-source router. Turn off every paid provider and paid fallback in it.', source: 'https://github.com/cheaper-inference/OmniRoute' },
  custom: { label: 'Your own endpoint', needsKey: true, own: true, rank: 6, confidential: false, mayBePrivate: true,
    privacy: 'Depends on who runs it. Allow private work only for a server you control or trust.', terms: 'https://github.com/pawansatoshi/AXIOM/blob/main/docs/AI-PROVIDERS.md', requests: 200, reset: 'set by your server', free: 'Any server with an OpenAI-compatible address, for example your own open model.', source: 'https://github.com/pawansatoshi/AXIOM/blob/main/docs/AI-PROVIDERS.md' },
};
/** Private work goes to a provider whose terms are approved here, or that may be approved and that the owner approved. */
const isPrivate = (s, id) => PROVIDERS[id].confidential || !!(PROVIDERS[id].mayBePrivate && (s.providers[id] || {}).private_ok);
/** Checks the address, key and model of an own endpoint before they are stored. */
function ownEndpoint(v) {
  const url = String(v.url).trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  const host = hostOf(url);
  if (!host || /[?#@\\\s]/.test(url) || !/\.[a-z]{2,}$/.test(host) || /\.(local|internal|localhost)$/.test(host)) throw new AppError('invalid_arguments', 'The address must start with https:// and be reachable from the internet, for example https://ai.example.com/v1');
  if (PAID_HOSTS.test(host)) throw new AppError('zero_cost_policy', host + ' has no free use, so it cannot be connected');
  const r = http('GET', url + '/models', { own: host, follow: false, headers: { Authorization: 'Bearer ' + v.key } });
  if (r.status !== 200) throw new AppError('invalid_arguments', 'The endpoint did not accept the key or has no list of models (HTTP ' + r.status + ')');
  const names = ((r.json && r.json.data) || []).map((m) => m && m.id).filter(Boolean);
  if (names.length && !names.includes(v.model)) throw new AppError('invalid_arguments', 'The endpoint does not offer the model "' + clip(v.model, 80) + '". It offers: ' + clip(names.slice(0, 15).join(', '), 600));
  return { url, key: v.key, model: v.model };
}
const PAID_ONLY = {
  openai: 'The OpenAI API has no free tier. A ChatGPT subscription does not include API credit. ChatGPT and Codex can still connect to this workspace over MCP.',
  anthropic: 'The Anthropic API has no free tier. A Claude subscription does not include API credit. Claude apps can still connect to this workspace over MCP.',
};
const usageToday = (s, id) => (s.usage[today()] || {})[id] || { requests: 0, tokens_in: 0, tokens_out: 0 };
function providerState(s, id) {
  const d = PROVIDERS[id];
  const c = s.providers[id] || {};
  const enabled = d.needsKey ? !!(c.enabled && c.confirmed && connected(id)) : c.enabled !== false;
  const cap = Math.min(c.requests === undefined ? d.requests : c.requests, 100000);
  const used = usageToday(s, id);
  const blocked = c.blocked && c.blocked > now() ? c.blocked : null;
  return { id, label: d.label, enabled, connected: !d.needsKey || connected(id), no_billing_confirmed: !d.needsKey || !!c.confirmed, daily_requests: cap, used_today: used,
    confidential: isPrivate(s, id), may_be_private: !!d.mayBePrivate, own_endpoint: !!d.own, privacy: d.privacy, privacy_terms: d.terms, free_terms: d.free, source: d.source, resets: d.reset, blocked_until: blocked && iso(blocked), last_error: c.error || null,
    available: enabled && !blocked && used.requests < cap, resume_at: blocked || (used.requests >= cap ? nextMidnight() : null) };
}

function callProvider(id, messages, tier, maxTokens, json) {
  const d = PROVIDERS[id];
  if (id === 'cloudflare') return gatewayCall('/engine/ai', { messages, tier, max_tokens: maxTokens, json: !!json });
  const c = credential(id), key = c.key;
  let r;
  if (id === 'gemini') {
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    r = http('POST', 'https://generativelanguage.googleapis.com/v1beta/models/' + d.models[tier] + ':generateContent', { headers: { 'x-goog-api-key': key }, json: {
      systemInstruction: system ? { parts: [{ text: system }] } : undefined,
      contents: messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { maxOutputTokens: maxTokens } } });
    const c = r.json && r.json.candidates && r.json.candidates[0];
    const u = (r.json && r.json.usageMetadata) || {};
    if (r.status === 200 && c) return { text: ((c.content && c.content.parts) || []).filter((p) => !p.thought).map((p) => p.text || '').join(''), model: d.models[tier], tokens_in: u.promptTokenCount || 0, tokens_out: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) };
  } else {
    const model = d.own ? c.model : d.models[tier];
    const ask = { model, messages, max_tokens: maxTokens };
    if (json && d.jsonMode) ask.response_format = { type: 'json_object' };
    r = http('POST', d.own ? c.url + '/chat/completions' : d.url, Object.assign({ headers: { Authorization: 'Bearer ' + key }, json: ask }, d.own ? { own: hostOf(c.url), follow: false } : {}));
    const a = r.json && r.json.choices && r.json.choices[0];
    const u = (r.json && r.json.usage) || {};
    if (r.status === 200 && a) return { text: (a.message && a.message.content) || '', model: r.json.model || model, tokens_in: u.prompt_tokens || 0, tokens_out: u.completion_tokens || 0 };
  }
  const retry = Number(r.headers['Retry-After'] || r.headers['retry-after'] || 0);
  throw new AppError('provider_' + r.status, clip((r.json && r.json.error && (r.json.error.message || r.json.error)) || 'unexpected answer', 250), { status: r.status, resume_at: retry ? now() + retry * 1000 : null });
}

/** A prompt is confidential unless the caller says it is public and, inside a project, the owner allowed that. */
function promptPrivacy(asked, project) {
  if (asked !== undefined && asked !== 'public' && asked !== 'confidential') throw new AppError('invalid_arguments', 'privacy must be "public" or "confidential"');
  if (asked !== 'public') return 'confidential';
  if (!project) return 'public';
  const p = readState().projects[project];
  if (!p) throw new AppError('not_found', 'No project "' + project + '"');
  return p.public_ai ? 'public' : 'confidential';
}

/** Tries each free provider in order. When none is left, pauses until the first quota returns. Only opt.privacy 'public' may reach a provider that is not approved for private work. */
function askAI(messages, opt) {
  opt = opt || {};
  const tier = opt.tier || 'small';
  const messagesSafe = messages.map((m) => ({ role: m.role, content: redact(m.content) }));
  const cacheKey = opt.cache && 'ai:v2:' + sha256(JSON.stringify([opt.privacy === 'public' ? 'public' : 'confidential', tier, opt.maxTokens || 1500, !!opt.json, messagesSafe]));
  const cache = CacheService.getScriptCache();
  const hit = cacheKey && cache.get(cacheKey);
  if (hit) return Object.assign(JSON.parse(hit), { cached: true, tokens: 0 });
  const errors = [];
  let empty = false;
  const allowed = (s, id) => opt.privacy === 'public' || isPrivate(s, id);
  const before = readState();
  const ids = Object.keys(PROVIDERS).filter((id) => allowed(before, id)).sort((a, b) => PROVIDERS[a].rank - PROVIDERS[b].rank);
  const size = Math.ceil(messagesSafe.reduce((n, m) => n + m.content.length, 0) / 3);
  for (const p of ids.map((id) => providerState(before, id)).filter((x) => x.available)) {
    // A provider with a small limit per minute gets a shorter answer, or no request at all.
    const max = Math.min(opt.maxTokens || 1500, (PROVIDERS[p.id].tokens || Infinity) - size);
    if (max < Math.min(opt.maxTokens || 1500, 1000)) { errors.push(p.label + ': the prompt is too long for its limit'); continue; }
    // Count the request before sending it, so parallel runs cannot overshoot the cap.
    const reserved = tx((s) => {
      if (!providerState(s, p.id).available || !allowed(s, p.id)) return false; // the owner may have just taken the permission back
      const d = s.usage[today()] = s.usage[today()] || {};
      const u = d[p.id] = d[p.id] || { requests: 0, tokens_in: 0, tokens_out: 0 };
      u.requests++;
      Object.keys(s.usage).sort().slice(0, -31).forEach((k) => { delete s.usage[k]; });
      return true;
    });
    if (!reserved) continue;
    try {
      const r = callProvider(p.id, messagesSafe, tier, max, opt.json);
      if (!r.text || !r.text.trim()) throw new AppError('empty_answer', 'The model returned no text');
      tx((s) => { const u = s.usage[today()] && s.usage[today()][p.id]; if (u) { u.tokens_in += r.tokens_in; u.tokens_out += r.tokens_out; } if (s.providers[p.id]) delete s.providers[p.id].error; });
      const out = { text: r.text, provider: p.id, model: r.model, tokens: r.tokens_in + r.tokens_out };
      if (cacheKey && JSON.stringify(out).length < 90000) cache.put(cacheKey, JSON.stringify(out), 21600);
      return out;
    } catch (e) {
      if (e.code === 'empty_answer') { // the provider works, so it is not blocked, and the task counts an attempt
        empty = true;
        errors.push(p.label + ': ' + e.message);
        log('engine', 'provider_error', p.id, 'empty', e.message);
        continue;
      }
      const quota = /(^|_)429$/.test(e.code || '') || e.code === 'quota_exhausted';
      const until = quota ? Math.max(now() + 60000, Number(new Date((e.data && e.data.resume_at) || 0)) || now() + 15 * 60000) : now() + 2 * 60000;
      tx((s) => { s.providers[p.id] = Object.assign({}, s.providers[p.id], { blocked: until, error: redact(clip(e.message, 200)) }); });
      errors.push(p.label + ': ' + e.message);
      log('engine', 'provider_error', p.id, quota ? 'quota' : 'error', e.message);
    }
  }
  if (empty) throw new AppError('empty_answer', 'No provider returned text. The answer may need more max_tokens. ' + errors.join('; '));
  const s = readState();
  const resume = ids.map((id) => providerState(s, id)).filter((p) => p.enabled && p.resume_at).map((p) => p.resume_at);
  if (!resume.length && errors.length) throw new AppError('too_large', 'No enabled AI provider can answer this. ' + errors.join('; '));
  if (!resume.length) throw new AppError('not_connected', opt.privacy === 'public' ? 'No free AI provider is enabled' : 'No free AI provider approved for private work is enabled');
  throw new QuotaPause('No free AI provider is available right now. ' + errors.join('; '), Math.min.apply(null, resume));
}

// ---- Google Slides, through Drive's own conversion, so that no further permission is needed ----
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
function slidesFile(content) {
  const slides = content.replace(/\r/g, '').split(/\n\s*---+\s*\n/).map((s) => s.split('\n').map((l) => l.trim()).filter(Boolean)).filter((s) => s.length);
  if (!slides.length || slides.length > 100) throw new AppError('invalid_arguments', 'A presentation needs 1 to 100 slides, separated by a line with ---');
  const esc = (t) => t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/', CT = 'application/vnd.openxmlformats-officedocument.';
  const files = {};
  const put = (path, xml) => { files[path] = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + xml; };
  const rels = (path, list) => put(path, '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + list.map(([id, type, target]) => '<Relationship Id="' + id + '" Type="' + REL + type + '" Target="' + target + '"/>').join('') + '</Relationships>');
  const tree = (shapes) => '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' + shapes + '</p:spTree></p:cSld>';
  const shape = (id, kind, box, text) => '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="' + kind + '"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="' + kind + '"' + (kind === 'body' ? ' idx="1"' : '') + '/></p:nvPr></p:nvSpPr><p:spPr>' +
    (box ? '<a:xfrm><a:off x="' + box[0] + '" y="' + box[1] + '"/><a:ext cx="' + box[2] + '" cy="' + box[3] + '"/></a:xfrm>' + (box[4] ? '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' : '') : '') + '</p:spPr><p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>' + text + '</p:txBody></p:sp>';
  const para = (t) => '<a:p><a:r><a:rPr lang="en-US"/><a:t>' + esc(t) + '</a:t></a:r></a:p>';
  const TITLE = [609600, 457200, 10972800, 1143000, 1], BODY = [609600, 1752600, 10972800, 4419600, 1], blank = '<a:p><a:endParaRPr lang="en-US"/></a:p>';
  const frame = tree(shape(2, 'title', TITLE, blank) + shape(3, 'body', BODY, blank));
  const level = (size, extra) => '<a:lvl1pPr ' + extra + '<a:defRPr sz="' + size + '"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr>';
  put('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    [['presentation', 'presentationml.presentation.main+xml'], ['slideMasters/slideMaster1', 'presentationml.slideMaster+xml'], ['slideLayouts/slideLayout1', 'presentationml.slideLayout+xml'], ['theme/theme1', 'theme+xml']]
      .concat(slides.map((_s, i) => ['slides/slide' + (i + 1), 'presentationml.slide+xml'])).map(([p, t]) => '<Override PartName="/ppt/' + p + '.xml" ContentType="' + CT + t + '"/>').join('') + '</Types>');
  rels('_rels/.rels', [['rId1', 'officeDocument', 'ppt/presentation.xml']]);
  put('ppt/presentation.xml', '<p:presentation ' + NS + '><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>' + slides.map((_s, i) => '<p:sldId id="' + (256 + i) + '" r:id="rId' + (i + 3) + '"/>').join('') + '</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>');
  rels('ppt/_rels/presentation.xml.rels', [['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'theme', 'theme/theme1.xml']].concat(slides.map((_s, i) => ['rId' + (i + 3), 'slide', 'slides/slide' + (i + 1) + '.xml'])));
  put('ppt/slideMasters/slideMaster1.xml', '<p:sldMaster ' + NS + '>' + frame.replace('<p:cSld>', '<p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>') + '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle>' +
    level(3600, 'algn="l">') + '</p:titleStyle><p:bodyStyle>' + level(2000, 'marL="342900" indent="-342900" algn="l"><a:spcBef><a:spcPts val="800"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/>') + '</p:bodyStyle><p:otherStyle/></p:txStyles></p:sldMaster>');
  rels('ppt/slideMasters/_rels/slideMaster1.xml.rels', [['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]);
  put('ppt/slideLayouts/slideLayout1.xml', '<p:sldLayout ' + NS + ' type="obj" preserve="1">' + frame.replace('<p:cSld>', '<p:cSld name="Title and points">') + '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>');
  rels('ppt/slideLayouts/_rels/slideLayout1.xml.rels', [['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]);
  const colour = (n, v) => '<a:' + n + '><a:srgbClr val="' + v + '"/></a:' + n + '>', fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>', line = '<a:ln w="9525">' + fill + '</a:ln>', effect = '<a:effectStyle><a:effectLst/></a:effectStyle>', font = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>';
  put('ppt/theme/theme1.xml', '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Workspace"><a:themeElements><a:clrScheme name="Workspace">' + [['dk1', '15211C'], ['lt1', 'FFFFFF'], ['dk2', '0B6E4F'], ['lt2', 'F6F7F5'], ['accent1', '0B6E4F'], ['accent2', '2F6FB0'], ['accent3', 'B7791F'], ['accent4', 'B3261E'], ['accent5', '6B4FA0'], ['accent6', '4F5D57'], ['hlink', '0B6E4F'], ['folHlink', '4F5D57']].map(([n, v]) => colour(n, v)).join('') +
    '</a:clrScheme><a:fontScheme name="Workspace"><a:majorFont>' + font + '</a:majorFont><a:minorFont>' + font + '</a:minorFont></a:fontScheme><a:fmtScheme name="Workspace"><a:fillStyleLst>' + fill + fill + fill + '</a:fillStyleLst><a:lnStyleLst>' + line + line + line + '</a:lnStyleLst><a:effectStyleLst>' + effect + effect + effect + '</a:effectStyleLst><a:bgFillStyleLst>' + fill + fill + fill + '</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>');
  slides.forEach((s, i) => {
    put('ppt/slides/slide' + (i + 1) + '.xml', '<p:sld ' + NS + '>' + tree(shape(2, 'title', null, para(s[0].replace(/^#+\s*/, ''))) + shape(3, 'body', null, s.slice(1).map((l) => para(l.replace(/^[-*•]\s+/, ''))).join('') || blank)) + '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>');
    rels('ppt/slides/_rels/slide' + (i + 1) + '.xml.rels', [['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']]);
  });
  return Utilities.zip(Object.keys(files).map((path) => Utilities.newBlob(files[path], 'application/xml', path)), 'slides.pptx').getBytes();
}
