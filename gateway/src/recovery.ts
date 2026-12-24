import relay from "./relay.txt";
import { AppError, type Env } from "./types";
import { session } from "./auth";
import { recovery } from "./engine";
import { audit } from "./util";
import { esc, page } from "./html";
import { csrfField, formOf, signIn, when } from "./providers/pages";

declare const RELAY_SHA: string;
/** The relay itself, so that another host can fetch the exact version this gateway was built with. The name is its hash. */
export const relayFile = (path: string): Response => path === `/relay/${RELAY_SHA}.mjs` ? new Response(relay, { headers: { "content-type": "text/javascript; charset=utf-8" } }) : new Response("Not found", { status: 404 });

const ROLE: Record<string, string> = { owner: "Me: also approve, stop and resume", agent: "An AI app: can work", reader: "Only reading" };

/** Where the owner creates the keys that work when this gateway does not. A key is shown once and kept only by the engine. */
export async function recoveryPage(env: Env, req: Request): Promise<Response> {
  const s = await session(env, req);
  if (!s) return signIn("/connect/recovery");
  if (req.method !== "GET" && req.method !== "POST") return new Response(null, { status: 405 });
  let note = "";
  if (req.method === "POST") {
    const f = await formOf(req, s);
    try {
      if (f.get("action") === "remove") {
        await recovery(env, "remove", { id: f.get("id") ?? "" });
        await audit(env, "owner", "recovery_key_removed", f.get("id") ?? "");
        note = `<p class="state">The key is removed.</p>`;
      } else {
        const k = await recovery(env, "create", { name: (f.get("name") ?? "").trim() || "My phone", role: f.get("role"), days: Number(f.get("days")) });
        await audit(env, "owner", "recovery_key_created", k.name, "ok", k.role);
        note = `<section class="card"><h2>Your new key</h2><p>Copy it now and keep it in your password manager. It is not shown again, and AXIOM cannot recover it. Anyone who has it can use AXIOM with the access you chose.</p><p class="code">${esc(k.token)}</p></section>`;
      }
    } catch (e) { if (!(e instanceof AppError)) throw e; note = `<p class="err">${esc(e.message)}</p>`; }
  }
  const { keys } = await recovery(env, "list");
  const at = env.FALLBACK_ORIGIN;
  return page("Emergency access", `<p>If this address stops working, open the second address and enter an emergency key. It reaches your Google engine directly, without Cloudflare.</p>
${at ? `<p><a class="button" href="${esc(at)}" rel="noopener">Open the second address</a></p><p class="soft">Save it now: ${esc(at)}</p>` : `<p class="err">No second address is set up yet.</p>`}${note}
${(keys as any[]).map((k) => `<section class="card"><h2>${esc(k.name)}</h2><p class="soft">${esc(ROLE[k.role] ?? k.role)}. Valid until ${when(Date.parse(k.expires))}. ${k.used ? `Last used ${when(Date.parse(k.used))}.` : "Never used."}</p><form method="post">${csrfField(s)}<input type="hidden" name="action" value="remove"><input type="hidden" name="id" value="${esc(k.id)}"><button class="danger">Remove</button></form></section>`).join("")}
<section class="card"><h2>Create a key</h2><form method="post">${csrfField(s)}<label class="field"><span>Name</span><input type="text" name="name" maxlength="60" placeholder="My phone"></label>
<label class="field"><span>For</span><select name="role">${Object.entries(ROLE).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>
<label class="field"><span>Valid for</span><select name="days"><option value="180">180 days</option><option value="30">30 days</option><option value="365">1 year</option></select></label><button>Create</button></form></section><p><a href="/">Back</a></p>`);
}
