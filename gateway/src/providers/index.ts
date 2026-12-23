import { GRANTS, TOOLS, type Tool } from "../../../shared/registry.js";
import { AppError, type Env, type Json, type Principal } from "../types";
import { audit, delSecret, delSetting, getSecret, getSetting, id, now, parse, putSecret, setSetting } from "../util";
import { callTool } from "../engine";
import { OWNER } from "../auth";
import { SERVICES, api, info, providerOf, renew, verified } from "./connect";
import type { Preview } from "./types";

// Every tool call from MCP and REST enters here. Tools of connected services run in the gateway, all others in the Google engine.
const HANDLERS = new Map(SERVICES.flatMap((s) => Object.entries(s.tools).map(([name, tool]) => [name, { service: s, tool }] as const)));
const APPROVAL_MS = 3 * 86400000;
const engineOn = async (env: Env) => !!(await getSecret(env, "engine"));

export async function dispatch(env: Env, who: Principal, name: string, args: Json): Promise<any> {
  const t = TOOLS.find((x) => x.name === name);
  if (t?.service) return runService(env, who, t, args);
  if (name === "connection_status") return connections(env, who, !!args.check);
  if (name === "emergency_stop") {
    // The gateway stops first, so that its own tools stop even when the engine cannot be reached.
    await setSetting(env, "stopped", JSON.stringify({ at: now(), by: who.name, from: "gateway" }));
    await audit(env, who.name, "emergency_stop");
    return (await engineOn(env)) ? callTool(env, who, name, args) : { stopped: true, engine: "not connected" };
  }
  if (name === "emergency_resume") {
    const r = (await engineOn(env)) ? await callTool(env, who, name, args) : { stopped: false, engine: "not connected" };
    await delSetting(env, "stopped");
    await audit(env, who.name, "emergency_resume");
    return r;
  }
  return callTool(env, who, name, args);
}

async function runService(env: Env, who: Principal, t: Tool, args: Json): Promise<Json> {
  const h = HANDLERS.get(t.name);
  if (!h) throw new AppError(404, "not_found", `No tool "${t.name}"`);
  if (t.write && who.role !== "owner" && (await getSetting(env, "stopped"))) throw new AppError(423, "stopped", "Emergency stop is active. Only the owner can resume work.");
  try {
    const out = t.approval && who.role !== "owner" ? await ask(env, who, t, args) : await h.tool.run(api(env, h.service), args);
    await audit(env, who.name, t.name, h.service.id, out.approval_required ? "approval_required" : "ok");
    return out;
  } catch (e) { await audit(env, who.name, t.name, h.service.id, "error", e instanceof AppError ? e.code : "internal"); throw e; }
}

async function connections(env: Env, who: Principal, check: boolean) {
  const services = await Promise.all(SERVICES.map(async (s) => {
    const i = await info(env, s), on = !!(await env.DB.prepare("SELECT 1 AS x FROM secrets WHERE name=?").bind(`oauth:${s.id}`).first());
    const mine = who.role === "owner" ? Object.keys(GRANTS) : who.grants;
    const out: Json = { service: s.id, connected: on, you_may: mine.filter((g) => g.startsWith(`${s.id}:`)), problem: i?.error, access_ends: on ? (i?.ends_at ? new Date(i.ends_at).toISOString() : "no end date") : undefined, end_named_at_last_renewal: i?.limited, last_renewed: i?.renewed_at ? new Date(i.renewed_at).toISOString() : undefined };
    if (!on) out.connect_at = `${env.PUBLIC_ORIGIN}/connect/${providerOf(s.id).id}`;
    if (on && check) try { out.live_check = { ok: true, ...(await s.check(api(env, s))) }; await verified(env, s); out.problem = undefined; } catch (e) { out.live_check = { ok: false, message: (e as Error).message }; }
    return out;
  }));
  return { services, engine_connected: await engineOn(env) };
}

/** Write tests against the owner's real accounts, for this repository's live checks. They leave nothing behind. */
export async function drill(env: Env, who: Principal): Promise<Json> {
  if (await getSetting(env, "stopped")) throw new AppError(423, "stopped", "Emergency stop is active");
  const out: Json = {};
  for (const s of SERVICES) {
    if (!(await getSecret(env, `oauth:${s.id}`))) { out[s.id] = "not connected"; continue; }
    try { await renew(env, s); out[s.id] = { token_renewed: true, ...(await s.drill?.(api(env, s))) }; await audit(env, who.name, "drill", s.id); }
    catch (e) { await audit(env, who.name, "drill", s.id, "error", e instanceof AppError ? e.code : "internal"); throw e; }
  }
  return out;
}

// ---- approvals: bound to the exact content, single use, open for three days ----
interface Row { id: string; principal_id: string; by_name: string; tool: string; args: string; digest: string; status: string; created_at: number; expires_at: number; result: string | null }
const link = (env: Env) => `${env.PUBLIC_ORIGIN}/connect/approvals`;

