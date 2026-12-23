# FrontierOR campaign

An independent campaign for the FrontierOR Challenge, team AXIOM, Main track. It shares AXIOM's gateway, Drive and
GitHub, but no state or schedule with PARL.

| What | Where |
|---|---|
| Official API client, problem sync, guarded submission | `api.py` |
| Our solvers for the testing stage | `solvers/<slug>/solve.py` |
| Reusable solver kit: racing workers, integer model, large neighbourhood search | `../../optkit/` |
| The challenge's sandbox and checkers on this machine | `bench.py` |
| Agent team that writes solvers for unseen problems | `team/` |
| Practice instances | `generate.py` |
| Scheduled run | `.github/workflows/frontieror.yml` |
| Memory: questions, answers, code, measurements, lessons | branch `frontieror-state`, copied to Google Drive |

```sh
python3 compute/workers/frontieror/bench.py pack /tmp/algorithms
python3 compute/workers/frontieror/bench.py run problems /tmp/algorithms      # needs Docker
python3 compute/workers/frontieror/team/team.py run problems state --only hoffman1993
```

`problems` is the artifact `frontieror-problems` of the scheduled run, or the output of `api.py sync problems`.

## How the team works

An analyst classifies the problem and picks three specialists. A tester writes a generator of further instances. Every
specialist writes a solver on the kit and repairs it with the sandbox's messages. A critic revises the leader. The best
solvers, the two best together and what we already have are compared on public and held-out instances. Answers and
measurements are stored by content, so an interrupted run continues without asking or measuring twice.

In GitHub Actions the answers come from Cloudflare Workers AI through the gateway, marked confidential. That model is
limited to 4,000 tokens per answer and a small daily allowance. Anywhere else the questions wait as files in
`state/<slug>/ask/`, and a stronger agent can answer them. Prompts hold statement, schemas, our code and results, but no
instance data.

## Rules we keep

* Nothing is submitted unless the owner starts the workflow by hand with `submit` set to `yes`.
* We use only the instances that the platform lists as public. Larger instances of some problems are published
  elsewhere; they may be the private ones, so we leave them alone.
* In the testing stage the workflow writes all code, without hand edits. In Stage 1 hand edits are allowed.
* Problem data and solvers stay in this private repository and the owner's Drive.
