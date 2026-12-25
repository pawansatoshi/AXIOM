import { GRANTS, TOOLS, allowed, check, inputSchema } from "../../shared/registry.js";
import { AppError, type Env, type Principal, type Role } from "./types";
import { audit, day, getSetting, json, parse, rateLimit, readJson, setSetting } from "./util";
import { OWNER, authState, bearer, claim, createPrincipal, issueCode, login, logout, requireSession, session, recoveryCreate, recoveryReset } from "./auth";
import { authorize, register, resourceMetadata, revoke, serverMetadata, token } from "./oauth";
import { cleanup, engineAI, pair, watchdog } from "./engine";
import { cleanupApprovals, dispatch, drill, openApprovals } from "./providers/index";
import { monitor, summary } from "./providers/connect";
import { about, approvalsPage, mediaKitFile, privacy, providerPages, proofTag, siteProof, terms } from "./providers/pages";
import { engineCode, engineFiles, githubCallback, githubStart, telegramConnect, telegramWebhook } from "./connect";
import { mcp, originAllowed, toolList, VERSION } from "./mcp";
import { adapter, openapi } from "./openapi";
import { aiUsage } from "./ai";
import { page } from "./html";
import { asset } from "./ui";
import { workspaceRoutes } from "./workspace";
import { getPublicSession, mcpHubRoutes, mcpHubRpc, publicRoutes } from "./platform";

const SECURE = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "strict-transport-security": "max-age=31536000", "x-frame-options": "DENY", "permissions-policy": "camera=(), microphone=(), geolocation=()" };

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const p = url.pathname;
  const ip = req.headers.get("cf-connecting-ip") ?? "local";
  const is = (method: string, path: string) => req.method === method && p === path;

  if (req.method === "OPTIONS" && ["/mcp", "/oauth/token", "/oauth/register", "/oauth/revoke"].includes(p)) {
    const origin = req.headers.get("origin");
    if (!originAllowed(env, origin)) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: { "access-control-allow-origin": origin ?? env.PUBLIC_ORIGIN, "access-control-allow-methods": "POST", "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id", "access-control-max-age": "86400", vary: "origin" } });
  }
  if (is("GET", "/health")) return json({ ok: true, version: VERSION, build: env.BUILD, time: new Date().toISOString() });
  if (p.startsWith("/.well-known/oauth-protected-resource")) return json(resourceMetadata(env), 200, { "access-control-allow-origin": "*" });
  if (p === "/.well-known/oauth-authorization-server" || p === "/.well-known/openid-configuration") return json(serverMetadata(env), 200, { "access-control-allow-origin": "*" });
  if (p === "/oauth/authorize" && (req.method === "GET" || req.method === "POST")) return authorize(env, req, url);
  if (is("POST", "/oauth/token")) return token(env, req, ip);
  if (is("POST", "/oauth/register")) return register(env, req, ip);
  if (is("POST", "/oauth/revoke")) return revoke(env, req, ip);
  if (is("GET", "/engine/code")) return engineCode(env, url, ip);
  if (is("POST", "/engine/pair")) return pair(env, req, ip);
  if (is("POST", "/engine/ai")) return engineAI(env, req);
  if (is("POST", "/telegram/webhook")) return telegramWebhook(env, req, ctx);
  if (is("GET", "/connect/github")) return githubStart(env, req);
  if (is("GET", "/connect/github/callback")) return githubCallback(env, req, url);

  if (is("GET", "/about")) return about(env);
  if (is("GET", "/privacy")) return privacy(env);
  if (is("GET", "/terms")) return terms(env);
  if (req.method === "GET" && /^\/google[\w-]+\.html$/.test(p)) return siteProof(env, p.slice(1));
  if (p === "/connect/approvals") return approvalsPage(env, req);
  if (is("GET", "/connect/youtube/media-kit")) return mediaKitFile(env, req, url);
  if (p.startsWith("/connect/")) { const r = await providerPages(env, req, url); if (r) return r; }

  if (p === "/mcp") {
    if (!originAllowed(env, req.headers.get("origin"))) return json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Origin not allowed" } }, 403);
    // Cookies are ignored here on purpose, so a web page can never act through the owner's browser.
    const who = await bearer(env, req);
    if (!who) return json({ error: "unauthorized", message: "Sign in with OAuth or send an API key" }, 401, { "www-authenticate": `Bearer resource_metadata="${env.PUBLIC_ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="workspace"` });
    await rateLimit(env, `id:${who.id}`, 120, 60000);
    return mcp(env, req, who);
  }
  if (p === "/mcp/hub") return mcpHubRpc(req, env);
  if (p.startsWith("/api/public/")) {
    const ownerSess = await session(env, req);
    return publicRoutes(req, env, p, url, ip, Boolean(ownerSess));
  }
  if (p.startsWith("/api/mcphub/")) {
    const ownerSess = await session(env, req);
    if (ownerSess) {
      await requireSession(env, req);
      return mcpHubRoutes(req, env, p, url, "owner", true);
    }
    const pubSess = await getPublicSession(env, req);
    if (!pubSess) throw new AppError(401, "login_required", "Please sign in");
    const hasBearer = /^Bearer axp_/.test(req.headers.get("authorization") ?? "");
    if (!hasBearer && req.method === "POST" && req.headers.get("x-csrf") !== pubSess.csrf) {
      throw new AppError(403, "csrf", "Invalid CSRF token");
    }
    return mcpHubRoutes(req, env, p, url, pubSess.account_id, false);
  }
  if (p.startsWith("/api/auth/")) return authRoutes(req, env, p, ip);
  if (p.startsWith("/api/workspace/")) {
    const ownerSess = await session(env, req);
    if (ownerSess) {
      await requireSession(env, req);
      return workspaceRoutes(req, env, p, url, "owner");
    }
    const pubSess = await getPublicSession(env, req);
    if (!pubSess) throw new AppError(401, "login_required", "Please sign in");
    const hasBearer = /^Bearer axp_/.test(req.headers.get("authorization") ?? "");
    if (!hasBearer && (req.method === "POST" || req.method === "DELETE") && req.headers.get("x-csrf") !== pubSess.csrf) {
      throw new AppError(403, "csrf", "Invalid CSRF token");
    }
    return workspaceRoutes(req, env, p, url, pubSess.account_id);
  }
  if (p.startsWith("/api/owner/")) { await requireSession(env, req); return ownerRoutes(req, env, p, url); }
  if (p.startsWith("/api/v1/") || p === "/openapi.json") return apiRoutes(req, env, p, url);
  if (req.method === "GET" || req.method === "HEAD") { const a = asset(p, req, p === "/" ? await proofTag(env) : ""); if (a) return a; }
  throw new AppError(404, "not_found", "Not found");
}

