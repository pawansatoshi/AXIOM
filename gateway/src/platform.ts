import { runLocalIntel } from "../../shared/intel.js";
import { AppError, type Env, type Json } from "./types";
import {
  b64url,
  clip,
  id,
  json,
  now,
  parse,
  random,
  rateLimit,
  readJson,
  redact,
  safeEqual,
  sha256,
  text,
  unb64url,
  utf8,
} from "./util";
import { containsSecret, ensureWorkspaceSchema } from "./workspace";

// Additive Public Edition (multi-tenant invite-only accounts) and User-Specific MCP Hub.
// Strict tenant isolation: owner tenant is "owner"; Public Edition accounts use "acct_...".
// Owner secrets, settings, principals, and production MCP are NEVER accessible to member accounts.

const PUB_COOKIE = "axiom_pub";
const PUB_SESSION_MS = 7 * 86400_000;
const MAX_EXT_RESPONSE = 256_000;

export const HUB_READONLY_TOOLS = Object.freeze([
  "intel_eval",
  "chat_list",
  "chat_search",
  "memory_list",
  "lesson_list",
  "task_list",
]);

export const HUB_WORKING_TOOLS = Object.freeze([
  ...HUB_READONLY_TOOLS,
  "chat_create",
  "memory_save",
  "lesson_record",
  "task_create",
]);

export const VERIFIED_MCP_MARKETPLACE = Object.freeze([
  {
    id: "axiom-prod-ro",
    name: "AXIOM Production MCP (Read-Only)",
    category: "Workspace",
    url: "https://uaiw.pawansatoshi.workers.dev/mcp",
    auth_type: "api_key",
    description: "Read-only access to status, projects, tasks, memory, schedules, and connected services. Owner token required.",
    verified: true,
    owner_only: true,
    permissions: ["readonly"],
  },
  {
    id: "github-mcp",
    name: "GitHub Official Remote MCP",
    category: "Developer",
    url: "https://api.githubcopilot.com/mcp/",
    auth_type: "api_key",
    description: "Repositories, issues, pull requests, and code search using your personal GitHub token (BYOK).",
    verified: true,
    owner_only: false,
    permissions: ["readonly", "working"],
  },
  {
    id: "context7-docs",
    name: "Context7 Documentation MCP",
    category: "Research",
    url: "https://mcp.context7.com/mcp",
    auth_type: "none",
    description: "Up-to-date library and framework documentation lookups for coding workflows.",
    verified: true,
    owner_only: false,
    permissions: ["readonly"],
  },
  {
    id: "deepwiki-mcp",
    name: "DeepWiki Public Repo MCP",
    category: "Research",
    url: "https://mcp.deepwiki.com/mcp",
    auth_type: "none",
    description: "Public GitHub repository documentation Q&A without sharing private credentials.",
    verified: true,
    owner_only: false,
    permissions: ["readonly"],
  },
  {
    id: "custom-https-mcp",
    name: "Custom HTTPS MCP Server",
    category: "Custom",
    url: "",
    auth_type: "api_key",
    description: "Connect any external Streamable HTTP MCP server with HTTPS, optional API key, or OAuth metadata.",
    verified: false,
    owner_only: false,
    permissions: ["readonly", "working", "granular"],
  },
]);

