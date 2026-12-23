# Owner discussion and decisions — 2026-12-23

## Immediate decision
Let Claude finish its current implementation and PARL research without interruption. This document records future requirements; it is not an instruction to interrupt active jobs.

## Architecture agreed
- Each authorized GitHub repository is an isolated project, with separate campaign folders and persistent memory in Google Drive.
- Drive root: https://drive.google.com/drive/folders/1OMPw4GopOjZk2NAzj_BoSJP6vW7XV1V9
- GitHub stores source and engineering history; Drive stores private checkpoints, research, datasets where permitted, task state and recovery manifests; Google Cloud provides verified zero-cost compute; Vercel provides optional live monitoring.
- Maintain project registry, campaign rules and evidence matrix, task queue, best results, experiment history, lessons, resource usage, recovery manifests, integrity hashes and atomic checkpoints.
- Observe, research, plan, execute, independently validate, learn, checkpoint and repeat. Recover automatically, avoid regressions and repeated failed strategies, and schedule next cycles without manual Continue messages.

## Multi-agent upgrade (future requirement)
Twelve logical roles: orchestrator, researcher, mathematician, strategist, engineer, optimizer, independent validator, critic, competition analyst, memory manager, cloud resource manager and recovery agent. Start with 3–4 concurrent roles only where quotas allow; use structured messages, durable queues, peer review and competing hypotheses. Use deterministic Python/C++ workers instead of unnecessary model calls. Demonstrate real collaboration, not simulated roleplay.

## Subscription independence (critical)
Owner reports Claude Pro expires in approximately one week. Claude should build the system, not be a mandatory runtime dependency. Standalone orchestrator, provider adapters (Gemini, Groq, OpenRouter or other authorized free APIs where actually available), quota-aware fallback, persistent scheduling outside Claude, automatic recovery and independent compute. When AI quotas are exhausted, continue eligible deterministic jobs and resume reasoning when available. Verify operation without Claude runtime before expiry. No assumption that free APIs or compute are unlimited or currently authorized.

## PARL first workload
Competition: https://www.kaggle.com/competitions/santa-2026
Repository: https://github.com/pawansatoshi/PARL
Latest screenshot-reported score 179,888 with 1,000 valid programs; previous Codex 179,935; reported leader 118,811, gap 61,077. These are reported, not independently verified here. Older checkpoint missing but no longer blocks progress; official puzzles reportedly recovered. Preserve best valid program per puzzle; prioritize whole-program synthesis, mathematical breakthroughs, shared targets, expression trees and independent validation. Aim for rank 1 and a substantial margin, with aspirational score below 100,000, without guarantees. Match all official campaign criteria and continue until deadline within rules. No submission without explicit owner approval.

## Current status and blockers
Claude screenshot reports project registry, task queue, checkpoint protection (9 tests), isolated folders in project files, rules checklist and engine PR work. A real workload reportedly resumed after interruption with 82 instructions saved but not merged. Drive sign-in expired/reconnect required; Google Cloud compute not yet used; Kaggle notebooks rate limited; permanent unattended operation not verified. Claude cloud jobs may stop when sessions or usage allowance end. Do not represent reported progress as independently verified.

## Guardrails and acceptance
Zero unauthorized spending or trial-credit consumption; verify free quotas and billing before provisioning. Budget alerts are not hard caps. No secret exposure, public competition artifact leakage, destructive operations or unauthorized submissions. Test Drive sync, actual independent execution, interruption recovery, agent collaboration, accurate monitoring, campaign compliance and real benchmark improvements. Optional dashboard must not delay PARL.
Archive future owner decisions as dated notes, separate from active implementation files. Do not modify active code or interrupt current jobs solely to archive discussion.
