import { AppError, type Env, type Json, type Principal } from "./types";
import { audit, b64url, getSecret, getSetting, hex, json, now, parse, putSecret, random, rateLimit, readBody, readJson, safeEqual, setSetting, sha256, utf8 } from "./util";
import { outbound } from "./policy";
import { runModel } from "./ai";
import engineBuild from "../../dist/engine.json";

// Signed channel to the Google Apps Script engine. Apps Script cannot read request headers,
// so requests to it carry the signature inside the body.
export async function hmac(key: string, parts: string[]): Promise<string> {
  const k = await crypto.subtle.importKey("raw", utf8(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, utf8(parts.join("\n"))));
}
interface Link { key: string; url: string }
async function link(env: Env): Promise<Link> {
  const s = await getSecret(env, "engine");
  if (!s) throw new AppError(503, "engine_not_connected", `The Google engine is not connected yet. The owner can finish setup at ${env.PUBLIC_ORIGIN}`);
  return parse<Link>(s, { key: "", url: "" });
}
const STATUS: Record<string, number> = { forbidden: 403, zero_cost_policy: 403, not_found: 404, conflict: 409, lease_lost: 409, invalid_arguments: 400, stopped: 423, busy: 503, not_connected: 424, quota_exhausted: 429, queue_full: 429, too_large: 413 };

export async function engine<T = any>(env: Env, body: Json, timeoutMs = 60000): Promise<T> {
  const { key, url } = await link(env);
  const raw = JSON.stringify(body), ts = String(now()), nonce = random(16);
  const payload = JSON.stringify({ ts, nonce, body: raw, sig: await hmac(key, ["gateway", ts, nonce, raw]) });
  let r: Response;
  try { r = await outbound(url, { method: "POST", headers: { "content-type": "application/json" }, body: payload }, timeoutMs); }
  catch (e) { throw new AppError(504, "engine_timeout", `The Google engine did not answer in time (${(e as Error).name}). The work may still finish: check before repeating it.`); }
  const answer = parse<any>(await readBody(r, 12_000_000), null);
  if (!answer) throw new AppError(502, "engine_unreachable", `Google answered with HTTP ${r.status} instead of the engine. Open the engine link once and check that its access is set to Anyone.`);
  if (!answer.ok) throw new AppError(STATUS[answer.error] ?? 502, answer.error, answer.message, answer.data);
  return answer.result as T;
}
/** Creates, lists and removes the keys of the second way in. The engine keeps them, so they work without this gateway. */
export async function recovery(env: Env, action: "create" | "list" | "remove", b: Json = {}): Promise<Json> {
  const r = await engine(env, { op: "recovery", action, ...b });
  if (action !== "create") return r;
  const { key, ...view } = r;
  return { ...view, token: `axr1_${b64url(utf8(JSON.stringify({ u: (await link(env)).url, i: r.id, k: key, r: r.role })))}` };
}
export const callTool = (env: Env, who: Principal, tool: string, args: Json) => engine(env, { op: "call", tool, args, who });

/** Google's web app addresses: script.google.com/macros/s/<id>/exec, with /a/macros/<domain> for Workspace accounts. */
export const EXEC = /^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros)\/s\/[\w-]{20,}\/exec$/;

export async function checkPairingCode(env: Env, code: unknown): Promise<void> {
  const c = parse<any>(await getSetting(env, "pair"), null);
  const hash = await sha256(String(code));
  for (const x of c ? [c, ...(c.older ?? [])] : []) if (typeof x.hash === "string" && x.expires > now() && (await safeEqual(hash, x.hash))) return;
  throw new AppError(403, "bad_code", "This setup code is not valid any more. Get a new one from the workspace page.");
}
/** First contact from the engine. It proves itself with the one-time code that was placed in its Config file. */
export async function pair(env: Env, req: Request, ip: string): Promise<Response> {
  await rateLimit(env, `pair:${ip}`, 20, 900000);
  const b = await readJson(req, 5000);
  await checkPairingCode(env, b.code);
  if (!EXEC.test(b.url ?? "") || !/^[0-9a-f]{64}$/.test(b.key ?? "")) throw new AppError(400, "bad_request", "Open the web app address that ends in /exec");
  if (!(await env.DB.prepare("DELETE FROM settings WHERE key='pair' RETURNING key").first())) throw new AppError(403, "bad_code", "This setup code was already used");
  await putSecret(env, "engine", JSON.stringify({ key: b.key, url: b.url }));
  await setSetting(env, "engine_info", JSON.stringify({ paired: now(), version: String(b.version).slice(0, 20) }));
  await audit(env, "engine", "paired");
  return json({ paired: true });
}

