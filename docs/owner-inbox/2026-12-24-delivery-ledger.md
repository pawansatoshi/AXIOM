# Owner delivery ledger

Single source of truth for outstanding owner requirements. Update after every verified milestone. Do not mark complete without tests and production evidence.

| Workstream | Status | Acceptance |
|---|---|---|
| Chat formatting, provider selection, text utilities | Implemented & locally tested | Mobile/desktop verified; `8+33333?` → `33341`, `5C2`, `5P2`, `compound:` deterministic |
| Chat history, Drive archive, instructions | Implemented & locally tested | D1/FTS5 history, archive/unarchive, search, rename/delete, retry, offline outbox, Drive sync when paired |
| AI Studio and workspace | Implemented & locally tested | Unified 6-tab shell, 21 More screens, deterministic-first free failover router, real metrics |
| Mission control | Implemented & locally tested | Local D1 task create/cancel/retry, 8 tenant-scoped schedules, 31 specialist roles |
| Independent research and knowledge | Implemented & locally tested (local STEM) | 18/18 fixed holdout benchmark; live citations require external free-tier AI key |
| Multimodal files, voice and creative tools | Partial (text attachments ≤40 KB) | Voice/image generation requires live owner provider key |
| Cloud IDE, terminal, notebooks | Partial (catalog + local math/API) | Sandboxed remote compute requires external runner |
| Visual workflows and reminders | Implemented (engine lock + D1 schedules) | Live Apps Script 1-min trigger active in production; pairing optional |
| Self-improvement and health | Implemented & locally tested | Mistake journal (`ws_lessons`), `/api/workspace/metrics`, 18/18 holdout benchmark |
| Public Edition & MCP Hub | Implemented & locally tested | Invite-only PBKDF2, password rotation, cookie CSRF, isolated `/api/workspace/*`, zero owner env-key leakage, scoped `amh_*` MCP Hub |
| Portable Vault & recovery | Implemented & locally tested | `axiom-vault-v1` export/import (`contains_credentials: false`), FTS5 rebuild, tombstone check |
| Remote P7 (`commit f5547849644a5f14a11ada0577a3d435b1b58cc8`) | Externally blocked | Private repo returned HTTP 404 without GitHub credentials in container; see `docs/sovereign-status.json` |
| Deployment | Externally blocked | No GitHub push or Cloudflare deploy credentials in container |

Read all owner-inbox requirements before implementation. Preserve existing production, no billing, no mock data, no unsafe permissions. Record exact commit, test run, live evidence and blocker for each item. Continue independent safe work rather than waiting for repeated owner prompts.