async function authRoutes(req: Request, env: Env, p: string, ip: string): Promise<Response> {
  if (p === "/api/auth/state" && req.method === "GET") { const s = await session(env, req); return json({ ...(await authState(env)), signed_in: !!s, csrf: s?.csrf }); }
  if (p === "/api/auth/staging-claim" && req.method === "POST" && env.ENVIRONMENT === "staging") {
    // Test hook, absent in production: lets this repository's CI walk through the owner setup of a throwaway instance.
    if ((await bearer(env, req))?.role !== "ci") throw new AppError(403, "forbidden", "CI only");
    await env.DB.prepare("DELETE FROM settings WHERE key='owner_hash'").run();
    return json({ code: await issueCode(env, "claim", 1) });
  }
  if (req.method !== "POST" || !(req.headers.get("content-type") ?? "").startsWith("application/json") || (req.headers.get("origin") ?? env.PUBLIC_ORIGIN) !== env.PUBLIC_ORIGIN) throw new AppError(403, "forbidden", "Not allowed");
  if (p === "/api/auth/logout") { await requireSession(env, req); return json({ ok: true }, 200, { "set-cookie": await logout(env, req, !!(await readJson(req)).everywhere) }); }
  const b = await readJson(req, 2000);
  if (p === '/api/auth/recovery-create') { await requireSession(env, req); return json(await recoveryCreate(env, ip, b.key)); }
  const s = p === '/api/auth/recovery-reset' ? await recoveryReset(env, ip, b.code, b.key) : p === "/api/auth/claim" ? await claim(env, ip, b.code, b.key) : p === "/api/auth/login" ? await login(env, ip, b.key) : null;
  if (!s) throw new AppError(404, "not_found", "Not found");
  return json({ ok: true, csrf: s.csrf }, 200, { "set-cookie": s.cookie });
}

