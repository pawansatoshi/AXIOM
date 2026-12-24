# Architecture

What runs where, and what keeps working when Claude, the subscription or the phone is gone. Proof for each part is in [ENGINEERING-CHECKPOINT.md](../ENGINEERING-CHECKPOINT.md).

## Where things run

```mermaid
flowchart TB
  owner[Owner's phone: dashboard] --> gw
  clients[AI clients: Claude, ChatGPT, others over MCP or REST] --> gw
  subgraph cf[Cloudflare, Free plan]
    gw[Gateway Worker: sign-in, rights, MCP, REST]
    ai[Workers AI: the only model for confidential prompts]
  end
  subgraph g[Google, owner's account]
    timer[Google's timer, every 5 minutes] --> engine[Engine in Apps Script: queue, agents, schedules]
    engine <--> drive[(Drive: tasks, memory, checkpoints, backups)]
  end
  gw <-- signed calls --> engine
  engine --> ai
  engine --> gh[GitHub: code, pull requests, Actions]
  gh -- longer tests and research --> kaggle[Kaggle notebooks, free]
```

| If this is missing | What happens |
| --- | --- |
| The phone, or any open app | Nothing. Google's timer starts the work. |
| Claude or ChatGPT | Nothing. They are clients of the workspace, not a part of it. |
| Free AI quota | Agents pause and continue after the reset. Schedules, backups and tests go on. |
| The gateway | Schedules, backups and GitHub work go on. Agents pause, because the free model is reached through it. |
| Cloudflare | The second address in `fallback/` talks to the engine directly. |
| Google and Cloudflare | `axiom.mjs` runs the same engine and app on any computer from a portable copy, see [PORTABLE.md](PORTABLE.md). |
| The engine's run dies | Its lease ends and the next run continues from the checkpoint in Drive. |

## How the chat answers

1. Calculations and tables in `shared/knowledge.js`, without network.
2. Questions about the workspace, from its own data.
3. Definitions from Wikipedia, shown as reference text.
4. One call to a free model. If none has quota left, the question waits as a task and the answer arrives in the chat.

Research, coding and team goals become background tasks at once. Chat code: `engine/src/65_chat.js`.

## The team

31 roles in [shared/roles.json](../shared/roles.json): one coordinator, six chiefs, 24 specialists. A role is a duty with its own tools and conversation, not a running process.

```mermaid
flowchart TB
  C[Master coordinator]
  C --> R[Research] --> R1[deep research, scientific research, mathematics, critical analysis]
  C --> E[Engineering] --> E1[coding, API integration, database, UI/UX]
  C --> S[Strategy] --> S1[competition, compliance, algorithms, self-learning]
  C --> O[Optimization] --> O1[performance, cloud compute, cost control, scheduling]
  C --> P[Operations] --> P1[memory, Google Drive, GitHub, recovery]
  C --> Q[Quality] --> Q1[security, testing, debugging, independent verification]
```

One goal, as the engine carries it out (`ai_team`, [engine/src/52_team.js](../engine/src/52_team.js)):

```mermaid
stateDiagram-v2
  [*] --> Plan: goal and lessons of the project
  Plan --> Specialist: 1 to 4 steps, and acceptance criteria
  Specialist --> Specialist: next step sees earlier results
  Specialist --> Check
  Check --> Done: pass, with evidence seen through a tool
  Check --> Specialist: fail, at most 2 corrections, lesson saved
  Check --> Failed: still wrong
```

- Every answer of the model is followed by a checkpoint in Drive, so a crash repeats one step at most.
- The verifier has no tool that writes, and its verdict is refused until it has looked at the work.
- Limits: 14 steps for a role, 60 for a goal.
- Whether a team beats one agent at an equal budget is measured by the benchmarks in `compute/frontier/`. Until then that is open.

## Schedules

GitHub starts the scheduled workflows of this private repository rarely: one run on 23 December 2026, an hour late, and none of the others. `repo_schedules` therefore reads the cron lines of the workflows on the default branch every 30 minutes and starts each one that has not run since its time. It cannot start a workflow without a cron line. A repository variable that switches a workflow off still works.

## Memory

The engine works with JSON in `state/`, `memory/` and `checkpoints/`. Every three hours it also writes readable files for each project with work or memory, so that anyone can continue without this program:

```
AI Autonomous Workspace/projects/<project>/
  PROJECT_CONTEXT.md     CURRENT_STATE.json    TASK_QUEUE.json    BEST_RESULTS.json
  EXPERIMENT_HISTORY.jsonl    LESSONS_LEARNED.md    RESOURCE_USAGE.json    RECOVERY_MANIFEST.json
  Context  Missions  Research  Skills  Agents  Tasks  Experiments  Checkpoints
  Verified-Results  Reports  Backups  Campaigns
```

Keys `lesson/…` and `best/…` in shared memory fill LESSONS_LEARNED and BEST_RESULTS. Each file is compared with Google's own SHA-256 after writing, and the weekly system test reads them all back.

The folder named in the final mission, "AI-Autonomous-Workspace", is a different one, made by another app. Google lets the engine open only files it made itself (`drive.file`), which is the narrowest permission and is kept on purpose. PARL's campaign files stay in that other folder.

## Limits that matter

| Limit | Value | Guard |
| --- | --- | --- |
| Google run time | 90 minutes a day, 6 minutes a run | stops starting work at 75 minutes |
| Workers AI | 10,000 neurons a day | the workspace stops at 7,000, then work pauses until 00:00 UTC |
| GitHub Actions, private repositories | 2,000 minutes a month | live checks run weekly; 413 minutes were used on 23 December 2026 |
| Download from GitHub for a backup | about 50 MB | larger repositories report an error |
