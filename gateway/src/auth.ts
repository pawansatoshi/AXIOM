import { AppError, type Env, type Principal, type Role } from "./types";
import { audit, cached, clip, getSetting, id, now, parse, random, rateLimit, safeEqual, setSetting, sha256, unb64url, utf8, text } from "./util";
import { outbound } from "./policy";

export const OWNER: Principal = { id: "owner", name: "owner", role: "owner", repos: ["*"], grants: [] };
const COOKIE = "__Host-uaw";
const SESSION_MS = 14 * 86400000;

export interface Session { csrf: string }
export async function session(env: Env, req: Request): Promise<Session | null> {
  const m = new RegExp(`(?:^|; )${COOKIE}=([\\w-]{43})(?:;|$)`).exec(req.headers.get("cookie") ?? "");
  if (!m) return null;
  return env.DB.prepare("SELECT csrf FROM sessions WHERE id_hash=? AND expires_at>?").bind(await sha256(m[1]!), now()).first<Session>();
}
async function newSession(env: Env): Promise<{ cookie: string; csrf: string }> {
  const sid = random(32), csrf = random(24);
  await env.DB.prepare("INSERT INTO sessions VALUES (?,?,?,?)").bind(await sha256(sid), csrf, now(), now() + SESSION_MS).run();
  return { cookie: `${COOKIE}=${sid}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}`, csrf };
}
/** Session requests that change anything must carry the CSRF token, which other sites cannot read. */
export async function requireSession(env: Env, req: Request): Promise<Session> {
  const s = await session(env, req);
  if (!s) throw new AppError(401, "login_required", "Please sign in");
  if (req.method !== "GET" && !(await safeEqual(req.headers.get("x-csrf") ?? "", s.csrf))) throw new AppError(403, "csrf", "Security check failed. Reload the page.");
  return s;
}

/**
 * The browser stretches the passphrase (PBKDF2, 600,000 rounds) and sends the 256-bit result, so the
 * passphrase itself never reaches the server. Only a hash of that result is stored.
 */
