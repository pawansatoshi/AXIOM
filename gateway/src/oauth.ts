import { GRANTS } from "../../shared/registry.js";
import { type Env, type Json, type Role } from "./types";
import { audit, b64url, cached, clip, id, json, now, parse, random, rateLimit, readBody, readJson, safeEqual, sha256, unb64, text, utf8 } from "./util";
import { publicJson } from "./policy";
import { createPrincipal, session } from "./auth";
import { esc, page } from "./html";

// OAuth 2.1 authorization server for MCP clients: PKCE (S256) is mandatory, codes are single use, refresh tokens rotate.
const ACCESS_MS = 3600000, REFRESH_MS = 60 * 86400000, CODE_MS = 300000;
const resourceOf = (env: Env) => `${env.PUBLIC_ORIGIN}/mcp`;

export const serverMetadata = (env: Env) => ({
  issuer: env.PUBLIC_ORIGIN,
  authorization_endpoint: `${env.PUBLIC_ORIGIN}/oauth/authorize`,
  token_endpoint: `${env.PUBLIC_ORIGIN}/oauth/token`,
  registration_endpoint: `${env.PUBLIC_ORIGIN}/oauth/register`,
  revocation_endpoint: `${env.PUBLIC_ORIGIN}/oauth/revoke`,
  response_types_supported: ["code"], response_modes_supported: ["query"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
  code_challenge_methods_supported: ["S256"], scopes_supported: ["workspace"],
  client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
});
export const resourceMetadata = (env: Env) => ({
  resource: resourceOf(env), authorization_servers: [env.PUBLIC_ORIGIN], scopes_supported: ["workspace"],
  bearer_methods_supported: ["header"], resource_name: "Universal AI Workspace",
});

function goodRedirect(uri: unknown): uri is string {
  if (typeof uri !== "string" || uri.length > 500) return false;
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash || u.username) return false;
  if (u.protocol === "https:") return true;
  if (u.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  // Native apps use private schemes such as cursor://. Schemes a browser would execute are refused.
  return /^[a-z][a-z0-9+.-]+:$/.test(u.protocol) && !["javascript:", "data:", "vbscript:", "file:", "blob:", "about:", "intent:", "filesystem:", "view-source:"].includes(u.protocol);
}
/** Exact match, except that native apps may pick any port on the loopback address (RFC 8252). */
function matches(registered: string[], uri: string): boolean {
  if (registered.includes(uri)) return true;
  const u = new URL(uri);
  if (u.protocol !== "http:") return false;
  return registered.some((r) => { try { const x = new URL(r); return x.protocol === "http:" && x.hostname === u.hostname && x.pathname === u.pathname && x.search === u.search; } catch { return false; } });
}

interface Client { client_id: string; name: string; redirect_uris: string[]; secret_hash: string | null }
async function getClient(env: Env, clientId: string): Promise<Client | null> {
  if (clientId.startsWith("https://")) {
    if (clientId.length > 500 || new URL(clientId).pathname === "/") return null;
    const m = await cached(env, `cimd:${clientId}`, 3600000, () => publicJson(clientId));
    if (m?.client_id !== clientId || typeof m.client_name !== "string" || !Array.isArray(m.redirect_uris) || !m.redirect_uris.length || !m.redirect_uris.every(goodRedirect)) return null;
    return { client_id: clientId, name: `${clip(m.client_name, 60)} (${new URL(clientId).hostname})`, redirect_uris: m.redirect_uris, secret_hash: null };
  }
  const r = await env.DB.prepare("SELECT client_id,name,redirect_uris,secret_hash FROM oauth_clients WHERE client_id=?").bind(clientId).first<any>();
  return r && { ...r, redirect_uris: parse<string[]>(r.redirect_uris, []) };
}

export async function register(env: Env, req: Request, ip: string): Promise<Response> {
  await rateLimit(env, `register:${ip}`, 20, 3600000);
  await rateLimit(env, "register:all", 200, 86400000);
  const b = await readJson(req, 20_000);
  if (!Array.isArray(b.redirect_uris) || !b.redirect_uris.length || b.redirect_uris.length > 10 || !b.redirect_uris.every(goodRedirect))
    return json({ error: "invalid_redirect_uri", error_description: "redirect_uris must be https, loopback or a private app scheme" }, 400);
  const method = b.token_endpoint_auth_method ?? "none";
  if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) return json({ error: "invalid_client_metadata", error_description: "Unsupported token_endpoint_auth_method" }, 400);
  const secret = method === "none" ? null : random(32);
  const client_id = id("client");
  const name = clip(typeof b.client_name === "string" && b.client_name.trim() ? b.client_name : "Unnamed client", 60);
  await env.DB.prepare("INSERT INTO oauth_clients VALUES (?,?,?,?,?,?)").bind(client_id, name, JSON.stringify(b.redirect_uris), secret && (await sha256(secret)), method, now()).run();
  return json({ client_id, client_id_issued_at: Math.floor(now() / 1000), ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}), client_name: name,
    redirect_uris: b.redirect_uris, token_endpoint_auth_method: method, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }, 201);
}

