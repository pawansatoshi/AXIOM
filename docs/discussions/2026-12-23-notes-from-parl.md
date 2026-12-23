# Notes from the PARL project, 23 December 2026

General AXIOM work belongs to the AXIOM project. PARL only uses the gateway and keeps its own code in `compute/`.
No general AXIOM build was started there. These points need a change or a check in AXIOM's own code or accounts.

## 1. Let a task be held to one AI provider

`askAI` tries every enabled provider in order, and `ai_prompt` passes only the tier. With OpenRouter enabled, a prompt
goes there whenever Cloudflare is full or busy, and it may train on prompts. PARL's lab therefore asks nothing now.
An optional `provider` input for `ai_prompt` that pauses the task instead of falling back would solve it.

## 2. Check that the engine's Google permission cannot expire

PARL's Drive backups run through the engine. Google ends permissions after seven days for a Cloud project whose
audience is External and whose status is Testing
([Google](https://support.google.com/cloud/answer/15549945)). `docs/SETUP.md` mentions this only for the route with a
separate Cloud project. Google's page does not mention Apps Script, and which project the engine uses was not checked.
Check: in Apps Script, Project Settings, Google Cloud Platform project. "Default" means that no separate project was
set. If there is a number, the project's audience must be Personal or its status In production. The first possible
expiry is seven days after consent, about 30 December.

## 3. Pieces that may be useful

* `compute/engine/quota.py` estimates this month's GitHub Actions minutes and pauses optional work.
* `compute/workers/parl/research.py` compares specialists plus a critic with one generalist using the same number of
  calls, and asks the roles with the best measured gain more often. No evidence yet that specialists win.
* `compute/workers/parl/lab/` runs generated code in a container without network and judges it on held-out problems.
