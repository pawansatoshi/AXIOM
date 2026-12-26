# Architecture decision: shared infrastructure, independent research projects

Date: 2026-12-27 | Status: owner-approved direction; implementation and comparative audit pending.

## Decision
AXIOM is the general-purpose orchestration and reusable infrastructure layer; PARL owns specialized mathematical research and competition-specific solvers. Keep existing repositories independent. IntelMesh, AXBIT and GemRadar are separate domain projects and may consume compatible services only after authorization and validation. Do not duplicate general infrastructure by default, and do not introduce a mandatory AXIOM dependency into PARL.

| Responsibility | Source of truth |
| --- | --- |
| Portable agent coordination, task contracts, model routing, quotas, generic schedulers, backup/restore, skill catalog | AXIOM |
| Mathematical discovery, arithmetic synthesis, register-aware compilation, independent competition verification, puzzle-family analysis and local research loop | PARL |
| Domain-specific business logic and release decisions | Respective project |

## Storage and compute
Google Drive is the primary authorized persistent vault, with separate project namespaces and least-privilege access. GitHub holds versioned non-confidential source and architecture. Compute runs on authorized runners (e.g. existing GitHub Actions or Google Cloud/Apps Script where appropriate), not Drive itself. Preserve portable local execution and independently restorable checkpoints. No new billable resource, quota evasion or unauthorized deployment.

Keep private data, solver artifacts, unreleased discoveries, credentials, and project-specific research memory out of public repositories and unauthorized services. Share only reviewed, licensed, sanitized reusable methods with AXIOM; never share competition data or code contrary to rules. Use versioned service contracts, explicit consent, checksums, scoped credentials, atomic checkpoints, independent verification, and fenced single-writer job leases. A shared vault does not mean shared access to every project's contents.

## Deadline protection and migration strategy
PARL's championship research takes priority: preserve its current working standalone scheduler, verifier, compiled engines, private checkpoints, and agent workflows. Do not stop or migrate active research to build a new infrastructure layer. New Mathematical Discovery Engine capabilities belong in existing PARL research modules and skills, not a parallel platform. Use AI for hypothesis generation where available and deterministic compiled search for autonomous execution; checkpoint reasoning-dependent work when inference is unavailable.

1. Inventory actual modules and compare overlap before making changes. Label each component reusable, project-specific, legacy or unknown.
2. Define optional versioned adapters for common task, checkpoint, budget and skill metadata; reuse existing contracts wherever possible.
3. Test with isolated fixtures and preserve standalone operation when AXIOM, external AI, or primary storage fails. Do not delete existing implementations until equivalent behavior and rollback are proven.
4. Promote only verified, non-confidential reusable techniques into AXIOM's skill registry; maintain provenance and license review.
5. Keep project-specific release/competition permissions and approval gates unchanged.

## Acceptance and evidence
- No mandatory cross-repository runtime dependency; PARL can run deterministic research with AXIOM and commercial AI unavailable, subject to actual compute and quota.
- Restore an authorized private backup and resume without duplicate jobs or checkpoint loss.
- Confirm scoped vault access and no secret/confidential disclosure.
- Confirm no regression in independent validation of all eligible PARL cases; use actual competition instruction counts, not symbolic estimates.
- Report measured scheduled execution, quota usage and recovery results. Do not claim continuous phone-off operation until verified.
- No leaderboard or prize guarantee. No official submissions, financial commitments, registration changes, production deployment or permission expansion without appropriate approval.

This decision supplements existing master missions. It does not authorize a rewrite, migration, spending or publication of private research. Agents should read this before designing overlapping infrastructure and record exceptions with evidence.

## Mandatory knowledge preservation and reuse (2026-12-27)
Every managed research project should preserve its discoveries, not just its winning output. Use existing project-private Drive Research/Skills/Experiments folders and existing experiment ledger, not a new storage platform. At each meaningful checkpoint and before losing an execution session, reconcile artifact inventory with actual source, runnable example, dependency lock, license/provenance, algorithm assumptions, input/output contract, tests, benchmark and negative results, version, SHA-256, and recovery instructions. Record experimental, implemented, verified, archived and reusable status separately. Where a sync is missing, mark pending; do not infer that a folder or mission document proves backup. Restore and verify a sample before claiming archive completeness. Retain prior working snapshots.
For cross-project reuse, derive a generic non-confidential module and synthetic fixtures, check competition/IP rules and owner permissions, then register it in the existing compute/frontier/catalog.json skill lifecycle as proposed until independently benchmarked and reviewed. Do not publish confidential algorithms, competitive solutions, datasets or private evidence in public GitHub repositories. Store private artifacts in authorized Drive only; record safe references separately. Retrieve existing verified skills before building new ones. Do not require AXIOM availability for PARL's ongoing work or delay championship research with a migration. This is a preservation requirement, not evidence of completed exports.
