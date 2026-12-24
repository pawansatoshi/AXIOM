# Responsive chat-first release acceptance
Owner screenshots 2026-12-24 show old green dashboard in both mobile and desktop browser modes. Do not call release complete until deployed URL is verified.

- Chat is default landing page, full-height flex shell with scrollable conversation and bottom anchored composer above safe-area/navigation; no task form or quota cards ahead of chat.
- Desktop: collapsible sidebar with new chat/history/projects; fluid main conversation, readable max-width, optional context panel only when useful. Avoid fixed two-column dashboard on chat page.
- Mobile: compact header, drawer/history, accessible 44px controls, 16px composer, keyboard-safe layout, no horizontal overflow. Support coarse pointer even in browser desktop mode; avoid tiny text.
- Move health, provider quotas, approvals and emergency stop to organized operations views; preserve access and existing autonomous tasks.
- Theme-aware message bubbles, selectable/copyable answers, real provider state, errors and retry; deterministic calculator works without quota. No fabricated streaming or answers.
- Test 320/360/390/412/768/1024/1440px, portrait/landscape, desktop mode on touch device, light/dark, keyboard and long responses. Verify 8+33333? returns 33341 immediately and a consented public AI question returns genuine text. Test private routing and existing tasks. Capture actual production screenshots and commit/build/deploy evidence. No claim of completion based on CI alone.
