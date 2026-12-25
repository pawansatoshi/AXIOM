import crypto from 'node:crypto';

// Durable conversation store, SQLite FTS5 global search (1,000+ chats), explicit owner
// memory, and mistake journal / verified lessons backed by isolated Miniflare D1 tables.
// Prefixed with dev_ so production gateway tables are never altered.

const SECRET_PATTERNS = [
  /\b(?:sk|rk|pk)_[a-zA-Z0-9_-]{16,}\b/,
  /\bsk-[a-zA-Z0-9_-]{16,}\b/,
  /\buaw_[a-zA-Z0-9_-]{16,}\b/,
  /\buat_[a-zA-Z0-9_-]{16,}\b/,
  /\bgh[pousr]_[a-zA-Z0-9]{16,}\b/,
  /\bAIza[a-zA-Z0-9_-]{20,}\b/,
];

export function containsSecret(text) {
  const s = String(text || '');
  return SECRET_PATTERNS.some((re) => re.test(s));
}

function makeId(prefix) {
  return `${prefix}_${crypto.randomBytes(10).toString('hex')}`;
}

export async function initDevStore(db) {
  const statements = [
    `CREATE TABLE IF NOT EXISTS dev_conversations (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      title TEXT NOT NULL,
      project TEXT NOT NULL DEFAULT '',
      archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1
    )`,
    `CREATE INDEX IF NOT EXISTS dev_conv_owner ON dev_conversations(owner_id, archived, updated_at DESC)`,
    `CREATE TABLE IF NOT EXISTS dev_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'chat',
      source TEXT NOT NULL DEFAULT 'user',
      idempotency_key TEXT,
      created_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS dev_msg_conv ON dev_messages(conversation_id, seq ASC)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS dev_msg_idem ON dev_messages(owner_id, idempotency_key) WHERE idempotency_key IS NOT NULL`,
    `CREATE VIRTUAL TABLE IF NOT EXISTS dev_messages_fts USING fts5(
      message_id UNINDEXED,
      conversation_id UNINDEXED,
      owner_id UNINDEXED,
      title,
      content,
      tokenize='unicode61'
    )`,
    `CREATE TABLE IF NOT EXISTS dev_memories (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      version INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(owner_id, key)
    )`,
    `CREATE TABLE IF NOT EXISTS dev_lessons (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      title TEXT NOT NULL,
      root_cause TEXT NOT NULL,
      fix TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`,
  ];
  for (const sql of statements) {
    await db.prepare(sql).run();
  }
}

function buildFtsQuery(raw) {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  // Preserve explicit quoted exact phrases; quote remaining tokens safely for FTS5.
  const tokens = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(cleaned))) {
    const piece = (m[1] || m[2] || '').replace(/"/g, ' ').trim();
    if (!piece) continue;
    tokens.push(`"${piece}"`);
  }
  return tokens.slice(0, 12).join(' ');
}

