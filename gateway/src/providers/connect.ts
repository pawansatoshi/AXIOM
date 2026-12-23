import { AppError, type Env, type Json } from "../types";
import { audit, b64url, delSecret, delSetting, getSecret, getSetting, now, parse, putSecret, random, readBody, safeEqual, setSetting, sha256, utf8 } from "../util";
import { outbound } from "../policy";
import { callTool } from "../engine";
import { OWNER } from "../auth";
import { google } from "./google";
import type { Api, Provider, Service } from "./types";

// OAuth connections to outside providers. Every provider is described by data, so this file knows no provider by name.
export const PROVIDERS: Provider[] = [google];
export const SERVICES = PROVIDERS.flatMap((p) => p.services);
export const providerOf = (id: string) => PROVIDERS.find((p) => p.services.some((s) => s.id === id))!;
export const callbackUrl = (env: Env, p: Provider) => `${env.PUBLIC_ORIGIN}/connect/${p.id}/callback`;

interface Client { id: string; secret: string }
interface Tokens { refresh: string; access: string; access_until: number }
/** Facts that may be shown. Tokens are only ever in the encrypted store. */
export interface Info { account?: string; connected_at?: number; /** Set when the provider itself limits the consent, as Google does for apps in testing. */ ends_at?: number; error?: string;
  /** Written by the regular check. */ checked_at?: number; renewed_at?: number; fails?: number; warned_at?: number;
  /** Whether the last renewal still named an end date. Absence alone does not prove that there is none. */ limited?: boolean }
export const getClient = async (env: Env, p: Provider) => parse<Client | null>(await getSecret(env, `client:${p.id}`), null);
export const info = async (env: Env, s: Service) => parse<Info | null>(await getSetting(env, `service:${s.id}`), null);
const saveInfo = (env: Env, s: Service, i: Info) => setSetting(env, `service:${s.id}`, JSON.stringify(i));

async function tokenRequest(p: Provider, c: Client, fields: Record<string, string>): Promise<{ status: number; body: Json }> {
  let r: Response;
  try { r = await outbound(p.tokenUrl, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, ...fields }).toString() }); }
  catch (e) { if (e instanceof AppError) throw e; throw new AppError(504, "provider_timeout", `${p.label} did not answer in time`); }
  return { status: r.status, body: parse<Json>(await readBody(r, 50_000), {}) };
}

/** Stores the owner's OAuth client after asking the provider whether the pair is valid. Replacing only the secret keeps the connections. */
export async function saveClient(env: Env, p: Provider, id: string, secret: string): Promise<void> {
  if (!p.clientId.test(id)) throw new AppError(400, "invalid_arguments", "That is not a client ID. It ends in .apps.googleusercontent.com");
  if (!p.clientSecret.test(secret)) throw new AppError(400, "invalid_arguments", "That is not a client secret");
  // A made-up code is refused either way, but the reason shows whether the client itself was accepted.
  const { body } = await tokenRequest(p, { id, secret }, { grant_type: "authorization_code", code: random(16), redirect_uri: callbackUrl(env, p) });
  if (body.error === "redirect_uri_mismatch") throw new AppError(400, "redirect_uri_mismatch", `${p.label} does not know the return address yet. Add ${callbackUrl(env, p)} to the client, save, wait five minutes and try again.`);
  if (body.error !== "invalid_grant" && body.error !== "invalid_request") throw new AppError(400, "invalid_client", `${p.label} did not accept this client ID and secret. Copy both again.`);
  const before = await getClient(env, p);
  if (before && before.id !== id) for (const s of p.services) await forget(env, s);
  await putSecret(env, `client:${p.id}`, JSON.stringify({ id, secret } satisfies Client));
  await audit(env, "owner", "provider_client_saved", p.id, "ok", before ? (before.id === id ? "secret replaced" : "client replaced") : "first");
}