/** Requests from the engine: signed, fresh, and accepted once. */
export async function fromEngine(env: Env, req: Request, path: string): Promise<Json> {
  const body = await readBody(req, 600_000);
  const h = (n: string) => req.headers.get(n) ?? "";
  const { key } = await link(env);
  if (Math.abs(now() - Number(h("x-ts"))) > 300000 || !h("x-nonce") || !(await safeEqual(await hmac(key, ["engine", path, h("x-ts"), h("x-nonce"), body]), h("x-sig")))) throw new AppError(401, "unauthorized", "Unsigned or expired request");
  const fresh = await env.DB.prepare("INSERT OR IGNORE INTO cache VALUES (?,'1',?) RETURNING key").bind(`nonce:${h("x-nonce").slice(0, 80)}`, now() + 600000).first();
  if (!fresh) throw new AppError(409, "replayed", "This request was already used");
  return parse<Json>(body, {});
}
export const engineAI = async (env: Env, req: Request) => json(await runModel(env, await fromEngine(env, req, "/engine/ai")));

/** Every 10 minutes: updates the engine to the version this gateway was deployed with, checks Google's trigger, repairs it if it vanished, and runs the queue itself if Google's schedule is late. */
export async function watchdog(env: Env): Promise<void> {
  if (!(await env.DB.prepare("SELECT 1 AS x FROM secrets WHERE name='engine'").first())) return;
  const before = parse<Json>(await getSetting(env, "watchdog"), {});
  let state: Json;
  try {
    const h = await engine(env, { op: "health" }, 30000);
    // A version that failed to start is not offered again: the engine keeps running its previous one.
    if (h.sha !== engineBuild.sha && before.failed_sha !== engineBuild.sha) {
      await engine(env, { op: "update", ...engineBuild }, 60000);
      h.sha = (await engine(env, { op: "health" }, 30000)).sha;
      await audit(env, "watchdog", "engine_updated", engineBuild.sha, h.sha === engineBuild.sha ? "ok" : "rolled_back");
    }
    // A stop given elsewhere, for example in Telegram, also stops the gateway's own tools. Only the owner lifts it here.
    if (h.stopped && !(await getSetting(env, "stopped"))) await setSetting(env, "stopped", JSON.stringify({ at: now(), by: "engine", from: "engine" }));
    if (!h.stopped && parse<Json>(await getSetting(env, "stopped"), {}).from === "engine") await env.DB.prepare("DELETE FROM settings WHERE key='stopped'").run();
    const late = !h.stopped && h.trigger_at < now() - 20 * 60000;
    if (late) await engine(env, { op: "tick" }, 90000);
    state = { at: now(), ok: true, late, repaired: !h.trigger_existed, version: h.version, sha: h.sha, failed_sha: h.sha === engineBuild.sha ? undefined : engineBuild.sha };
    if (late && !before.late) await audit(env, "watchdog", "schedule_late", "", "warning");
    if (!h.trigger_existed) await audit(env, "watchdog", "trigger_repaired");
  } catch (e) {
    state = { at: now(), ok: false, error: (e as Error).message.slice(0, 200) };
    if (before.ok !== false) await audit(env, "watchdog", "engine_unreachable", "", "error", state.error);
  }
  await setSetting(env, "watchdog", JSON.stringify(state));
}
export async function cleanup(env: Env): Promise<void> {
  const t = now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM cache WHERE expires_at<?").bind(t),
    env.DB.prepare("DELETE FROM rate WHERE reset_at<?").bind(t),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at<?").bind(t),
    env.DB.prepare("DELETE FROM oauth_codes WHERE expires_at<?").bind(t - 86400000),
    env.DB.prepare("DELETE FROM oauth_tokens WHERE expires_at<?").bind(t - 86400000),
    env.DB.prepare("DELETE FROM oauth_clients WHERE created_at<? AND client_id NOT IN (SELECT client_id FROM oauth_tokens)").bind(t - 7 * 86400000),
    env.DB.prepare("DELETE FROM audit WHERE ts<?").bind(t - 181 * 86400000),
  ]);
}
