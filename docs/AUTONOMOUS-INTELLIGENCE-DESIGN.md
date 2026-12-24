# AXIOM — Architecture & Visual Design Blueprint
Companion to [Master Execution Mission](AUTONOMOUS-INTELLIGENCE-MISSION.md). Proposed design, not live implementation. Preserve existing branding and working infrastructure.

## System architecture
```mermaid
flowchart TD
 U[Mobile / Desktop / MCP / REST] --> G[Cloudflare Gateway: auth, RBAC, API]
 G --> S[Master Supervisor]
 S --> D[Dispatcher and bounded task DAG]
 D --> A[Specialist roles]
 A --> R[Provider router and quota controller]
 A --> E[Deterministic execution and approved tools]
 R --> P[Authorized AI providers]
 P --> E
 E --> X[Apps Script scheduler / GitHub Actions]
 X --> V[Google Drive intelligence vault]
 X --> H[GitHub project repositories]
 V --> Q[Independent evaluation and learning]
 H --> Q
 Q --> S
 K[Owner approval / kill switch] --> G
 K --> D
```
The supervisor is a logical role, not an always-running model. Routine work bypasses LLM calls. Scheduler uses durable leases, bounded batches and checkpoints. Gateway and engine both enforce permissions. Drive is storage, not compute. No provider is assumed free or unlimited.

## Agent organization
```mermaid
flowchart TD
 S[Master Supervisor] --> E[Engineering]
 S --> I[Intelligence]
 S --> V[Verification]
 S --> O[Operations]
 E --> E1[Repository Engineer]
 E --> E2[UI UX Reviewer]
 I --> I1[Research Agent]
 I --> I2[Knowledge Curator]
 I --> I3[Memory Steward]
 V --> V1[QA Evaluator]
 V --> V2[Security Reviewer]
 V --> V3[Recovery Agent]
 O --> O1[Task Dispatcher]
 O --> O2[Quota Controller]
 O --> O3[Reporting Agent]
```
12 logical roles total including supervisor. Independent QA/security review; no self-approval for high-risk work. Reuse existing roles if equivalent.

## Learning loop
```mermaid
flowchart LR
 T[Mission] --> M[Retrieve scoped memory]
 M --> P[Plan and execute]
 P --> V[Independent verification]
 V --> J[Mistake journal]
 J --> R[Propose rule]
 R --> E[Replay and evaluate]
 E --> A{Approval required?}
 A -->|Yes| H[Owner approval]
 A -->|No| S[Versioned rule store]
 H --> S
 S --> T
```
Rejected rules are quarantined; rollback supported. No autonomous modification of security or owner constraints. Distinguish facts, hypotheses and verified lessons.

## Design system
Premium dark-first, Apple-inspired restraint and Linear-like density; light theme optional using semantic tokens. Existing AXIOM branding takes precedence. No imitation of proprietary logos. Colors: canvas #0B101B, surface #151E30, elevated #1D2940, border #2B3950, primary #8BA5FF, text #F4F7FF, muted #A9B5CB, success #5BD5B0, warning #F3BD70, danger #FF858D. Verify WCAG AA contrast for actual combinations. Use system font stack (system-ui, Roboto, sans-serif), no blocking remote fonts. Type scale 12/14/16/20/24/32 px; tabular numerals for metrics. Spacing 4/8/12/16/24/32 px; card radius 12–16 px; touch targets at least 44 px. Icons from existing icon system or lightweight inline SVG. No heavy 3D or animation libraries; reduced motion honored.

## Mobile home wireframe (illustrative, not live data)
```text
┌──────────────────────────────────┐
│ ◇ A X I O M            Alerts   │
│ AUTONOMOUS INTELLIGENCE          │
├──────────────────────────────────┤
│ MASTER INTELLIGENCE              │
│         [static neural orb]      │
│ Plan · Execute · Learn · Improve │
│ [Actual scheduler status]        │
│ Last run / Next run / Pause      │
├────────────────┬─────────────────┤
│ Agent roles    │ Priority projects│
│ Actual count   │ Actual count    │
├────────────────┼─────────────────┤
│ Memory vault   │ Cost / quota    │
│ Actual status  │ Actual usage    │
├────────────────┴─────────────────┤
│ PROJECT COMMAND CENTRE           │
│ AXIOM       status / next task  >│
│ PARL        status / next task  >│
│ IntelMesh   status / next task  >│
│ GemRadar AI status / next task  >│
├──────────────────────────────────┤
│ Approval inbox / blocked tasks   │
│ Recent evidence / activity       │
├──────────────────────────────────┤
│ Home   Brain   Agents  Vault  ⚙ │
└──────────────────────────────────┘
```
Static orb is decorative, optional, never indicates actual reasoning. No fake live status. ₹0 is a spending policy target, not an asserted billing result.