export function createDevStore(db) {
  async function createConversation(ownerId, { title = 'New chat', project = '', createdAt = Date.now() } = {}) {
    const id = makeId('chat');
    const safeTitle = String(title || 'New chat').trim().slice(0, 160) || 'New chat';
    const safeProject = String(project || '').trim().slice(0, 60);
    await db
      .prepare(
        'INSERT INTO dev_conversations (id, owner_id, title, project, archived, created_at, updated_at, revision) VALUES (?,?,?,?,0,?,?,1)',
      )
      .bind(id, ownerId, safeTitle, safeProject, createdAt, createdAt)
      .run();
    return { id, owner_id: ownerId, title: safeTitle, project: safeProject, archived: 0, created_at: createdAt, updated_at: createdAt, revision: 1 };
  }

  async function listConversations(ownerId, { archived = false, limit = 50, offset = 0 } = {}) {
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const { results } = await db
      .prepare(
        'SELECT id, title, project, archived, created_at, updated_at, revision FROM dev_conversations WHERE owner_id=? AND archived=? ORDER BY updated_at DESC LIMIT ? OFFSET ?',
      )
      .bind(ownerId, archived ? 1 : 0, safeLimit, safeOffset)
      .all();
    const totalRow = await db
      .prepare('SELECT COUNT(*) AS n FROM dev_conversations WHERE owner_id=? AND archived=?')
      .bind(ownerId, archived ? 1 : 0)
      .first();
    return { conversations: results || [], total: totalRow?.n || 0 };
  }

  async function getConversation(ownerId, conversationId, { limit = 100, beforeSeq = null } = {}) {
    const conv = await db
      .prepare('SELECT id, title, project, archived, created_at, updated_at, revision FROM dev_conversations WHERE id=? AND owner_id=?')
      .bind(conversationId, ownerId)
      .first();
    if (!conv) return null;
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
    const stmt = beforeSeq !== null
      ? db.prepare('SELECT id, seq, role, content, kind, source, created_at FROM dev_messages WHERE conversation_id=? AND owner_id=? AND seq<? ORDER BY seq ASC LIMIT ?').bind(conversationId, ownerId, Number(beforeSeq), safeLimit)
      : db.prepare('SELECT id, seq, role, content, kind, source, created_at FROM dev_messages WHERE conversation_id=? AND owner_id=? ORDER BY seq ASC LIMIT ?').bind(conversationId, ownerId, safeLimit);
    const { results } = await stmt.all();
    return { ...conv, messages: results || [] };
  }

  async function appendMessage(ownerId, conversationId, { role, content, kind = 'chat', source = 'user', idempotencyKey = null, createdAt = Date.now() }) {
    if (!['user', 'assistant', 'system'].includes(role)) throw new Error('Invalid message role');
    const text = String(content ?? '').slice(0, 50_000);
    if (!text) throw new Error('Message content is required');
    const conv = await db
      .prepare('SELECT id, title FROM dev_conversations WHERE id=? AND owner_id=?')
      .bind(conversationId, ownerId)
      .first();
    if (!conv) return null;
    if (idempotencyKey) {
      const existing = await db
        .prepare('SELECT id, seq, role, content, kind, source, created_at FROM dev_messages WHERE owner_id=? AND idempotency_key=?')
        .bind(ownerId, idempotencyKey)
        .first();
      if (existing) return existing;
    }
    const seqRow = await db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM dev_messages WHERE conversation_id=? AND owner_id=?')
      .bind(conversationId, ownerId)
      .first();
    const seq = (seqRow?.max_seq || 0) + 1;
    const msgId = makeId('msg');
    await db.batch([
      db.prepare('INSERT INTO dev_messages (id, conversation_id, owner_id, seq, role, content, kind, source, idempotency_key, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .bind(msgId, conversationId, ownerId, seq, role, text, kind, source, idempotencyKey, createdAt),
      db.prepare('INSERT INTO dev_messages_fts (message_id, conversation_id, owner_id, title, content) VALUES (?,?,?,?,?)')
        .bind(msgId, conversationId, ownerId, conv.title, text),
      db.prepare('UPDATE dev_conversations SET updated_at=?, revision=revision+1 WHERE id=? AND owner_id=?')
        .bind(createdAt, conversationId, ownerId),
    ]);
    return { id: msgId, conversation_id: conversationId, seq, role, content: text, kind, source, created_at: createdAt };
  }

  async function renameConversation(ownerId, conversationId, title) {
    const safeTitle = String(title || '').trim().slice(0, 160);
    if (!safeTitle) throw new Error('Title is required');
    const updated = await db
      .prepare('UPDATE dev_conversations SET title=?, updated_at=?, revision=revision+1 WHERE id=? AND owner_id=? RETURNING id')
      .bind(safeTitle, Date.now(), conversationId, ownerId)
      .first();
    if (!updated) return null;
    await db.prepare('UPDATE dev_messages_fts SET title=? WHERE conversation_id=? AND owner_id=?').bind(safeTitle, conversationId, ownerId).run();
    return { id: conversationId, title: safeTitle };
  }

  async function setArchived(ownerId, conversationId, archived) {
    const updated = await db
      .prepare('UPDATE dev_conversations SET archived=?, updated_at=?, revision=revision+1 WHERE id=? AND owner_id=? RETURNING id')
      .bind(archived ? 1 : 0, Date.now(), conversationId, ownerId)
      .first();
    return updated ? { id: conversationId, archived: archived ? 1 : 0 } : null;
  }

  async function deleteConversation(ownerId, conversationId) {
    const owned = await db
      .prepare('SELECT id FROM dev_conversations WHERE id=? AND owner_id=?')
      .bind(conversationId, ownerId)
      .first();
    if (!owned) return false;
    await db.batch([
      db.prepare('DELETE FROM dev_messages_fts WHERE conversation_id=? AND owner_id=?').bind(conversationId, ownerId),
      db.prepare('DELETE FROM dev_messages WHERE conversation_id=? AND owner_id=?').bind(conversationId, ownerId),
      db.prepare('DELETE FROM dev_conversations WHERE id=? AND owner_id=?').bind(conversationId, ownerId),
    ]);
    return true;
  }

  async function exportConversation(ownerId, conversationId) {
    const conv = await getConversation(ownerId, conversationId, { limit: 1000 });
    if (!conv) return null;
    return {
      format: 'axiom-chat-export-v1',
      exported_at: new Date().toISOString(),
      contains_credentials: false,
      conversation: conv,
    };
  }

  async function searchConversations(ownerId, { query, fromMs = null, toMs = null, limit = 25 } = {}) {
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));
    const fts = buildFtsQuery(query);
    const totalChats = (await db.prepare('SELECT COUNT(*) AS n FROM dev_conversations WHERE owner_id=?').bind(ownerId).first())?.n || 0;
    const totalMessages = (await db.prepare('SELECT COUNT(*) AS n FROM dev_messages WHERE owner_id=?').bind(ownerId).first())?.n || 0;
    if (!fts) {
      return { results: [], coverage: { total_conversations: totalChats, total_messages: totalMessages, returned: 0, exhaustive: true, searched_at: new Date().toISOString() } };
    }
    const where = ['dev_messages_fts MATCH ?', 'm.owner_id = ?'];
    const params = [fts, ownerId];
    if (fromMs !== null && Number.isFinite(Number(fromMs))) {
      where.push('m.created_at >= ?');
      params.push(Number(fromMs));
    }
    if (toMs !== null && Number.isFinite(Number(toMs))) {
      where.push('m.created_at <= ?');
      params.push(Number(toMs));
    }
    params.push(safeLimit);
    const sql = `
      SELECT m.id AS message_id, m.conversation_id, c.title, m.role, m.content, m.created_at, bm25(dev_messages_fts) AS rank
      FROM dev_messages_fts
      JOIN dev_messages m ON m.id = dev_messages_fts.message_id
      JOIN dev_conversations c ON c.id = m.conversation_id
      WHERE ${where.join(' AND ')}
      ORDER BY rank ASC, m.created_at DESC
      LIMIT ?`;
    const { results } = await db.prepare(sql).bind(...params).all();
    const rows = (results || []).map((r) => ({
      message_id: r.message_id,
      conversation_id: r.conversation_id,
      title: r.title,
      role: r.role,
      excerpt: String(r.content || '').slice(0, 240),
      created_at: r.created_at,
      deep_link: `/#chat/${r.conversation_id}`,
    }));
    return {
      results: rows,
      coverage: {
        total_conversations: totalChats,
        total_messages: totalMessages,
        returned: rows.length,
        exhaustive: rows.length < safeLimit,
        searched_at: new Date().toISOString(),
      },
    };
  }

  async function saveMemory(ownerId, { key, value, category = 'general' }) {
    const k = String(key || '').trim().slice(0, 120);
    const v = String(value || '').trim().slice(0, 20_000);
    if (!k || !v) throw new Error('Memory key and value are required');
    if (containsSecret(k) || containsSecret(v)) {
      throw new Error('Secrets or API tokens cannot be stored in workspace memory.');
    }
    const ts = Date.now();
    const existing = await db.prepare('SELECT id, version FROM dev_memories WHERE owner_id=? AND key=?').bind(ownerId, k).first();
    if (existing) {
      const nextVer = (existing.version || 1) + 1;
      await db.prepare('UPDATE dev_memories SET value=?, category=?, version=?, updated_at=? WHERE id=? AND owner_id=?')
        .bind(v, String(category).slice(0, 40), nextVer, ts, existing.id, ownerId).run();
      return { id: existing.id, key: k, value: v, category: String(category).slice(0, 40), version: nextVer, updated_at: ts };
    }
    const id = makeId('mem');
    await db.prepare('INSERT INTO dev_memories (id, owner_id, key, value, category, version, created_at, updated_at) VALUES (?,?,?,?,?,1,?,?)')
      .bind(id, ownerId, k, v, String(category).slice(0, 40), ts, ts).run();
    return { id, key: k, value: v, category: String(category).slice(0, 40), version: 1, updated_at: ts };
  }

  async function listMemories(ownerId) {
    const { results } = await db
      .prepare('SELECT id, key, value, category, version, updated_at FROM dev_memories WHERE owner_id=? ORDER BY updated_at DESC LIMIT 200')
      .bind(ownerId)
      .all();
    return results || [];
  }

  async function deleteMemory(ownerId, key) {
    const res = await db.prepare('DELETE FROM dev_memories WHERE owner_id=? AND key=? RETURNING id').bind(ownerId, key).first();
    return Boolean(res);
  }

  async function recordLesson(ownerId, { title, rootCause, fix, verified = false }) {
    const t = String(title || '').trim().slice(0, 160);
    const rc = String(rootCause || '').trim().slice(0, 2000);
    const fx = String(fix || '').trim().slice(0, 2000);
    if (!t || !rc || !fx) throw new Error('Title, root cause, and fix are required');
    if (containsSecret(t) || containsSecret(rc) || containsSecret(fx)) {
      throw new Error('Secrets or API tokens cannot be stored in the mistake journal.');
    }
    const id = makeId('lsn');
    const ts = Date.now();
    await db.prepare('INSERT INTO dev_lessons (id, owner_id, title, root_cause, fix, verified, created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(id, ownerId, t, rc, fx, verified ? 1 : 0, ts).run();
    return { id, title: t, root_cause: rc, fix: fx, verified: verified ? 1 : 0, created_at: ts };
  }

  async function listLessons(ownerId) {
    const { results } = await db
      .prepare('SELECT id, title, root_cause, fix, verified, created_at FROM dev_lessons WHERE owner_id=? ORDER BY created_at DESC LIMIT 100')
      .bind(ownerId)
      .all();
    return results || [];
  }

  return {
    createConversation,
    listConversations,
    getConversation,
    appendMessage,
    renameConversation,
    setArchived,
    deleteConversation,
    exportConversation,
    searchConversations,
    saveMemory,
    listMemories,
    deleteMemory,
    recordLesson,
    listLessons,
  };
}