async function ask(env: Env, who: Principal, t: Tool, args: Json): Promise<Json> {
  const raw = JSON.stringify(Object.fromEntries(Object.entries(args).sort()));
  const last = await env.DB.prepare("SELECT * FROM approvals WHERE principal_id=? AND tool=? AND args=? ORDER BY created_at DESC LIMIT 1").bind(who.id, t.name, raw).first<Row>();
  if (last && last.status === "done") return { approved: true, ...parse<Json>(last.result, {}) };
  if (last && last.status === "denied" && last.created_at > now() - APPROVAL_MS) return { approved: false, message: "The owner said no. Do not ask again for the same content." };
  // Interrupted while acting: nobody can tell whether it happened, so it is never repeated by itself.
  if (last && last.status === "acting") throw new AppError(409, "conflict", "This was approved, but its outcome is unknown. The owner should check before trying again.");
  const { tool, service } = HANDLERS.get(t.name)!;
  const p = await tool.preview!(api(env, service), args);
  const waiting = (aid: string) => ({ approval_required: true, approval_id: aid, approve_at: link(env), message: `Nothing has happened yet. The owner must open ${link(env)} and approve it. Call this tool again later to learn the decision.` });
  if (last && last.status === "pending" && last.expires_at > now()) {
    if (last.digest === p.digest) return waiting(last.id);
    await close(env, last.id, "replaced");
  }
  const open = (await env.DB.prepare("SELECT count(*) AS n FROM approvals WHERE status='pending' AND expires_at>?").bind(now()).first<number>("n")) ?? 0;
  if (open >= 30) throw new AppError(429, "queue_full", "30 actions already wait for the owner");
  const aid = id("apr");
  await putSecret(env, `approval:${aid}`, JSON.stringify(p));
  await env.DB.prepare("INSERT INTO approvals (id,principal_id,by_name,tool,args,digest,status,created_at,expires_at) VALUES (?,?,?,?,?,?,'pending',?,?)").bind(aid, who.id, who.name, t.name, raw, p.digest, now(), now() + APPROVAL_MS).run();
  if (await engineOn(env)) await callTool(env, OWNER, "notify", { text: `${who.name} asks for your approval: ${t.name}. Decide at ${link(env)}` }).catch(() => null);
  return waiting(aid);
}
async function close(env: Env, aid: string, status: string) {
  await env.DB.prepare("UPDATE approvals SET status=?, decided_at=? WHERE id=?").bind(status, now(), aid).run();
  await delSecret(env, `approval:${aid}`);
}
export async function openApprovals(env: Env): Promise<(Row & { preview: Preview })[]> {
  const rows = (await env.DB.prepare("SELECT * FROM approvals WHERE status='pending' AND expires_at>? ORDER BY created_at").bind(now()).all<Row>()).results;
  return Promise.all(rows.map(async (r) => ({ ...r, preview: parse<Preview>(await getSecret(env, `approval:${r.id}`), { summary: r.tool, details: [], digest: r.digest }) })));
}
export async function decide(env: Env, aid: string, approve: boolean): Promise<string> {
  // Taking the row out of "pending" is the atomic step, so two taps or a crash can never act twice.
  const r = await env.DB.prepare("UPDATE approvals SET status=?, decided_at=? WHERE id=? AND status='pending' AND expires_at>? RETURNING *").bind(approve ? "acting" : "denied", now(), aid, now()).first<Row>();
  if (!r) throw new AppError(409, "conflict", "This request is no longer open");
  await delSecret(env, `approval:${aid}`);
  await audit(env, "owner", approve ? "approved" : "denied", r.tool, "ok", aid);
  if (!approve) return "Declined. Nothing was sent.";
  const live = await env.DB.prepare("SELECT 1 AS ok FROM principals WHERE id=? AND disabled=0").bind(r.principal_id).first();
  const { tool, service } = HANDLERS.get(r.tool)!;
  try {
    if (!live) throw new AppError(403, "forbidden", "The app that asked was removed, so nothing was sent.");
    const out = await tool.run(api(env, service), parse<Json>(r.args, {}), r.digest);
    await env.DB.prepare("UPDATE approvals SET status='done', result=? WHERE id=?").bind(JSON.stringify(out), aid).run();
    await audit(env, r.by_name, r.tool, service.id, "ok", `approved ${aid}`);
    return "Done.";
  } catch (e) {
    // After a timeout or a server error nobody knows whether it happened, so that row stays "acting" and is never repeated.
    if (e instanceof AppError && !["provider_timeout", "provider_error"].includes(e.code)) await close(env, aid, "failed");
    await audit(env, r.by_name, r.tool, service.id, "error", e instanceof AppError ? e.code : "internal");
    throw e;
  }
}
export async function cleanupApprovals(env: Env): Promise<void> {
  const old = (await env.DB.prepare("SELECT id FROM approvals WHERE status='pending' AND expires_at<?").bind(now()).all<{ id: string }>()).results;
  for (const r of old) await close(env, r.id, "expired");
  await env.DB.prepare("DELETE FROM approvals WHERE created_at<? AND status!='pending'").bind(now() - 90 * 86400000).run();
}
