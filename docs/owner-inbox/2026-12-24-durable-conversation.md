# Durable conversation and mobile navigation

Owner reference: ChatGPT Android sidebar and plus menu screenshots, 24 December 2026. Use AXIOM branding.

- Left drawer: Home, agents, workspace, searchable chronological chats, new chat, settings; resume by stable chat ID. Compact composer with plus menu for camera, photos, files, integrations; only enable supported processing, label unavailable capabilities.
- Owner-isolated durable storage: separate conversation IDs, append-only message events with UTC timestamps, titles, project links, attachments, tool calls, source references, task checkpoints and revisions. Persist every turn including local answers and failures. Atomic writes, idempotency, pagination, recovery and versioned Drive backups; do not store secrets in shared agent memory.
- Retrieval: exact date range and full-text search across authorized chats; retrieve original messages with date and chat links, then relevant context within model limits. Six-month-old conversation must remain recoverable if retained. Never imply unlimited model context or perfect recall. Separate per-chat context from explicitly authorized cross-chat memory. No private history to public providers without explicit consent.
- Controls: rename, export, archive, delete, inspect memory, retention and backup restore; deletion must cover indexes and backup retention policy. No silent external sharing. Free quotas only.
- Acceptance: create two chats, reload and resume independently; simulate six-month-old dated messages and retrieve exact text; verify no cross-chat contamination; test failed/local turns, attachment permissions, backup restore, deletion, mobile keyboard and 320px viewport. Test on actual production after deployment. Do not claim completion from UI alone.
