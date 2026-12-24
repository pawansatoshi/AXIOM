# Future roadmap: AXIOM Public

Status: proposal only; do not enable public access until owner approval and security verification.

## Product architecture
- Personal: existing owner-only workspace, private GitHub/Drive, autonomous agents.
- Public: mobile-first ChatGPT/Gemini-inspired chat, coding, education, maths, research, built-in offline engines.
- Admin: user management, abuse controls, quotas, audit and emergency stop.

## Requirements
Google sign-in, per-user authorization and tenant isolation, private conversation history and projects, encrypted bring-your-own API credentials, explicit privacy routing, free-only provider fallback, per-user and global rate limits, guest mode limited to local deterministic tools. Never expose owner credentials, private repositories, Drive, tasks or MCP capabilities to public users. No paid services or automatic billing. Free hosting/database quotas are finite.

## Implementation gates
1. Threat model and tenant-aware data model; separate public and owner authorization boundaries.
2. Isolated free preview with synthetic data; test cross-tenant access, secret handling, abuse, quotas and mobile accessibility.
3. BYOK provider testing and deterministic tools; verify terms and privacy consent.
4. Owner approval before public registration or production rollout. Preserve existing personal workspace and autonomous jobs.

Acceptance: no cross-tenant reads/writes, no owner secret exposure, no paid fallback, reliable quota enforcement, responsive mobile UI, documented backup/deletion and rollback. This roadmap is not a claim of implemented public access.
