"""The agent team that writes an algorithm for a problem it has never seen, without a person.

team.py run DATA STATE [--minutes N]       work on every problem that has no solver yet, continue where the last run stopped
team.py run DATA STATE --only SLUG         work on one problem, also if it has a solver, which the team then has to beat
team.py collect DATA STATE OUT             the algorithms to submit, the team's winners and our own solvers

An analyst reads the problem and picks specialists. Each writes a solver on the shared kit. A tester writes a generator
of further instances, some of which only judge the final choice. The bench runs everything in the challenge's sandbox
with its checker. Failures go back to the author, a critic revises the leader, and the best solvers race in the end.

Every question and every measurement is kept in STATE under a hash of its content. After an interruption the same code
runs again from the top and passes over everything that is already there, so nothing is asked or measured twice.

Answers come from AXIOM's gateway in GitHub Actions. Elsewhere, questions wait as STATE/<slug>/ask/<key>.md for any
agent, which writes <key>.answer.md. Prompts hold the statement, the schemas and our own code and scores, no instances.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parents[2]), str(HERE.parent)]
import bench  # noqa: E402
from engine import gateway  # noqa: E402

ROLES = {r["id"]: r for r in json.loads((HERE / "roles.json").read_text())}
GUIDE = (HERE / "guide.md").read_text()
REPAIRS, REVISIONS, SPECIALISTS = 2, 3, 3
SEEDS = {"learn": (1, 2), "judge": (3, 4)}  # of generated instances; the authors never hear of the judging ones


class Pending(Exception):
    """An answer is not there yet, or the time of this run is used up. Everything done so far is saved."""


class Desk:
    """Questions, answers and measurements of one problem, on disk."""

    def __init__(self, home, slug, deadline=float("inf"), wait=300):
        self.home, self.slug, self.deadline, self.wait = Path(home) / slug, slug, deadline, wait
        for d in ("ask", "code", "extra"):
            (self.home / d).mkdir(parents=True, exist_ok=True)
        self.file = self.home / "measured.json"
        self.measured = json.loads(self.file.read_text()) if self.file.exists() else {}

    def ask(self, prompts):
        """{name: prompt} to {name: answer}. All are asked at once."""
        keys, open_ = {n: f"{n}-{digest(p)}" for n, p in prompts.items()}, {}
        for n, key in keys.items():
            if not (self.home / "ask" / f"{key}.answer.md").exists():
                (self.home / "ask" / f"{key}.md").write_text(prompts[n])
                open_[n] = key
        if open_ and not os.environ.get("ACTIONS_ID_TOKEN_REQUEST_URL"):
            raise Pending(f"questions wait for answers: {', '.join(open_.values())}")
        tasks = {n: gateway.tool("task_create", repeat=True, kind="ai_prompt", title=f"FRONTIEROR {self.slug} {key}",
                                 idempotency_key=f"frontieror-{self.slug}-{key}", max_attempts=3,
                                 input={"prompt": prompts[n], "tier": "large", "privacy": "confidential",
                                        "max_tokens": 4000})["id"] for n, key in open_.items()}
        end = min(self.deadline, time.time() + self.wait)
        while tasks:
            for n, task in list(tasks.items()):
                t = gateway.tool("task_get", repeat=True, id=task)
                if t["status"] in ("done", "failed", "cancelled"):
                    (self.home / "ask" / f"{keys[n]}.answer.md").write_text(t.get("result") or "" if t["status"] == "done" else "")
                    del tasks[n]
            if tasks:
                if time.time() + 20 > end:
                    raise Pending(f"{len(tasks)} answers still open")
                time.sleep(20)
        return {n: (self.home / "ask" / f"{key}.answer.md").read_text() for n, key in keys.items()}

    def keep(self, key, make):
        if key not in self.measured:
            self.measured[key] = make()
            tmp = self.file.with_suffix(".new")
            tmp.write_text(json.dumps(self.measured, indent=1))
            tmp.replace(self.file)
        return self.measured[key]


def digest(*parts):
    return hashlib.sha256("\n\0".join(parts).encode()).hexdigest()[:12]


def code_in(answer):
    blocks = re.findall(r"```(?:python|py)?[ \t]*\n(.*?)```", answer, re.S)
    return max(blocks, key=len).strip() + "\n" if blocks else None


def json_in(answer):
    for m in re.finditer(r"\{", answer):
        try:
            return json.JSONDecoder().raw_decode(answer[m.start():])[0]
        except ValueError:
            continue
    return {}


class Problem:
    def __init__(self, folder):
        self.folder, self.slug = Path(folder), Path(folder).name
        self.d = json.loads((self.folder / "problem.json").read_text())
        self.sense = "min" if self.d["objective"].startswith("min") else "max"
        limits = self.folder / "limits.json"
        self.limits = json.loads(limits.read_text()) if limits.exists() else \
            {i["name"]: i["time_limit_s"] for i in json.loads((self.folder / "instances" / "index.json").read_text())}
        self.public = {n: self.folder / "instances" / f"{n}.json" for n in self.limits}

    def text(self):
        def schema(x):
            return x if isinstance(x, str) else json.dumps(x)
        return (f"# Problem: {self.d['name']} ({'minimise' if self.sense == 'min' else 'maximise'})\n\n{self.d['description']}\n\n"
                f"# Instance (annotated JSON)\n\n{schema(self.d['instance_schema'])}\n\n"
                f"# Solution (annotated JSON)\n\n{schema(self.d['solution_schema'])}\n")


class Team:
    def __init__(self, problem, desk, run=None, incumbent=None, lessons="", log=print):
        """run(folder, instance file, seconds) measures a solver folder, incumbent is the folder of one we have."""
        self.p, self.desk, self.run, self.incumbent = problem, desk, run, incumbent
        self.lessons, self.log, self.instances = lessons, log, {"learn": dict(problem.public), "judge": {}}
        self.limit = max(problem.limits.values())

    # ---- measuring ----
    def folder(self, parts):
        """A folder that can be submitted, for {name: code} or for the incumbent."""
        if parts is None:
            return self.incumbent
        home = self.desk.home / "code" / digest(*sorted(parts.values()))
        if not (home / "solve.py").exists():
            tmp = home.with_name(home.name + ".new")
            shutil.rmtree(tmp, ignore_errors=True)
            shutil.rmtree(home, ignore_errors=True)
            (tmp / "x").mkdir(parents=True)
            names = [f"part_{re.sub(r'\W', '_', n)}" for n in parts]
            for n, code in zip(names, parts.values()):
                (tmp / "x" / f"{n}.py").write_text(code)
            (tmp / "x" / "solve.py").write_text(
                "from optkit import load, main\n\nif __name__ == \"__main__\":\n"
                f"    main([load(n) for n in {names}], {self.p.sense!r}, check=\"feasibility_check.py\")\n")
            shutil.copytree(self.p.folder / "checker", tmp / "x", dirs_exist_ok=True)
            bench.pack(tmp, tmp / "out")
            (tmp / "out" / "x").rename(home)
            shutil.rmtree(tmp)
        return home

    def measure(self, parts, part="learn"):
        """{instance: result} of a solver on the learning or the judging instances."""
        home, out = self.folder(parts), {}
        name = "incumbent-" + digest(*(f.read_text() for f in sorted(home.glob("*.py")))) if parts is None else home.name
        for i, file in self.instances[part].items():
            limit = self.p.limits.get(i, self.limit)

            def go():
                if time.time() + limit + 60 > self.desk.deadline:
                    raise Pending("the time of this run is used up")
                return self.run(home, file, limit)
            out[i] = self.desk.keep(f"{name}/{i}", go)
        return out

    def scores(self, results):
        """{solver: mean ratio to the best result known on each instance}. 0 for a failure, as in the challenge."""
        names = {i for r in results.values() for i in r}
        best = {}
        for i in names:
            good = [r[i]["objective"] for r in results.values() if r[i]["feasible"]]
            best[i] = (min if self.p.sense == "min" else max)(good, default=None)

        def ratio(x, b):
            if not x["feasible"]:
                return 0.0
            v = x["objective"]
            if v == b:
                return 1.0
            a, c = (b, v) if self.p.sense == "min" else (v, b)
            return max(0.0, a / c) if a > 0 and c > 0 else 1 / (1 + abs(v - b) / max(1e-9, abs(b), abs(v)))
        return {s: sum(ratio(r[i], best[i]) for i in names) / max(1, len(names)) for s, r in results.items()}

    # ---- thinking ----
    def tell(self, results):
        lines = []
        for i, r in results.items():
            lines.append(f"- {i}: " + (f"feasible, objective {r['objective']}, {r['seconds']} s" if r["feasible"] else
                                       f"FAILED: {r['error']}") + (f"\n  end of the output:\n{r['log'][-700:]}" if not r["feasible"] else ""))
        return "\n".join(lines)

    def analyse(self):
        roles = "\n".join(f"- {r['id']}: {r['for']}" for r in ROLES.values())
        got = json_in(self.desk.ask({"analyst": f"""{self.p.text()}
