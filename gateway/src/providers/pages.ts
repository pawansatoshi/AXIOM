import { AppError, type Env } from "../types";
import { getSecret, getSetting, readBody, safeEqual } from "../util";
import { session, type Session } from "../auth";
import { esc, page } from "../html";
import { PROVIDERS, api, callbackUrl, disconnect, finish, getClient, info, saveClient, start } from "./connect";
import { decide, openApprovals } from "./index";
import { age, mediaKit, youtube } from "./youtube";
import type { Provider } from "./types";

// Plain server pages: they work on any phone, and also before the Google engine is installed.
const go = (to: string) => new Response(null, { status: 303, headers: { location: to, "cache-control": "no-store" } });
const signIn = (path: string) => go(`/login?next=${encodeURIComponent(path)}`);
const csrfField = (s: Session) => `<input type="hidden" name="csrf" value="${esc(s.csrf)}">`;
const when = (t: number) => new Date(t).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
async function formOf(req: Request, s: Session): Promise<URLSearchParams> {
  const f = new URLSearchParams(await readBody(req, 10_000));
  if (!(await safeEqual(f.get("csrf") ?? "", s.csrf))) throw new AppError(403, "csrf", "Security check failed. Reload the page.");
  return f;
}

export async function providerPages(env: Env, req: Request, url: URL): Promise<Response | null> {
  const [, , pid, action = ""] = url.pathname.split("/");
  const p = PROVIDERS.find((x) => x.id === pid);
  if (!p) return null;
  const home = `/connect/${p.id}`;
  const s = await session(env, req);
  if (!s) return action === "callback" ? page("Please sign in first", `<p>The sign-in came back to a browser where the workspace is not open. Open the workspace in this browser and connect again.</p><p><a class="button" href="/login?next=${home}">Sign in</a></p>`, 401) : signIn(home);
  if (req.method === "GET") {
    if (!action) return overview(env, p, s, url.searchParams.get("done"));
    // A link and not a form, because browsers apply the page's form rules to every redirect that follows.
    const svc = p.services.find((x) => x.id === url.searchParams.get("service"));
    if (action === "start" && svc) return go(await start(env, p, svc, s.csrf));
    if (action === "callback") return go(`${home}?done=${(await finish(env, p, url.searchParams, s.csrf)).id}`);
  }
  if (req.method === "POST") {
    const f = await formOf(req, s), svc = p.services.find((x) => x.id === f.get("service"));
    if (action === "client") { await saveClient(env, p, (f.get("client_id") ?? "").trim(), (f.get("client_secret") ?? "").trim()); return go(`${home}?done=client`); }
    if (action === "disconnect" && svc) { await disconnect(env, p, svc); return go(home); }
  }
  return null;
}

