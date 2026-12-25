# AXIOM Unified Preview, Engine Fixes & Read-Only Production MCP Adapter

This document tracks the verified changes prepared in this workspace for review and synchronization to `https://github.com/pawansatoshi/AXIOM` (`main`).

## Architectural Status Matrix

| Area | Status | Details |
| --- | --- | --- |
| Unified production app (`gateway/`, `ui/`, `shared/`, `engine/`) | **Implemented & locally tested** | Separate `/__dev/workspace.js` dashboard removed; real AXIOM app renders directly with 4-tab standalone mode (`Chat`, `Search`, `Brain`, `System`) when no Apps Script engine is paired, and preserves the 6-tab mode when paired. |
| Shared deterministic intelligence (`shared/intel.js`) | **Implemented & locally tested** | Single pure ES module bundled into both Gateway Worker and Apps Script `Engine.gs` (no `eval`, no network, no deps). Exact `BigInt` rationals, linear/quadratic solvers, numerical calculus, molar mass, Ohm's law, kinetic energy, unit/temp conversions, Hindi/English percentages, cron validation, and **18/18** holdout benchmark (`axiom-local-holdout-v2`). |
| Durable D1 + FTS5 workspace (`gateway/migrations/0003_workspace.sql`, `gateway/src/workspace.ts`) | **Implemented & locally tested** | `ws_conversations`, `ws_tombstones` (prevents deleted-chat resurrection, returns `409`), `ws_messages`, `ws_messages_fts` (`unicode61`), versioned `ws_memories`, and `ws_lessons` mistake journal with secret/token rejection and idempotent message append. |
| Zero-cost provider routing (Cloudflare AI optional) | **Implemented & locally tested** | Cloudflare Workers AI is optional (`cloudflare_optional: true`), never mandatory. Enforces free-tier caps, cooldowns, privacy boundaries, and `checkpoint_and_pause` instead of paid fallback. |
| PR75 trigger locking & reconciliation (`engine/src/70_api.js`) | **Implemented & locally tested** | `ensureTrigger()` runs inside `withLock()`, uses create-before-delete on 5→1 minute migration, records `scheduler:interval` and `scheduler:reconciled_at`, and deduplicates stray triggers. |
| Idempotent legacy migration (`engine/src/30_tasks.js`) | **Implemented & locally tested** | `migrateLegacyState(s)` normalizes legacy tasks/schedules to `schema_version: 2` without replaying completed side effects or losing IDs, checkpoints, or approvals. |
| Fail-closed engineering-scope failover (`engine/src/40_services.js`, `engine/src/50_kinds.js`) | **Implemented & locally tested** | `classifyEngineeringScope(messages)` blocks credentials, private keys, and sensitive personal/bank/tax markers; allows configured free Gemini/Groq/OpenRouter failover only when explicitly flagged engineering-scope and clean. |
| Read-only production MCP adapter (`dev/mcp-adapter.mjs`) | **Implemented & locally tested** | 33-tool read-only allowlist targeting `https://uaiw.pawansatoshi.workers.dev/mcp` (optional scoped `AXIOM_PROD_MCP_TOKEN`), SSRF/redirect/credential guards, MCP `2026-07-28` with `2025-11-25` fallback. |
| Cron validation fix (`engine/src/56_cron.js`) | **Implemented & locally tested** | Reuses `parseCronField` from `shared/intel.js`; rejects empty list items, repeated slashes, zero steps, inverted ranges, and out-of-range fields while preserving Sunday=`7`. |
| Automated test suite (`npm test`) | **Passing (98/98)** | `npm run build` + `tsc --noEmit -p gateway` + all 98 tests in `tests/*.test.mjs`. |
| GitHub `main` sync & Cloudflare deploy | **Pending owner sync** | Container is not a Git checkout and holds no GitHub push or Cloudflare deploy credentials. |
| Live production checks (`uaiw.pawansatoshi.workers.dev`) | **Pending live run** | Live Apps Script 1-minute trigger timing, phone-off execution, live OAuth/Drive backup/Telegram delivery, and multi-account Public Edition deployment require syncing to `main` and running existing workflows with approval gates. |

## Preview Isolation (`server.mjs`)
- Binds to `0.0.0.0:3000` (avoids colliding with container reverse proxy `PORT=8080`).
- Resolves `PUBLIC_ORIGIN` from `PUBLIC_ORIGIN` or `APP_URL`.
- Generates a fresh in-memory `MASTER_KEY` when unset (never written to disk or logged) and keeps D1 isolated in memory (or `.wrangler/state/dev-d1` when `MASTER_KEY` is explicitly provided).
- Adapts `Set-Cookie` to `HttpOnly; Secure; SameSite=None; Partitioned` over HTTPS previews and strips iframe-blocking headers only in the dev wrapper.
- Provides a one-time first-run owner setup flow that locks permanently (`404`) once claimed or when `INITIAL_CLAIM_CODE` is configured.
- Zero billing, no Cloud SQL, no paid APIs, and no duplicate Apps Script projects.

## Manual Sync Note
Copy the changed files into a local clone of `pawansatoshi/AXIOM`, run `npm test`, review the diff, and commit/push via your normal GitHub workflow and deployment approval gates.
