# AXIOM Public Edition — execution contract

Owner authorizes implementation and testing within free limits. Preserve existing owner deployment; public registration stays disabled until all gates pass. No billing activation.

## Architecture
Separate public deployment and database from existing owner engine. Verified Google OIDC identity (issuer, audience, nonce, expiry, stable subject), email verification and password recovery through managed auth. Never trust a client-supplied tenant ID. Resolve tenant from verified session on every request. Tenant-scoped encrypted BYOK credentials and OAuth refresh tokens; least-privilege Drive file scope. Individual Drive folders for chats, memory, projects, attachments, agents, tasks, reports, preferences and backups. No owner credentials, shared memory or owner Apps Script execution for public users. Admin sees aggregate health and usage only, not private content or keys.

## Premium UX
Mobile-first responsive chat, left history drawer, accessible compact composer, provider/privacy pill, clear sync status, search, rename, trash and restore. Google sign-in and email signup/login/reset/recovery, guided Drive consent and provider setup with real connection tests, skip optional providers, offline tools, per-user dashboard, dark/light, keyboard navigation and reduced motion. No fake controls. Public AI consent explicit per tenant; owner preference not inherited. Show privacy warning before sending external data.

## Execution
1. Inventory auth, storage, tool authorization and scheduler. Threat model and tenant boundary tests before enabling routes.
2. Separate auth/session and tenant repository adapters; default deny; encrypted secrets with rotation and revocation. Managed auth configuration must be verified; no fake OAuth or password reset.
3. Drive OAuth per user with state/PKCE, refresh, revocation, versioned writes and conflict handling; trash and recovery; clean-device restore.
4. BYOK router with quota-aware fallback, explicit public consent, no shared owner keys, bounded requests and provider validation. Deterministic offline engine.
5. Per-tenant task queues, quotas, leases, checkpoint recovery, isolation and fair scheduling. No unlimited free claims.
6. Implement premium onboarding/chat/settings/admin and real integrations. Admin registration toggle, invite beta, suspension, abuse controls, aggregate metrics.
7. Automated cross-tenant IDOR, session fixation, CSRF, OAuth replay, credential leak, rate-limit, queue fairness and deletion tests; browser checks on 320/360/390/412/768/1440 widths; two independent real test accounts and separate Drives. No production public enablement until verified.
8. Isolated free beta deployment, rollback, documentation, owner review. Record exact test and deployment evidence. Report external blockers, never fabricate readiness.
