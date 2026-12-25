-- Unified AXIOM workspace tables: durable conversations, FTS5 global search, tombstones
-- (to prevent deleted-chat resurrection across sync), explicit versioned memory, and
-- verified mistake-journal lessons. Safe and idempotent with IF NOT EXISTS.
CREATE TABLE IF NOT EXISTS ws_conversations (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  project TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'quick',
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS ws_conv_owner ON ws_conversations(owner_id, archived, updated_at DESC);

CREATE TABLE IF NOT EXISTS ws_tombstones (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT 'user_delete'
);

CREATE TABLE IF NOT EXISTS ws_messages (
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
);
CREATE INDEX IF NOT EXISTS ws_msg_conv ON ws_messages(conversation_id, seq ASC);
CREATE UNIQUE INDEX IF NOT EXISTS ws_msg_idem ON ws_messages(owner_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE VIRTUAL TABLE IF NOT EXISTS ws_messages_fts USING fts5(
  message_id UNINDEXED,
  conversation_id UNINDEXED,
  owner_id UNINDEXED,
  title,
  content,
  tokenize='unicode61'
);

CREATE TABLE IF NOT EXISTS ws_memories (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(owner_id, key)
);

CREATE TABLE IF NOT EXISTS ws_lessons (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  root_cause TEXT NOT NULL,
  fix TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
