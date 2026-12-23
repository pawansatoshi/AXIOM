"""Autonomous research rounds with free AI, run by GitHub Actions without Claude.

research.py STATE   take one step: read finished answers, ask for the next ones, save STATE/research.json

A round: several researchers with different specialities each write an idea, a reviewer corrects each one, the Kaggle
run measures them, and the measurements go into the next round's prompts. The questions run as tasks on the AXIOM
engine, which uses Cloudflare Workers AI inside its free daily allowance. Cloudflare does not train on inputs.
Prompts hold no competition data, no programs, no solver code and no scores, only relative results of the ideas.
Code from an answer is only parsed here. It runs in the offline Kaggle notebook, see ideas.py.
"""
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parents[1]), str(HERE)]
from engine import gateway  # noqa: E402
import ideas  # noqa: E402

PRIVATE_PROVIDERS = {"cloudflare"}  # terms checked 23 December 2026
KEEP = 60
TASK = """We build all target integers from a few start integers with + - * and exact division, using as few steps as \
possible. Every value may be reused, 48 can be held at once, and values stay between 1 and a limit. A solver does the \
search. It gets much better when it is told good helper values to build first, before the targets.

Known facts:
- In many puzzles the targets come from hidden bases: target = k*(B1*B2 + e1) + e2, with bases B of 17 to 22 bits, \
small k and small e. Finding the bases B from the targets helped most.
- A base shows up because target // B is close to another base, or because sqrt(target // k) is close to a base.
- Lists with wrong bases make results worse. A base should be supported by at least two targets.
- Products of two bases were bad helpers: they cost too much to build.
- Helpers above 2**27 cost more to build than they save.

Write Python: helpers(start, targets, limit) returns a list of at most 24 helper integers, or an empty list when \
nothing is well supported. start and targets are lists of ints, 10 to 60 targets, up to 2**60. Time limit 1 second. \
You may import only math, itertools, functools, collections, heapq, bisect, random, fractions."""
FORMAT = "Think briefly. Answer with one short sentence and one Python code block of at most 45 lines."
ROLES = {
    "number theorist": "Use divisibility, greatest common divisors of differences, or continued fractions.",
    "statistician": "Score candidates by how unlikely their matches are by chance, and keep only significant ones.",
    "algorithm engineer": "Use sorting, two pointers or hashing to test many candidate pairs quickly.",
    "structure analyst": "Cluster the targets first, then look for values shared inside one cluster.",
}


def example():
    """An invented puzzle of the known kind, so that no competition data leaves."""
    bases = [214631, 611953, 1048447]
    return [3 * (bases[0] * bases[1] + 5) + 2, bases[0] * bases[2] - 7, 8 * (bases[1] * bases[2] - 1) + 11,
            bases[1] * bases[1] + 40, 5 * (bases[0] * bases[1] - 9) - 3]


def lessons(state):
    tested = [x for x in state["ideas"] if x["status"] == "tested"]
    good = sorted((x for x in tested if x["result"].get("change_percent") is not None),
                  key=lambda x: x["result"]["change_percent"])
    text = "".join(f"- {x['role']}: {x['note']} Result: {summary(x['result'])}\n" for x in tested[-6:])
    text = f"\n\nMeasured so far (negative change is better):\n{text}" if text else ""
    if good:
        text += f"\nThe best idea so far, which you may improve:\n```python\n{good[0]['code']}\n```"
    return text


def summary(r):
    if r.get("change_percent") is None:
        return r.get("error") or "gave no usable helpers"
    return (f"{r['change_percent']}% change in length on {r['puzzles']} puzzles, {r['shorter']} shorter, "
            f"{r['longer']} longer." + (f" Error: {r['error']}." if r.get("error") else ""))


def parse(answer):
    """(note, code) from a model's answer, or None."""
    m = re.search(r"```(?:python|py)?\s*\n(.*?)```", answer, re.S)
    if not m or len(m.group(1)) > 6000:
        return None
    note = " ".join(re.sub(r"[`#*]", "", answer[:m.start()] or answer[m.end():]).split())[:200]
    return note, m.group(1).strip()


