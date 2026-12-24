import { AppError, type Env, type Json } from "./types";
import { day, nextUtcMidnight, now } from "./util";

/**
 * Workers AI inside its free daily allocation of 10,000 neurons. On the Workers Free plan Cloudflare
 * refuses calls beyond it, so nothing can be billed. This cap stops earlier and leaves room for the
 * owner's other Workers. Prices are USD per million tokens; one neuron is 0.000011 USD.
 */
const MODELS = {
  small: { id: "@cf/google/gemma-4-26b-a4b-it", in: 0.1, out: 0.3 },
  large: { id: "@cf/openai/gpt-oss-120b", in: 0.35, out: 0.75 },
} as const;
const DAILY_NEURONS = 7000;
const neurons = (m: { in: number; out: number }, i: number, o: number) => (i * m.in + o * m.out) / 1e6 / 0.000011;
const add = (env: Env, units: number, requests: number) =>
  env.DB.prepare("INSERT INTO usage VALUES ('cloudflare',?1,?3,?2) ON CONFLICT(provider,day) DO UPDATE SET units=max(0,units+?2), requests=requests+?3 RETURNING units").bind(day(), units, requests).first<number>("units");

export async function runModel(env: Env, b: Json) {
  if (!env.AI) throw new AppError(424, "not_connected", "Workers AI is not bound");
  const m = MODELS[b.tier === "large" ? "large" : "small"];
  const messages = b.messages;
  if (!Array.isArray(messages) || !messages.length || messages.some((x: any) => typeof x?.content !== "string" || !["system", "user", "assistant"].includes(x.role))) throw new AppError(400, "invalid_arguments", "messages is required");
  const max = Math.min(4000, Math.max(16, Number(b.max_tokens) || 1000));
  const chars = messages.reduce((n: number, x: any) => n + x.content.length, 0);
  // Without JSON mode, gpt-oss answers a prompt about tools with a native tool call, which Workers AI drops as an empty text.
  // Reserve the worst case first, then give back what was not used.
  const reserve = neurons(m, chars / 2.5, max);
  const total = (await add(env, reserve, 1)) ?? 0;
  const pause = (at: number) => new AppError(429, "quota_exhausted", "The free Workers AI allocation for today is used up", { resume_at: at });
  if (total > DAILY_NEURONS) { await add(env, -reserve, 0); throw pause(nextUtcMidnight()); }
  let r: any;
  try { r = await env.AI.run(m.id as any, { messages, max_tokens: max, ...(b.json ? { response_format: { type: "json_object" } } : {}) } as any); }
  catch (e) {
    await add(env, -reserve, 0);
    const msg = String((e as Error).message ?? e);
    // Cloudflare refused below 7,000 on 2026-12-24, 20 minutes after its reset. When it frees units again is its own
    // decision, so ask again later instead of giving up the whole day. A refused request costs nothing.
    if (/3036|4006|daily free allocation|neurons/i.test(msg)) throw pause(Math.min(nextUtcMidnight(), now() + 2 * 3600_000));
    if (/3040|capacity|429/i.test(msg)) throw new AppError(429, "provider_busy", "Workers AI is busy", { resume_at: now() + 120000 });
    throw new AppError(502, "provider_error", msg.slice(0, 200));
  }
  const out = r?.response ?? r?.choices?.[0]?.message?.content ?? "";
  const i = r?.usage?.prompt_tokens ?? Math.ceil(chars / 4), o = r?.usage?.completion_tokens ?? Math.ceil(String(out).length / 4);
  await add(env, neurons(m, i, o) - reserve, 0);
  return { text: typeof out === "string" ? out : JSON.stringify(out), model: m.id, tokens_in: i, tokens_out: o };
}
export async function aiUsage(env: Env) {
  const r = await env.DB.prepare("SELECT requests,units FROM usage WHERE provider='cloudflare' AND day=?").bind(day()).first<{ requests: number; units: number }>();
  return { requests: r?.requests ?? 0, neurons: Math.round(r?.units ?? 0), cap: DAILY_NEURONS, free_allocation: 10000, resets: new Date(nextUtcMidnight()).toISOString() };
}
