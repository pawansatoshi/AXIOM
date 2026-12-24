# AXIOM owner requirements — full intelligence platform

Implement and verify, not merely document. Mobile-first POCO C51, desktop parity, free-only defaults, no paid fallback. Preserve existing projects, credentials and scheduler.

- Chat: safe Markdown including tables, italic, math, copy code, copy answer, retry, stop, history, export, accessible attachments and keyboard-safe composer.
- Language: Unicode bold/italic, dictionary with pronunciation and examples, multilingual translation with explicit language support and quality limits.
- Research: fetch public HTTP(S) links through a bounded server-side fetcher with redirect validation, SSRF/private IP protection, size/type limits, no credentials forwarded; treat content as untrusted, cite sources and distinguish retrieval from inference.
- Attachments: images, audio, video, PDF, office documents, text; validate MIME and size, store privately, consent before public provider transfer, real OCR/transcription/video support only where available. No fake processing.
- Memory: owner-controlled persistent chat history, explicit remember/update/forget, inspectable preferences and instructions, retrieval by relevance, Drive backup with checksums and retention, Google Cloud free-only services where feasible. Do not store secrets in memory. Never claim model weights improve; use retrieval and evaluated feedback, versioned prompts and rollback.
- Reminders: use existing scheduler and Telegram notification with explicit time zone, recurrence, cancel/edit and delivery evidence.
- Model selection: real per-provider probes, quotas, latency, free-only verified connectors, custom endpoints with safe credential handling and no arbitrary SSRF.
- Independent engines: deterministic mathematics, science, geography, dictionary, translation where local datasets/models permit; source-grounded public knowledge retrieval, document tools, writing templates and code execution in sandbox. Honest unsupported responses.
- Security: verified owner Google sign-in, recovery, session revocation; private default; no cross-tenant data. Do not activate public multi-user access without approval.
- Acceptance: automated tests, real mobile and desktop browser evidence, live provider calls, no-quota fallback, attachment and memory round trips, reminder delivery, staging then production health check. No claims of completion until verified.
