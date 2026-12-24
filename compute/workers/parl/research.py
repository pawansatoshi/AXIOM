"""PARL research rounds with free AI, run by GitHub Actions without Claude.

research.py STATE PROMOTED   queue the ideas in the PROMOTED file for the next Kaggle run

A round: a few specialists from team.json each write an idea and a critic corrects it. A generalist works alone
with the same number of calls, as the control group. lab/lab.py measures all ideas on equal terms, and the measured
gain decides which specialists are asked next. The state is a plain dict, saved as JSON on the lab-state branch.

Questions run as tasks on the AXIOM engine, which uses Cloudflare Workers AI inside its free daily allowance.
Cloudflare does not train on inputs. Every prompt is marked confidential, so the engine never sends it to a provider
that may train on it. Prompts hold no competition data, no programs, no solver code and no scores.
"""
import json
import hashlib
import math
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parents[1]), str(HERE)]
from engine import gateway  # noqa: E402
import ideas  # noqa: E402

ROLES = json.loads((HERE / "team.json").read_text())
KEEP = 80
FORMAT = "Think briefly. Answer with one short sentence and one Python code block of at most 45 lines."


def fresh():
    return {"round": 0, "ideas": [], "waiting": []}


def gain(idea):
    return (idea.get("result") or {}).get("gain_percent") or 0.0


def specialists(state, count):
    """Upper confidence bound: ask those with good measured gains, and those tried least."""
    tested = [x for x in state["ideas"] if x["status"] in ("tested", "rejected")]
    writers = [r for r in ROLES if r.get("kinds") and r["id"] != "generalist"]
    best = max(map(gain, tested), default=0) or 1

    def score(r):
        mine = [max(0, gain(x)) / best for x in tested if x["role"] == r["id"]]
        if not mine:
            return math.inf
        return sum(mine) / len(mine) + math.sqrt(math.log(len(tested) + 1) / len(mine) / 2)
    order = sorted(writers, key=score, reverse=True)
    if len({score(r) for r in order[:count + 1]}) == 1:  # all equally unknown: let every one have a turn
        shift = state["round"] * count % len(order)
        order = order[shift:] + order[:shift]
    return order[:count]


def summary(result):
    text = f"gain {result.get('gain_percent', 0)}%" if result.get("gain_percent") is not None else "no usable output"
    return text + (f", {result['detail']}" if result.get("detail") else "") + \
        (f", error: {result['error']}" if result.get("error") else "")


def lessons(state, kind):
    done = [x for x in state["ideas"] if x["status"] == "tested" and x["kind"] == kind]
    mistakes = [x for x in state.get("mistake_journal", {}).values() if x["kind"] == kind]
    warning = "\nAvoid previously failed approaches:\n" + "\n".join("- " + x["note"] + ": " + x["outcome"] for x in mistakes[-8:]) if mistakes else ""
    if not done:
        return warning
    best = max(done, key=gain)
    text = "\n\nAlready measured, do not repeat (higher gain is better):\n" + "".join(
        f"- {x['note']} Result: {summary(x['result'])}\n" for x in done[-6:])
    return warning + text + (f"\nBest so far, which you may build on:\n```python\n{best['code']}\n```" if gain(best) > 0 else "")


def parse(answer):
    """(note, code) from a model's answer, or None."""
    m = re.search(r"```(?:python|py)?\s*\n(.*?)```", answer, re.S)
    if not m or len(m.group(1)) > 8000:
        return None
    note = " ".join(re.sub(r"[`#*]", "", answer[:m.start()] or answer[m.end():]).split())[:200]
    return note, m.group(1).strip()


def ask(prompt, what, idea):
    return gateway.tool("task_create", repeat=True, kind="ai_prompt", title=f"PARL-LAB {what} {idea}",
                        idempotency_key=f"parl-lab-{what}-{idea}", input={"prompt": prompt, "tier": "large", "privacy": "confidential",
                               "max_tokens": 4000},
                        max_attempts=3)["id"]


def review_prompt(idea, tasks, problem):
    why = problem(idea["kind"], idea["code"])
    own = idea["role"] == "generalist"
    return (f"{tasks[idea['kind']]}\n\n{'You' if own else 'A colleague'} wrote this:\n{idea['note']}\n"
            f"```python\n{idea['code']}\n```\n" + (f"It cannot run: {why}\n" if why else "")
            + ("Improve it." if own else "You are the critical reviewer. Look for bugs, slow loops and wrong assumptions.")
            + f" Give the corrected complete function. {FORMAT}")


def open_providers():
    """Providers that could get our prompts although their terms allow training. An engine without privacy routing falls
    back to any enabled provider, so then every one but Cloudflare counts."""
    got = gateway.tool("provider_list", repeat=True)
    if got.get("privacy_routing"):
        return []
    return [p["id"] for p in got["providers"] if p["enabled"] and p["id"] != "cloudflare"]


