-- Additive migration: local workspace tasks/schedules, Public Edition multi-tenant accounts,
-- and tenant-isolated user-specific MCP Hub. Every tenant row is strictly scoped by owner_id/tenant_id.

CREATE TABLE IF NOT EXISTS ws_tasks (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'ai_agent',
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  input TEXT NOT NULL DEFAULT '{}',
  result TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  team TEXT NOT NULL DEFAULT '[]',
  checkpoints TEXT NOT NULL DEFAULT '[]',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  next_run INTEGER
);
CREATE INDEX IF NOT EXISTS ws_tasks_owner ON ws_tasks(owner_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ws_schedules (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  every_minutes INTEGER NOT NULL DEFAULT 60,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run INTEGER,
  next_run INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ws_sched_owner ON ws_schedules(owner_id);

-- Public Edition multi-tenant accounts (strictly isolated from owner workspace & secrets)
CREATE TABLE IF NOT EXISTS pub_invites (
  code_hash TEXT PRIMARY KEY,
  label TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'owner',
  used_by TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pub_accounts (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  disabled INTEGER NOT NULL DEFAULT 0,
  drive_folder_hint TEXT NOT NULL DEFAULT '',
  github_repo_hint TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);

CREATE TABLE IF NOT EXISTS pub_sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  csrf TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pub_sess_acct ON pub_sessions(account_id);

-- Per-tenant encrypted integration/BYOK secrets (AAD binds tenant_id + name)
CREATE TABLE IF NOT EXISTS tenant_secrets (
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  iv TEXT NOT NULL,
  data TEXT NOT NULL,
  hint TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, name)
);

-- User-specific MCP Hub (strictly isolated by tenant_id: "owner" or "acct_...")
CREATE TABLE IF NOT EXISTS mcp_hub_tokens (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  token_hint TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'readonly',
  allowed_tools TEXT NOT NULL DEFAULT '[]',
  call_count INTEGER NOT NULL DEFAULT 0,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS mcp_tok_tenant ON mcp_hub_tokens(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  auth_type TEXT NOT NULL DEFAULT 'none',
  secret_iv TEXT NOT NULL DEFAULT '',
  secret_data TEXT NOT NULL DEFAULT '',
  secret_hint TEXT NOT NULL DEFAULT '',
  marketplace_id TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_status TEXT NOT NULL DEFAULT 'untested',
  last_error TEXT NOT NULL DEFAULT '',
  discovered_tools TEXT NOT NULL DEFAULT '[]',
  last_tested_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_srv_tenant ON mcp_servers(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mcp_custom_tools (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  permission TEXT NOT NULL DEFAULT 'readonly',
  handler_type TEXT NOT NULL DEFAULT 'template',
  endpoint TEXT NOT NULL DEFAULT '',
  input_schema TEXT NOT NULL DEFAULT '{}',
  template TEXT NOT NULL DEFAULT '',
  call_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(tenant_id, name)
);
CREATE INDEX IF NOT EXISTS mcp_ctool_tenant ON mcp_custom_tools(tenant_id);

CREATE TABLE IF NOT EXISTS mcp_hub_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT 'ok',
  detail TEXT NOT NULL DEFAULT '',
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_audit_tenant ON mcp_hub_audit(tenant_id, ts DESC);
