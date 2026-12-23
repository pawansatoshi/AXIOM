# AXIOM — Final continuation mission and autonomous workforce architecture
Owner direction, 2026-12-23. Additive specification; reconcile with latest code and earlier master missions, do not overwrite working systems.

## Final prompt for Claude
Resume immediately from verified checkpoints when quota resets. Read all current AXIOM and AI-Autonomous-Workspace documentation, discussions, design prompts, PRs and project state, plus PARL and FrontierOR campaign requirements. Coordinate existing threads; do not restart completed work or interrupt active jobs. Use remaining Claude subscription to make runtime independent of Claude. Prioritize live proof over UI or documentation.

## Agent hierarchy
Reported implementation: one coordinator plus 19 expert roles and 22 proposed skills; actual independent execution is not yet established. Proposed target: 31 logical roles, not 31 always-running model instances.
| Chief (6) | Supporting specialists (4 each) |
|---|---|
| Research | Deep research, scientific research, mathematics, critical analysis |
| Engineering | Coding, API integration, database, UI/UX |
| Strategy | Competition, compliance, algorithms, self-learning |
| Optimization | Performance, cloud compute, cost control, scheduling |
| Operations | Memory, Google Drive, GitHub, recovery |
| Quality | Security, testing, debugging, independent verification |

One master coordinator supervises six chiefs and 24 supporting specialists. Reuse existing roles rather than duplicate them. Dynamic deterministic Python/C++ worker pool is separate. Small tasks activate only necessary roles; complex tasks activate more within verified quotas. Use structured task contracts, independent hypotheses, evidence-based routing, peer review, adversarial validation, durable task leases, idempotent retries, and measurable skill promotion. No simulated collaboration or invented activity.

```mermaid
flowchart TD
 O[Owner mobile control center] --> M[Master coordinator]
 M --> R[Research chief]
 M --> E[Engineering chief]
 M --> S[Strategy chief]
 M --> P[Optimization chief]
 M --> A[Operations chief]
 M --> Q[Quality chief]
 R --> W[24 supporting specialists and dynamic workers]
 E --> W
 S --> W
 P --> W
 A --> W
 Q --> W
 W --> G[Privacy-aware model gateway]
 W --> C[Approved compute and scheduler]
 W --> D[Drive persistent memory]
 W --> H[GitHub code and CI]
 G --> F[Approved AI providers; Claude optional]
 C --> J[Isolated campaign execution]
 D --> J
 H --> J
 J --> V[Independent validation and evidence]
 V --> M
```

## Persistence and runtime
Use authorized Google Drive root https://drive.google.com/drive/folders/1OMPw4GopOjZk2NAzj_BoSJP6vW7XV1V9 and existing Apps Script, approved Google Cloud, GitHub Actions, Cloudflare gateway and Vercel where useful. No unauthorized spend, trial credits or assumption of unlimited compute. Use provider-independent adapters and deterministic workers; pause AI inference when approved quotas exhaust, resume automatically when available. Confidential by default, no fallback to unapproved providers. Verify current provider terms. Keep every repo and campaign isolated. Store project context, mission, state, task queue, best results, experiment history, lessons, resource usage, campaign requirements and recovery manifest; organize research, datasets only where permitted, logs, skills, checkpoints and backups. Incremental/chunked backups with checksums and restore tests. Fix remaining four backups (reported 63/67). Keep tax and other sensitive repos read-only; grant only necessary project permissions. Deployment and sensitive merges require applicable owner approval.

## Live acceptance
Prove with Claude disabled: scheduled job starts, plans, writes code in an authorized branch, runs tests, repairs failure, opens PR, records evidence, restores checkpoint, resumes after worker failure/quota reset, and continues with phone off. Record real timestamps, run IDs, quota usage, output hashes and recovery evidence. Use bounded renewable schedules within campaign deadlines; avoid uncontrolled loops. Existing report: 4/9 workspace tasks complete, independent coding and background execution pending. Do not claim completion until verified.

## Design and mobile UX
Read prior special screenshot-derived design prompt and design documents. Study reactbits.dev and motionsites.ai for original design inspiration; verify licenses and performance. Unslop design skill identity/source must be verified before installation. github.com/unslothai/unsloth is a model tooling reference, not a UI library; use only if justified by measured compute feasibility. Build premium original Apple-inspired interface, refined typography, responsive mobile/desktop, accessible lightweight motion, low-end Android performance. Show actual agent hierarchy, live tasks, project/campaign dashboard, evidence, memory explorer, permissions, approvals, emergency stop, quota and resource charts. Never show mock operational data as real. Create architecture diagrams, mobile wireframes and design documentation. Prioritize independent runtime first.

## Campaigns
PARL: reconcile reported 171760 best with later benchmark 172062; independently validate and preserve best valid per puzzle. First evolved benchmark reportedly failed generalization (20 unseen: 3 better, 16 worse, one remaining outcome unspecified); do not promote weak settings. Research new mathematical methods and compare equal budgets on held-out instances. Preserve running Kaggle jobs; continue scheduled benchmark rounds and reassess after each. FrontierOR: respect official testing and competition deadlines, submission caps, rules and approvals; preserve independent campaign state. Aim for rank 1 without guarantees, unauthorized submissions or rule violations.

## Execution order
1. Resume pending live tests and reconcile permissions.
2. Prove independent runtime, scheduling, recovery and backup integrity.
3. Integrate hierarchical agents and measured skills incrementally.
4. Continue campaign optimization with verified evidence.
5. Complete premium UI and architecture/design artifacts.
6. Record all outcomes in GitHub and Drive; report exact unresolved blockers.
