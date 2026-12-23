import { AppError } from "./types";
import { readBody } from "./util";

/** The gateway itself talks to these fixed hosts: the engine, GitHub, Telegram, and the APIs of connected providers, none of which can be billed. Everything else happens in the Google engine, which has its own allowlist. */
const HOSTS = new Set(["script.google.com", "api.github.com", "api.telegram.org", "token.actions.githubusercontent.com",
  "oauth2.googleapis.com", "youtube.googleapis.com", "youtubeanalytics.googleapis.com", "gmail.googleapis.com"]);
export async function outbound(url: string, init: RequestInit = {}, timeoutMs = 25000): Promise<Response> {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.port || u.username || !HOSTS.has(u.hostname)) throw new AppError(403, "zero_cost_policy", `${u.hostname} is not on the allowlist`);
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

/** Fetches a public JSON document named by an OAuth client. No credentials, no redirects, public https names only. */
export async function publicJson(url: string): Promise<any> {
  const u = new URL(url);
  const h = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.port || u.username || !/\.[a-z][a-z0-9-]+$/.test(h) || /(^|\.)(localhost|local|internal|lan|home|arpa|onion|test)$/.test(h))
    throw new AppError(400, "invalid_client", "The client id is not a public https address");
  const r = await fetch(u.href, { redirect: "manual", headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  if (r.status !== 200) throw new AppError(400, "invalid_client", "The client metadata document could not be read");
  try { return JSON.parse(await readBody(r, 20_000)); } catch { throw new AppError(400, "invalid_client", "The client metadata document is not valid JSON"); }
}
