# Universal AI Autonomous Workspace

A private workspace that many AI apps can share. It keeps its data in your Google Drive, does scheduled work on Google's servers while your phone is off, and never spends money.

| Part | Where it runs | What it does |
| --- | --- | --- |
| Engine | Google Apps Script, in the owner's account | Tasks, schedules, memory, checkpoints, backups, GitHub, Google Cloud monitoring. All data lives in the Drive folder "AI Autonomous Workspace". |
| Gateway | Cloudflare Workers, Free plan | Sign-in, MCP, REST, OpenAPI, the phone app. Stores identities, tokens and its audit log, not workspace data. |
| Source | This repository | Code, tests and documents. |

The gateway exists because an Apps Script web app cannot read request headers, so it cannot check an API key or OAuth token by itself.

## Addresses

- App: https://uaiw.pawansatoshi.workers.dev
- MCP: https://uaiw.pawansatoshi.workers.dev/mcp
- REST: https://uaiw.pawansatoshi.workers.dev/api/v1/
- OpenAPI (needs an API key): https://uaiw.pawansatoshi.workers.dev/openapi.json

## Documents

- [Autonomous Intelligence Upgrade — Master Execution Mission](docs/AUTONOMOUS-INTELLIGENCE-MISSION.md): ASRON-inspired persistent memory, self-improvement, provider independence and autonomous execution backlog.

- [ENGINEERING-CHECKPOINT.md](ENGINEERING-CHECKPOINT.md): what is proven, what is not, and what comes next. Start here.
- [docs/STANDING-AUTHORIZATION.md](docs/STANDING-AUTHORIZATION.md): what agents may decide themselves, and when to ask the owner
- [docs/SETUP.md](docs/SETUP.md): first setup on a phone
- [docs/CLIENTS.md](docs/CLIENTS.md): connecting Claude, ChatGPT, Codex, Gemini CLI and scripts
- [docs/GOOGLE.md](docs/GOOGLE.md): YouTube Analytics and Gmail with your own OAuth client, replacing an exposed secret
- [docs/RECOVERY.md](docs/RECOVERY.md): lost passphrase, broken engine, restoring backups
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): how builds go live, and the free limits
- [docs/PORTABLE.md](docs/PORTABLE.md): all of AXIOM on any computer, without Google or Cloudflare
- [docs/AI-PROVIDERS.md](docs/AI-PROVIDERS.md): free AI services and your own models
- [SECURITY.md](SECURITY.md): protections and known limits
- [ROADMAP.md](ROADMAP.md) and [MASTER-MISSION.md](MASTER-MISSION.md)

## Working on the code

Node 24. `npm ci --ignore-scripts`, then `npm test`, which builds both parts, checks types and runs every test. The tests use a stand-in for Google and GitHub; they are not evidence that the real services work. Real evidence comes from the "Live checks" workflow.

- `engine/` Apps Script code, `gateway/` Worker code, `ui/` phone app, `portable/` the one-file version, `fallback/` the second address, `compute/` research and the Python runtime, `shared/registry.js` the single list of tools and roles.

- [Architecture & Visual Design Blueprint](docs/AUTONOMOUS-INTELLIGENCE-DESIGN.md): system diagrams, agent organization, responsive wireframes and design tokens.
