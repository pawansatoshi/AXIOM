# Isolated Development Preview & Read-Only Production MCP Adapter

This document tracks the verified, isolated changes prepared in this workspace for review and synchronization to `https://github.com/pawansatoshi/AXIOM` (`main`).

## Production Preservation Guarantee
- **Unchanged production runtime**: `gateway/src/*`, `ui/app.js`, `shared/*`, `deploy/*`, `.github/workflows/*`, and `scripts/*` are untouched.
- **No duplicate infrastructure**: No new Apps Script project, Cloud SQL database, paid service, or billing is required or enabled.
- **Strict isolation**: All AI Studio preview adaptations live in `server.mjs` and `dev/*`, isolated from Cloudflare Workers production builds.

## What Was Changed & Verified
1. **Isolated dev server (`server.mjs`, `package.json`)**
   - Avoids colliding with the container reverse proxy (`PORT=8080`) by binding to `0.0.0.0:3000`.
   - Resolves `PUBLIC_ORIGIN` automatically from `PUBLIC_ORIGIN` or `APP_URL`.
   - Generates a fresh in-memory `MASTER_KEY` when unset (never written to disk or logged) and keeps D1 isolated in memory (or `.wrangler/state/dev-d1` when `MASTER_KEY` is explicitly provided).
   - Adapts `Set-Cookie` to `HttpOnly; Secure; SameSite=None; Partitioned` over HTTPS previews and strips iframe-blocking headers (`X-Frame-Options`, `frame-ancestors 'none'`) only in the dev wrapper.
   - Provides a one-time inline first-run owner setup screen (browser-side PBKDF2, 600,000 rounds) that locks permanently (`404`) once claimed or when `INITIAL_CLAIM_CODE` is configured.
2. **Read-only production MCP adapter (`dev/mcp-adapter.mjs`)**
   - Targets `https://uaiw.pawansatoshi.workers.dev/mcp` (or `AXIOM_PROD_MCP_URL`) using an optional scoped `AXIOM_PROD_MCP_TOKEN` from `process.env`.
   - Speaks stateless MCP `2026-07-28` with automatic fallback to `2025-11-25`.
   - Enforces a strict read-only tool allowlist (`DEV_MCP_READONLY_TOOLS`); mutating, approval, GitHub write, send, restore, secret, and emergency tools are blocked with `403`.
   - Validates endpoints (`https://` only, no credentials/fragments, blocks private/link-local IPs, refuses redirects, enforces timeouts and size caps) and redacts tokens from errors.
   - Mounted under owner-authenticated, CSRF-protected dev endpoints: `GET /__dev/mcp/status`, `GET /__dev/mcp/tools`, `POST /__dev/mcp/call`.
3. **Offline local intelligence engine (`dev/local-intel.mjs`) & 4-tab dev workspace UI (`dev/workspace.js`)**
   - Deterministic, zero-cost, offline utilities with a safe recursive-descent arithmetic parser (no `eval`), English and Hindi percentages, quadratic equation solver, descriptive statistics, molar mass calculator, Ohm's law, kinetic energy, exact physical constants, IANA timezone lookups, length/mass/time/data/speed conversions, temperature conversions (with absolute-zero check), GCD/HCF/LCM, prime factorization, Unicode math text transforms, word/line count, strict cron validation, and a fixed 14-case holdout benchmark (`POST /__dev/benchmark`).
   - Mobile-first 4-tab **AXIOM Dev Workspace** (`Chat`, `Search`, `Brain`, `System`) using safe DOM helpers only (no `innerHTML`), tucking original standalone Apps Script setup instructions inside a collapsed disclosure so the owner is never prompted to recreate production.
4. **Durable conversation memory, FTS5 search & mistake journal (`dev/conversations.mjs`)**
   - Isolated `dev_*` tables in Miniflare D1 with SQLite FTS5 (`unicode61`) global search, exact phrase matching, UTC date filtering, honest coverage counts, strict `owner_id` scoping, idempotent message appends, rename/archive/cascade-delete, JSON export (`contains_credentials: false`), versioned explicit memory, and mistake-journal lessons with automatic secret/token rejection (`sk-`, `sk_`, `uaw_`, `uat_`, `gh*_`, `AIza*`).
   - Owner-authenticated, CSRF-protected dev endpoints: `GET/POST /__dev/chats`, `GET /__dev/chats/:id`, `GET /__dev/chats/:id/export`, `POST /__dev/chats/:id/{messages,rename,archive,delete}`, `GET /__dev/search`, `GET/POST /__dev/memories`, `POST /__dev/memories/delete`, `GET/POST /__dev/lessons`.
5. **Zero-cost, privacy-aware provider router (`dev/provider-router.mjs`)**
   - Routes deterministic queries locally first, blocks confidential tasks from public-only free providers, enforces cooldown circuit breakers and daily request caps, orders failover across configured free tiers, and returns `checkpoint_and_pause` with the earliest `resume_at` rather than falling back to paid tiers (`GET /__dev/providers`, `POST /__dev/providers/route`).
6. **Cron validation fix (`engine/src/56_cron.js`)**
   - Fixes the malformed-input defect tracked in `ENGINEERING-CHECKPOINT.md` (PR 27 note): rejects empty list items (`1,,2`), repeated slashes (`*/5/2`), zero steps (`*/0`), inverted ranges (`5-2`), and out-of-range fields while preserving Sunday=`7` semantics.
7. **Regression tests (`tests/dev-server.test.mjs`, `tests/dev-adapter.test.mjs`, `tests/dev-subsystems.test.mjs`, `tests/team.test.mjs`)**
   - Covers dev server isolation, iframe cookies, CSRF, permanent claim lock, `INITIAL_CLAIM_CODE` mode, MCP adapter read-only enforcement & SSRF guards, 1,000-chat FTS5 search & tenant isolation, secret-filtered memory & lessons, provider routing/privacy/failover, local intelligence & 14/14 holdout benchmark, and malformed cron rejection.

## Manual Sync Note
This AI Studio container is not a Git checkout and holds no GitHub push or Cloudflare deploy credentials. To sync these verified changes to `main`, copy the listed files into a local clone of `pawansatoshi/AXIOM`, run `npm test`, and commit via your normal review workflow.
