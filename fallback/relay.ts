import { check, inputSchema, allowed, TOOLS, type Tool } from "../shared/registry.js";
import { AppError, type Json } from "../gateway/src/types";
import { hex, json, parse, random, readBody, readJson, text, unb64url, utf8 } from "../gateway/src/util";
import { mcp, originAllowed, VERSION } from "../gateway/src/mcp";
import { page } from "../gateway/src/html";
import script from "./page.txt";

// The second way in, for when the Cloudflare gateway is down. Runs on any host that speaks the web's Request and
// Response. It keeps no secret, no session and no log: the caller's recovery key names the engine and signs each call,
// and the engine decides what the key may do. YouTube and Gmail live in the gateway only, so they are not here.
const EXEC = /^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros)\/s\/[\w-]{20,}\/exec$/;
const STATUS: Record<string, number> = { unauthorized: 401, replayed: 409, forbidden: 403, zero_cost_policy: 403, not_found: 404, conflict: 409, lease_lost: 409, invalid_arguments: 400, stopped: 423, busy: 503, not_connected: 424, quota_exhausted: 429, queue_full: 429, too_large: 413 };
const SECURE = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "strict-transport-security": "max-age=31536000", "x-frame-options": "DENY", "permissions-policy": "camera=(), microphone=(), geolocation=()" };
interface Key { u: string; i: string; k: string; r: "owner" | "agent" | "reader" }

function keyOf(req: Request): Key | null {
  const m = /^Bearer axr1_([\w-]{40,1000})$/.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  let k: Key | null = null;
  try { k = parse<Key | null>(text(unb64url(m[1]!)), null); } catch { return null; }
  return k && EXEC.test(k.u) && /^[0-9a-f]{16}$/.test(k.i) && /^[0-9a-f]{64}$/.test(k.k) ? k : null;
}
async function engine(k: Key, tool: string, args: Json): Promise<Json> {
  const body = JSON.stringify({ op: "call", tool, args }), ts = String(Date.now()), nonce = random(16);
  const secret = await crypto.subtle.importKey("raw", utf8(k.k), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = hex(await crypto.subtle.sign("HMAC", secret, utf8(["recovery", ts, nonce, body].join("\n"))));
  let r: Response;
  try { r = await fetch(k.u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rk: k.i, ts, nonce, sig, body }), signal: AbortSignal.timeout(55000) }); }
  catch (e) { throw new AppError(504, "engine_timeout", `The Google engine did not answer in time (${(e as Error).name}). The work may still finish: check before repeating it.`); }
  const a = parse<any>(await readBody(r, 12_000_000), null);
  if (!a || typeof a.ok !== "boolean") throw new AppError(502, "engine_unreachable", `Google answered with HTTP ${r.status} instead of the engine`);
  if (!a.ok) throw new AppError(STATUS[a.error] ?? 502, String(a.error), String(a.message), a.data);
  return a.result;
}
/** What the key's role may see. The engine checks the role it stored, so changing the key here gains nothing. */
const tools = (k: Key): Tool[] => TOOLS.filter((t) => !t.service && t.name !== "connection_status" && allowed(k.r, t) && (!(t.owner || t.scope === "admin") || ["approval_decide", "emergency_resume"].includes(t.name)));

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url), p = url.pathname;
  if (req.method === "GET" && p === "/health") return json({ ok: true, version: VERSION, relay: true });
  if (req.method === "GET" && p === "/") return page("AXIOM emergency access", `<p class="soft">This page works when the main address does not. The key stays in this tab only and is forgotten when you close it.</p><div id="app"><noscript>This page needs JavaScript.</noscript></div>`, 200, "", "/relay.js");
  if (req.method === "GET" && p === "/relay.js") return new Response(script, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" } });
  const name = p.startsWith("/api/v1/tools/") ? p.slice(14) : "";
  if (p !== "/mcp" && !(name && req.method === "POST") && !(p === "/api/v1/tools" && req.method === "GET")) throw new AppError(404, "not_found", "Not found");
  if (!originAllowed({ PUBLIC_ORIGIN: url.origin }, req.headers.get("origin"))) throw new AppError(403, "forbidden", "Origin not allowed");
  const k = keyOf(req);
  if (!k) throw new AppError(401, "unauthorized", "Send an emergency key: Authorization: Bearer axr1_...");
  if (p === "/mcp") return mcp(req, tools(k), (tool, args) => engine(k, tool, args));
  if (!name) return json({ ok: true, result: tools(k).map((t) => ({ name: t.name, description: t.description, input_schema: inputSchema(t) })) });
  const t = tools(k).find((x) => x.name === name);
  if (!t) throw new AppError(403, "forbidden", "This key may not use that tool");
  const args = await readJson(req, 2_000_000), problem = check(inputSchema(t), args);
  if (problem) throw new AppError(400, "invalid_arguments", problem);
  return json({ ok: true, result: await engine(k, name, args) });
}

export async function handle(req: Request): Promise<Response> {
  let r: Response;
  try { r = await route(req); } catch (e) {
    const a = e instanceof AppError ? e : new AppError(500, "internal", "Something went wrong");
    r = json({ ok: false, error: a.code, message: a.message, ...(a.data ? { data: a.data } : {}) }, a.status);
  }
  const out = new Response(r.body, r);
  for (const [n, v] of Object.entries(SECURE)) out.headers.set(n, v);
  if (r.status === 401) out.headers.set("www-authenticate", "Bearer");
  return out;
}
export default { fetch: handle };