You lead a team that writes a heuristic or exact solver for this problem. Each instance gets {self.limit} seconds on 2 \
CPU cores. Specialists:
{roles}
{self.lessons}
Answer with one JSON object only: {{"kind": "short name of the problem class", "facts": ["at most 6 facts that a good \
solver must use: structure, bounds, dominated decisions, traps in the constraints"], "specialists": ["{SPECIALISTS} ids, most \
promising first"]}}"""})["analyst"])
        chosen = [s for s in got.get("specialists") or [] if s in ROLES]
        chosen += [s for s in ("neighbourhood", "searcher", "modeller") if s not in chosen]
        return {"kind": str(got.get("kind", ""))[:80], "facts": [str(f)[:300] for f in got.get("facts") or []][:6],
                "specialists": chosen[:SPECIALISTS]}

    def task(self, plan):
        facts = "".join(f"- {f}\n" for f in plan["facts"])
        return f"{self.p.text()}\n# Facts from our analyst (check them)\n{facts}\n# The kit\n{GUIDE}\nTime limit: {self.limit} s.\n"

    def generator(self):
        """More instances. They count only once a solver has shown that they can be solved."""
        code = code_in(self.desk.ask({"tester": f"""{self.p.text()}
Write realistic random test instances for this problem: Python code (numpy allowed) that defines make(seed, size) and \
returns the instance as a dict that follows the instance schema exactly. size 1.0 means about as large as a realistic hard \
instance, 0.3 a small one. Every instance must have a feasible solution, so plan one first and build the data around \
it. Constraints should bind. Answer with one Python code block of at most 80 lines."""})["tester"])
        if not code:
            return
        file = self.desk.home / "extra" / f"make-{digest(code)}.py"
        file.write_text(code)
        for part, seeds in SEEDS.items():
            for s in seeds:
                target = file.with_name(f"{file.stem}-{s}.json")
                if self.desk.keep(f"make/{target.stem}", lambda: self.make(file, s, target)) and (
                        target.exists() or self.make(file, s, target)):  # instances are not backed up, only their generator
                    self.instances[part][target.stem] = target

    def make(self, file, seed, target):
        """Run the generator in the sandbox, because a model wrote it."""
        got = self.run(file, seed, None)
        if got:
            target.write_text(got)
        return bool(got)

    def write(self, plan):
        """Every specialist's solver, repaired until it works or its chances are used up."""
        task, drafts = self.task(plan), {}
        prompts = {s: f"{task}\nYou are the team's {s}. {ROLES[s]['hint']}\nWrite the solver. One Python code block." for s in plan["specialists"]}
        for turn in range(REPAIRS + 1):
            for s, answer in self.desk.ask({f"{s}-{turn}": p for s, p in prompts.items()}).items():
                s, code = s.rsplit("-", 1)[0], code_in(answer)
                if code:
                    drafts[s] = code
            prompts = {}
            for s, code in drafts.items():
                results = self.measure({s: code})
                self.log(f"{s} try {turn + 1}: " + ", ".join(f"{i} {r['objective'] if r['feasible'] else r['error'][:80]}" for i, r in results.items()))
                if not all(r["feasible"] for r in results.values()):
                    prompts[s] = (f"{task}\nYou are the team's {s}. Your solver:\n```python\n{code}```\nThe sandbox says:\n{self.tell(results)}\n"
                                  "Find the cause and write the corrected complete solver. One Python code block.")
            if not prompts:
                break
        return drafts

    def improve(self, plan, drafts):
        """The critic revises the leader. A revision replaces it only if it scores better."""
        for turn in range(REVISIONS):
            results = {s: self.measure({s: c}) for s, c in drafts.items()}
            if self.incumbent:
                results["incumbent"] = self.measure(None)
            scores = self.scores(results)
            leader = max(drafts, key=scores.get)
            others = "\n".join(f"{s}: {self.tell(r)}" for s, r in results.items() if s != leader)
            answer = self.desk.ask({f"critic-{turn}": f"""{self.task(plan)}
You are the team's critic. Our leading solver, by {leader}:
```python
{drafts[leader]}```
Its results:
{self.tell(results[leader])}
Results of the others on the same instances:
{others}
Find its weakest point: slow evaluation, poor moves, idle time, no restart, a bad start. Then write the improved \
complete solver. One Python code block."""})[f"critic-{turn}"]
            code = code_in(answer)
            if code:
                got = self.measure({"critic": code})
                now = self.scores({**results, "critic": got})
                self.log(f"revision {turn + 1} of {leader}: {now['critic']:.4f} against {now[leader]:.4f}")
                if now["critic"] > now[leader]:
                    drafts[f"{leader.split('+')[0]}+{turn + 1}"] = code
        return drafts

    def choose(self, drafts):
        """The final choice: single solvers, the two best together and what we had, on learning and judging instances."""
        options = {s: {s: c} for s, c in drafts.items()}
        order = sorted(options, key=self.scores({s: self.measure(o) for s, o in options.items()}).get, reverse=True)
        final = {s: options[s] for s in order[:2]}
        if len(order) > 1:
            final[" with ".join(order[:2])] = {**options[order[0]], **options[order[1]]}
        if self.incumbent:
            final["incumbent"] = None
        results = {s: {**self.measure(o), **self.measure(o, "judge")} for s, o in final.items()}
        # An instance that nobody solves says nothing: the generator may have made it impossible.
        dead = {i for i in {i for r in results.values() for i in r} - set(self.p.public)
                if not any(r[i]["feasible"] for r in results.values())}
        results = {s: {i: x for i, x in r.items() if i not in dead} for s, r in results.items()}
        scores = self.scores(results)
        works = {s: all(r[i]["feasible"] for i in self.p.public) for s, r in results.items()}
        best = max(final, key=lambda s: (works[s], scores[s], s == "incumbent"))
        return {"winner": best, "works": works[best], "folder": str(self.folder(final[best]).name),
                "scores": {s: round(x, 5) for s, x in scores.items()},
                "results": {s: {i: x["objective"] if x["feasible"] else x["error"][:200] for i, x in r.items()} for s, r in results.items()}}

    def work(self):
        plan = self.analyse()
        self.log(f"{self.p.slug}: {plan['kind']}, {', '.join(plan['specialists'])}")
        self.generator()
        drafts = self.write(plan)
        if not drafts:
            return {"winner": None, "works": False, "kind": plan["kind"], "scores": {}}
        alive = [i for i in self.instances["learn"] if i in self.p.public or
                 any(self.measure({s: c})[i]["feasible"] for s, c in drafts.items())]
        self.instances["learn"] = {i: self.instances["learn"][i] for i in alive}
        return {"kind": plan["kind"], **self.choose(self.improve(plan, drafts))}