/** Owner-only settings of the gateway itself. */
async function ownerRoutes(req: Request, env: Env, p: string, url: URL): Promise<Response> {
  const post = req.method === "POST";
  if (p === "/api/owner/overview") return json({
    version: VERSION, mcp_url: `${env.PUBLIC_ORIGIN}/mcp`, openapi_url: `${env.PUBLIC_ORIGIN}/openapi.json`,
    engine: parse(await getSetting(env, "engine_info"), null), watchdog: parse(await getSetting(env, "watchdog"), null), services: await summary(env), gateway_approvals: (await openApprovals(env)).length, workers_ai: await aiUsage(env),
    identities: (await env.DB.prepare("SELECT id,name,kind,role,repos,grants,disabled,created_at,last_used_at,expires_at FROM principals ORDER BY created_at DESC LIMIT 100").all()).results,
  });
  if (p === "/api/owner/free-models" && req.method === "GET") {
    const response = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new AppError(502, "provider_error", "OpenRouter catalog unavailable");
    const catalog: any = await response.json();
    const models = (Array.isArray(catalog.data) ? catalog.data : []).filter((m: any) =>
      typeof m.id === "string" && m.id.endsWith(":free") &&
      m.pricing && typeof m.pricing === "object" &&
      ["prompt", "completion"].every((k) => typeof m.pricing[k] === "string" && /^0(?:\.0+)?$/.test(m.pricing[k])) &&
      Object.values(m.pricing).every((v) => typeof v === "string" && /^0(?:\.0+)?$/.test(v))
    ).map((m: any) => ({ id: m.id, name: m.name, context_length: m.context_length }));
    return json({ models, source: "OpenRouter", checked_at: new Date().toISOString(), execution: "unverified", privacy: "public only" });
  }
  if (p === "/api/owner/engines") {
    const entries = parse(await getSetting(env, "custom_engines"), []) as any[];
    if (!post) return json({ entries });
    const b = await readJson(req, 4000);
    if (b.remove) {
      await setSetting(env, "custom_engines", JSON.stringify(entries.filter(x => x.id !== b.remove)));
      return json({ ok: true });
    }
    if (entries.length >= 50 || typeof b.name !== "string" || !b.name.trim() || b.name.length > 80 ||
        !["cli", "mcp", "api", "local"].includes(b.kind) || typeof b.target !== "string" ||
        !b.target.trim() || b.target.length > 300 || !["oauth", "key", "env", "none"].includes(b.auth))
      throw new AppError(400, "invalid_arguments", "Invalid engine registration");
    if (/[\r\n]/.test(b.target) || /(?:token|password|secret|api[_-]?key)=/i.test(b.target))
      throw new AppError(400, "invalid_arguments", "Do not enter credentials");
    const entry = { id: crypto.randomUUID(), name: b.name.trim(), kind: b.kind, target: b.target.trim(), auth: b.auth, status: "unverified", enabled: false };
    await setSetting(env, "custom_engines", JSON.stringify([...entries, entry]));
    await audit(env, "owner", "engine_registered", entry.id);
    return json({ entry });
  }
  if (p === "/api/owner/audit") return json({ entries: (await env.DB.prepare("SELECT ts,actor,action,target,outcome,detail FROM audit ORDER BY id DESC LIMIT 200").all()).results });
  if (p === "/api/owner/identities" && post) {
    const b = await readJson(req, 5000);
    const repos = Array.isArray(b.repos) && b.repos.length ? b.repos.map(String) : ["*"];
    if (typeof b.name !== "string" || !b.name.trim() || !["agent", "reader"].includes(b.role) || repos.length > 50) throw new AppError(400, "invalid_arguments", "name and role (agent or reader) are required");
    const grants = Array.isArray(b.grants) ? b.grants.filter((g: unknown) => typeof g === "string" && Object.hasOwn(GRANTS, g)) : [];
    return json(await createPrincipal(env, b.name.trim(), "key", b.role as Role, repos, Math.min(365, Math.max(1, Number(b.days) || 90)), grants));
  }
  if (p === "/api/owner/identities/remove" && post) {
    const b = await readJson(req, 1000);
    await env.DB.batch([env.DB.prepare("UPDATE principals SET disabled=1 WHERE id=?").bind(String(b.id)), env.DB.prepare("UPDATE oauth_tokens SET revoked=1 WHERE principal_id=?").bind(String(b.id))]);
    await audit(env, "owner", "identity_removed", String(b.id));
    return json({ ok: true });
  }
  if (p === "/api/owner/engine-files" && post) return json(await engineFiles(env));
  if (p === "/api/owner/telegram" && post) return telegramConnect(env, req);
  throw new AppError(404, "not_found", `Nothing at ${url.pathname}`);
}