const parseState = (s: string) => /^([a-z]+)\.([\w-]{43})$/.exec(s);
/** `bind` ties the round trip to the owner's own browser session. */
export async function start(env: Env, p: Provider, s: Service, bind: string): Promise<string> {
  const c = await getClient(env, p);
  if (!c) throw new AppError(400, "no_client", "Save the client ID and secret first");
  const nonce = random(32), verifier = random(48);
  await putSecret(env, `oauth_state:${s.id}`, JSON.stringify({ nonce, verifier, bind: await sha256(bind), expires: now() + 900000 }));
  const u = new URL(p.authorizeUrl);
  for (const [k, v] of Object.entries({ client_id: c.id, redirect_uri: callbackUrl(env, p), response_type: "code", scope: s.scopes.join(" "), state: `${s.id}.${nonce}`,
    code_challenge: b64url(await crypto.subtle.digest("SHA-256", utf8(verifier))), code_challenge_method: "S256", ...p.authorizeParams })) u.searchParams.set(k, v);
  return u.href;
}
export async function finish(env: Env, p: Provider, q: URLSearchParams, bind: string): Promise<Service> {
  const m = parseState(q.get("state") ?? "");
  const s = m && p.services.find((x) => x.id === m[1]);
  const st = s && parse<Json | null>(await getSecret(env, `oauth_state:${s.id}`), null);
  if (!s || !st || st.expires < now() || !(await safeEqual(st.nonce, m[2]!)) || !(await safeEqual(st.bind, await sha256(bind)))) throw new AppError(400, "bad_state", "This sign-in link expired. Start again from the workspace.");
  if (!(await env.DB.prepare("DELETE FROM secrets WHERE name=? RETURNING name").bind(`oauth_state:${s.id}`).first())) throw new AppError(400, "bad_state", "This sign-in was already used. Start again.");
  if (q.get("error")) throw new AppError(400, "access_denied", q.get("error") === "access_denied" ? `Access was not given, so ${s.label} is not connected.` : `${p.label} stopped the sign-in: ${q.get("error")!.slice(0, 80)}`);
  const c = await getClient(env, p);
  if (!c) throw new AppError(400, "no_client", "Save the client ID and secret first");
  const { status, body } = await tokenRequest(p, c, { grant_type: "authorization_code", code: q.get("code") ?? "", redirect_uri: callbackUrl(env, p), code_verifier: st.verifier });
  if (status !== 200 || !body.access_token) throw new AppError(502, "provider_error", `${p.label} did not complete the sign-in (${String(body.error ?? status).slice(0, 60)}). Start again.`);
  const granted = String(body.scope ?? "").split(" ");
  if (s.scopes.some((x) => !granted.includes(x))) throw new AppError(400, "missing_permission", `${s.label} needs every box on the ${p.label} page ticked. Start again and tick them all.`);
  if (!body.refresh_token) throw new AppError(502, "provider_error", `${p.label} gave no lasting access. Start again.`);
  await putSecret(env, `oauth:${s.id}`, JSON.stringify({ refresh: body.refresh_token, access: body.access_token, access_until: now() + Number(body.expires_in ?? 0) * 1000 } satisfies Tokens));
  const i: Info = { connected_at: now(), ...(body.refresh_token_expires_in ? { ends_at: now() + Number(body.refresh_token_expires_in) * 1000 } : {}) };
  // The connection is kept if this first call fails, because the usual cause is an API that is still off.
  try { i.account = await s.account(api(env, s)); } catch (e) { i.error = (e as Error).message.slice(0, 600); }
  await saveInfo(env, s, i);
  await audit(env, "owner", "service_connected", s.id, i.error ? "warning" : "ok");
  return s;
}

async function forget(env: Env, s: Service) { await delSecret(env, `oauth:${s.id}`); await delSetting(env, `service:${s.id}`); }
/** Forgets the token here. The provider drops its whole consent with one revocation, so that waits until no other service needs it. */
export async function disconnect(env: Env, p: Provider, s: Service): Promise<void> {
  const t = parse<Tokens | null>(await getSecret(env, `oauth:${s.id}`), null);
  await forget(env, s);
  const others = (await Promise.all(p.services.map((x) => getSecret(env, `oauth:${x.id}`)))).some(Boolean);
  if (t && !others) await outbound(p.revokeUrl, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: t.refresh }).toString() }).catch(() => null);
  await audit(env, "owner", "service_disconnected", s.id, "ok", others ? "removed here" : "revoked");
}

/** The owner hears of a problem through Telegram, if connected. The dashboard and the setup page always show it. */
async function alert(env: Env, text: string): Promise<void> {
  if (await getSecret(env, "engine")) await callTool(env, OWNER, "notify", { text }).catch(() => null);
}
/** True while the stored token is still the one a renewal started with. The owner may have reconnected meanwhile. */
const unchanged = async (env: Env, s: Service, t: Tokens) => parse<Tokens | null>(await getSecret(env, `oauth:${s.id}`), null)?.refresh === t.refresh;

