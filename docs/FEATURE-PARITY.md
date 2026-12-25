# AXIOM Feature Parity & Restoration Matrix

This matrix documents every original AXIOM screen, navigation route, integration, and new platform capability restored and unified inside the single application (`ui/app.js` + `gateway/src/*` + `shared/*` + `engine/*`).

**Honesty key**
- **Implemented & locally tested**: Real code backed by D1/Miniflare, local deterministic engine, or bundled registry — verified by automated tests and/or browser checks.
- **Live MCP / Engine connected**: Uses authorized live `AXIOM_PROD_MCP_TOKEN` (`/__dev/mcp/call`, 33 read-only tools active; non-destructive working tools gated behind `ALLOW_PROD_MCP_WRITES=true` + per-call `confirm: true`) or paired Apps Script engine (`/api/v1/tools/*`).
- **Externally blocked**: Requires live owner OAuth/credentials, GitHub push access, or Cloudflare deployment outside this container.

## 1. Primary Navigation & Original Screens (Always Visible — 6-Tab Shell)

| Screen / Route | Nav Tab | Status | Notes |
|---|---|---|---|
| `#home` — Unified Chat & Creative Studio | Home | Implemented & locally tested | Merges ChatGPT-style UI (conversation drawer with Archive/Unarchive & Archived view, rename/delete/export, multi-file chunked attachments up to 25 MB with image previews/progress/remove, 8 modes, provider/privacy/engineering-scope picker, neutral starter prompts, per-reply Retry, `localStorage` offline durable retry queue keyed by `idempotency_key`, isolated member workspace toggle, live MCP badge, clickable Markdown citations/tables/code blocks) with durable D1 + FTS5 and Drive sync when paired. |
| `#operations` — Operations Dashboard | More | Implemented & locally tested | Restored with status banner (paired / live MCP / local D1), task launcher, active task list, real measured D1 metrics card (`/api/workspace/metrics`), free quota meters, health card, emergency stop (when paired). |
| `#tasks` / `#task/:id` — Tasks | Tasks | Implemented & locally tested | Backed by live MCP/engine when connected or local D1 `ws_tasks` (create, view, checkpoints, team plan, cancel, retry). |
| `#schedules` — Recurring Schedules | Tasks | Implemented & locally tested | Seeds and toggles 8 default schedules in D1 (`ws_schedules`, tenant-prefixed IDs for non-owners) or reads live schedules via MCP/engine. |
| `#team` — Specialist Team (31 Roles) | Team | Implemented & locally tested | Loads all **31 roles** from `/shared/roles.json` (`GET /api/workspace/roles`) with coordinator + 6 chiefs (`research`, `engineering`, `strategy`, `optimization`, `operations`, `quality`) or live engine. |
| `#approvals` — Approvals Queue | Approvals | Implemented & locally tested | Shows gateway approvals + engine approvals (or live MCP read-only `approval_list`). |
| `#projects` / `#project/:id` / `#repo/*` — Projects & GitHub | Projects | Live MCP / Engine connected | Displays real repositories via live MCP/engine; shows clean GitHub connect flow when unconfigured. |
| `#more` — More Hub | More | Implemented & locally tested | Lists all 13 original items plus Operations, Unified Workspace, Global Search, Agent Brain, MCP Hub, Public Edition, Mission Control, CLI & MCP Engines, System & Theme. |
| `#recovery` — Account Recovery | More | Implemented & locally tested | Single-use recovery code generation and reset flow. |
| `#workspace` — Unified Workspace | More | Implemented & locally tested | Directory linking all 26 screens across mobile and desktop. |
| `#studio` — AI Studio Playground | More | Implemented & locally tested | Runs deterministic local math first (including trailing-`?` arithmetic, `nCr`/`nPr`, compound interest), then free-tier Gemini / Groq / OpenRouter failover with elapsed ms, provider, model, tokens, and skipped reasons. |
| `#missions` — Mission Control | More | Implemented & locally tested | Queues `ai_team` missions into D1 or paired Apps Script engine. |
| `#engines` — CLI & MCP Engines | More | Implemented & locally tested | Existing catalog + custom engine registration UI. |
| `#files` / `#file/:id` — Google Drive | More | Live MCP / Engine connected | Uses `drive_list` / `drive_read` through paired engine or live read-only MCP. |
| `#memory` — Shared Memory | More | Implemented & locally tested | Backed by D1 `ws_memories` (secret-filtered, versioned) or live MCP/engine. |
| `#backups` — Backups | More | Implemented & locally tested | Portable `axiom-vault-v1` Export/Import (`contains_credentials: false`, idempotent, tombstone-safe) works standalone and paired; lists engine backups via live MCP/engine (remote restore stays blocked). |
| `#providers` — AI Providers | More | Implemented & locally tested | Encrypted AES-256-GCM BYOK free-tier key storage (Gemini, Groq, OpenRouter) with `no_billing_confirmed`; owner env keys never leak to member tenants; Cloudflare Workers AI marked optional; paid OpenAI/Anthropic disabled. |
| `#connect` — Connect AI Apps | More | Implemented & locally tested | Gateway MCP endpoint, OAuth / 90-day API key creation, connected identities list. |
| `#services` — GitHub, Telegram & Google Cloud | More | Live MCP / Engine connected | OAuth links, Telegram bot registration, Google Cloud billing/service check (via live engine/MCP). |
| `#check` — System Test & Benchmark | More | Implemented & locally tested | Runs fixed 18/18 local holdout benchmark + live MCP adapter status + real Apps Script self-test when paired. |
| `#reconnect` — Google Reconnection | More | Implemented & locally tested | Preserved original Apps Script pairing/reconnection guide (never creates duplicate projects). |
| `#log` — Activity Log | More | Implemented & locally tested | Reads live activity log via MCP/engine or gateway audit log fallback. |
| `#security` — Security Log | More | Implemented & locally tested | Gateway security audit log (`/api/owner/audit`). |
| `#search` — Global FTS5 Search | More | Implemented & locally tested | Full-text search across D1 conversations with date filter, coverage metadata, and deep links. |
| `#brain` — Agent Brain & Mistake Journal | More | Implemented & locally tested | Explicit memory, zero-cost router tester, and mistake journal (`ws_lessons`). |
| `#system` — System & Theme | More | Implemented & locally tested | Real measured D1 metrics card (`/api/workspace/metrics`), holdout benchmark, light/dark/system theme, English/Hindi toggle, gateway & MCP status. |