def sandbox(built, problem):
    """How a Team measures: solvers with bench.evaluate, generators in the same container."""
    def run(what, arg, limit):
        if limit is not None:
            return bench.evaluate(built, what, problem.folder, arg, limit)
        return bench.make(built, what, arg)
    return run


def past(state):
    """What won on earlier problems, for the analyst."""
    file = Path(state) / "lessons.json"
    known = json.loads(file.read_text()) if file.exists() else {}
    lines = [f"- {x['kind']}: {x['winner']}" for x in known.values() if x.get("winner")][-12:]
    return known, ("Winners on earlier problems:\n" + "\n".join(lines) + "\n") if lines else ""


def run(data, state, only=None, minutes=None):
    state, deadline = Path(state), time.time() + 60 * minutes if minutes else float("inf")
    state.mkdir(parents=True, exist_ok=True)
    built = bench.environment(data)
    for folder in sorted(p.parent for p in Path(data).glob("*/problem.json")):
        if only not in (None, folder.name):
            continue
        problem, (known, lessons) = Problem(folder), past(state)
        if only is None and (folder.name in known or (
                (HERE.parent / "solvers" / folder.name).exists() and not (state / folder.name).exists())):
            continue  # finished, or solved already and never handed to the team
        packed = state / "incumbent"
        bench.pack(HERE.parent / "solvers", packed)
        have = packed / folder.name
        team = Team(problem, Desk(state, folder.name, deadline), sandbox(built, problem),
                    have if (have / "solve.py").exists() else None, lessons)
        try:
            known[folder.name] = team.work()
            (state / "lessons.json").write_text(json.dumps(known, indent=1))
            print(json.dumps({folder.name: known[folder.name]}, indent=1))
        except Pending as e:
            print(f"{folder.name}: {e}")
        if time.time() > deadline - 120:
            break
    shutil.rmtree(state / "incumbent", ignore_errors=True)