let platformSchemaReady = false;
export async function ensurePlatformSchema(db: D1Database): Promise<void> {
  if (platformSchemaReady) return;
  const stmts = [
    `CREATE TABLE IF NOT EXISTS ws_tasks (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'ai_agent', title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', input TEXT NOT NULL DEFAULT '{}', result TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '', team TEXT NOT NULL DEFAULT '[]', checkpoints TEXT NOT NULL DEFAULT '[]', attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 3, created_by TEXT NOT NULL DEFAULT 'owner', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, next_run INTEGER)`,
    `CREATE INDEX IF NOT EXISTS ws_tasks_owner ON ws_tasks(owner_id, updated_at DESC)`,
    `CREATE TABLE IF NOT EXISTS ws_schedules (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, every_minutes INTEGER NOT NULL DEFAULT 60, enabled INTEGER NOT NULL DEFAULT 1, last_run INTEGER, next_run INTEGER, updated_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS ws_sched_owner ON ws_schedules(owner_id)`,
    `CREATE TABLE IF NOT EXISTS pub_invites (code_hash TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT 'owner', used_by TEXT, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS pub_accounts (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL, password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member', disabled INTEGER NOT NULL DEFAULT 0, drive_folder_hint TEXT NOT NULL DEFAULT '', github_repo_hint TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, last_login_at INTEGER)`,
    `CREATE TABLE IF NOT EXISTS pub_sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, csrf TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS pub_sess_acct ON pub_sessions(account_id)`,
    `CREATE TABLE IF NOT EXISTS tenant_secrets (tenant_id TEXT NOT NULL, name TEXT NOT NULL, iv TEXT NOT NULL, data TEXT NOT NULL, hint TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL, PRIMARY KEY (tenant_id, name))`,
    `CREATE TABLE IF NOT EXISTS mcp_hub_tokens (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, token_hint TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'readonly', allowed_tools TEXT NOT NULL DEFAULT '[]', call_count INTEGER NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_used_at INTEGER)`,
    `CREATE INDEX IF NOT EXISTS mcp_tok_tenant ON mcp_hub_tokens(tenant_id, created_at DESC)`,
    `CREATE TABLE IF NOT EXISTS mcp_servers (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, auth_type TEXT NOT NULL DEFAULT 'none', secret_iv TEXT NOT NULL DEFAULT '', secret_data TEXT NOT NULL DEFAULT '', secret_hint TEXT NOT NULL DEFAULT '', marketplace_id TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, last_status TEXT NOT NULL DEFAULT 'untested', last_error TEXT NOT NULL DEFAULT '', discovered_tools TEXT NOT NULL DEFAULT '[]', last_tested_at INTEGER, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS mcp_srv_tenant ON mcp_servers(tenant_id, created_at DESC)`,
    `CREATE TABLE IF NOT EXISTS mcp_custom_tools (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, permission TEXT NOT NULL DEFAULT 'readonly', handler_type TEXT NOT NULL DEFAULT 'template', endpoint TEXT NOT NULL DEFAULT '', input_schema TEXT NOT NULL DEFAULT '{}', template TEXT NOT NULL DEFAULT '', call_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, UNIQUE(tenant_id, name))`,
    `CREATE INDEX IF NOT EXISTS mcp_ctool_tenant ON mcp_custom_tools(tenant_id)`,
    `CREATE TABLE IF NOT EXISTS mcp_hub_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', outcome TEXT NOT NULL DEFAULT 'ok', detail TEXT NOT NULL DEFAULT '', ts INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS mcp_audit_tenant ON mcp_hub_audit(tenant_id, ts DESC)`,
    `CREATE TABLE IF NOT EXISTS pub_oidc_states (state TEXT PRIMARY KEY, nonce TEXT NOT NULL, verifier TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  ];
  for (const sql of stmts) await db.prepare(sql).run();
  // Safe additive column migration for existing DBs
  try { await db.prepare("ALTER TABLE pub_accounts ADD COLUMN google_sub TEXT").run(); } catch { /* already exists */ }
  platformSchemaReady = true;
}

// ---- Per-tenant AES-256-GCM secret storage (AAD binds tenant_id + name) ----
async function masterKey(env: Env) {
  const raw = unb64url(env.MASTER_KEY || "");
  if (raw.length !== 32) throw new AppError(500, "misconfigured", "MASTER_KEY must be 32 random bytes in base64url");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function putTenantSecret(env: Env, tenantId: string, name: string, value: string): Promise<string> {
  await ensurePlatformSchema(env.DB);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = utf8(`${tenantId}:${name}`);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, await masterKey(env), utf8(value));
  const hint = value.length >= 4 ? `…${value.slice(-4)}` : "set";
  await env.DB.prepare(
    "INSERT INTO tenant_secrets (tenant_id, name, iv, data, hint, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(tenant_id, name) DO UPDATE SET iv=excluded.iv, data=excluded.data, hint=excluded.hint, updated_at=excluded.updated_at",
  ).bind(tenantId, name, b64url(iv), b64url(data), hint, now()).run();
  return hint;
}

export async function getTenantSecret(env: Env, tenantId: string, name: string): Promise<string | null> {
  await ensurePlatformSchema(env.DB);
  const row = await env.DB.prepare("SELECT iv, data FROM tenant_secrets WHERE tenant_id=? AND name=?").bind(tenantId, name).first<{ iv: string; data: string }>();
  if (!row) return null;
  try {
    const aad = utf8(`${tenantId}:${name}`);
    return text(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64url(row.iv), additionalData: aad }, await masterKey(env), unb64url(row.data)));
  } catch {
    return null;
  }
}

export async function delTenantSecret(env: Env, tenantId: string, name: string): Promise<void> {
  await ensurePlatformSchema(env.DB);
  await env.DB.prepare("DELETE FROM tenant_secrets WHERE tenant_id=? AND name=?").bind(tenantId, name).run();
}

export async function listTenantSecretHints(env: Env, tenantId: string): Promise<Record<string, { configured: boolean; hint: string; updated_at: number }>> {
  await ensurePlatformSchema(env.DB);
  const { results } = await env.DB.prepare("SELECT name, hint, updated_at FROM tenant_secrets WHERE tenant_id=?").bind(tenantId).all<{ name: string; hint: string; updated_at: number }>();
  const out: Record<string, { configured: boolean; hint: string; updated_at: number }> = {};
  for (const r of results || []) out[r.name] = { configured: true, hint: r.hint, updated_at: r.updated_at };
  return out;
}

// ---- Strict outbound HTTPS URL validator (blocks private, loopback, metadata IPs) ----
function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h === "::1" || h === "0.0.0.0") return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^169\.254\./.test(h) || /^192\.168\./.test(h)) return true;
  const m172 = /^172\.(\d{1,3})\./.exec(h);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (/^(fc|fd|fe80)/i.test(h)) return true;
  if (/(^|\.)(local|internal|lan|home|arpa)$/i.test(h)) return true;
  return false;
}

export function validateExternalHttpsUrl(raw: string): string {
  let u: URL;
  try { u = new URL(String(raw || "").trim()); } catch { throw new AppError(400, "invalid_url", "Enter a valid https:// URL"); }
  if (u.username || u.password || u.hash) throw new AppError(400, "invalid_url", "URL must not contain credentials or fragments");
  if (u.protocol !== "https:") throw new AppError(400, "insecure_url", "Only https:// endpoints are allowed");
  if (isPrivateHost(u.hostname)) throw new AppError(400, "blocked_url", "Private or local network addresses are not allowed");
  return u.toString();
}

async function hubAudit(db: D1Database, tenantId: string, actor: string, action: string, target = "", outcome = "ok", detail = "") {
  await db.prepare("INSERT INTO mcp_hub_audit (tenant_id, actor, action, target, outcome, detail, ts) VALUES (?,?,?,?,?,?,?)")
    .bind(tenantId, clip(actor, 80), clip(action, 80), clip(target, 160), outcome, redact(clip(detail, 400)), now()).run();
}

// ---- Public Edition account password hashing (PBKDF2-SHA256) ----
async function hashPassword(password: string, salt: string): Promise<string> {
  const keyMat = await crypto.subtle.importKey("raw", utf8(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: utf8(salt), iterations: 100_000 }, keyMat, 256);
  return b64url(bits);
}

const isValidEmail = (e: string) => /^[^\s@,;<>"]{1,100}@[^\s@,;<>"]{1,120}$/.test(e);

export interface PublicAccountSession { account_id: string; email: string; display_name: string; csrf: string; role: string }

export async function getPublicSession(env: Env, req: Request): Promise<PublicAccountSession | null> {
  await ensurePlatformSchema(env.DB);
  let tok = /^Bearer (axp_[\w-]{20,120})$/.exec(req.headers.get("authorization") ?? "")?.[1] || "";
  if (!tok) {
    tok = new RegExp(`(?:^|; )${PUB_COOKIE}=(axp_[\\w-]{20,120})(?:;|$)`).exec(req.headers.get("cookie") ?? "")?.[1] || "";
  }
  if (!tok) return null;
  const row = await env.DB.prepare(
    `SELECT s.account_id, s.csrf, a.email, a.display_name, a.role FROM pub_sessions s
     JOIN pub_accounts a ON a.id = s.account_id
     WHERE s.token_hash=? AND s.expires_at>? AND a.disabled=0`,
  ).bind(await sha256(tok), now()).first<PublicAccountSession>();
  return row ?? null;
}

async function createPublicSession(env: Env, accountId: string): Promise<{ token: string; cookie: string; csrf: string }> {
  const tok = `axp_${random(32)}`;
  const csrf = random(20);
  await env.DB.prepare("INSERT INTO pub_sessions (token_hash, account_id, csrf, created_at, expires_at) VALUES (?,?,?,?,?)")
    .bind(await sha256(tok), accountId, csrf, now(), now() + PUB_SESSION_MS).run();
  return {
    token: tok,
    csrf,
    cookie: `${PUB_COOKIE}=${tok}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${PUB_SESSION_MS / 1000}`,
  };
}

export async function publicRoutes(req: Request, env: Env, p: string, url: URL, ip: string, ownerSignedIn: boolean): Promise<Response> {
  await ensurePlatformSchema(env.DB);
  await ensureWorkspaceSchema(env.DB);
  const db = env.DB;
  const method = req.method;

  // Owner-only invite creation & aggregate member listing (never exposes member secrets or chats)
  if (p === "/api/public/invites") {
    if (!ownerSignedIn) throw new AppError(403, "forbidden", "Owner login required");
    if (method === "GET") {
      const { results } = await db.prepare("SELECT label, used_by, expires_at, created_at FROM pub_invites ORDER BY created_at DESC LIMIT 50").all();
      const { results: members } = await db.prepare("SELECT id, email, display_name, role, disabled, created_at, last_login_at FROM pub_accounts ORDER BY created_at DESC LIMIT 100").all();
      return json({ invites: results || [], members: members || [], invite_only: true });
    }
    if (method === "POST") {
      const b = await readJson(req, 2000);
      const code = `inv_${random(16)}`;
      const label = clip(String(b.label || "Invited member").trim(), 80);
      const days = Math.min(90, Math.max(1, Number(b.days) || 7));
      const ts = now();
      await db.prepare("INSERT INTO pub_invites (code_hash, label, created_by, expires_at, created_at) VALUES (?,?,?,?,?)")
        .bind(await sha256(code), label, "owner", ts + days * 86400_000, ts).run();
      return json({ invite_code: code, label, expires_at: ts + days * 86400_000 }, 201);
    }
  }

  if (p === "/api/public/accounts/disable" && method === "POST") {
    if (!ownerSignedIn) throw new AppError(403, "forbidden", "Owner login required");
    const b = await readJson(req, 1000);
    const acctId = String(b.account_id || "");
    const disabled = b.disabled === false ? 0 : 1;
    await db.batch([
      db.prepare("UPDATE pub_accounts SET disabled=? WHERE id=?").bind(disabled, acctId),
      ...(disabled ? [db.prepare("DELETE FROM pub_sessions WHERE account_id=?").bind(acctId)] : []),
    ]);
    return json({ ok: true, account_id: acctId, disabled: Boolean(disabled) });
  }

  if (p === "/api/public/register" && method === "POST") {
    await rateLimit(env, `pub-reg:${ip}`, 10, 900_000);
    const b = await readJson(req, 4000);
    const inviteCode = String(b.invite_code || "").trim();
    const email = String(b.email || "").trim().toLowerCase();
    const displayName = clip(String(b.display_name || email.split("@")[0] || "Member").trim(), 80);
    const password = String(b.password || "");
    if (!inviteCode) throw new AppError(403, "invite_required", "Public Edition is invite-only. Enter a valid invite code.");
    if (!isValidEmail(email)) throw new AppError(400, "invalid_email", "Enter a valid email address");
    if (password.length < 10) throw new AppError(400, "weak_password", "Password must be at least 10 characters");
    const codeHash = await sha256(inviteCode);
    const acctId = id("acct");
    const won = await db.prepare("UPDATE pub_invites SET used_by=? WHERE code_hash=? AND used_by IS NULL AND expires_at>? RETURNING code_hash")
      .bind(acctId, codeHash, now()).first();
    if (!won) throw new AppError(403, "invalid_invite", "Invite code is invalid, expired, or already used");
    const exists = await db.prepare("SELECT id FROM pub_accounts WHERE email=?").bind(email).first();
    if (exists) {
      await db.prepare("UPDATE pub_invites SET used_by=NULL WHERE code_hash=? AND used_by=?").bind(codeHash, acctId).run();
      throw new AppError(409, "email_exists", "An account with this email already exists");
    }
    const salt = random(16);
    const pwHash = await hashPassword(password, salt);
    const ts = now();
    await db.prepare(
      "INSERT INTO pub_accounts (id, email, display_name, password_salt, password_hash, role, disabled, created_at, last_login_at) VALUES (?,?,?,?,?,'member',0,?,?)",
    ).bind(acctId, email, displayName, salt, pwHash, ts, ts).run();
    const sess = await createPublicSession(env, acctId);
    return json({ account: { id: acctId, email, display_name: displayName, role: "member" }, token: sess.token, csrf: sess.csrf }, 201, { "set-cookie": sess.cookie });
  }

  if (p === "/api/public/login" && method === "POST") {
    await rateLimit(env, `pub-login:${ip}`, 15, 900_000);
    const b = await readJson(req, 4000);
    const email = String(b.email || "").trim().toLowerCase();
    const password = String(b.password || "");
    const row = await db.prepare("SELECT id, email, display_name, password_salt, password_hash, role, disabled FROM pub_accounts WHERE email=?").bind(email).first<any>();
    if (!row || row.disabled) throw new AppError(401, "bad_login", "Invalid email or password");
    const candidate = await hashPassword(password, row.password_salt);
    if (!(await safeEqual(candidate, row.password_hash))) throw new AppError(401, "bad_login", "Invalid email or password");
    await db.prepare("UPDATE pub_accounts SET last_login_at=? WHERE id=?").bind(now(), row.id).run();
    const sess = await createPublicSession(env, row.id);
    return json({ account: { id: row.id, email: row.email, display_name: row.display_name, role: row.role }, token: sess.token, csrf: sess.csrf }, 200, { "set-cookie": sess.cookie });
  }

  if (p === "/api/public/logout" && method === "POST") {
    const tok = /^Bearer (axp_[\w-]{20,120})$/.exec(req.headers.get("authorization") ?? "")?.[1]
      || new RegExp(`(?:^|; )${PUB_COOKIE}=(axp_[\\w-]{20,120})(?:;|$)`).exec(req.headers.get("cookie") ?? "")?.[1];
    if (tok) await db.prepare("DELETE FROM pub_sessions WHERE token_hash=?").bind(await sha256(tok)).run();
    return json({ ok: true }, 200, { "set-cookie": `${PUB_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0` });
  }

  // ---- Genuine Continue with Google (OIDC, login strictly separate from Drive/Gmail scopes) ----
  const googleRedirectUri = `${env.PUBLIC_ORIGIN.replace(/\/+$/, "")}/api/public/auth/google/callback`;
  const googleConfigured = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  if (p === "/api/public/auth/google/status" && method === "GET") {
    return json({
      configured: googleConfigured,
      redirect_uri: googleRedirectUri,
      scopes: ["openid", "email", "profile"],
      setup_steps: googleConfigured ? [] : [
        "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in your deployment environment (zero billing required).",
        `Add Authorized redirect URI in Google Cloud Console: ${googleRedirectUri}`,
        "Keep Gmail/Drive/YouTube scopes separate from login — connect personal Drive only when you opt in.",
      ],
    });
  }
  if (p === "/api/public/auth/google/start" && method === "GET") {
    if (!googleConfigured) {
      return json({
        error: "google_oauth_not_configured",
        message: "Google sign-in is not yet configured on this server.",
        redirect_uri: googleRedirectUri,
        setup_steps: [
          "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in server environment.",
          `Register authorized redirect URI: ${googleRedirectUri}`,
        ],
      }, 503);
    }
    const state = random(20);
    const nonce = random(20);
    const verifier = random(32);
    const challengeHash = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(verifier)));
    const challenge = b64url(challengeHash);
    const ts = now();
    await db.prepare("DELETE FROM pub_oidc_states WHERE expires_at<?").bind(ts).run();
    await db.prepare("INSERT INTO pub_oidc_states (state, nonce, verifier, created_at, expires_at) VALUES (?,?,?,?,?)")
      .bind(state, nonce, verifier, ts, ts + 600_000).run();
    const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authUrl.searchParams.set("client_id", env.GOOGLE_CLIENT_ID!);
    authUrl.searchParams.set("redirect_uri", googleRedirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", "openid email profile");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("nonce", nonce);
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("prompt", "select_account");
    return new Response(null, { status: 302, headers: { location: authUrl.toString(), "cache-control": "no-store" } });
  }
  if (p === "/api/public/auth/google/callback" && method === "GET") {
    if (!googleConfigured) throw new AppError(503, "google_oauth_not_configured", "Google sign-in is not configured");
    const code = url.searchParams.get("code") || "";
    const state = url.searchParams.get("state") || "";
    if (!code || !state) throw new AppError(400, "invalid_callback", "Missing OAuth code or state");
    const row = await db.prepare("DELETE FROM pub_oidc_states WHERE state=? AND expires_at>? RETURNING nonce, verifier")
      .bind(state, now()).first<{ nonce: string; verifier: string }>();
    if (!row) throw new AppError(403, "invalid_state", "OAuth state expired or already used");
    const tokRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID!,
        client_secret: env.GOOGLE_CLIENT_SECRET!,
        redirect_uri: googleRedirectUri,
        grant_type: "authorization_code",
        code_verifier: row.verifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokRes.ok) throw new AppError(502, "google_token_error", "Google token exchange failed");
    const tokData: any = await tokRes.json();
    const idToken = String(tokData?.id_token || "");
    if (!idToken) throw new AppError(502, "missing_id_token", "Google did not return an ID token");
    const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!verifyRes.ok) throw new AppError(401, "invalid_id_token", "Google ID token verification failed");
    const claims: any = await verifyRes.json();
    const validIss = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
    const expMs = Number(claims.exp || 0) * 1000;
    if (!validIss || claims.aud !== env.GOOGLE_CLIENT_ID || expMs <= now() || claims.email_verified !== "true" || !claims.sub) {
      throw new AppError(401, "invalid_claims", "Google account verification claims failed");
    }
    if (claims.nonce && claims.nonce !== row.nonce) throw new AppError(401, "nonce_mismatch", "OIDC nonce mismatch");
    const gSub = String(claims.sub);
    const email = String(claims.email || "").trim().toLowerCase();
    const dispName = clip(String(claims.name || email.split("@")[0] || "Member"), 80);
    let acctRow = await db.prepare("SELECT id, disabled FROM pub_accounts WHERE google_sub=?").bind(gSub).first<{ id: string; disabled: number }>();
    if (!acctRow && email) {
      const byEmail = await db.prepare("SELECT id, disabled FROM pub_accounts WHERE email=?").bind(email).first<{ id: string; disabled: number }>();
      if (byEmail) {
        await db.prepare("UPDATE pub_accounts SET google_sub=? WHERE id=?").bind(gSub, byEmail.id).run();
        acctRow = byEmail;
      }
    }
    let acctId = acctRow?.id || "";
    if (!acctRow) {
      acctId = id("acct");
      const ts = now();
      const salt = random(16);
      const unusableHash = await hashPassword(random(32), salt);
      await db.prepare(
        "INSERT INTO pub_accounts (id, email, display_name, password_salt, password_hash, role, disabled, google_sub, created_at, last_login_at) VALUES (?,?,?,?,?,'member',0,?,?,?)",
      ).bind(acctId, email, dispName, salt, unusableHash, gSub, ts, ts).run();
    } else if (acctRow.disabled) {
      throw new AppError(403, "account_disabled", "This account is disabled");
    } else {
      await db.prepare("UPDATE pub_accounts SET last_login_at=? WHERE id=?").bind(now(), acctId).run();
    }
    const sess = await createPublicSession(env, acctId);
    return new Response(null, {
      status: 302,
      headers: {
        location: `${env.PUBLIC_ORIGIN.replace(/\/+$/, "")}/#accounts`,
        "set-cookie": sess.cookie,
        "cache-control": "no-store",
      },
    });
  }

  // All remaining /api/public/* routes require a valid Public Edition account session (strictly tenant-scoped)
  const acct = await getPublicSession(env, req);
  if (!acct) throw new AppError(401, "unauthorized", "Sign in to your Public Edition account");
  const pubHasBearer = /^Bearer axp_/.test(req.headers.get("authorization") ?? "");
  if (!pubHasBearer && method === "POST" && req.headers.get("x-csrf") !== acct.csrf) {
    throw new AppError(403, "csrf", "Invalid CSRF token");
  }

  if (p === "/api/public/password" && method === "POST") {
    const b = await readJson(req, 4000);
    const curPw = String(b.current_password || "");
    const nextPw = String(b.new_password || "");
    if (nextPw.length < 10) throw new AppError(400, "weak_password", "New password must be at least 10 characters");
    const row = await db.prepare("SELECT password_salt, password_hash FROM pub_accounts WHERE id=?").bind(acct.account_id).first<{ password_salt: string; password_hash: string }>();
    if (!row || !(await safeEqual(await hashPassword(curPw, row.password_salt), row.password_hash))) {
      throw new AppError(401, "bad_login", "Current password is incorrect");
    }
    const newSalt = random(16);
    const newHash = await hashPassword(nextPw, newSalt);
    await db.batch([
      db.prepare("UPDATE pub_accounts SET password_salt=?, password_hash=? WHERE id=?").bind(newSalt, newHash, acct.account_id),
      db.prepare("DELETE FROM pub_sessions WHERE account_id=?").bind(acct.account_id),
    ]);
    const sess = await createPublicSession(env, acct.account_id);
    return json({ ok: true, token: sess.token, csrf: sess.csrf }, 200, { "set-cookie": sess.cookie });
  }

  if (p === "/api/public/me" && method === "GET") {
    const profile = await db.prepare("SELECT id, email, display_name, role, drive_folder_hint, github_repo_hint, created_at FROM pub_accounts WHERE id=?").bind(acct.account_id).first();
    const secrets = await listTenantSecretHints(env, acct.account_id);
    const chatCount = (await db.prepare("SELECT COUNT(*) AS n FROM ws_conversations WHERE owner_id=?").bind(acct.account_id).first<number>("n")) ?? 0;
    const memCount = (await db.prepare("SELECT COUNT(*) AS n FROM ws_memories WHERE owner_id=?").bind(acct.account_id).first<number>("n")) ?? 0;
    return json({ account: profile, integrations: secrets, counts: { chats: chatCount, memories: memCount }, isolated: true, csrf: acct.csrf });
  }

  if (p === "/api/public/profile" && method === "POST") {
    const b = await readJson(req, 4000);
    const displayName = clip(String(b.display_name || acct.display_name).trim(), 80);
    const driveHint = clip(String(b.drive_folder_hint || "").trim(), 120);
    const ghHint = clip(String(b.github_repo_hint || "").trim(), 140);
    await db.prepare("UPDATE pub_accounts SET display_name=?, drive_folder_hint=?, github_repo_hint=? WHERE id=?")
      .bind(displayName, driveHint, ghHint, acct.account_id).run();
    return json({ ok: true, display_name: displayName, drive_folder_hint: driveHint, github_repo_hint: ghHint });
  }

  if (p === "/api/public/keys") {
    if (method === "GET") return json({ keys: await listTenantSecretHints(env, acct.account_id) });
    if (method === "POST") {
      const b = await readJson(req, 4000);
      const name = String(b.name || "").trim();
      const allowedNames = ["gemini", "groq", "openrouter", "github_token", "drive_oauth_hint", "telegram_bot"];
      if (!allowedNames.includes(name)) throw new AppError(400, "invalid_name", "Unsupported integration key name");
      if (b.delete) {
        await delTenantSecret(env, acct.account_id, name);
        return json({ ok: true, deleted: name });
      }
      const val = String(b.value || "").trim();
      if (!val || val.length > 2000) throw new AppError(400, "invalid_value", "Key value is required");
      if (["gemini", "groq", "openrouter"].includes(name) && !b.no_billing_confirmed) {
        throw new AppError(400, "billing_check_required", "Confirm this personal API key has no billing enabled.");
      }
      const hint = await putTenantSecret(env, acct.account_id, name, val);
      return json({ ok: true, name, hint });
    }
  }

  if (p === "/api/public/chats") {
    if (method === "GET") {
      const { results } = await db.prepare("SELECT id, title, mode, created_at, updated_at FROM ws_conversations WHERE owner_id=? AND archived=0 ORDER BY updated_at DESC LIMIT 50").bind(acct.account_id).all();
      return json({ conversations: results || [] });
    }
    if (method === "POST") {
      const b = await readJson(req, 4000);
      const chatId = id("chat");
      const title = clip(String(b.title || "Personal chat").trim(), 160);
      const ts = now();
      await db.prepare("INSERT INTO ws_conversations (id, owner_id, title, project, mode, archived, created_at, updated_at, revision) VALUES (?,?,?,'','quick',0,?,?,1)")
        .bind(chatId, acct.account_id, title, ts, ts).run();
      return json({ id: chatId, title, created_at: ts }, 201);
    }
  }

  if (p === "/api/public/memories") {
    if (method === "GET") {
      const { results } = await db.prepare("SELECT id, key, value, version, updated_at FROM ws_memories WHERE owner_id=? ORDER BY updated_at DESC LIMIT 100").bind(acct.account_id).all();
      return json({ memories: results || [] });
    }
    if (method === "POST") {
      const b = await readJson(req, 12_000);
      const k = clip(String(b.key || "").trim(), 120);
      const v = clip(String(b.value || "").trim(), 10_000);
      if (!k || !v) throw new AppError(400, "invalid_arguments", "Key and value are required");
      if (containsSecret(k) || containsSecret(v)) throw new AppError(400, "invalid_arguments", "Do not store raw credentials in memory");
      const existing = await db.prepare("SELECT id, version FROM ws_memories WHERE owner_id=? AND key=?").bind(acct.account_id, k).first<{ id: string; version: number }>();
      const ts = now();
      if (existing) {
        await db.prepare("UPDATE ws_memories SET value=?, version=?, updated_at=? WHERE id=? AND owner_id=?").bind(v, existing.version + 1, ts, existing.id, acct.account_id).run();
        return json({ id: existing.id, key: k, value: v, version: existing.version + 1 });
      }
      const mid = id("mem");
      await db.prepare("INSERT INTO ws_memories (id, owner_id, key, value, category, version, created_at, updated_at) VALUES (?,?,?,?,'personal',1,?,?)").bind(mid, acct.account_id, k, v, ts, ts).run();
      return json({ id: mid, key: k, value: v, version: 1 }, 201);
    }
  }

  throw new AppError(404, "not_found", `Nothing at ${url.pathname}`);
}

