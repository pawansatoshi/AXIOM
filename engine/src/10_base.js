// Base helpers. Everything in engine/src is concatenated into one function scope (see scripts/build.mjs).
class AppError extends Error {
  constructor(code, message, data) { super(message); this.code = code; this.data = data; }
}
/** Free quota is used up everywhere: the task pauses until `resumeAt` and is not counted as failed. */
class QuotaPause extends AppError {
  constructor(message, resumeAt) { super('quota_exhausted', message, { resume_at: new Date(resumeAt).toISOString() }); this.resumeAt = resumeAt; }
}
/** The task made progress and wants another turn, on this run or the next. */
class Yield extends Error { constructor(minutes) { super('later'); this.after = minutes ? Date.now() + minutes * 60000 : 0; } }

const now = () => Date.now();
const iso = (t) => new Date(t === undefined ? now() : t).toISOString();
const today = () => iso().slice(0, 10);
const nextMidnight = () => (Math.floor(now() / 864e5) + 1) * 864e5;
const props = () => PropertiesService.getScriptProperties();
const newId = (p) => p + '_' + Utilities.getUuid().replace(/-/g, '').slice(0, 20);
const clip = (v, n) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v === undefined ? null : v);
  return s.length > n ? s.slice(0, n) + '… [' + (s.length - n) + ' more characters]' : s;
};
const hex = (bytes) => bytes.map((b) => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');
const sha256 = (v) => hex(typeof v === 'string'
  ? Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, v, Utilities.Charset.UTF_8)
  : Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, v));
const hmac = (message, key) => hex(Utilities.computeHmacSha256Signature(message, key, Utilities.Charset.UTF_8));
const sameText = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
/** Masks credential-shaped strings before text reaches logs, chats or model prompts. */
const redact = (s) => String(s)
  .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AIza[\w-]{30,}|ya29\.[\w.-]{20,}|1\/\/[\w-]{20,}|sk-[\w-]{20,}|gsk_\w{20,}|xox[abp]-[\w-]{10,}|\d{8,10}:[\w-]{35}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*|uaw_[\w-]{20,}|axr1_[\w-]{40,})/g, '[redacted]')
  .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted private key]');

// ---- Zero-expenditure policy: every outbound request passes through http() ----
const READ_ONLY_HOSTS = ['cloudresourcemanager.googleapis.com', 'serviceusage.googleapis.com', 'cloudbilling.googleapis.com',
  'people.googleapis.com', 'youtube.googleapis.com', 'youtubeanalytics.googleapis.com',
  'api.crossref.org', 'export.arxiv.org'];
const READ_WRITE_HOSTS = ['www.googleapis.com', 'docs.googleapis.com', 'sheets.googleapis.com', 'slides.googleapis.com', 'gmail.googleapis.com',
  'tasks.googleapis.com', 'api.github.com', 'api.telegram.org', 'generativelanguage.googleapis.com', 'api.groq.com', 'openrouter.ai'];
// Never reachable, not even as an owner's own endpoint, because these can only cost money.
const PAID_HOSTS = /(^|\.)(openai\.com|openai\.azure\.com|anthropic\.com|amazonaws\.com|aiplatform\.googleapis\.com|x\.ai|deepseek\.com|perplexity\.ai)$/;
const hostOf = (url) => { const m = /^https:\/\/([a-z0-9.-]+)(\/|\?|$)/i.exec(url); return m ? m[1].toLowerCase() : ''; };

/** `own` is the host of an endpoint the owner connected in the dashboard. Only callProvider and its key check pass it. */
function assertAllowed(method, url, own) {
  const host = hostOf(url);
  if (host && own && host === own && !PAID_HOSTS.test(host)) return;
  const gateway = hostOf(props().getProperty('gateway') || '');
  if (host && (READ_WRITE_HOSTS.includes(host) || (gateway && host === gateway))) return;
  if (host && method === 'GET' && (READ_ONLY_HOSTS.includes(host) || /^[a-z]{2}\.wikipedia\.org$/.test(host))) return;
  throw new AppError('zero_cost_policy', method + ' ' + (host || 'unknown host') + ' is not on the zero-cost allowlist');
}

/** Returns { status, headers, text, json, blob }. Never throws on an HTTP status. */
function http(method, url, opt) {
  opt = opt || {};
  assertAllowed(method, url, opt.own);
  const req = { method: method.toLowerCase(), headers: opt.headers || {}, muteHttpExceptions: true, followRedirects: opt.follow !== false };
  if (opt.json !== undefined) { req.contentType = 'application/json'; req.payload = JSON.stringify(opt.json); }
  else if (opt.body !== undefined) { req.contentType = opt.type || 'application/octet-stream'; req.payload = opt.body; }
  const r = UrlFetchApp.fetch(url, req);
  const out = { status: r.getResponseCode(), headers: r.getHeaders() };
  if (opt.binary) out.blob = r.getBlob(); else {
    out.text = r.getContentText('UTF-8'); // Drive sends text without a charset
    try { out.json = JSON.parse(out.text); } catch (e) { out.json = null; }
  }
  return out;
}

const query = (o) => Object.keys(o).filter((k) => o[k] !== undefined && o[k] !== null && o[k] !== '')
  .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(o[k])).join('&');

/** Google API call as the owner. Retries the transient failures Google documents. */
function google(method, url, opt) {
  opt = opt || {};
  const headers = Object.assign({ Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, opt.headers);
  let r;
  for (let i = 0; i < 4; i++) {
    r = http(method, url, Object.assign({}, opt, { headers }));
    if (r.status !== 429 && r.status < 500) break;
    if (i < 3) Utilities.sleep(500 * Math.pow(2, i));
  }
  if (r.status >= 400 && !(opt.allow || []).includes(r.status)) {
    const e = r.json && r.json.error;
    throw new AppError('google_' + r.status, 'Google API: ' + clip((e && (e.message || e)) || r.text || 'request failed', 300), { status: r.status });
  }
  return r;
}