def ask(prompt, title, key):
    return gateway.tool("task_create", repeat=True, kind="ai_prompt", title=title, idempotency_key=key,
                        input={"prompt": prompt, "tier": "large"}, max_attempts=3)["id"]


def load(folder):
    file = folder / "research.json"
    return json.loads(file.read_text()) if file.exists() else {"round": 0, "ideas": [], "waiting": []}


def save(folder, state):
    old = [x for x in state["ideas"] if x["status"] in ("tested", "rejected")]
    drop = {x["id"] for x in old[:-KEEP]}
    state["ideas"] = [x for x in state["ideas"] if x["id"] not in drop]
    (folder / "research.json").write_text(json.dumps(state, indent=1) + "\n")


def step(state):
    """Advance the round by whatever is finished. Returns a line for the log."""
    left = []
    for w in state["waiting"]:
        t = gateway.tool("task_get", repeat=True, id=w["task"])
        if t["status"] not in ("done", "failed", "cancelled"):
            left.append(w)
            continue
        got = parse(t["result"] or "") if t["status"] == "done" else None
        idea = next((x for x in state["ideas"] if x["id"] == w["idea"]), None)
        if w["kind"] == "propose" and got:
            state["ideas"].append({"id": w["idea"], "role": w["role"], "note": got[0], "code": got[1],
                                   "status": "proposed"})
        elif w["kind"] == "review" and idea:
            if got and not ideas.problem(got[1]):
                idea.update(code=got[1], review=got[0])
            why = ideas.problem(idea["code"])
            idea.update(status="rejected", note=why) if why else idea.update(status="ready")
    state["waiting"] = left
    if left:
        return f"{len(left)} answers still open"
    fresh = [x for x in state["ideas"] if x["status"] == "proposed"]
    if fresh:
        for x in fresh:
            why = ideas.problem(x["code"])
            x["status"] = "review"
            prompt = (f"{TASK}\n\nA colleague, a {x['role']}, wrote this:\n{x['note']}\n```python\n{x['code']}\n```\n"
                      + (f"It cannot run: {why}\n" if why else "")
                      + "You are the critical reviewer. Look for bugs, time over 1 second and helpers that match by "
                      f"chance. Give the corrected complete function. {FORMAT}")
            state["waiting"].append({"kind": "review", "idea": x["id"],
                                     "task": ask(prompt, f"PARL review {x['id']}", f"parl-review-{x['id']}")})
        return f"asked for {len(fresh)} reviews"
    if any(x["status"] == "ready" for x in state["ideas"]):
        return "ideas are ready for the next Kaggle run"
    others = [p["id"] for p in gateway.tool("provider_list", repeat=True)["providers"]
              if p["enabled"] and p["id"] not in PRIVATE_PROVIDERS]
    if others:
        return f"not asking: {', '.join(others)} may keep or train on prompts"
    state["round"] += 1
    known = lessons(state)
    for n, (role, hint) in enumerate(ROLES.items()):
        idea = f"{state['round']}-{n + 1}"
        prompt = (f"{TASK}\n\nInvented example targets: {example()}{known}\n\nYou are a {role}. {hint} "
                  f"Propose something that was not measured yet. {FORMAT}")
        state["waiting"].append({"kind": "propose", "idea": idea, "role": role,
                                 "task": ask(prompt, f"PARL idea {idea}", f"parl-idea-{idea}")})
    return f"started round {state['round']} with {len(ROLES)} researchers"


def for_run(state):
    """What the next Kaggle run should test: new ideas, and the three best old ones to keep using."""
    good = sorted((x for x in state["ideas"] if x["status"] == "tested" and ideas.useful(x["result"])),
                  key=lambda x: (-x["result"].get("saved", 0), x["result"]["change_percent"]))[:3]
    new = [x for x in state["ideas"] if x["status"] == "ready"]
    return [{"id": x["id"], "code": x["code"]} for x in good + new]


def record(state, results):
    for x in state["ideas"]:
        if x["id"] in results:
            x.update(status="tested", result=results[x["id"]])


if __name__ == "__main__":
    where = Path(sys.argv[1])
    current = load(where)
    print(step(current))
    save(where, current)
