# Sovereign release gates

Do not declare completion on the basis of unit tests alone. Preserve the existing production system and require explicit approval for production changes.

| Gate | Required evidence |
|---|---|
| P0 audit | Inventory, reconciled PRs, actual scheduler intervals and quota evidence |
| P1 portable core | Local execution and restart with gateway disconnected |
| P2 vault | Verified export/import, provenance, encrypted independent copy |
| P3 agents | End-to-end autonomous task with bounded resources and restart |
| P4 model independence | Actual installed open-weight model inference, no commercial API |
| P5 studio | Mobile browser edit, test and checkpoint against real repository |
| P6 infrastructure | Independent runtime and authenticated failover rehearsal |
| P7 UI | Rendered mobile and desktop usability checks |
| P8 evaluation | Reproducible benchmark, negative controls and regression gates |
| P9 recovery | Restore to fresh environment and verify application behavior |
| P10 release | Combined CI, rollback drill, owner approval, production smoke test |

## Local inference

Install Ollama and an appropriately licensed model on owner-controlled compatible hardware. No automatic installation or download is performed by AXIOM. Run from repository root:

```sh
python3 -m compute.engine.local_model MODEL_NAME "What is 17 times 19?"
```

The adapter targets loopback only, disables proxies and redirects, and never falls back to a cloud provider. The local server must itself be configured to use local weights, not remote/cloud models. A mocked unit test is not evidence of actual inference. The owner's 32-bit Android device is a browser client, not an assumed inference host.

## Outstanding dependencies

Independent compute host, model weights, alternate authenticated runtime, encrypted backup destination, mobile studio implementation and actual outage drills remain outstanding. No spending or production deployment without authorization.