def step(state, tasks, problem, count=3):
    """Advance the round by whatever is finished. Returns a line for the log.

    tasks holds the instructions per kind of idea; problem(kind, code) says why code may not run, or None.
    """
    left, open_ = [], []
    for w in state["waiting"]:
        t = gateway.tool("task_get", repeat=True, id=w["task"])
        if t["status"] not in ("done", "failed", "cancelled"):
            left.append(w)
            open_.append(f"{w['idea']} {t['status']} until {t.get('next_run')} {t.get('error') or ''}".strip())
            continue
        # The engine names the provider in its checkpoint, so the log proves where a prompt went.
        print(w["what"], w["idea"], t["status"], *[c["summary"] for c in t.get("checkpoints") or []][-1:], t.get("error") or "")
        got = parse(t["result"] or "") if t["status"] == "done" else None
        idea = next((x for x in state["ideas"] if x["id"] == w["idea"]), None)
        if w["what"] == "idea" and t["status"] != "done":
            continue  # a failed service says nothing about the author
        if w["what"] == "idea":
            base = {"id": w["idea"], "role": w["role"], "kind": w["kind"]}
            state["ideas"].append({**base, "note": got[0], "code": got[1], "status": "proposed"} if got else
                                  {**base, "note": "no usable answer", "code": "", "status": "rejected"})
        elif idea:
            if got and not problem(idea["kind"], got[1]):
                idea.update(code=got[1], review=got[0])
            why = problem(idea["kind"], idea["code"])
            idea.update(status="rejected", note=why) if why else idea.update(status="ready")
    state["waiting"] = left
    if any(" paused" in x for x in open_):
        for p in gateway.tool("provider_list", repeat=True)["providers"]:
            if p["enabled"]:
                print("provider", {k: p.get(k) for k in ("id", "confidential", "available", "used_today", "daily_requests",
                                                         "resume_at", "last_error")})
    if left:
        return f"{len(left)} answers still open: " + "; ".join(open_)
    proposed = [x for x in state["ideas"] if x["status"] == "proposed"]
    if proposed and (others := open_providers()):
        return f"not asking: {', '.join(others)} may keep or train on prompts"
    for x in proposed:
        x["status"] = "review"
        state["waiting"].append({"what": "review", "idea": x["id"],
                                 "task": ask(review_prompt(x, tasks, problem), "review", x["id"])})
    if proposed:
        return f"asked for {len(proposed)} reviews"
    if any(x["status"] == "ready" for x in state["ideas"]):
        return "ideas are waiting to be measured"
    if others := open_providers():
        return f"not asking: {', '.join(others)} may keep or train on prompts"
    group = specialists(state, count) + [r for r in ROLES if r["id"] == "generalist"]
    state["round"] += 1
    for n, r in enumerate(group):
        idea, kind = f"{state['round']}-{n + 1}", r["kinds"][(state["round"] - 1) % len(r["kinds"])]
        who = "" if r["id"] == "generalist" else f"You are the team's {r['id']} for {r['domain']}. "
        prompt = (f"{tasks[kind]}{lessons(state, kind)}\n\n{who}{r['hint']} Propose something that was not "
                  f"measured yet. {FORMAT}")
        state["waiting"].append({"what": "idea", "idea": idea, "role": r["id"], "kind": kind,
                                 "task": ask(prompt, "idea", idea)})
    return f"started round {state['round']}: " + ", ".join(r["id"] for r in group)


def trim(state):
    """Forget the oldest finished ideas, but never one that gained something."""
    old = [x for x in state["ideas"] if x["status"] in ("tested", "rejected") and gain(x) <= 0]
    journal = state.setdefault("mistake_journal", {})
    for x in old:
        fingerprint = hashlib.sha256((x["kind"] + "\0" + (x.get("code") or x.get("note", ""))).encode()).hexdigest()
        journal[fingerprint] = {"kind": x["kind"], "note": x.get("note", "")[:200],
                                "outcome": summary(x.get("result") or {})[:300], "id": x["id"]}
    drop = {x["id"] for x in old[:-KEEP]}
    state["ideas"] = [x for x in state["ideas"] if x["id"] not in drop]


def scoreboard(state):
    """Specialists with review against the control group: the same number of calls per idea."""
    out = {}
    for name, own in (("specialists", False), ("generalist alone", True)):
        rows = [x for x in state["ideas"] if x["status"] in ("tested", "rejected") and (x["role"] == "generalist") is own]
        good = [x for x in rows if x.get("promoted")]
        out[name] = {"ideas": len(rows), "usable": sum(x["status"] == "tested" for x in rows), "promoted": len(good),
                     "mean_gain_percent": round(sum(max(0, gain(x)) for x in rows) / len(rows), 3) if rows else None}
    return out


# ---- the PARL side: what the Kaggle run tests on the real puzzles ----
def load(folder):
    file = folder / "research.json"
    return json.loads(file.read_text()) if file.exists() else {"ideas": []}


def save(folder, state):
    (folder / "research.json").write_text(json.dumps(state, indent=1) + "\n")


def adopt(state, promoted):
    """Queue ideas that proved themselves in the lab. Every idea comes over once. Returns how many are new."""
    known = {x["id"] for x in state["ideas"]}
    new = [{"id": f"lab-{x['id']}", "role": x["role"], "kind": x["kind"], "note": x["note"], "code": x["code"],
            "status": "ready"} for x in promoted if f"lab-{x['id']}" not in known]
    state["ideas"] += new
    return len(new)


def for_run(state):
    """What the next Kaggle run should test: new ideas, and the three best old ones to keep using."""
    good = sorted((x for x in state["ideas"] if x["status"] == "tested" and ideas.useful(x["result"])),
                  key=lambda x: (-x["result"].get("saved", 0), x["result"].get("change_percent") or 0))[:3]
    new = [x for x in state["ideas"] if x["status"] == "ready"][:8]
    return [{"id": x["id"], "kind": x.get("kind", "helpers"), "code": x["code"]} for x in good + new]


def record(state, results):
    for x in state["ideas"]:
        if x["id"] in results:
            x.update(status="tested", result=results[x["id"]])


if __name__ == "__main__":
    where, found = Path(sys.argv[1]), Path(sys.argv[2])
    current = load(where)
    count = adopt(current, json.loads(found.read_text())) if found.exists() else 0
    if count:
        save(where, current)
    print(f"{count} new ideas from the lab")