def collect(data, state, out):
    """The algorithms to submit: the team's winners, else our own solvers. Returns {slug: where it comes from}."""
    known, _ = past(state)
    source = {s: "own solver" for s in bench.pack(HERE.parent / "solvers", out)}
    for slug, x in known.items():
        if x.get("works") and x["winner"] != "incumbent":
            shutil.rmtree(Path(out) / slug, ignore_errors=True)
            shutil.copytree(Path(state) / slug / "code" / x["folder"], Path(out) / slug)
            source[slug] = f"team: {x['winner']}"
    wanted = {p.parent.name for p in Path(data).glob("*/problem.json")}
    for slug in set(source) - wanted:
        shutil.rmtree(Path(out) / slug)
    return {s: source.get(s, "MISSING") for s in sorted(wanted)}


def main():
    a = argparse.ArgumentParser()
    sub = a.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("data", type=Path)
    r.add_argument("state", type=Path)
    r.add_argument("--only")
    r.add_argument("--minutes", type=float)
    c = sub.add_parser("collect")
    c.add_argument("data", type=Path)
    c.add_argument("state", type=Path)
    c.add_argument("out", type=Path)
    a = a.parse_args()
    if a.cmd == "run":
        run(a.data, a.state, a.only, a.minutes)
    else:
        print(json.dumps(collect(a.data, a.state, a.out), indent=1))


if __name__ == "__main__":
    main()