// ---- User-Specific MCP Hub (owner OR isolated Public Edition tenant) ----
export async function mcpHubRoutes(req: Request, env: Env, p: string, url: URL, tenantId: string, isOwner: boolean): Promise<Response> {
  await ensurePlatformSchema(env.DB);
  const db = env.DB;
  const method = req.method;

  if (p === "/api/mcphub/overview" && method === "GET") {
    const [tokens, servers, tools, audit] = await Promise.all([
      db.prepare("SELECT id, name, token_hint, mode, allowed_tools, call_count, revoked, created_at, expires_at, last_used_at FROM mcp_hub_tokens WHERE tenant_id=? ORDER BY created_at DESC LIMIT 100").bind(tenantId).all(),
      db.prepare("SELECT id, name, url, auth_type, secret_hint, marketplace_id, enabled, last_status, last_error, discovered_tools, last_tested_at, created_at FROM mcp_servers WHERE tenant_id=? ORDER BY created_at DESC LIMIT 50").bind(tenantId).all(),
      db.prepare("SELECT id, name, description, permission, handler_type, endpoint, input_schema, call_count, created_at FROM mcp_custom_tools WHERE tenant_id=? ORDER BY created_at DESC LIMIT 100").bind(tenantId).all(),
      db.prepare("SELECT actor, action, target, outcome, detail, ts FROM mcp_hub_audit WHERE tenant_id=? ORDER BY id DESC LIMIT 100").bind(tenantId).all(),
    ]);
    return json({
      tenant_id: tenantId,
      personal_endpoint: `${env.PUBLIC_ORIGIN}/mcp/hub`,
      available_hub_tools: { readonly: HUB_READONLY_TOOLS, working: HUB_WORKING_TOOLS },
      marketplace: VERIFIED_MCP_MARKETPLACE.filter((m) => isOwner || !m.owner_only),
      tokens: (tokens.results || []).map((t: any) => ({ ...t, allowed_tools: parse(t.allowed_tools, []) })),
      servers: (servers.results || []).map((s: any) => ({ ...s, discovered_tools: parse(s.discovered_tools, []) })),
      custom_tools: (tools.results || []).map((c: any) => ({ ...c, input_schema: parse(c.input_schema, {}) })),
      audit: audit.results || [],
    });
  }

  if (p === "/api/mcphub/tokens" && method === "POST") {
    const b = await readJson(req, 4000);
    const name = clip(String(b.name || "").trim(), 80);
    if (!name) throw new AppError(400, "invalid_arguments", "Token name is required");
    const mode = ["readonly", "working", "granular"].includes(b.mode) ? b.mode : "readonly";
    const days = Math.min(365, Math.max(1, Number(b.days) || 30));
    const allowedList = mode === "readonly"
      ? [...HUB_READONLY_TOOLS]
      : mode === "working"
        ? [...HUB_WORKING_TOOLS]
        : (Array.isArray(b.allowed_tools) ? b.allowed_tools.map(String).filter((x: string) => /^[a-zA-Z0-9_-]{2,64}$/.test(x)).slice(0, 50) : []);
    const rawToken = `amh_${random(30)}`;
    const tokId = id("mht");
    const ts = now();
    const hint = `amh_…${rawToken.slice(-4)}`;
    await db.prepare(
      "INSERT INTO mcp_hub_tokens (id, tenant_id, name, token_hash, token_hint, mode, allowed_tools, call_count, revoked, created_at, expires_at) VALUES (?,?,?,?,?,?,?,0,0,?,?)",
    ).bind(tokId, tenantId, name, await sha256(rawToken), hint, mode, JSON.stringify(allowedList), ts, ts + days * 86400_000).run();
    await hubAudit(db, tenantId, tenantId, "token_created", name, "ok", `mode=${mode} tools=${allowedList.length}`);
    return json({ id: tokId, name, mode, allowed_tools: allowedList, token: rawToken, token_hint: hint, expires_at: ts + days * 86400_000 }, 201);
  }

  if (p === "/api/mcphub/tokens/revoke" && method === "POST") {
    const b = await readJson(req, 1000);
    const tokId = String(b.id || "");
    const upd = await db.prepare("UPDATE mcp_hub_tokens SET revoked=1 WHERE id=? AND tenant_id=? RETURNING name").bind(tokId, tenantId).first<{ name: string }>();
    if (!upd) throw new AppError(404, "not_found", "Token not found");
    await hubAudit(db, tenantId, tenantId, "token_revoked", upd.name);
    return json({ ok: true, id: tokId });
  }

  if (p === "/api/mcphub/servers" && method === "POST") {
    const b = await readJson(req, 8000);
    const name = clip(String(b.name || "").trim(), 80);
    if (!name) throw new AppError(400, "invalid_arguments", "Server name is required");
    const cleanUrl = validateExternalHttpsUrl(String(b.url || ""));
    const authType = ["none", "api_key", "oauth"].includes(b.auth_type) ? b.auth_type : "none";
    const srvId = id("msv");
    let secIv = "", secData = "", secHint = "";
    if (authType === "api_key" && typeof b.api_key === "string" && b.api_key.trim()) {
      const val = b.api_key.trim().slice(0, 2000);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const enc = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(`${tenantId}:srv:${srvId}`) }, await masterKey(env), utf8(val));
      secIv = b64url(iv);
      secData = b64url(enc);
      secHint = val.length >= 4 ? `…${val.slice(-4)}` : "set";
    }
    const marketId = clip(String(b.marketplace_id || ""), 60);
    await db.prepare(
      "INSERT INTO mcp_servers (id, tenant_id, name, url, auth_type, secret_iv, secret_data, secret_hint, marketplace_id, enabled, last_status, created_at) VALUES (?,?,?,?,?,?,?,?,?,1,'untested',?)",
    ).bind(srvId, tenantId, name, cleanUrl, authType, secIv, secData, secHint, marketId, now()).run();
    await hubAudit(db, tenantId, tenantId, "server_added", name, "ok", cleanUrl);
    return json({ id: srvId, name, url: cleanUrl, auth_type: authType, secret_hint: secHint, last_status: "untested" }, 201);
  }

  if (p === "/api/mcphub/servers/delete" && method === "POST") {
    const b = await readJson(req, 1000);
    const srvId = String(b.id || "");
    const del = await db.prepare("DELETE FROM mcp_servers WHERE id=? AND tenant_id=? RETURNING name").bind(srvId, tenantId).first<{ name: string }>();
    if (!del) throw new AppError(404, "not_found", "Server not found");
    await hubAudit(db, tenantId, tenantId, "server_deleted", del.name);
    return json({ ok: true });
  }

  if (p === "/api/mcphub/servers/test" && method === "POST") {
    const b = await readJson(req, 1000);
    const srvId = String(b.id || "");
    const srv = await db.prepare("SELECT * FROM mcp_servers WHERE id=? AND tenant_id=?").bind(srvId, tenantId).first<any>();
    if (!srv) throw new AppError(404, "not_found", "Server not found");
    const safeUrl = validateExternalHttpsUrl(srv.url);
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json", "mcp-protocol-version": "2025-11-25" };
    if (srv.auth_type === "api_key" && srv.secret_iv && srv.secret_data) {
      const apiKey = text(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64url(srv.secret_iv), additionalData: utf8(`${tenantId}:srv:${srvId}`) }, await masterKey(env), unb64url(srv.secret_data)));
      headers.authorization = `Bearer ${apiKey}`;
    }
    const started = now();
    try {
      const res = await fetch(safeUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status >= 300 && res.status < 400) throw new Error("Redirect blocked");
      const raw = await res.text();
      if (raw.length > MAX_EXT_RESPONSE) throw new Error("Response too large");
      const j = JSON.parse(raw);
      if (!res.ok || j.error) throw new Error(j?.error?.message || `HTTP ${res.status}`);
      const discovered = (j?.result?.tools || []).slice(0, 100).map((t: any) => ({ name: String(t.name || ""), description: clip(t.description || "", 180) }));
      await db.prepare("UPDATE mcp_servers SET last_status='connected', last_error='', discovered_tools=?, last_tested_at=? WHERE id=? AND tenant_id=?")
        .bind(JSON.stringify(discovered), now(), srvId, tenantId).run();
      await hubAudit(db, tenantId, tenantId, "server_tested", srv.name, "ok", `${discovered.length} tools in ${now() - started}ms`);
      return json({ ok: true, status: "connected", latency_ms: now() - started, tools: discovered });
    } catch (err) {
      const msg = redact(clip(err instanceof Error ? err.message : "Connection failed", 240));
      await db.prepare("UPDATE mcp_servers SET last_status='error', last_error=?, last_tested_at=? WHERE id=? AND tenant_id=?")
        .bind(msg, now(), srvId, tenantId).run();
      await hubAudit(db, tenantId, tenantId, "server_tested", srv.name, "error", msg);
      return json({ ok: false, status: "error", error: msg }, 502);
    }
  }

  if (p === "/api/mcphub/custom-tools" && method === "POST") {
    const b = await readJson(req, 8000);
    const name = String(b.name || "").trim();
    if (!/^[a-z][a-z0-9_]{2,48}$/.test(name)) throw new AppError(400, "invalid_name", "Tool name must be lowercase letters, numbers, or underscores (3-49 chars)");
    const description = clip(String(b.description || "").trim(), 240);
    if (!description) throw new AppError(400, "invalid_arguments", "Description is required");
    const permission = ["readonly", "working"].includes(b.permission) ? b.permission : "readonly";
    const handlerType = ["template", "intel", "webhook"].includes(b.handler_type) ? b.handler_type : "template";
    const endpoint = handlerType === "webhook" ? validateExternalHttpsUrl(String(b.endpoint || "")) : "";
    const template = clip(String(b.template || "{{input}}"), 2000);
    const toolId = id("mct");
    const schema = { type: "object", properties: { input: { type: "string", description: "Tool input text" } }, required: ["input"] };
    await db.prepare(
      "INSERT INTO mcp_custom_tools (id, tenant_id, name, description, permission, handler_type, endpoint, input_schema, template, call_count, created_at) VALUES (?,?,?,?,?,?,?,?,?,0,?)",
    ).bind(toolId, tenantId, name, description, permission, handlerType, endpoint, JSON.stringify(schema), template, now()).run();
    await hubAudit(db, tenantId, tenantId, "custom_tool_created", name, "ok", `${handlerType} · ${permission}`);
    return json({ id: toolId, name, description, permission, handler_type: handlerType, endpoint }, 201);
  }

  if (p === "/api/mcphub/custom-tools/delete" && method === "POST") {
    const b = await readJson(req, 1000);
    const del = await db.prepare("DELETE FROM mcp_custom_tools WHERE id=? AND tenant_id=? RETURNING name").bind(String(b.id || ""), tenantId).first<{ name: string }>();
    if (!del) throw new AppError(404, "not_found", "Custom tool not found");
    await hubAudit(db, tenantId, tenantId, "custom_tool_deleted", del.name);
    return json({ ok: true });
  }

  throw new AppError(404, "not_found", `Nothing at ${url.pathname}`);
}