const ROLE_TEXT: [Role, string][] = [
  ["agent", "Work: read and write data, run tasks, open pull requests. Risky actions still wait for your approval."],
  ["reader", "Read only: see status, tasks, projects and memory."],
];

export async function authorize(env: Env, req: Request, url: URL): Promise<Response> {
  const form = req.method === "POST" ? new URLSearchParams(await readBody(req, 20_000)) : null;
  const p = form ?? url.searchParams;
  const get = (k: string) => p.get(k) ?? "";
  const client = await getClient(env, get("client_id")).catch(() => null);
  const redirect = get("redirect_uri");
  // Until the client and its redirect are known to be good, errors stay on this page.
  if (!client) return page("Unknown client", "<p>This app is not registered with your workspace. Remove the connection in the app and add it again.</p>", 400);
  if (!goodRedirect(redirect) || !matches(client.redirect_uris, redirect)) return page("Wrong return address", "<p>The app asked to return to an address it did not register. Nothing was shared.</p>", 400);
  const back = (q: Record<string, string>) => {
    const u = new URL(redirect);
    for (const [k, v] of Object.entries({ ...q, state: get("state"), iss: env.PUBLIC_ORIGIN })) if (v) u.searchParams.set(k, v);
    return new Response(null, { status: 302, headers: { location: u.href, "cache-control": "no-store" } });
  };
  if (get("response_type") !== "code") return back({ error: "unsupported_response_type" });
  if (get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(get("code_challenge"))) return back({ error: "invalid_request", error_description: "PKCE with S256 is required" });
  const resource = get("resource");
  if (resource && ![resourceOf(env), env.PUBLIC_ORIGIN, `${env.PUBLIC_ORIGIN}/`].includes(resource)) return back({ error: "invalid_target" });

  const s = await session(env, req);
  if (!s) return new Response(null, { status: 302, headers: { location: `/login?next=${encodeURIComponent(`/oauth/authorize?${new URLSearchParams([...p].filter(([k]) => !["csrf", "decision", "role", "grant"].includes(k)))}`)}` } });
  if (!form) {
    const hidden = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "resource", "scope"].map((k) => `<input type="hidden" name="${k}" value="${esc(get(k))}">`).join("");
    const target = new URL(redirect);
    return page(`Connect ${client.name}?`, `<p><b>${esc(client.name)}</b> wants to use your workspace. After you allow it, you return to <b>${esc(target.host || target.protocol)}</b>.</p>
<form method="post" action="/oauth/authorize">${hidden}<input type="hidden" name="csrf" value="${esc(s.csrf)}">
${ROLE_TEXT.map(([r, t], i) => `<label class="pick"><input type="radio" name="role" value="${r}"${i ? "" : " checked"}> <span>${t}</span></label>`).join("")}
<h2>Connected services</h2><p class="soft">Tick only what this app needs. You can remove the app at any time.</p>
${Object.entries(GRANTS).map(([g, t]) => `<label class="pick"><input type="checkbox" name="grant" value="${g}"${g === "youtube:read" ? " checked" : ""}> <span>${t}</span></label>`).join("")}
<div class="row"><button name="decision" value="allow">Allow</button><button class="quiet" name="decision" value="deny">Cancel</button></div></form>`, 200, target.protocol === "https:" || target.protocol === "http:" ? target.origin : target.protocol);
  }
  if (!(await safeEqual(get("csrf"), s.csrf))) return page("Security check failed", "<p>Go back to the app and connect again.</p>", 403);
  if (get("decision") !== "allow") return back({ error: "access_denied" });
  const role = get("role") === "reader" ? "reader" : "agent";
  const who = await createPrincipal(env, client.name, "oauth", role, ["*"], undefined, form.getAll("grant").filter((g) => Object.hasOwn(GRANTS, g)));
  const code = random(32);
  await env.DB.prepare("INSERT INTO oauth_codes (code_hash,client_id,redirect_uri,challenge,principal_id,family,expires_at) VALUES (?,?,?,?,?,?,?)")
    .bind(await sha256(code), client.client_id, redirect, get("code_challenge"), who.id, id("fam"), now() + CODE_MS).run();
  return back({ code });
}