export async function authState(env: Env) {
  let salt = await getSetting(env, "salt");
  if (!salt) {
    await env.DB.prepare("INSERT OR IGNORE INTO settings VALUES ('salt',?,?)").bind(random(16), now()).run();
    salt = await getSetting(env, "salt");
  }
  return { claimed: !!(await getSetting(env, "owner_hash")), salt, iterations: 600000 };
}
const KEY = /^[0-9a-f]{64}$/;
export async function claim(env: Env, ip: string, token: unknown, key: unknown) {
  await rateLimit(env, `claim:${ip}`, 10, 900000);
  const c = parse<{ hash: string; expires: number } | null>(await getSetting(env, "claim"), null);
  if (typeof token !== "string" || typeof key !== "string" || !KEY.test(key) || !c || c.expires < now() || !(await safeEqual(await sha256(token), c.hash)))
    throw new AppError(403, "bad_claim", "This setup link is not valid any more");
  // Deleting the claim is the atomic step: of two simultaneous requests only one can win.
  const won = await env.DB.prepare("DELETE FROM settings WHERE key='claim' RETURNING key").first();
  if (!won) throw new AppError(403, "bad_claim", "This setup link was already used");
  await setSetting(env, "owner_hash", await sha256(key));
  await env.DB.prepare("DELETE FROM sessions").run();
  await audit(env, "owner", "claimed");
  return newSession(env);
}
export async function login(env: Env, ip: string, key: unknown) {
  await rateLimit(env, `login:${ip}`, 10, 900000);
  await rateLimit(env, "login:all", 100, 3600000);
  const stored = await getSetting(env, "owner_hash");
  if (typeof key !== "string" || !stored || !(await safeEqual(await sha256(key), stored))) {
    await audit(env, "anonymous", "login", ip, "denied");
    throw new AppError(401, "bad_login", "Wrong passphrase");
  }
  await audit(env, "owner", "login");
  return newSession(env);
}
export async function logout(env: Env, req: Request, everywhere: boolean) {
  const m = new RegExp(`${COOKIE}=([\\w-]{43})`).exec(req.headers.get("cookie") ?? "");
  if (everywhere) await env.DB.prepare("DELETE FROM sessions").run();
  else if (m) await env.DB.prepare("DELETE FROM sessions WHERE id_hash=?").bind(await sha256(m[1]!)).run();
  return `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}

// ---- client identities ----
export async function createPrincipal(env: Env, name: string, kind: "key" | "oauth", role: Role, repos: string[], days?: number, grants: string[] = []) {
  const token = kind === "key" ? `uaw_${random(32)}` : null;
  const pid = id("id");
  await env.DB.prepare("INSERT INTO principals (id,name,kind,role,token_hash,repos,created_at,expires_at,grants) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind(pid, clip(name, 80), kind, role, token && (await sha256(token)), JSON.stringify(repos), now(), days ? now() + days * 86400000 : null, JSON.stringify(grants)).run();
  await audit(env, "owner", "identity_created", name, "ok", { role, kind, repos, grants });
  return { id: pid, token };
}
type Row = { id: string; name: string; role: Role; repos: string; grants: string; last_used_at: number | null };
const LIVE = "disabled=0 AND (expires_at IS NULL OR expires_at>?)";
async function toPrincipal(env: Env, r: Row): Promise<Principal> {
  if ((r.last_used_at ?? 0) < now() - 600000) await env.DB.prepare("UPDATE principals SET last_used_at=? WHERE id=?").bind(now(), r.id).run();
  return { id: r.id, name: r.name, role: r.role, repos: parse<string[]>(r.repos, []), grants: parse<string[]>(r.grants, []) };
}

/** Bearer credentials: API key, OAuth access token, or a GitHub Actions OIDC token. */
export async function bearer(env: Env, req: Request): Promise<Principal | null> {
  const token = /^Bearer ([\w.~+/=-]{20,8000})$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  if (token.startsWith("uaw_")) {
    const r = await env.DB.prepare(`SELECT id,name,role,repos,grants,last_used_at FROM principals WHERE token_hash=? AND ${LIVE}`).bind(await sha256(token), now()).first<Row>();
    return r && toPrincipal(env, r);
  }
  if (token.startsWith("uat_")) {
    const r = await env.DB.prepare(`SELECT p.id,p.name,p.role,p.repos,p.grants,p.last_used_at FROM oauth_tokens t JOIN principals p ON p.id=t.principal_id
      WHERE t.token_hash=? AND t.kind='access' AND t.revoked=0 AND t.expires_at>? AND p.disabled=0`).bind(await sha256(token), now()).first<Row>();
    return r && toPrincipal(env, r);
  }
  return token.split(".").length === 3 ? githubActions(env, token) : null;
}

/** Keyless sign-in for this repository's own GitHub Actions jobs. */
async function githubActions(env: Env, token: string): Promise<Principal | null> {
  if (!env.CI_REPOSITORY || !env.CI_OWNER_ID) return null;
  const [h, p, s] = token.split(".") as [string, string, string];
  try {
    const head = JSON.parse(text(unb64url(h)));
    const c = JSON.parse(text(unb64url(p)));
    const t = now() / 1000;
    if (head.alg !== "RS256" || c.iss !== "https://token.actions.githubusercontent.com" || c.aud !== env.PUBLIC_ORIGIN || !(c.exp > t) || (c.nbf ?? 0) > t + 60) return null;
    if (String(c.repository).toLowerCase() !== env.CI_REPOSITORY.toLowerCase() || String(c.repository_owner_id) !== env.CI_OWNER_ID) return null;
    // Pull requests can carry code from outside, so they get no identity.
    if (!["push", "workflow_dispatch", "schedule"].includes(c.event_name)) return null;
    const { keys } = await cached(env, "gha-jwks", 3600000, async () => (await outbound("https://token.actions.githubusercontent.com/.well-known/jwks")).json<{ keys: JsonWebKey[] }>());
    const jwk = keys.find((k: any) => k.kid === head.kid);
    if (!jwk) return null;
    const alg = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const key = await crypto.subtle.importKey("jwk", jwk, alg, false, ["verify"]);
    if (!(await crypto.subtle.verify(alg, key, unb64url(s), utf8(`${h}.${p}`)))) return null;
    return { id: "github-actions", name: "GitHub Actions", role: "ci", repos: [env.CI_REPOSITORY], grants: [] };
  } catch { return null; }
}

// ---- one-time codes for owner setup and engine pairing ----
export async function issueCode(env: Env, name: "claim" | "pair", days: number): Promise<string> {
  const code = random(32), fresh = { hash: await sha256(code), expires: now() + days * 86400000 };
  // On a phone the setup page often reloads between two copies. Code that was already pasted must keep working.
  const old = name === "pair" ? parse<any>(await getSetting(env, name), null) : null;
  await setSetting(env, name, JSON.stringify({ ...fresh, older: old ? [{ hash: old.hash, expires: old.expires }, ...(old.older ?? [])].slice(0, 4) : undefined }));
  return code;
}

/** Generate a one-time recovery credential only after reauthentication. */
export async function recoveryCreate(env: Env, ip: string, key: unknown) {
  await rateLimit(env, "recovery-create:"+ip, 5, 900000);
  const stored=await getSetting(env,"owner_hash");
  if(typeof key!=="string" || !KEY.test(key) || !stored || !(await safeEqual(await sha256(key),stored))) throw new AppError(401,"bad_login","Wrong passphrase");
  const code=random(32);
  await setSetting(env,"owner_recovery_hash",await sha256(code));
  await audit(env,"owner","recovery_created");
  return {code};
}
export async function recoveryReset(env: Env, ip: string, code: unknown, key: unknown) {
  await rateLimit(env,"recovery:"+ip,5,900000);
  await rateLimit(env,"recovery:all",30,3600000);
  if(typeof code!=="string" || !/^[A-Za-z0-9_-]{43}$/.test(code) || typeof key!=="string" || !KEY.test(key)) throw new AppError(403,"bad_recovery","Invalid recovery credential");
  const hash=await sha256(code);
  const won=await env.DB.prepare("DELETE FROM settings WHERE key='owner_recovery_hash' AND value=? RETURNING key").bind(hash).first();
  if(!won) throw new AppError(403,"bad_recovery","Invalid recovery credential");
  await setSetting(env,"owner_hash",await sha256(key));
  await env.DB.prepare("DELETE FROM sessions").run();
  await audit(env,"owner","recovery_used");
  return newSession(env);
}