// ---- Live Streamable HTTP JSON-RPC endpoint for personal MCP Hub tokens (/mcp/hub) ----
export async function mcpHubRpc(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  await ensurePlatformSchema(env.DB);
  await ensureWorkspaceSchema(env.DB);
  const rawTok = /^Bearer (amh_[\w-]{20,120})$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!rawTok) return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Send Authorization: Bearer amh_..." } }, 401);
  const tokRow = await env.DB.prepare(
    "SELECT id, tenant_id, name, mode, allowed_tools, revoked, expires_at FROM mcp_hub_tokens WHERE token_hash=?",
  ).bind(await sha256(rawTok)).first<any>();
  if (!tokRow || tokRow.revoked || tokRow.expires_at < now()) {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Token invalid, expired, or revoked" } }, 401);
  }
  await rateLimit(env, `mcphub:${tokRow.id}`, 90, 60_000);
  const m = await readJson(req, 128_000);
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") {
    return json({ jsonrpc: "2.0", id: m.id ?? null, error: { code: -32600, message: "Invalid JSON-RPC request" } }, 400);
  }
  const tenantId: string = tokRow.tenant_id;
  const allowSet = new Set<string>(parse<string[]>(tokRow.allowed_tools, []));
  const customRows = (await env.DB.prepare("SELECT * FROM mcp_custom_tools WHERE tenant_id=?").bind(tenantId).all<any>()).results || [];

  const availableTools = [
    ...HUB_WORKING_TOOLS.filter((name) => allowSet.has(name)).map((name) => ({
      name,
      description: `Tenant-scoped AXIOM Hub tool (${name})`,
      inputSchema: { type: "object", properties: {} },
    })),
    ...customRows.filter((c) => allowSet.has(c.name) || tokRow.mode === "working" || (tokRow.mode === "readonly" && c.permission === "readonly")).map((c) => ({
      name: c.name,
      description: c.description,
      inputSchema: parse(c.input_schema, { type: "object", properties: {} }),
    })),
  ];

  if (m.method === "initialize") {
    return json({ jsonrpc: "2.0", id: m.id ?? 1, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "axiom-mcp-hub", version: "1.0.0" } } });
  }
  if (m.method === "tools/list") {
    await hubAudit(env.DB, tenantId, tokRow.name, "tools/list", "", "ok", `${availableTools.length} tools`);
    return json({ jsonrpc: "2.0", id: m.id ?? 1, result: { tools: availableTools } });
  }
  if (m.method === "tools/call") {
    const toolName = String(m.params?.name || "");
    const args = (m.params?.arguments && typeof m.params.arguments === "object") ? (m.params.arguments as Json) : {};
    const isCustom = customRows.find((c) => c.name === toolName);
    const permitted = allowSet.has(toolName) || (Boolean(isCustom) && (tokRow.mode === "working" || (tokRow.mode === "readonly" && isCustom.permission === "readonly")));
    if (!permitted) {
      await hubAudit(env.DB, tenantId, tokRow.name, "tools/call", toolName, "denied", "Not granted on token");
      return json({ jsonrpc: "2.0", id: m.id ?? 1, error: { code: -32003, message: `Tool "${toolName}" is not permitted for this token` } }, 403);
    }
    let out: unknown;
    try {
      if (toolName === "intel_eval") out = runLocalIntel(args.query);
      else if (toolName === "chat_list") out = (await env.DB.prepare("SELECT id, title, mode, updated_at FROM ws_conversations WHERE owner_id=? AND archived=0 ORDER BY updated_at DESC LIMIT 50").bind(tenantId).all()).results || [];
      else if (toolName === "chat_search") {
        const q = String(args.query || "").trim().replace(/"/g, " ");
        out = q ? ((await env.DB.prepare("SELECT m.conversation_id, c.title, m.content FROM ws_messages_fts JOIN ws_messages m ON m.id=ws_messages_fts.message_id JOIN ws_conversations c ON c.id=m.conversation_id WHERE ws_messages_fts MATCH ? AND m.owner_id=? LIMIT 20").bind(`"${q}"`, tenantId).all()).results || []) : [];
      } else if (toolName === "memory_list") out = (await env.DB.prepare("SELECT key, value, version, updated_at FROM ws_memories WHERE owner_id=? ORDER BY updated_at DESC LIMIT 100").bind(tenantId).all()).results || [];
      else if (toolName === "lesson_list") out = (await env.DB.prepare("SELECT title, root_cause, fix, verified FROM ws_lessons WHERE owner_id=? ORDER BY created_at DESC LIMIT 50").bind(tenantId).all()).results || [];
      else if (toolName === "task_list") out = (await env.DB.prepare("SELECT id, kind, title, status, updated_at FROM ws_tasks WHERE owner_id=? ORDER BY updated_at DESC LIMIT 50").bind(tenantId).all()).results || [];
      else if (toolName === "chat_create") {
        const cid = id("chat");
        const title = clip(String(args.title || "MCP chat"), 160);
        const ts = now();
        await env.DB.prepare("INSERT INTO ws_conversations (id, owner_id, title, project, mode, archived, created_at, updated_at, revision) VALUES (?,?,?,'','quick',0,?,?,1)").bind(cid, tenantId, title, ts, ts).run();
        out = { id: cid, title };
      } else if (toolName === "memory_save") {
        const k = clip(String(args.key || "").trim(), 120);
        const v = clip(String(args.value || "").trim(), 10_000);
        if (!k || !v || containsSecret(k) || containsSecret(v)) throw new Error("Valid non-secret key and value required");
        const existing = await env.DB.prepare("SELECT id, version FROM ws_memories WHERE owner_id=? AND key=?").bind(tenantId, k).first<{ id: string; version: number }>();
        const ts = now();
        if (existing) await env.DB.prepare("UPDATE ws_memories SET value=?, version=?, updated_at=? WHERE id=? AND owner_id=?").bind(v, existing.version + 1, ts, existing.id, tenantId).run();
        else await env.DB.prepare("INSERT INTO ws_memories (id, owner_id, key, value, category, version, created_at, updated_at) VALUES (?,?,?,?,'mcp',1,?,?)").bind(id("mem"), tenantId, k, v, ts, ts).run();
        out = { ok: true, key: k };
      } else if (toolName === "lesson_record") {
        const title = clip(String(args.title || "").trim(), 160);
        const rc = clip(String(args.root_cause || "").trim(), 2000);
        const fix = clip(String(args.fix || "").trim(), 2000);
        if (!title || !rc || !fix || containsSecret(title) || containsSecret(rc) || containsSecret(fix)) throw new Error("Valid non-secret lesson fields required");
        const lid = id("lsn");
        await env.DB.prepare("INSERT INTO ws_lessons (id, owner_id, title, root_cause, fix, verified, created_at) VALUES (?,?,?,?,?,1,?)").bind(lid, tenantId, title, rc, fix, now()).run();
        out = { ok: true, id: lid };
      } else if (toolName === "task_create") {
        const tid = id("task");
        const title = clip(String(args.title || "").trim(), 160);
        if (!title) throw new Error("title is required");
        const ts = now();
        await env.DB.prepare("INSERT INTO ws_tasks (id, owner_id, kind, title, status, input, created_by, created_at, updated_at) VALUES (?,?,'ai_agent',?,'queued',?,?,?,?)")
          .bind(tid, tenantId, title, JSON.stringify({ prompt: clip(args.prompt || title, 4000) }), tokRow.name, ts, ts).run();
        out = { id: tid, status: "queued" };
      } else if (isCustom) {
        const textInput = String(args.input || "");
        await env.DB.prepare("UPDATE mcp_custom_tools SET call_count=call_count+1 WHERE id=? AND tenant_id=?").bind(isCustom.id, tenantId).run();
        out = isCustom.handler_type === "intel"
          ? runLocalIntel(textInput)
          : { tool: isCustom.name, output: String(isCustom.template || "{{input}}").split("{{input}}").join(clip(textInput, 2000)) };
      } else {
        throw new Error(`Unknown tool: ${toolName}`);
      }
      await env.DB.prepare("UPDATE mcp_hub_tokens SET call_count=call_count+1, last_used_at=? WHERE id=?").bind(now(), tokRow.id).run();
      await hubAudit(env.DB, tenantId, tokRow.name, "tools/call", toolName, "ok");
      return json({ jsonrpc: "2.0", id: m.id ?? 1, result: { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out, isError: false } });
    } catch (err) {
      const msg = redact(err instanceof Error ? err.message : "Tool failed");
      await hubAudit(env.DB, tenantId, tokRow.name, "tools/call", toolName, "error", msg);
      return json({ jsonrpc: "2.0", id: m.id ?? 1, result: { content: [{ type: "text", text: msg }], isError: true } });
    }
  }
  return json({ jsonrpc: "2.0", id: m.id ?? 1, error: { code: -32601, message: "Method not found" } }, 404);
}
