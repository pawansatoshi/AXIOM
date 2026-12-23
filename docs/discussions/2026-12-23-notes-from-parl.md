# Notes from the PARL project, 23 December 2026

General AXIOM work belongs to the AXIOM project. PARL only uses the gateway and keeps its own code in `compute/`.
No general AXIOM build was started there. These points need a change or a check in AXIOM's own code or accounts.

## 1. Confidential prompts: done

Built from PARL at the owner's request, live since 23 December and taken over on the AXIOM branch (`4ef39cc`,
`63a53d4`). Every prompt is confidential unless marked public, and a project also needs the owner's setting "Public AI
questions". Confidential prompts go only to Cloudflare Workers AI and wait when it is used up. Checked live: PARL's
questions waited while Cloudflare gave no answer, and OpenRouter received none. Keep `privacy_routing` in
`provider_list`: without it PARL stops asking while a provider that may train is enabled.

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