async function overview(env: Env, p: Provider, s: Session, done: string | null): Promise<Response> {
  const client = await getClient(env, p);
  const cards = await Promise.all(p.services.map(async (x) => {
    const i = await info(env, x), on = !!(await getSecret(env, `oauth:${x.id}`));
    const off = `<form method="post" action="/connect/${p.id}/disconnect">${csrfField(s)}<input type="hidden" name="service" value="${x.id}"><button class="danger">Disconnect</button></form>`;
    return `<section class="card"><h2>${x.label}</h2>${on ? `<p class="state">Connected${i?.account ? `: ${esc(i.account)}` : ""}</p>` : `<p>${x.why}</p>`}
${i?.error ? `<p class="err">${esc(i.error)}</p>` : ""}
${on && i?.ends_at ? `<p class="err">Google ends this access on ${when(i.ends_at)}, because your app is still in testing. Publish the app under Audience in Google Cloud, then reconnect.</p>` : ""}
${client ? `<div class="row"><a class="button" href="/connect/${p.id}/start?service=${x.id}">${on ? "Reconnect" : `Connect ${x.label}`}</a>${on ? off : ""}</div>` : ""}
${on && x.id === "youtube" ? `<p><a href="/connect/youtube/media-kit">Open your media kit</a></p>` : ""}</section>`;
  }));
  const waiting = (await openApprovals(env)).length;
  const save = `<form method="post" action="/connect/${p.id}/client">${csrfField(s)}
<label class="field"><span>Client ID</span><input type="text" name="client_id" value="${esc(client?.id ?? "")}" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>
<label class="field"><span>Client secret</span><input type="password" name="client_secret" autocomplete="off" required></label><button>Save</button></form>
<p class="soft">Stored encrypted. It is never shown again and never given to an AI app.</p>`;
  const steps = `<ol class="steps"><li>Open <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noopener">your OAuth clients</a> and choose your existing project, then your <b>Web application</b> client.</li>
<li>Under Authorized redirect URIs, add this address exactly:<pre class="code">${esc(callbackUrl(env, p))}</pre></li>
<li>Tap <b>Add secret</b> and copy the new secret. It is shown only once. Save the client.</li><li>Enter the client ID and the new secret here.</li></ol>`;
  return page("Connect Google", `${done === "client" ? `<p class="state">Saved. Now connect YouTube and Gmail.</p>` : done ? `<p class="state">Sign-in finished.</p>` : ""}
${waiting ? `<a class="button wide" href="/connect/approvals">Decide now (${waiting})</a>` : ""}
${client ? cards.join("") + `<details><summary>Replace the client secret</summary><p>Add a new secret in Google Cloud, save it here, check that YouTube and Gmail still work, then disable the old one in Google Cloud.</p>${save}</details>` : `<section class="card"><h2>1. Your Google client</h2>${steps}${save}</section>${cards.join("")}`}
<section class="card"><h2>Connect an AI app</h2><p>Add this address as a custom connector or MCP server in Claude or ChatGPT, then sign in:</p><pre class="code">${esc(env.PUBLIC_ORIGIN)}/mcp</pre></section>
<p><a href="/">Workspace</a> · <a href="/connect/approvals">Approvals</a></p>`);
}

export async function approvalsPage(env: Env, req: Request): Promise<Response> {
  const s = await session(env, req);
  if (!s) return signIn("/connect/approvals");
  let note = "";
  if (req.method === "POST") {
    const f = await formOf(req, s);
    try { note = `<p class="state">${await decide(env, f.get("id") ?? "", f.get("decision") === "approve")}</p>`; }
    catch (e) { if (!(e instanceof AppError)) throw e; note = `<p class="err">${esc(e.message)}</p>`; }
  } else if (req.method !== "GET") return new Response(null, { status: 405 });
  const open = await openApprovals(env);
  return page("Approvals", `${note}${open.map((a) => `<section class="card"><h2>${esc(a.preview.summary)}</h2><p class="soft">Asked by ${esc(a.by_name)}, ${when(a.created_at)}</p>
${a.preview.details.map(([k, v]) => `<p><span class="soft">${esc(k)}</span></p><p class="text">${esc(v)}</p>`).join("")}
<form method="post" action="/connect/approvals">${csrfField(s)}<input type="hidden" name="id" value="${esc(a.id)}"><div class="row"><button name="decision" value="approve">Approve and send</button><button class="quiet" name="decision" value="deny">Do not send</button></div></form></section>`).join("") || "<p>Nothing is waiting for you.</p>"}
${(await getSetting(env, "stopped")) ? `<p class="err">Emergency stop is active.</p>` : ""}<p><a href="/connect/google">Google connection</a></p>`);
}