## Desktop layout
```text
┌─────────────┬────────────────────────────────────┐
│ AXIOM       │ Global search · Alerts · Profile   │
│ Home        ├─────────────────────┬──────────────┤
│ Brain       │ Master intelligence │ Approvals    │
│ Agents      │ Scheduler / health  │ Blockers     │
│ Projects    ├─────────────────────┴──────────────┤
│ Tasks       │ Agent / Project / Vault / Quota KPIs│
│ Vault       ├─────────────────────┬──────────────┤
│ Providers   │ Project cards       │ Activity     │
│ Settings    │ Task progress       │ Evidence     │
└─────────────┴─────────────────────┴──────────────┘
```
At widths below 768 px use bottom navigation and single-column content; 768–1023 px use adaptive grid; 1024+ px use sidebar and two-column content. Test 320, 360, 390, 768, 1024 and 1440 CSS px. Respect safe areas, keyboard, zoom and orientation.

## Screen specifications
| Screen | Required content and interactions |
|---|---|
| Home | Scheduler last/next run, task counts, actual quota, storage, project cards, approvals, recent evidence; pause action with confirmation |
| Brain | Search scoped memory, facts vs hypotheses, provenance, mistake journal, proposed rules, approval/rejection, rule history and rollback |
| Agents | Role list, capabilities, assigned tasks, last activity, provider and budget; distinguish configured roles from active execution |
| Projects | Authorized repository, mission, checkpoint, open PRs, verified tests, next priority, blocked reason |
| Tasks | Queue, running, retry, blocked, complete; task details, dependencies, evidence, pause/resume/cancel within permissions |
| Vault | Masked Google identity, OAuth status, quota, folder list, last sync, pending/uploading/failed/synced, backup and isolated restore, temporary read/write test |
| Providers | Authorized models, capability, health, quota, last error, reset if known, disable controls; no exposed credentials |
| Settings | RBAC, project permissions, notification preferences, retention, export, kill switch, recovery, cost ceiling |

## Cloud Vault logical structure
```text
AI Autonomous Workspace/
  AgentMemory/       Knowledge/        MistakeJournal/
  LearnedRules/      Projects/         Experiments/
  Evaluations/       Tasks/            Checkpoints/
  Evidence/          ProviderHealth/   SyncQueue/
  Backups/           Audit/            Quarantine/
  Reports/           Config/
```
Map onto existing folders rather than duplicate. Per-project isolation, indexed metadata, schema version, checksums, provenance, revision and retention. No secrets in memory. Backup restore requires isolated validation and explicit confirmation for destructive replacement.

## Interaction and data contracts
Every screen supports loading, empty, stale, error, unauthorized and offline states. Show last verified timestamp and source. Use paginated queries and cached summaries; do not scan Drive on every render. Status colors have text labels. Buttons must call actual authorized backend operations; disable unavailable operations with reason. Confirm destructive or high-risk actions, bind approval to payload hash. Never show a success state until backend confirms. Use existing shared tool registry and endpoints; extend contracts only after inventory. Proposed view models: SystemHealth, ProjectSummary, AgentRole, TaskSummary, VaultStatus, ProviderHealth, ApprovalRequest, EvidenceRecord. All timestamps ISO 8601; counts nullable if unknown.

## Performance and accessibility
Mobile-first for low-memory 32-bit Android browser. Prefer server-rendered or existing lightweight UI; no framework rewrite solely for aesthetics. Lazy load details, virtualize or paginate long lists, avoid polling while hidden, cache safely, no blocking third-party assets. Target initial compressed JS under 150 KB where feasible; measure baseline before enforcing. Target LCP <=2.5s, INP <=200ms, CLS <=0.1 on representative mobile conditions; report actual measurements, not guarantees. Keyboard navigation, focus rings, accessible names, contrast, reduced motion and no horizontal overflow. Test on real low-end device if available; otherwise disclose emulation.

## Implementation acceptance
Read master mission and existing source before coding. Reuse working architecture and styles. Build incremental components with real data and tests; no mock metrics in production. Capture actual mobile and desktop screenshots after implementation, verify each action and failure state, run browser and accessibility tests, publish evidence in ENGINEERING-CHECKPOINT. Keep design and mission linked in README. No new deployment or charges outside existing authorization.
