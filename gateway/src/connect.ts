import { AppError, type Env } from "./types";
import { OWNER, issueCode, session } from "./auth";
import { callTool, checkPairingCode, engine } from "./engine";
import engineBuild from "../../dist/engine.json";
import { audit, getSetting, json, parse, random, rateLimit, readBody, readJson, safeEqual, setSetting, sha256 } from "./util";
import { outbound } from "./policy";
import { esc, page } from "./html";
import mainCode from "../../engine/Main.gs";
import manifest from "../../engine/appsscript.json";

const GH = { accept: "application/vnd.github+json", "user-agent": "universal-ai-workspace" };

/** GitHub creates the App from this manifest, so the owner never copies a key by hand. */
export async function githubStart(env: Env, req: Request): Promise<Response> {
  if (!(await session(env, req))) return Response.redirect(`${env.PUBLIC_ORIGIN}/login?next=/connect/github`, 302);
  const state = random(24);
  await setSetting(env, "github_state", JSON.stringify({ hash: await sha256(state), expires: Date.now() + 3600000 }));
  const m = {
    name: `AI Workspace ${random(3).replace(/[-_]/g, "x")}`, url: env.PUBLIC_ORIGIN, redirect_url: `${env.PUBLIC_ORIGIN}/connect/github/callback`, public: false,
    hook_attributes: { url: `${env.PUBLIC_ORIGIN}/github/webhook`, active: false },
    default_permissions: { contents: "write", pull_requests: "write", actions: "write", checks: "read", metadata: "read" }, default_events: [],
  };
  return page("Connect GitHub", `<p>GitHub will create a private app that belongs to you. On the next page, tap the green button. Then choose which repositories it may see.</p>
<form method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${esc(JSON.stringify(m))}"><button>Continue to GitHub</button></form>`, 200, "https://github.com");
}
export async function githubCallback(env: Env, req: Request, url: URL): Promise<Response> {
  if (!(await session(env, req))) throw new AppError(401, "login_required", "Please sign in and start again");
  const st = parse<{ hash: string; expires: number } | null>(await getSetting(env, "github_state"), null);
  const code = url.searchParams.get("code") ?? "";
  if (!st || st.expires < Date.now() || !(await safeEqual(await sha256(url.searchParams.get("state") ?? ""), st.hash)) || !/^[\w-]{10,100}$/.test(code)) throw new AppError(400, "bad_state", "This GitHub link expired. Start again.");
  await env.DB.prepare("DELETE FROM settings WHERE key='github_state'").run();
  const r = await outbound(`https://api.github.com/app-manifests/${code}/conversions`, { method: "POST", headers: GH });
  if (r.status !== 201) throw new AppError(502, "github_error", "GitHub did not finish creating the app. Start again.");
  const a = await r.json<any>();
  await callTool(env, OWNER, "connector_set", { name: "github_app", value: { id: String(a.id), pem: a.pem, slug: a.slug } });
  await audit(env, "owner", "github_app_connected", a.slug);
  return Response.redirect(`https://github.com/apps/${a.slug}/installations/new`, 302);
}

export async function telegramConnect(env: Env, req: Request): Promise<Response> {
  const { token } = await readJson(req, 2000);
  if (typeof token !== "string" || !/^\d{6,12}:[\w-]{30,60}$/.test(token)) throw new AppError(400, "invalid_arguments", "That is not a bot token from BotFather");
  const pair = random(24), secret = random(32);
  const { bot } = await callTool(env, OWNER, "connector_set", { name: "telegram", value: { token, pair } });
  await setSetting(env, "telegram_secret", await sha256(secret));
  const r = await outbound(`https://api.telegram.org/bot${token}/setWebhook`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: `${env.PUBLIC_ORIGIN}/telegram/webhook`, secret_token: secret, allowed_updates: ["message", "callback_query"], drop_pending_updates: true }) });
  if (!r.ok) throw new AppError(502, "telegram_error", "Telegram refused the webhook");
  return json({ ok: true, open: `https://t.me/${bot}?start=${pair}` });
}
export async function telegramWebhook(env: Env, req: Request, ctx: ExecutionContext): Promise<Response> {
  const stored = await getSetting(env, "telegram_secret");
  if (!stored || !(await safeEqual(await sha256(req.headers.get("x-telegram-bot-api-secret-token") ?? ""), stored))) return new Response(null, { status: 401 });
  const update = parse<any>(await readBody(req, 100_000), null);
  // Telegram repeats a delivery that is slow to answer. Each update id is handled once.
  if (update && Number.isSafeInteger(update.update_id)) {
    const fresh = await env.DB.prepare("INSERT OR IGNORE INTO cache VALUES (?,'1',?) RETURNING key").bind(`tg:${update.update_id}`, Date.now() + 86400000).first();
    if (fresh) ctx.waitUntil(engine(env, { op: "telegram", update }).catch((e) => audit(env, "telegram", "update", "", "error", e.message)));
  }
  return new Response("ok");
}

/** The two files the owner installs once, with a one-time pairing code. The last five codes stay valid until one of them is used. */
export async function engineFiles(env: Env) {
  const config = { gateway: env.PUBLIC_ORIGIN, pairingCode: await issueCode(env, "pair", 7), cloudProject: env.GOOGLE_CLOUD_PROJECT ?? "" };
  return { files: [
    { name: "Code", source: `// Written for this workspace. The pairing code works once.\nvar CONFIG = ${JSON.stringify(config, null, 2)};\n\n${mainCode}` },
    { name: "appsscript", source: JSON.stringify(manifest, null, 2) },
  ] };
}
/** Hands the engine to an installation that holds the pairing code. The code is spent later, by /engine/pair. */
export async function engineCode(env: Env, url: URL, ip: string): Promise<Response> {
  await rateLimit(env, `pair:${ip}`, 20, 900000);
  await checkPairingCode(env, url.searchParams.get("code"));
  return json(engineBuild);
}