/** The media kit as a page to print or save as PDF, or as a Markdown or CSV file. Only the signed-in owner can open it. */
export async function mediaKitFile(env: Env, req: Request, url: URL): Promise<Response> {
  if (!(await session(env, req))) return signIn("/connect/youtube/media-kit");
  const days = Math.min(3650, Math.max(1, Math.trunc(Number(url.searchParams.get("days"))) || 90)), format = url.searchParams.get("format");
  const k = await mediaKit(api(env, youtube), { days });
  const file = (body: string, type: string, ext: string) => new Response(body, { headers: { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", "content-disposition": `attachment; filename="media-kit-${k.period.end}.${ext}"` } });
  if (format === "md") return file(k.markdown, "text/markdown", "md");
  if (format === "csv") {
    // A leading = + - @ would run as a formula in a spreadsheet.
    const c = (v: unknown) => { const t = String(v); return `"${(typeof v === "string" && /^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`; };
    const rows: unknown[][] = [["section", "name", "value", "percent"], ...k.countries.map((x) => ["country", x.country, x.views, x.percent_of_views]), ...k.age_groups.map((x: any) => ["age", age(x.ageGroup), "", x.percent]),
      ...k.genders.map((x: any) => ["gender", x.gender, "", x.percent]), ...k.devices.map((x) => ["device", x.device, x.views, x.percent_of_views]), ...k.top_videos.map((x: any) => ["video", x.title, x.views, ""])];
    return file(rows.map((r) => r.map(c).join(",")).join("\r\n"), "text/csv", "csv");
  }
  const n = (v: unknown) => Number(v ?? 0).toLocaleString("en-US");
  const facts = (rows: [string, string][]) => rows.map(([a, b]) => `<div class="fact"><span>${esc(a)}</span><b>${esc(b)}</b></div>`).join("") || `<p class="soft">No data for this period.</p>`;
  const card = (t: string, rows: [string, string][]) => `<section class="card"><h2>${t}</h2>${facts(rows)}</section>`;
  return page(k.channel.title, `<p><a href="${esc(k.channel.url)}">${esc(k.channel.url)}</a></p>
${card("Channel", [["Subscribers", k.channel.subscribers === null ? "hidden" : n(k.channel.subscribers)], ["Lifetime views", n(k.channel.views)], ["Videos", n(k.channel.videos)], ...(k.latest_uploads ? [[`Median views, latest ${k.latest_uploads.videos} uploads`, n(k.latest_uploads.median_views)] as [string, string]] : [])])}
${card(`${k.period.start} to ${k.period.end}`, [["Views", n(k.totals.views)], ["Watch time", `${n(Math.round((k.totals.estimatedMinutesWatched ?? 0) / 60))} hours`], ["New subscribers", n(k.totals.subscribersGained)]])}
${card("Audience countries", k.countries.map((x) => [x.country, `${x.percent_of_views}%`]))}${card("Age", k.age_groups.map((x: any) => [age(x.ageGroup), `${x.percent}%`]))}${card("Gender", k.genders.map((x: any) => [x.gender, `${x.percent}%`]))}${card("Devices", k.devices.map((x) => [x.device.toLowerCase().replace(/_/g, " "), `${x.percent_of_views}%`]))}
${card("Top videos", k.top_videos.map((x: any) => [x.title, `${n(x.views)} views`]))}
<p class="soft">${k.notes.map(esc).join(" ")} Generated ${esc(k.generated.slice(0, 10))}.</p>
<p><a href="?days=${days}&amp;format=md">Markdown</a> · <a href="?days=${days}&amp;format=csv">CSV</a> · <a href="?days=28">28 days</a> · <a href="?days=90">90 days</a> · <a href="?days=365">1 year</a></p>`);
}

// Google asks for a public home page and privacy page before an OAuth app can leave testing.
export const about = (env: Env) => page("AXIOM", `<p>AXIOM is a private workspace that connects its owner's own accounts to the AI apps that the owner chooses. It is used by one person and is not offered to the public.</p>
<p>With the owner's consent it reads YouTube channel statistics, reads Gmail, and writes Gmail drafts. An email is sent only after the owner approves it.</p><p><a href="${env.PUBLIC_ORIGIN}/privacy">Privacy</a></p>`);
export const privacy = (_env: Env) => page("AXIOM privacy", `<p>AXIOM is used only by its owner, with the owner's own accounts.</p>
<h2>What it uses</h2><p>YouTube channel, video and audience statistics (read only). Gmail messages and drafts, to search, read, draft and, after approval, send mail.</p>
<h2>Where it goes</h2><p>Data is fetched when the owner or an AI app the owner has allowed asks for it, and is returned to that app. AI apps handle it under their own terms. AXIOM keeps no copy of mail or statistics, except the text of an email that waits for approval, which is encrypted and deleted after the decision. Data is not sold, used for advertising, or used by AXIOM to train AI models.</p>
<h2>What is stored</h2><p>Encrypted access tokens, and a log of which app used which tool and when, without the content.</p>
<h2>Google user data</h2><p>AXIOM's use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
<h2>Removing access</h2><p>The owner can disconnect a service in AXIOM, or remove it at <a href="https://myaccount.google.com/connections">myaccount.google.com/connections</a>. Questions go to the support address on Google's consent page.</p>`);
