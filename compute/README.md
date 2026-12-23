# Compute engine

Python 3.11+, standard library only. Run the tests with `python3 -m unittest discover -s compute/tests` from the repository root.

Heavy, resumable computation in Python. It is separate from the Google engine, gateway and dashboard in pull request 1,
and does not depend on them.

## Where things live

| What | Where |
|---|---|
| Code | `compute/` in this private repository |
| State, checkpoints, competition data | the private workspace folder, never a repository |
| Kaggle credential | the cloud environment's network secret; no code here reads it |

Each repository gets one folder with `CURRENT_STATE.json`, `TASK_QUEUE.json`, `BEST_RESULTS.json`,
`EXPERIMENT_HISTORY.jsonl`, `RECOVERY_MANIFEST.json`, `RESOURCE_USAGE.json` and its campaigns.

## Guarantees

* JSON state is replaced atomically. History is append-only.
* `Project.promote` runs the verifier under a lease and accepts only a strictly better score. Older checkpoints stay.
* `Project.recover` checks the SHA-256 and falls back to the next best intact checkpoint.
* A queue job has one owner. If its heartbeat lapses it is retried, at most three times.
* Adding a job key twice does nothing.

## PARL

```sh
W="<workspace folder>"; S="<private santa-2026 folder with official/ and solver/>"
python3 compute/workers/parl/campaign.py "$W" "$S" import                        # take in verified checkpoints
python3 compute/workers/parl/campaign.py "$W" "$S" local --out /tmp/run --seconds 900
python3 compute/workers/parl/campaign.py "$W" "$S" launch --owner <kaggle user> --seconds 39600
python3 compute/workers/parl/campaign.py "$W" "$S" status
python3 compute/workers/parl/campaign.py "$W" "$S" collect
```

`import` reads only `checkpoints/` in the santa-2026 folder and skips files it has already merged. `local` and `launch`
run it first, so new checkpoints from other agents are always picked up.

`local` resumes if the same `--out` folder is used again. `launch` pushes a private, CPU-only Kaggle notebook with
internet off. `collect` replays every program before merging it. Only one background run is allowed at a time.
Nothing here can submit to the competition.

## Cost rules

Kaggle CPU notebooks and this container only. Google Cloud is not used: its billing state has not been verified,
and its free machine is far smaller than a Kaggle session.
