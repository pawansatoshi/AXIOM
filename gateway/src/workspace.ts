import { runHoldoutBenchmark, runLocalIntel } from "../../shared/intel.js";
import { AppError, type Env } from "./types";
import { json, now, random, readJson } from "./util";

// Unified production workspace API: durable D1 + FTS5 conversations, tombstones to prevent
// deleted-chat resurrection, versioned secret-filtered memory, mistake journal / lessons,
// shared deterministic STEM/education intelligence, holdout benchmark, and zero-cost
// privacy-aware provider router (Cloudflare AI optional, never mandatory).

const SECRET_PATTERNS = [
  /\b(?:sk|rk|pk)_[a-zA-Z0-9_-]{16,}\b/,
  /\bsk-[a-zA-Z0-9_-]{16,}\b/,
  /\buaw_[a-zA-Z0-9_-]{16,}\b/,
  /\buat_[a-zA-Z0-9_-]{16,}\b/,
  /\bgh[pousr]_[a-zA-Z0-9]{16,}\b/,
  /\bgithub_pat_[a-zA-Z0-9_]{16,}\b/,
  /\bAIza[a-zA-Z0-9_-]{20,}\b/,
  /\bgsk_[a-zA-Z0-9]{16,}\b/,
  /\bya29\.[a-zA-Z0-9._-]{20,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

const SENSITIVE_PERSONAL = /\b(?:aadhaar|pan\s+card|passport\s+number|bank\s+account|ifsc|routing\s+number|tax\s+return|itr-\d|salary\s+slip|ssn|credit\s+card|cvv)\b/i;

export const containsSecret = (text: string): boolean => SECRET_PATTERNS.some((re) => re.test(text));
export const isEngineeringSafe = (text: string): boolean => !containsSecret(text) && !SENSITIVE_PERSONAL.test(text);

const makeId = (prefix: string) => `${prefix}_${random(10).replace(/[-_]/g, "x").slice(0, 16)}`;

let schemaReady = false;
export async function ensureWorkspaceSchema(db: D1Database): Promise<void> {
  if (schemaReady) return;
  const statements = [
    `CREATE TABLE IF NOT EXISTS ws_conversations (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, title TEXT NOT NULL, project TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT 'quick', archived INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1)`,
    `CREATE INDEX IF NOT EXISTS ws_conv_owner ON ws_conversations(owner_id, archived, updated_at DESC)`,
    `CREATE TABLE IF NOT EXISTS ws_tombstones (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, deleted_at INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT 'user_delete')`,
    `CREATE TABLE IF NOT EXISTS ws_messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, owner_id TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'chat', source TEXT NOT NULL DEFAULT 'user', idempotency_key TEXT, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS ws_msg_conv ON ws_messages(conversation_id, seq ASC)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS ws_msg_idem ON ws_messages(owner_id, idempotency_key) WHERE idempotency_key IS NOT NULL`,
    `CREATE VIRTUAL TABLE IF NOT EXISTS ws_messages_fts USING fts5(message_id UNINDEXED, conversation_id UNINDEXED, owner_id UNINDEXED, title, content, tokenize='unicode61')`,
    `CREATE TABLE IF NOT EXISTS ws_memories (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'general', version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(owner_id, key))`,
    `CREATE TABLE IF NOT EXISTS ws_lessons (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, title TEXT NOT NULL, root_cause TEXT NOT NULL, fix TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
  ];
  for (const sql of statements) await db.prepare(sql).run();
  schemaReady = true;
}

const VALID_MODES = new Set(["quick", "research", "coding", "team"]);

function buildFtsQuery(raw: string): string {
  const cleaned = String(raw || "").trim();
  if (!cleaned) return "";
  const tokens: string[] = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned))) {
    const piece = (m[1] || m[2] || "").replace(/"/g, " ").trim();
    if (piece) tokens.push(`"${piece}"`);
  }
  return tokens.slice(0, 12).join(" ");
}

export interface ProviderDef {
  id: string;
  label: string;
  privacy: "confidential" | "public";
  engineering_eligible: boolean;
  optional: boolean;
  cost: "free";
  daily_requests: number | null;
  priority: number;
  capabilities: string[];
}

export const PROVIDER_CATALOG: readonly ProviderDef[] = [
  { id: "local-deterministic", label: "AXIOM Local Engine (No AI)", privacy: "confidential", engineering_eligible: true, optional: false, cost: "free", daily_requests: null, priority: 0, capabilities: ["deterministic", "math", "science", "cron", "text"] },
  { id: "gemini", label: "Google Gemini API (Free Tier)", privacy: "public", engineering_eligible: true, optional: true, cost: "free", daily_requests: 250, priority: 1, capabilities: ["chat", "reasoning", "coding", "research"] },
  { id: "cloudflare", label: "Cloudflare Workers AI (Optional Free)", privacy: "confidential", engineering_eligible: true, optional: true, cost: "free", daily_requests: 300, priority: 2, capabilities: ["chat", "reasoning", "coding"] },
  { id: "groq", label: "Groq Free Tier", privacy: "public", engineering_eligible: true, optional: true, cost: "free", daily_requests: 1000, priority: 3, capabilities: ["chat", "coding"] },
  { id: "openrouter", label: "OpenRouter Free Models", privacy: "public", engineering_eligible: true, optional: true, cost: "free", daily_requests: 200, priority: 4, capabilities: ["chat", "research"] },
];

export function selectWorkspaceProvider(opts: {
  taskKind?: string;
  privacy?: "confidential" | "public";
  engineeringScope?: boolean;
  sampleText?: string;
  configured?: Record<string, boolean>;
  usage?: Record<string, { requests?: number; cooldown_until?: number }>;
  preferProvider?: string | null;
  nowMs?: number;
}) {
  const taskKind = opts.taskKind || "chat";
  const privacy = opts.privacy === "public" ? "public" : "confidential";
  const nowMs = opts.nowMs ?? now();
  const engSafe = opts.engineeringScope === true && (opts.sampleText === undefined || isEngineeringSafe(opts.sampleText));
  const configured = opts.configured || { "local-deterministic": true };
  const usage = opts.usage || {};

  const eligible = PROVIDER_CATALOG.filter((p) => {
    if (p.cost !== "free") return false;
    if (privacy !== "public" && p.privacy !== "confidential" && !(engSafe && p.engineering_eligible)) return false;
    if (taskKind !== "deterministic" && p.id === "local-deterministic") return false;
    if (taskKind !== "chat" && !p.capabilities.includes(taskKind)) return false;
    return true;
  }).sort((a, b) => {
    if (opts.preferProvider && a.id === opts.preferProvider) return -1;
    if (opts.preferProvider && b.id === opts.preferProvider) return 1;
    return a.priority - b.priority;
  });

  const skipped: { id: string; reason: string }[] = [];
  let earliestResume: number | null = null;
  for (const p of eligible) {
    const isReady = p.id === "local-deterministic" ? true : Boolean(configured[p.id]);
    if (!isReady) { skipped.push({ id: p.id, reason: "not_configured" }); continue; }
    const u = usage[p.id] || { requests: 0, cooldown_until: 0 };
    if ((u.cooldown_until || 0) > nowMs) {
      skipped.push({ id: p.id, reason: "cooldown" });
      earliestResume = earliestResume === null ? (u.cooldown_until as number) : Math.min(earliestResume, u.cooldown_until as number);
      continue;
    }
    if (p.daily_requests !== null && (u.requests || 0) >= p.daily_requests) {
      const d = new Date(nowMs);
      const nextMid = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
      skipped.push({ id: p.id, reason: "daily_cap_reached" });
      earliestResume = earliestResume === null ? nextMid : Math.min(earliestResume, nextMid);
      continue;
    }
    return {
      action: "route" as const,
      provider: p.id,
      privacy: p.privacy,
      scope: privacy === "public" ? "public" : engSafe ? "engineering" : "confidential",
      zero_cost_enforced: true,
      cloudflare_optional: true,
      skipped,
    };
  }

  return {
    action: "checkpoint_and_pause" as const,
    provider: null,
    scope: privacy === "public" ? "public" : engSafe ? "engineering" : "confidential",
    zero_cost_enforced: true,
    cloudflare_optional: true,
    reason: "No eligible free provider available without exceeding quota or privacy policy.",
    resume_at: earliestResume ? new Date(earliestResume).toISOString() : null,
    skipped,
  };
}

export async function workspaceRoutes(req: Request, env: Env, p: string, url: URL, ownerId = "owner"): Promise<Response> {
  await ensureWorkspaceSchema(env.DB);
  const db = env.DB;
  const method = req.method;

  if (p === "/api/workspace/intel" && method === "POST") {
    const b = await readJson(req, 8000);
    return json(runLocalIntel(b.query));
  }

  if (p === "/api/workspace/benchmark" && method === "POST") {
    return json(runHoldoutBenchmark());
  }

  if (p === "/api/workspace/providers" && method === "GET") {
    const configured: Record<string, boolean> = {
      "local-deterministic": true,
      cloudflare: Boolean(env.AI),
    };
    return json({
      cloudflare_optional: true,
      zero_cost_enforced: true,
      providers: PROVIDER_CATALOG.map((pr) => ({
        ...pr,
        configured: Boolean(configured[pr.id]),
        available: Boolean(configured[pr.id]),
      })),
    });
  }

  if (p === "/api/workspace/providers/route" && method === "POST") {
    const b = await readJson(req, 8000);
    return json(selectWorkspaceProvider({
      taskKind: typeof b.task_kind === "string" ? b.task_kind : "chat",
      privacy: b.privacy === "public" ? "public" : "confidential",
      engineeringScope: b.engineering_scope === true,
      sampleText: typeof b.sample_text === "string" ? b.sample_text : undefined,
      preferProvider: typeof b.prefer_provider === "string" ? b.prefer_provider : null,
      configured: { "local-deterministic": true, cloudflare: Boolean(env.AI) },
    }));
  }

  if (p === "/api/workspace/search" && method === "GET") {
    const q = url.searchParams.get("q") || "";
    const safeLimit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 25));
    const fromMs = url.searchParams.get("from") ? Date.parse(url.searchParams.get("from")!) : NaN;
    const toMs = url.searchParams.get("to") ? Date.parse(url.searchParams.get("to")!) : NaN;
    const totalChats = (await db.prepare("SELECT COUNT(*) AS n FROM ws_conversations WHERE owner_id=?").bind(ownerId).first<number>("n")) ?? 0;
    const totalMsgs = (await db.prepare("SELECT COUNT(*) AS n FROM ws_messages WHERE owner_id=?").bind(ownerId).first<number>("n")) ?? 0;
    const fts = buildFtsQuery(q);
    if (!fts) return json({ results: [], coverage: { total_conversations: totalChats, total_messages: totalMsgs, returned: 0, exhaustive: true, searched_at: new Date().toISOString() } });
    const where = ["ws_messages_fts MATCH ?", "m.owner_id = ?"];
    const params: unknown[] = [fts, ownerId];
    if (Number.isFinite(fromMs)) { where.push("m.created_at >= ?"); params.push(fromMs); }
    if (Number.isFinite(toMs)) { where.push("m.created_at <= ?"); params.push(toMs); }
    params.push(safeLimit);
    const { results } = await db.prepare(
      `SELECT m.id AS message_id, m.conversation_id, c.title, m.role, m.content, m.created_at, bm25(ws_messages_fts) AS rank
       FROM ws_messages_fts JOIN ws_messages m ON m.id = ws_messages_fts.message_id JOIN ws_conversations c ON c.id = m.conversation_id
       WHERE ${where.join(" AND ")} ORDER BY rank ASC, m.created_at DESC LIMIT ?`,
    ).bind(...params).all<any>();
    const rows = (results || []).map((r) => ({
      message_id: r.message_id,
      conversation_id: r.conversation_id,
      title: r.title,
      role: r.role,
      excerpt: String(r.content || "").slice(0, 240),
      created_at: r.created_at,
      deep_link: `/#chat/${r.conversation_id}`,
    }));
    return json({ results: rows, coverage: { total_conversations: totalChats, total_messages: totalMsgs, returned: rows.length, exhaustive: rows.length < safeLimit, searched_at: new Date().toISOString() } });
  }

  if (p === "/api/workspace/chats") {
    if (method === "GET") {
      const archived = url.searchParams.get("archived") === "1" ? 1 : 0;
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 50));
      const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
      const { results } = await db.prepare(
        "SELECT id, title, project, mode, archived, created_at, updated_at, revision FROM ws_conversations WHERE owner_id=? AND archived=? ORDER BY updated_at DESC LIMIT ? OFFSET ?",
      ).bind(ownerId, archived, limit, offset).all();
      const total = (await db.prepare("SELECT COUNT(*) AS n FROM ws_conversations WHERE owner_id=? AND archived=?").bind(ownerId, archived).first<number>("n")) ?? 0;
      return json({ conversations: results || [], total });
    }
    if (method === "POST") {
      const b = await readJson(req, 4000);
      const requestedId = typeof b.id === "string" && /^chat_[a-zA-Z0-9]{10,24}$/.test(b.id) ? b.id : makeId("chat");
      // Tombstone check prevents resurrection of deleted chats during offline retry or sync.
      const tomb = await db.prepare("SELECT id FROM ws_tombstones WHERE id=? AND owner_id=?").bind(requestedId, ownerId).first();
      if (tomb) throw new AppError(409, "conflict", "This conversation was deleted and cannot be recreated with the same ID.");
      const title = String(b.title || "New chat").trim().slice(0, 160) || "New chat";
      const project = String(b.project || "").trim().slice(0, 60);
      const mode = typeof b.mode === "string" && VALID_MODES.has(b.mode) ? b.mode : "quick";
      const ts = now();
      await db.prepare(
        "INSERT OR IGNORE INTO ws_conversations (id, owner_id, title, project, mode, archived, created_at, updated_at, revision) VALUES (?,?,?,?,?,0,?,?,1)",
      ).bind(requestedId, ownerId, title, project, mode, ts, ts).run();
      const conv = await db.prepare("SELECT id, title, project, mode, archived, created_at, updated_at, revision FROM ws_conversations WHERE id=? AND owner_id=?").bind(requestedId, ownerId).first();
      return json(conv, 201);
    }
  }

  const chatMatch = /^\/api\/workspace\/chats\/(chat_[a-zA-Z0-9]{10,24})(?:\/(messages|rename|archive|delete|export))?$/.exec(p);
  if (chatMatch) {
    const [, chatId, action] = chatMatch;
    if (!action && method === "GET") {
      const conv = await db.prepare("SELECT id, title, project, mode, archived, created_at, updated_at, revision FROM ws_conversations WHERE id=? AND owner_id=?").bind(chatId, ownerId).first();
      if (!conv) throw new AppError(404, "not_found", "Conversation not found");
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 100));
      const { results } = await db.prepare("SELECT id, seq, role, content, kind, source, created_at FROM ws_messages WHERE conversation_id=? AND owner_id=? ORDER BY seq ASC LIMIT ?").bind(chatId, ownerId, limit).all();
      return json({ ...conv, messages: results || [] });
    }
    if (action === "export" && method === "GET") {
      const conv = await db.prepare("SELECT id, title, project, mode, archived, created_at, updated_at, revision FROM ws_conversations WHERE id=? AND owner_id=?").bind(chatId, ownerId).first();
      if (!conv) throw new AppError(404, "not_found", "Conversation not found");
      const { results } = await db.prepare("SELECT id, seq, role, content, kind, source, created_at FROM ws_messages WHERE conversation_id=? AND owner_id=? ORDER BY seq ASC LIMIT 1000").bind(chatId, ownerId).all();
      return json({ format: "axiom-chat-export-v1", exported_at: new Date().toISOString(), contains_credentials: false, conversation: { ...conv, messages: results || [] } });
    }
    if (method !== "POST" || !action) throw new AppError(405, "method_not_allowed", "Method not allowed");
    const b = await readJson(req, 48_000);
    if (action === "messages") {
      const text = String(b.content || "").trim().slice(0, 40_000);
      if (!text) throw new AppError(400, "invalid_arguments", "Message cannot be empty");
      const conv = await db.prepare("SELECT id, title FROM ws_conversations WHERE id=? AND owner_id=?").bind(chatId, ownerId).first<{ id: string; title: string }>();
      if (!conv) throw new AppError(404, "not_found", "Conversation not found");
      const idem = typeof b.idempotency_key === "string" && b.idempotency_key.trim() ? b.idempotency_key.trim().slice(0, 100) : null;
      if (idem) {
        const existing = await db.prepare("SELECT id, seq, role, content, kind, source, created_at FROM ws_messages WHERE owner_id=? AND idempotency_key=?").bind(ownerId, idem).first();
        if (existing) return json({ user: existing, duplicate: true }, 200);
      }
      const seq = ((await db.prepare("SELECT COALESCE(MAX(seq),0) AS m FROM ws_messages WHERE conversation_id=? AND owner_id=?").bind(chatId, ownerId).first<number>("m")) ?? 0) + 1;
      const ts = now();
      const userId = makeId("msg");
      const nextTitle = conv.title === "New chat" ? (text.split("\n")[0] || text).slice(0, 80) : conv.title;
      const intel = runLocalIntel(text);
      const asstId = makeId("msg");
      await db.batch([
        db.prepare("INSERT INTO ws_messages (id, conversation_id, owner_id, seq, role, content, kind, source, idempotency_key, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(userId, chatId, ownerId, seq, "user", text, "chat", "user", idem, ts),
        db.prepare("INSERT INTO ws_messages_fts (message_id, conversation_id, owner_id, title, content) VALUES (?,?,?,?,?)").bind(userId, chatId, ownerId, nextTitle, text),
        db.prepare("INSERT INTO ws_messages (id, conversation_id, owner_id, seq, role, content, kind, source, idempotency_key, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(asstId, chatId, ownerId, seq + 1, "assistant", intel.answer, intel.kind, intel.source, null, ts + 1),
        db.prepare("INSERT INTO ws_messages_fts (message_id, conversation_id, owner_id, title, content) VALUES (?,?,?,?,?)").bind(asstId, chatId, ownerId, nextTitle, intel.answer),
        db.prepare("UPDATE ws_conversations SET title=?, updated_at=?, revision=revision+1 WHERE id=? AND owner_id=?").bind(nextTitle, ts + 1, chatId, ownerId),
      ]);
      return json({
        user: { id: userId, conversation_id: chatId, seq, role: "user", content: text, kind: "chat", source: "user", created_at: ts },
        assistant: { id: asstId, conversation_id: chatId, seq: seq + 1, role: "assistant", content: intel.answer, kind: intel.kind, source: intel.source, created_at: ts + 1 },
        intel,
      }, 201);
    }
    if (action === "rename") {
      const title = String(b.title || "").trim().slice(0, 160);
      if (!title) throw new AppError(400, "invalid_arguments", "Title is required");
      const upd = await db.prepare("UPDATE ws_conversations SET title=?, updated_at=?, revision=revision+1 WHERE id=? AND owner_id=? RETURNING id").bind(title, now(), chatId, ownerId).first();
      if (!upd) throw new AppError(404, "not_found", "Conversation not found");
      await db.prepare("UPDATE ws_messages_fts SET title=? WHERE conversation_id=? AND owner_id=?").bind(title, chatId, ownerId).run();
      return json({ id: chatId, title });
    }
    if (action === "archive") {
      const arch = b.archived ? 1 : 0;
      const upd = await db.prepare("UPDATE ws_conversations SET archived=?, updated_at=?, revision=revision+1 WHERE id=? AND owner_id=? RETURNING id").bind(arch, now(), chatId, ownerId).first();
      if (!upd) throw new AppError(404, "not_found", "Conversation not found");
      return json({ id: chatId, archived: arch });
    }
    if (action === "delete") {
      const owned = await db.prepare("SELECT id FROM ws_conversations WHERE id=? AND owner_id=?").bind(chatId, ownerId).first();
      if (!owned) throw new AppError(404, "not_found", "Conversation not found");
      await db.batch([
        db.prepare("DELETE FROM ws_messages_fts WHERE conversation_id=? AND owner_id=?").bind(chatId, ownerId),
        db.prepare("DELETE FROM ws_messages WHERE conversation_id=? AND owner_id=?").bind(chatId, ownerId),
        db.prepare("DELETE FROM ws_conversations WHERE id=? AND owner_id=?").bind(chatId, ownerId),
        db.prepare("INSERT OR REPLACE INTO ws_tombstones (id, owner_id, deleted_at, reason) VALUES (?,?,?,?)").bind(chatId, ownerId, now(), "user_delete"),
      ]);
      return json({ ok: true, id: chatId, tombstoned: true });
    }
  }

  if (p === "/api/workspace/memories" || p === "/api/workspace/memories/delete") {
    if (p === "/api/workspace/memories" && method === "GET") {
      const { results } = await db.prepare("SELECT id, key, value, category, version, updated_at FROM ws_memories WHERE owner_id=? ORDER BY updated_at DESC LIMIT 200").bind(ownerId).all();
      return json({ memories: results || [] });
    }
    if (method !== "POST") throw new AppError(405, "method_not_allowed", "Method not allowed");
    const b = await readJson(req, 24_000);
    if (p.endsWith("/delete")) {
      const res = await db.prepare("DELETE FROM ws_memories WHERE owner_id=? AND key=? RETURNING id").bind(ownerId, String(b.key || "")).first();
      return json({ ok: Boolean(res) });
    }
    const k = String(b.key || "").trim().slice(0, 120);
    const v = String(b.value || "").trim().slice(0, 20_000);
    if (!k || !v) throw new AppError(400, "invalid_arguments", "Memory key and value are required");
    if (containsSecret(k) || containsSecret(v)) throw new AppError(400, "invalid_arguments", "Secrets or API tokens cannot be stored in workspace memory.");
    const ts = now();
    const cat = String(b.category || "general").slice(0, 40);
    const existing = await db.prepare("SELECT id, version FROM ws_memories WHERE owner_id=? AND key=?").bind(ownerId, k).first<{ id: string; version: number }>();
    if (existing) {
      const nextVer = (existing.version || 1) + 1;
      await db.prepare("UPDATE ws_memories SET value=?, category=?, version=?, updated_at=? WHERE id=? AND owner_id=?").bind(v, cat, nextVer, ts, existing.id, ownerId).run();
      return json({ id: existing.id, key: k, value: v, category: cat, version: nextVer, updated_at: ts });
    }
    const memId = makeId("mem");
    await db.prepare("INSERT INTO ws_memories (id, owner_id, key, value, category, version, created_at, updated_at) VALUES (?,?,?,?,?,1,?,?)").bind(memId, ownerId, k, v, cat, ts, ts).run();
    return json({ id: memId, key: k, value: v, category: cat, version: 1, updated_at: ts });
  }

  if (p === "/api/workspace/lessons") {
    if (method === "GET") {
      const { results } = await db.prepare("SELECT id, title, root_cause, fix, verified, created_at FROM ws_lessons WHERE owner_id=? ORDER BY created_at DESC LIMIT 100").bind(ownerId).all();
      return json({ lessons: results || [] });
    }
    if (method === "POST") {
      const b = await readJson(req, 12_000);
      const title = String(b.title || "").trim().slice(0, 160);
      const rootCause = String(b.root_cause || "").trim().slice(0, 2000);
      const fix = String(b.fix || "").trim().slice(0, 2000);
      if (!title || !rootCause || !fix) throw new AppError(400, "invalid_arguments", "Title, root cause, and fix are required");
      if (containsSecret(title) || containsSecret(rootCause) || containsSecret(fix)) throw new AppError(400, "invalid_arguments", "Secrets or API tokens cannot be stored in the mistake journal.");
      const lessonId = makeId("lsn");
      const ts = now();
      const verified = b.verified ? 1 : 0;
      await db.prepare("INSERT INTO ws_lessons (id, owner_id, title, root_cause, fix, verified, created_at) VALUES (?,?,?,?,?,?,?)").bind(lessonId, ownerId, title, rootCause, fix, verified, ts).run();
      return json({ id: lessonId, title, root_cause: rootCause, fix, verified, created_at: ts }, 201);
    }
  }

  throw new AppError(404, "not_found", `Nothing at ${p}`);
}
