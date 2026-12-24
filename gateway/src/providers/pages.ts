import { AppError, type Env } from "../types";
import { getSecret, getSetting, readBody, safeEqual, setSetting } from "../util";
import { session, type Session } from "../auth";
import { esc, page } from "../html";
import { PROVIDERS, api, callbackUrl, disconnect, finish, getClient, info, saveClient, start } from "./connect";
import { decide, openApprovals } from "./index";
import { age, mediaKit, youtube } from "./youtube";
import type { Provider } from "./types";

// Plain server pages: they work on any phone, and also before the Google engine is installed.
const go = (to: string) => new Response(null, { status: 303, headers: { location: to, "cache-control": "no-store" } });
export const signIn = (path: string) => go(`/login?next=${encodeURIComponent(path)}`);
export const csrfField = (s: Session) => `<input type="hidden" name="csrf" value="${esc(s.csrf)}">`;
export const when = (t: number) => new Date(t).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
export async function formOf(req: Request, s: Session): Promise<URLSearchParams> {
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
    if (action === "proof") {
      const v = (f.get("proof") ?? "").trim(), t = /content="([\w-]{20,100})"/.exec(v)?.[1] ?? /(google[\w-]{8,60}\.html)/.exec(v)?.[1] ?? /^[\w-]{20,100}$/.exec(v)?.[0];
      if (!t) throw new AppError(400, "invalid_arguments", "Paste the HTML tag or the file name that Search Console shows");
      await setSetting(env, "site_proof", t);
      return go(`${home}?done=proof#permanent`);
    }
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
${on ? (i?.ends_at ? `<p class="err">Google ends this access on ${when(i.ends_at)}, because the app was in testing when you connected. <a href="#permanent">Make it permanent</a></p>` : `<p class="soft">This access has no end date.${i?.renewed_at ? ` Last renewed ${when(i.renewed_at)}.` : ""}</p>`) : ""}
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
  const secretAt = (await env.DB.prepare("SELECT updated_at FROM secrets WHERE name=?").bind(`client:${p.id}`).first<number>("updated_at")) ?? 0;
  const temporary = (await Promise.all(p.services.map((x) => info(env, x)))).some((i) => i?.ends_at);
  const at = (x: string) => `https://console.cloud.google.com/auth/${x}?project=${esc(client?.id.split("-")[0] ?? "")}`;
  const value = (label: string, v: string) => `<p><span class="soft">${label}</span></p><pre class="code">${esc(v)}</pre>`;
  const permanent = client ? `<details id="permanent"${temporary || done === "proof" ? " open" : ""}><summary>Make the access permanent</summary><ol class="steps">
<li>Open <a href="${at("branding")}" target="_blank" rel="noopener">Branding</a>. Fill in the app name AXIOM, your support email and your contact email. Add the authorized domain first, then the three links, and save.${value("Authorized domain", new URL(env.PUBLIC_ORIGIN).host.split(".").slice(-3).join("."))}${value("Home page", `${env.PUBLIC_ORIGIN}/about`)}${value("Privacy policy", `${env.PUBLIC_ORIGIN}/privacy`)}${value("Terms of service", `${env.PUBLIC_ORIGIN}/terms`)}</li>
<li>Open <a href="${at("audience")}" target="_blank" rel="noopener">Audience</a>, tap <b>Publish app</b> and confirm. The status must say “In production”.</li>
<li>Come back here and tap Reconnect for YouTube, then for Gmail. This page must then say “This access has no end date”.</li></ol>
<p>Google's Verification Center keeps saying “not verified”. An app that only you use does not need verification.</p><p>Optional: to show Google Search that this site is yours, in <a href="https://search.google.com/search-console/welcome" target="_blank" rel="noopener">Search Console</a> choose URL prefix, enter ${esc(env.PUBLIC_ORIGIN)}/ and choose HTML tag. Paste the tag here, then tap Verify there.</p>
<form method="post" action="${`/connect/${p.id}/proof`}">${csrfField(s)}<label class="field"><span>HTML tag from Search Console</span><input type="text" name="proof" autocomplete="off" autocapitalize="off"></label><button class="quiet">Save</button></form></details>` : "";
  return page("Connect Google", `${done === "client" ? `<p class="state">Saved. Now connect YouTube and Gmail.</p>` : done === "proof" ? `<p class="state">Saved. Now tap Verify in Search Console.</p>` : done ? `<p class="state">Sign-in finished.</p>` : ""}
${waiting ? `<a class="button wide" href="/connect/approvals">Decide now (${waiting})</a>` : ""}
${client ? cards.join("") + permanent + `<details id="secret"><summary>Replace the client secret</summary><p>AXIOM uses the secret that ends in <b>${esc(client.secret.slice(-4))}</b>, saved here on ${when(secretAt)}. Google shows the same last four characters.</p>
<ol class="steps"><li>Open <a href="https://console.cloud.google.com/auth/clients/${esc(client.id)}?project=${esc(client.id.split("-")[0]!)}" target="_blank" rel="noopener">your client in Google Cloud</a>.</li>
<li><b>If another secret is listed there</b> and it is the exposed one, tap <b>Disable</b> next to it. AXIOM does not use it.</li>
<li><b>If the exposed secret is the one ending in ${esc(client.secret.slice(-4))}</b>, tap <b>Add secret</b>, copy the new one and save it below. YouTube and Gmail stay connected. Then disable the old one.</li></ol>${save}</details>` : `<section class="card"><h2>1. Your Google client</h2>${steps}${save}</section>${cards.join("")}`}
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

// Public pages. Google asks for them before an OAuth app can leave testing. They must describe what the code really does:
// change them together with the services, the stored data and the log.
const UPDATED = "23 December 2026";
const LINKS = `<p><a href="/about">AXIOM</a> · <a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Service</a></p>`;
export const proofTag = async (env: Env) => { const t = await getSetting(env, "site_proof"); return t && !t.endsWith(".html") ? `<meta name="google-site-verification" content="${esc(t)}">` : ""; };
/** Google Search Console asks for this file. Only the name the owner entered is answered, otherwise anyone could claim this site. */
export async function siteProof(env: Env, name: string): Promise<Response> {
  if ((await getSetting(env, "site_proof")) !== name) throw new AppError(404, "not_found", "Not found");
  return new Response(`google-site-verification: ${name}`, { headers: { "content-type": "text/html; charset=utf-8" } });
}
export const about = async (env: Env) => page("AXIOM", `<p>AXIOM is a private workspace that connects its owner's own Google accounts to the AI apps that the owner chooses, such as ChatGPT and Claude.</p>
<section class="card"><h2>What it does</h2><ul><li>Reads YouTube channel, video and audience statistics, and turns them into a media kit.</li><li>Searches and reads the owner's Gmail, and writes drafts.</li><li>Sends an email only after the owner has seen and approved that exact email.</li><li>Keeps the owner's tasks, notes and backups in the owner's Google Drive.</li></ul></section>
<section class="card"><h2>Who can use it</h2><p>AXIOM is run by one person for their own accounts. There is no public sign-up.</p></section>
<section class="card"><h2>How Google data is used</h2><p>Only to do what the owner asks. The <a href="/privacy">Privacy Policy</a> lists each permission, what is stored and how to remove access.</p></section>${LINKS}<p><a href="/">Owner sign-in</a></p>`, 200, "", "", await proofTag(env));

export const privacy = async (env: Env) => page("AXIOM Privacy Policy", `<p class="soft">Last updated ${UPDATED}</p>
<p>AXIOM is a private workspace at ${esc(new URL(env.PUBLIC_ORIGIN).host)}. One person, the owner, runs it and uses it with their own accounts. This policy explains what it does with data from Google and other services.</p>
<h2>Google data it accesses</h2>
<ul><li><b>YouTube</b> (youtube.readonly, yt-analytics.readonly): channel details, video details, and statistics such as views, countries, age groups, gender and devices. These are totals and never name a viewer.</li>
<li><b>Gmail</b> (gmail.readonly, gmail.compose): messages and drafts, to search and read mail, write drafts, and send a draft after the owner approves it.</li>
<li><b>Google Drive, Apps Script and Cloud</b>: a separate script in the owner's own Google account stores workspace files that it created itself, runs scheduled tasks, and reads which Cloud projects and services exist.</li></ul>
<p>AXIOM uses YouTube API Services. By using them you are also covered by the <a href="https://policies.google.com/privacy">Google Privacy Policy</a>.</p>
<h2>How it is used</h2><p>Data is fetched when the owner, or an AI app that the owner allowed, asks for it. It is used only to answer that request. It is not sold, not used for advertising, not used to judge creditworthiness, and not used by AXIOM to train AI models. No other person reads it.</p>
<h2>Who receives it</h2><p>The answer goes to the AI app that asked, for example ChatGPT by OpenAI or Claude by Anthropic. The owner chooses which apps may connect, and separately for each app whether it may use YouTube, read Gmail or write drafts. Those apps handle the data under their own terms. The service, its database and its background AI tasks run on Cloudflare. If the owner connects GitHub or Telegram, project files and notices go there. No one else receives data, unless the law requires it.</p>
<h2>What is stored</h2>
<ul><li>Google access and refresh tokens and the OAuth client secret, encrypted with AES-256-GCM.</li>
<li>The name of the connected YouTube channel and the address of the connected mailbox, and when each connection was made and checked.</li>
<li>The text of an email that waits for approval, encrypted. It is deleted after the decision, or within about a day after the request expires. A record of the decision, without the text, is kept for about 90 days.</li>
<li>A log of which app used which tool and when, without content, kept for about 180 days.</li>
<li>Whatever the owner or an allowed app chooses to save as a note, task or file. This is kept in the owner's Google Drive until it is deleted there.</li></ul>
<p>Mail and YouTube statistics are otherwise not stored.</p>
<h2>Security</h2><p>All connections are encrypted. Each app has its own identity, which the owner can remove at any time. Emails cannot be sent by an app without the owner's approval.</p>
<h2>Google Limited Use</h2><p>AXIOM's use and transfer to any other app of information received from Google APIs will adhere to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
<h2>Removing access and data</h2><p>Disconnecting a service in AXIOM deletes its token at once. Access can also be removed in the <a href="https://myaccount.google.com/connections">Google Account settings</a>. Deleting the workspace deletes everything it stores.</p>
<h2>Cookies</h2><p>One cookie keeps the owner signed in. There are no tracking or advertising cookies.</p>
<h2>Changes and contact</h2><p>Changes are published on this page with a new date. Questions go to the support address shown on Google's consent screen for AXIOM.</p>${LINKS}`);

export const terms = async (env: Env) => page("AXIOM Terms of Service", `<p class="soft">Last updated ${UPDATED}</p>
<p>These terms apply to the use of AXIOM at ${esc(new URL(env.PUBLIC_ORIGIN).host)}.</p>
<h2>Who may use it</h2><p>AXIOM is a private service, run by its owner for their own accounts. Only the owner, and apps the owner has allowed, may use it. There is no public offer, no price and no subscription.</p>
<h2>What it does</h2><p>It passes requests from allowed AI apps to services the owner has connected, such as YouTube and Gmail, and returns the answers. It sends an email only after the owner approves it.</p>
<h2>Rules</h2><p>Do not try to get in without permission, get around its limits or approvals, disturb it, or use it to break the law or to send unwanted mail.</p>
<h2>Services of others</h2><p>AXIOM uses YouTube API Services. By using its YouTube features you agree to the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>. Gmail and other Google services are covered by the <a href="https://policies.google.com/terms">Google Terms of Service</a>. The AI apps have their own terms. AXIOM is not made or endorsed by Google, OpenAI or Anthropic.</p>
<h2>AI answers</h2><p>AI apps can make mistakes. Check important numbers, and read every email before you approve it.</p>
<h2>No guarantee</h2><p>AXIOM is provided as it is. It may be changed, interrupted or ended at any time. As far as the law allows, its owner is not liable for losses that come from using it.</p>
<h2>Ending use</h2><p>The owner can remove any app or connection at any time. The <a href="/privacy">Privacy Policy</a> explains what is deleted.</p>
<h2>Changes and contact</h2><p>Changes are published on this page with a new date. Questions go to the support address shown on Google's consent screen for AXIOM.</p>${LINKS}`);