async function apiRoutes(req: Request, env: Env, p: string, url: URL): Promise<Response> {
  let who: Principal | null = await bearer(env, req);
  if (!who && !req.headers.has("authorization") && (await session(env, req))) { await requireSession(env, req); who = OWNER; }
  if (!who) throw new AppError(401, "unauthorized", "Send an API key: Authorization: Bearer uaw_...");
  await rateLimit(env, `id:${who.id}`, 120, 60000);
  const only = url.searchParams.get("tools")?.split(",");
  const tools = toolList(who).filter((t) => !only || only.includes(t.name));
  if (req.method === "GET") {
    if (p === "/openapi.json") return json(openapi(env, tools));
    if (p === "/api/v1/whoami") return json({ ok: true, result: who });
    if (p === "/api/v1/tools") return json({ ok: true, result: tools.map((t) => ({ name: t.name, description: t.description, input_schema: inputSchema(t), needs_approval: !!t.approval && who!.role !== "owner" })) });
    const a = p.startsWith("/api/v1/adapters/") && adapter(p.slice(17), tools);
    if (a) return json(a);
  }
  if (req.method === "POST" && p === "/api/v1/drill") {
    if (who.role !== "ci" && who.role !== "owner") throw new AppError(403, "forbidden", "Only for live tests");
    await rateLimit(env, "drill", 20, 3600000);
    return json({ ok: true, result: await drill(env, who) });
  }
  const name = p.startsWith("/api/v1/tools/") ? p.slice(14) : "";
  const t = req.method === "POST" && TOOLS.find((x) => x.name === name);
  if (!t) throw new AppError(404, "not_found", "Not found");
  if (!allowed(who.role, t, who.grants)) throw new AppError(403, "forbidden", t.service ? `The owner has not given "${who.name}" this access` : `The role "${who.role}" may not use ${name}`);
  const args = await readJson(req, 2_000_000);
  const problem = check(inputSchema(t), args);
  if (problem) throw new AppError(400, "invalid_arguments", problem);
  return json({ ok: true, result: await dispatch(env, who, name, args) });
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    let r: Response;
    const p = new URL(req.url).pathname;
    try { r = await route(req, env, ctx); } catch (e) {
      const a = e instanceof AppError ? e : new AppError(500, "internal", "Something went wrong");
      if (!(e instanceof AppError)) console.error((e as Error).stack ?? e);
      r = p.startsWith("/connect/") ? page("Not finished", `<p>${a.message.replace(/[<&]/g, "")}</p><p><a href="${/^\/connect\/google/.test(p) ? "/connect/google" : "/"}">Back</a></p>`, a.status)
        : json({ ok: false, error: a.code, message: a.message, ...(a.data && typeof a.data === "object" ? { data: a.data, resume_at: (a.data as any).resume_at } : {}) }, a.status);
    }
    const out = new Response(r.body, r);
    for (const [k, v] of Object.entries(SECURE)) out.headers.set(k, v);
    const origin = req.headers.get("origin");
    if ((p === "/mcp" || /^\/oauth\/(token|register|revoke)$/.test(p)) && origin && originAllowed(env, origin)) { out.headers.set("access-control-allow-origin", origin); out.headers.set("access-control-expose-headers", "www-authenticate"); out.headers.set("vary", "origin"); }
    return out;
  },
  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil((async () => {
      await watchdog(env);
      await monitor(env).catch((e) => console.error("monitor", (e as Error).message));
      if ((await getSetting(env, "cleaned")) !== day()) { await setSetting(env, "cleaned", day()); await cleanup(env); await cleanupApprovals(env); }
    })());
  },
} satisfies ExportedHandler<Env>;