async function revokeFamily(env: Env, family: string) {
  await env.DB.batch([
    env.DB.prepare("UPDATE principals SET disabled=1 WHERE id IN (SELECT principal_id FROM oauth_tokens WHERE family=?)").bind(family),
    env.DB.prepare("UPDATE oauth_tokens SET revoked=1 WHERE family=?").bind(family),
  ]);
}
async function issue(env: Env, clientId: string, principalId: string, family: string): Promise<Response> {
  const access = `uat_${random(32)}`, refresh = `uar_${random(32)}`;
  const add = env.DB.prepare("INSERT INTO oauth_tokens (token_hash,kind,family,client_id,principal_id,expires_at,created_at) VALUES (?,?,?,?,?,?,?)");
  await env.DB.batch([
    add.bind(await sha256(access), "access", family, clientId, principalId, now() + ACCESS_MS, now()),
    add.bind(await sha256(refresh), "refresh", family, clientId, principalId, now() + REFRESH_MS, now()),
  ]);
  return json({ access_token: access, token_type: "Bearer", expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: "workspace" });
}
const fail = (error: string, description: string, status = 400) => json({ error, error_description: description }, status);

export async function token(env: Env, req: Request, ip: string): Promise<Response> {
  await rateLimit(env, `token:${ip}`, 120, 600000);
  const p = new URLSearchParams(await readBody(req, 20_000));
  let clientId = p.get("client_id") ?? "", secret = p.get("client_secret");
  const basic = /^Basic ([\w+/=]+)$/.exec(req.headers.get("authorization") ?? "");
  if (basic) { try { const [a, ...b] = text(unb64(basic[1]!)).split(":"); clientId = decodeURIComponent(a!); secret = decodeURIComponent(b.join(":")); } catch { return fail("invalid_client", "Bad client credentials", 401); } }
  const client = clientId ? await getClient(env, clientId).catch(() => null) : null;
  if (!client || (client.secret_hash && !(await safeEqual(await sha256(secret ?? ""), client.secret_hash)))) return fail("invalid_client", "Unknown client or wrong secret", 401);

  if (p.get("grant_type") === "authorization_code") {
    const hash = await sha256(p.get("code") ?? "");
    const c = await env.DB.prepare("UPDATE oauth_codes SET used=used+1 WHERE code_hash=? RETURNING *").bind(hash).first<any>();
    if (!c) return fail("invalid_grant", "Unknown code");
    if (c.used > 1) { await revokeFamily(env, c.family); await audit(env, client.name, "code_reuse", "", "denied"); return fail("invalid_grant", "This code was already used"); }
    const verifier = p.get("code_verifier") ?? "";
    const challenge = b64url(await crypto.subtle.digest("SHA-256", utf8(verifier)));
    if (c.expires_at < now() || c.client_id !== client.client_id || c.redirect_uri !== p.get("redirect_uri") || !/^[\w.~-]{43,128}$/.test(verifier) || !(await safeEqual(challenge, c.challenge)))
      return fail("invalid_grant", "The code is expired or does not match this client");
    await audit(env, client.name, "client_connected");
    return issue(env, client.client_id, c.principal_id, c.family);
  }
  if (p.get("grant_type") === "refresh_token") {
    const t = await env.DB.prepare("SELECT * FROM oauth_tokens WHERE token_hash=? AND kind='refresh'").bind(await sha256(p.get("refresh_token") ?? "")).first<any>();
    if (!t || t.client_id !== client.client_id || t.expires_at < now()) return fail("invalid_grant", "Unknown or expired refresh token");
    // Of two uses of one refresh token only the first can flip it. The second means it leaked: end the connection.
    const first = await env.DB.prepare("UPDATE oauth_tokens SET revoked=1 WHERE token_hash=? AND revoked=0 RETURNING family").bind(t.token_hash).first();
    if (!first) { await revokeFamily(env, t.family); await audit(env, client.name, "refresh_reuse", "", "denied"); return fail("invalid_grant", "This refresh token was already used. Connect again."); }
    const live = await env.DB.prepare("SELECT 1 AS ok FROM principals WHERE id=? AND disabled=0").bind(t.principal_id).first();
    if (!live) return fail("invalid_grant", "The owner removed this connection");
    return issue(env, client.client_id, t.principal_id, t.family);
  }
  return fail("unsupported_grant_type", "Use authorization_code or refresh_token");
}

export async function revoke(env: Env, req: Request, ip: string): Promise<Response> {
  await rateLimit(env, `token:${ip}`, 120, 600000);
  const p: Json = Object.fromEntries(new URLSearchParams(await readBody(req, 20_000)));
  const t = await env.DB.prepare("SELECT family FROM oauth_tokens WHERE token_hash=?").bind(await sha256(p.token ?? "")).first<{ family: string }>();
  if (t) await revokeFamily(env, t.family);
  return new Response(null, { status: 200 });
}