async function accessToken(env: Env, p: Provider, s: Service, fresh: boolean): Promise<string> {
  const page = `${env.PUBLIC_ORIGIN}/connect/${p.id}`;
  const t = parse<Tokens | null>(await getSecret(env, `oauth:${s.id}`), null);
  if (!t) throw new AppError(424, "not_connected", (await info(env, s))?.error ?? `${s.label} is not connected. The owner can connect it at ${page}`);
  if (!fresh && t.access_until > now() + 60000) return t.access;
  const c = await getClient(env, p);
  if (!c) throw new AppError(424, "not_connected", `The ${p.label} client is missing. The owner can add it at ${page}`);
  const ask = () => tokenRequest(p, c, { grant_type: "refresh_token", refresh_token: t.refresh });
  let { status, body } = await ask();
  if (status >= 500) ({ status, body } = await ask());
  if (body.error === "invalid_grant") {
    if (!(await unchanged(env, s, t))) return accessToken(env, p, s, false);
    await delSecret(env, `oauth:${s.id}`);
    const error = `${p.label} ended this connection. The owner can reconnect ${s.label} at ${page}`;
    await saveInfo(env, s, { ...(await info(env, s)), error });
    await audit(env, p.id, "service_expired", s.id, "error");
    await alert(env, error);
    throw new AppError(424, "not_connected", error);
  }
  if (body.error === "invalid_client" || body.error === "unauthorized_client") throw new AppError(424, "invalid_client", `${p.label} no longer accepts the stored client secret. The owner can enter the new one at ${page}`);
  if (status !== 200 || !body.access_token) throw new AppError(502, "provider_error", `${p.label} did not renew the access (HTTP ${status})`);
  if (await unchanged(env, s, t)) await putSecret(env, `oauth:${s.id}`, JSON.stringify({ refresh: body.refresh_token ?? t.refresh, access: body.access_token, access_until: now() + Number(body.expires_in ?? 0) * 1000 } satisfies Tokens));
  const limit = Number(body.refresh_token_expires_in ?? 0) * 1000, i = await info(env, s);
  if (i && (await unchanged(env, s, { ...t, refresh: body.refresh_token ?? t.refresh }))) await saveInfo(env, s, { ...i, limited: limit > 0, ...(limit ? { ends_at: now() + limit } : {}) });
  return body.access_token;
}

export function api(env: Env, s: Service): Api {
  const p = providerOf(s.id);
  return async (method, url, body) => {
    for (let fresh = false; ; fresh = true) {
      const token = await accessToken(env, p, s, fresh);
      let r: Response;
      try { r = await outbound(url, { method, redirect: "manual", headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
      catch (e) { if (e instanceof AppError) throw e; throw new AppError(504, "provider_timeout", `${p.label} did not answer in time.${method !== "GET" ? " The action may still have happened: check before repeating it." : ""}`); }
      const answer = parse<any>(await readBody(r, 8_000_000), null);
      if (r.status === 200 && answer) return answer;
      if (method === "DELETE" && r.status === 204) return {};
      if (r.status === 401 && !fresh) continue;
      const x = p.explain(r.status, answer);
      throw x ? new AppError(x.status, x.code, x.message) : new AppError(502, "provider_error", `${p.label} answered with HTTP ${r.status}`);
    }
  };
}
/** Forces a real renewal and a real request with the new token. */
export async function renew(env: Env, s: Service): Promise<void> {
  await accessToken(env, providerOf(s.id), s, true);
  await s.account(api(env, s));
}
const CHECK_MS = 6 * 3600000, RETRY_MS = 1800000, WARN_MS = 3 * 86400000;
/**
 * Every six hours: renews each connection, so that problems show before an app needs it, and so that Google never
 * counts a token as unused. A temporary failure keeps the token and is tried again after half an hour.
 */
export async function monitor(env: Env): Promise<void> {
  for (const s of SERVICES) {
    const i = await info(env, s);
    if (!i?.connected_at || !(await getSecret(env, `oauth:${s.id}`))) continue;
    if (now() - (i.checked_at ?? 0) < (i.fails ? RETRY_MS : CHECK_MS)) continue;
    let result: Info;
    try { await renew(env, s); result = { checked_at: now(), renewed_at: now(), fails: 0, error: undefined }; }
    catch (e) {
      const fails = (i.fails ?? 0) + 1;
      result = { checked_at: now(), fails, error: (e as Error).message.slice(0, 600) };
      if (fails === 1) await audit(env, "monitor", "service_check", s.id, "error", e instanceof AppError ? e.code : "internal");
      if (fails === 3) await alert(env, `${s.label} has failed three checks in a row: ${result.error}`);
    }
    if (i.ends_at && i.ends_at - now() < WARN_MS && now() - (i.warned_at ?? 0) > 86400000) {
      result.warned_at = now();
      await audit(env, "monitor", "access_ending", s.id, "warning", new Date(i.ends_at).toISOString());
      await alert(env, `${s.label} access ends on ${new Date(i.ends_at).toISOString().slice(0, 16).replace("T", " ")} UTC. Reconnect at ${env.PUBLIC_ORIGIN}/connect/${providerOf(s.id).id}`);
    }
    // A reconnection during the check wrote newer facts, which stay.
    const latest = await info(env, s);
    if (latest?.connected_at === i.connected_at) await saveInfo(env, s, { ...latest, ...result });
  }
}
/** For the dashboard. */
export const summary = (env: Env) => Promise.all(SERVICES.map(async (s) => { const i = await info(env, s); return { id: s.id, label: s.label, connected: !!i?.connected_at && !!(await getSecret(env, `oauth:${s.id}`)), problem: i?.error, ends_at: i?.ends_at, page: `/connect/${providerOf(s.id).id}` }; }));

/** Clears an old error once a call works again. */
export async function verified(env: Env, s: Service): Promise<void> {
  const i = await info(env, s);
  if (i && (i.error || !i.account)) await saveInfo(env, s, { ...i, error: undefined, account: i.account ?? (await s.account(api(env, s))) });
}
