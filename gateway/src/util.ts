import { AppError, type Env, type Json } from "./types";

const enc = new TextEncoder();
const dec = new TextDecoder();
export const utf8 = (s: string) => enc.encode(s);
export const text = (b: ArrayBuffer | Uint8Array) => dec.decode(b);
export const now = () => Date.now();
export const day = (t = now()) => new Date(t).toISOString().slice(0, 10);
export const nextUtcMidnight = (t = now()) => (Math.floor(t / 86400000) + 1) * 86400000;

export function b64(b: ArrayBuffer | Uint8Array): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
export const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/\s/g, "")), (c) => c.charCodeAt(0));
export const b64url = (b: ArrayBuffer | Uint8Array) => b64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64url = (s: string) => unb64(s.replace(/-/g, "+").replace(/_/g, "/"));
export const random = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));
export const id = (prefix: string) => `${prefix}_${random(12).replace(/[-_]/g, "x")}`;
export const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const sha256 = async (s: string | Uint8Array) => hex(await crypto.subtle.digest("SHA-256", typeof s === "string" ? utf8(s) : s));

/** Compares digests of both values, so timing reveals nothing about either. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}

export function parse<T = any>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}
export const clip = (s: unknown, n: number) => {
  const t = typeof s === "string" ? s : JSON.stringify(s) ?? "";
  return t.length > n ? `${t.slice(0, n)}… [${t.length - n} more characters]` : t;
};
/** Masks credential-shaped strings before text reaches logs, chats or model prompts. */
export const redact = (s: string) =>
  s.replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AIza[\w-]{30,}|ya29\.[\w.-]{20,}|GOCSPX-[\w-]{10,}|1\/\/[\w-]{20,}|sk-[\w-]{20,}|gsk_\w{20,}|xox[abp]-[\w-]{10,}|\d{8,10}:[\w-]{35}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*|axr1_[\w-]{40,}|uaw_[\w-]{20,})/g, "[redacted]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[redacted private key]");

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

/** Reads a body with a hard size cap, whatever Content-Length claims. */
export async function readBody(req: Request | Response, max = 1_000_000): Promise<string> {
  if (Number(req.headers.get("content-length") || 0) > max) throw new AppError(413, "too_large", "Body is too large");
  if (!req.body) return "";
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel(); throw new AppError(413, "too_large", "Body is too large"); }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return text(all);
}
export async function readJson(req: Request, max?: number): Promise<Json> {
  const raw = await readBody(req, max);
  if (!raw) return {};
  let v: unknown;
  try { v = JSON.parse(raw); } catch { throw new AppError(400, "bad_json", "Body is not valid JSON"); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new AppError(400, "bad_json", "Body must be a JSON object");
  return v as Json;
}

// ---- settings, cache, rate limits, audit ----
export async function getSetting(env: Env, key: string): Promise<string | null> {
  return (await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<string>("value")) ?? null;
}
export const setSetting = (env: Env, key: string, value: string) =>
  env.DB.prepare("INSERT INTO settings VALUES (?1,?2,?3) ON CONFLICT(key) DO UPDATE SET value=?2, updated_at=?3").bind(key, value, now()).run();
export const delSetting = (env: Env, key: string) => env.DB.prepare("DELETE FROM settings WHERE key=?").bind(key).run();

export async function cached<T>(env: Env, key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = await env.DB.prepare("SELECT value FROM cache WHERE key=? AND expires_at>?").bind(key, now()).first<string>("value");
  if (hit) return JSON.parse(hit) as T;
  const value = await load();
  const body = JSON.stringify(value);
  if (body.length < 200_000)
    await env.DB.prepare("INSERT INTO cache VALUES (?1,?2,?3) ON CONFLICT(key) DO UPDATE SET value=?2, expires_at=?3").bind(key, body, now() + ttlMs).run();
  return value;
}

export async function rateLimit(env: Env, key: string, max: number, windowMs: number): Promise<void> {
  const t = now();
  const r = await env.DB.prepare(
    `INSERT INTO rate VALUES (?1,1,?2) ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at<=?3 THEN 1 ELSE count+1 END,
       reset_at = CASE WHEN reset_at<=?3 THEN ?2 ELSE reset_at END
     RETURNING count, reset_at`).bind(key, t + windowMs, t).first<{ count: number; reset_at: number }>();
  if (r && r.count > max) throw new AppError(429, "rate_limited", "Too many requests, slow down", { retry_after: Math.ceil((r.reset_at - t) / 1000) });
}

export const audit = (env: Env, actor: string, action: string, target = "", outcome = "ok", detail: unknown = "") =>
  env.DB.prepare("INSERT INTO audit (ts,actor,action,target,outcome,detail) VALUES (?,?,?,?,?,?)")
    .bind(now(), actor, action, clip(target, 200), outcome, redact(clip(detail, 600))).run();

// ---- secrets at rest: AES-256-GCM, the name is bound as additional data ----
async function masterKey(env: Env) {
  const raw = unb64url(env.MASTER_KEY || "");
  if (raw.length !== 32) throw new AppError(500, "misconfigured", "MASTER_KEY must be 32 random bytes in base64url");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function putSecret(env: Env, name: string, value: string): Promise<void> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(name) }, await masterKey(env), utf8(value));
  await env.DB.prepare("INSERT INTO secrets VALUES (?1,?2,?3,?4) ON CONFLICT(name) DO UPDATE SET iv=?2,data=?3,updated_at=?4").bind(name, b64url(iv), b64url(data), now()).run();
}
export async function getSecret(env: Env, name: string): Promise<string | null> {
  const r = await env.DB.prepare("SELECT iv,data FROM secrets WHERE name=?").bind(name).first<{ iv: string; data: string }>();
  if (!r) return null;
  try {
    return text(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64url(r.iv), additionalData: utf8(name) }, await masterKey(env), unb64url(r.data)));
  } catch { throw new AppError(500, "secret_unreadable", `Stored credential "${name}" cannot be decrypted. Pair the engine again.`); }
}
export const delSecret = (env: Env, name: string) => env.DB.prepare("DELETE FROM secrets WHERE name=?").bind(name).run();