## 2. New Platform Subsystems

| Subsystem | Route / Endpoint | Status | Notes |
|---|---|---|---|
| **Public Edition (Multi-Tenant)** | `#accounts`, `/api/public/*` | Implemented & locally tested | Invite-only registration (`inv_*`, single-use atomic claim), PBKDF2-SHA256 passwords, password change revoking prior sessions (`/api/public/password`), CSRF checks on cookie POSTs, isolated `/api/workspace/*` access with zero owner env-key leakage, per-tenant AES-256-GCM `tenant_secrets` (AAD-bound), personal chats & memories. |
| **User-Specific MCP Hub** | `#mcphub`, `/mcp/hub`, `/api/mcphub/*` | Implemented & locally tested | Personal Streamable HTTP JSON-RPC endpoint (`initialize`, `tools/list`, `tools/call`), SHA-256 hashed scoped tokens (`amh_*`, `readonly`/`working`/`granular`, expiry, revoke, call count), cookie CSRF enforcement, external HTTPS MCP servers (private IP / `http:` / credential / redirect guards), curated verified marketplace (`owner_only` hidden from members), custom tool registration (`template`/`intel`/`webhook`), tenant audit log. |
| **Free AI Failover Router** | `/api/workspace/ai`, `/api/workspace/provider-keys` | Implemented & locally tested | Deterministic local STEM/math first (`8+33333?`, `5C2`, `5P2`, `compound: 1000 10% 2`), then tenant-isolated configured Gemini → optional Cloudflare AI (owner only) → Groq → OpenRouter (`:free`). Enforces fail-closed privacy & engineering-scope policy. Honest setup message when no external key is configured. |
| **Portable Vault & Metrics** | `/api/workspace/export`, `/api/workspace/import`, `/api/workspace/metrics` | Implemented & locally tested | Credential-free `axiom-vault-v1` export/import with FTS5 rebuild, secret filtering, idempotency, and tombstone protection; real measured D1 counts + 18/18 holdout benchmark + provider availability booleans. |
| **Production MCP Adapter** | `/__dev/mcp/status`, `/__dev/mcp/tools`, `/__dev/mcp/call` | Implemented & locally tested | 33 read-only tools allowed by default; 9 non-destructive working tools gated behind `ALLOW_PROD_MCP_WRITES=true` AND per-call `confirm: true`; destructive/admin/secret/approval-bypass tools permanently blocked. Credentials read only from env, never exposed. |
| **General-Purpose Intelligence & RAG Pipeline** | `orchestrateWorkspaceTurn`, `/api/workspace/research` | Implemented & locally tested | Zero hardcoded Q&A pairs or benchmark branches. Auto-detects language across Unicode scripts + Latin languages, plans multiple open keyless sources in parallel (Wikipedia, Wikidata, OpenAlex, Crossref, Google News RSS, Open-Meteo, GitHub), filters low-confidence noise, injects live evidence + verified mistake-journal lessons into auto-failover AI providers (`gemini` → optional `cloudflare` → `groq` → `openrouter` `:free`), and returns cited extractive evidence when no AI key is configured. |
| **PR75 Trigger Lock & Legacy Migration** | `engine/Engine.gs` | Implemented & locally tested | Script-locked `ensureTrigger()` (1-min create-before-delete + dedupe) and idempotent `migrateLegacyState()` preserving IDs, checkpoints, approvals, and completed status. |

## 3. Externally Blocked / Pending Live Sync Items

| Item | Reason |
|---|---|
| Pushing changes back to GitHub `main` | Public read succeeded (`commit 7367e8172cd089faccfad7ad7ae202984d4626ff`); no `.git` directory or GitHub push token exists in this container. |
| Deploying to Cloudflare Workers (`uaiw.pawansatoshi.workers.dev`) | No Cloudflare deploy credentials exist in this container. |
| Live Google OIDC sign-in (`Continue with Google`) | Implemented at `/api/public/auth/google/*`; set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in deployment env (see checklist in **More → Public Edition**). |
| Live Apps Script trigger activation & Drive/Gmail/GitHub OAuth execution | Requires owner's live Google/GitHub account outside the isolated container preview. |
| Live external AI responses without env/BYOK key | Add a free-tier Gemini, Groq, or OpenRouter key under **More → AI Providers** (or env vars). Zero-key live Wikipedia/News/Weather/Crossref and deterministic Hindi/English math work immediately without any key. |
