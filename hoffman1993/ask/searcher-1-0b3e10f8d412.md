# Problem: Set Partitioning for Airline Crew Scheduling (SPP) (minimise)

An airline operates a set of flight legs during a scheduling period and must assign crew rotations to cover every flight leg. A rotation is a pre-generated sequence of flight segments that begins and ends at a crew base, conforms to all applicable work rules, and spans a multi-day duty period. The airline provides a collection of flight legs and candidate rotations. For each rotation, the airline specifies which flight legs it covers and an associated cost representing all incremental expenses of that rotation, including time away from base, per diem and lodging, flying time, and any deadheading (transporting a crew on a flight without serving passengers). The coverage relationship is encoded as a table with one row for each flight leg and one column for each rotation, where each entry is one if the flight leg in that row is included in the rotation in that column, and zero otherwise.

The airline must select a subset of the candidate rotations so that every flight leg is covered by exactly one chosen rotation. This exact coverage requirement means that no flight leg may be left unassigned and no flight leg may appear in two or more selected rotations simultaneously.

In addition to the exact coverage requirement, the problem may include a set of base constraints that enforce contractual and regulatory labor rules governing crew utilization at each crew base. Each base constraint involves a subset of the rotations and stipulates that a weighted combination of the selected rotations from that subset must fall between a specified lower bound and a specified upper bound. The weight assigned to each rotation in the subset is a strictly positive rational number, and both the lower and upper bounds are strictly positive rational numbers with the lower bound strictly less than the upper bound. These weights and bounds are provided by the airline and encode rules such as requiring that the aggregate hours crews stationed at a particular base spend away from home during a duty period lies within prescribed minimum and maximum limits. A problem instance may have zero or more such base constraints.

The goal is to choose the set of rotations that satisfies the exact coverage requirement for every flight leg and simultaneously respects all base constraints, while minimizing the total cost, defined as the sum of the costs of the selected rotations.

# Instance (annotated JSON)

{"dimensions": {"num_rows": "<int> Number of flight legs that must be covered during the scheduling period.", "num_cols": "<int> Number of candidate crew rotations available for selection."}, "cost_vector": "<list[int], length num_cols> Incremental cost of each candidate rotation, including time away from base, per diem, lodging, flying time, and deadheading expenses.", "constraint_matrix_A": {"columns": "<list[list[int]], length num_cols> For each candidate rotation, the sorted list of flight leg indices that the rotation covers."}, "has_base_constraints": "<bool> Whether the instance includes crew base constraints enforcing labor utilization rules.", "base_constraints": {"num_bases": "<int> Number of crew bases subject to labor utilization rules.", "num_constraints": "<int> Number of base constraints enforcing crew utilization limits.", "D_matrix": {"rows": "<list[list[float]], shape [num_bases][num_cols]> Hours away from base that each rotation contributes to each crew base."}, "lower_bounds_d1": "<list[float], length num_bases> Minimum required weighted hours for crew utilization at each base.", "upper_bounds_d2": "<list[float], length num_bases> Maximum allowed weighted hours for crew utilization at each base."}}

# Solution (annotated JSON)

{"objective_value": "<float> Total cost of all selected crew rotations.", "selected_rotations": "<list[int]> Indices of the crew rotations chosen to cover every flight leg.", "variable_values": "<dict, key: '{rotation_index}'> Whether each candidate rotation is selected (1.0) or not (0.0)."}

# Facts from our analyst (check them)
- binary variables with exact‑cover (each flight leg must be covered exactly once)
- very sparse coverage matrix – each rotation covers only a few legs
- column generation is natural because there are many candidate rotations
- additional linear base‑utilisation constraints are simple knapsack‑like bounds
- costs are positive, enabling reduced‑cost pricing
- solution integrality follows from the exact‑cover structure

# The kit
Write a Python file that defines `work(instance, report, deadline)`.

* `instance` is the parsed instance JSON. `deadline` is a `time.time()` value. Stop and return before it.
* Call `report(objective, solution)` at once for the first feasible solution and again for every better one.
  `solution` is the complete JSON answer as plain dict, list, str, int and float, with `objective_value`. Nothing is
  returned. The kit writes the best one that passes the checker, so report early and often.
* Call `report(objective, solution, final=True)` only if it is proven optimal.
* Use the whole time. Always keep the best feasible solution and continue from it.
* Python 3.14 with numpy, scipy, networkx, ortools, highspy, numba and pyvrp. No commercial solvers, no files, no network,
  no processes or threads of your own, at most 4 GB of memory. Never import ortools and highspy in the same file.
* Pure Python loops are about 50 times slower than numba. Put inner loops into `@njit` functions on numpy arrays.
  Compiling costs up to 5 seconds, so report a simple feasible solution before you call them. Seed numpy inside njit.

Optional helpers for integer programs, `from mip import Mip, exact, lns, cpsat`:

* `m = Mip()`; `v = m.var(lo, hi, cost, integer)` returns an index; `m.row([(v, coefficient), ...], lo=..., hi=...)`.
  Costs are minimised, so negate them to maximise.
* `exact(build, decode, start)` returns a `work` function that runs HiGHS. `build(instance)` returns `(m, *extra)`,
  `decode(instance, x, *extra)` returns `(objective, solution)`, `start(instance, m, *extra)` returns a feasible x or None.
* `cpsat(build, decode)` does the same with CP-SAT. All variables must then be integers with integer coefficients.
* `lns(build, decode, parts, start)` keeps most integer variables fixed and re-solves the rest, repeatedly.
  `parts(instance, m, extra, rng, sizes, x)` returns `(kind, array of variable indexes to free)`, where `sizes[kind]` is the
  share of the problem to free and adapts by itself.
* Example: `work = lns(build, decode, parts, start)` at the end of the file.

Time limit: 60 s.

You are the team's searcher. Your solver:
```python
# -*- coding: utf-8 -*-
"""
Set Partitioning for Airline Crew Scheduling (SPP) – minimisation
Solver using the `mip` library (HiGHS) with a cheap greedy start.
"""

from __future__ import annotations

import random
import time
from typing import List, Tuple, Any

# ----------------------------------------------------------------------
# 1.  MIP model construction
# ----------------------------------------------------------------------
def build(instance: dict) -> Tuple[Any, List[Any]]:
    """
    Build a MIP model for the given instance.

    Returns
    -------
    m : mip.Mip
        The model.
    vars : list of mip.Var
        The decision variables (binary, one per rotation).
    """
    from mip import Model, xsum, BINARY

    dims = instance["dimensions"]
    n_rows = dims["num_rows"]      # number of flight legs
    n_cols = dims["num_cols"]      # number of candidate rotations

    costs: List[float] = instance["cost_vector"]

    # ------------------------------------------------------------------
    # variables
    # ------------------------------------------------------------------
    m = Model()
    m.verbose = 0                     # silence the solver output
    x = [m.add_var(name=f"x{j}", var_type=BINARY, obj=costs[j]) for j in range(n_cols)]

    # ------------------------------------------------------------------
    # exact‑cover constraints (one per flight leg)
    # ------------------------------------------------------------------
    # Build a list of which rotations contain each leg
    leg_to_vars: List[List[int]] = [[] for _ in range(n_rows)]
    for j, leglist in enumerate(instance["constraint_matrix_A"]["columns"]):
        for i in leglist:
            leg_to_vars[i].append(j)

    for i, var_idxs in enumerate(leg_to_vars):
        if not var_idxs:                     # no rotation covers this leg → infeasible instance
            raise ValueError(f"Leg {i} is uncovered by any rotation")
        m += xsum(x[j] for j in var_idxs) == 1

    # ------------------------------------------------------------------
    # optional base utilisation constraints
    # ------------------------------------------------------------------
    if instance.get("has_base_constraints", False):
        base = instance["base_constraints"]
        D = base["D_matrix"]                     # list of rows, each row length = n_cols
        lower = base["lower_bounds_d1"]
        upper = base["upper_bounds_d2"]
        n_bases = base["num_bases"]

        for b in range(n_bases):
            coeffs = [(x[j], D[b][j]) for j in range(n_cols) if D[b][j] != 0]
            if coeffs:                          # ignore completely zero rows
                m += xsum(c * var for var, c in coeffs) >= lower[b]
                m += xsum(c * var for var, c in coeffs) <= upper[b]

    return m, x


# ----------------------------------------------------------------------
# 2.  Decode a solution vector into the required JSON format
# ----------------------------------------------------------------------
def decode(instance: dict, x_vals: List[int], m: Any, vars_: List[Any]) -> Tuple[float, dict]:
    """
    Transform the integer solution returned by HiGHS into the output format.

    Parameters
    ----------
    instance : dict
        The problem instance.
    x_vals : list[int]
        0/1 values for each rotation (length = num_cols).

    Returns
    -------
    objective : float
        Total cost of the selected rotations.
    solution : dict
        JSON‑compatible dictionary with the fields required by the checker.
    """
    costs = instance["cost_vector"]
    objective = sum(costs[j] * x_vals[j] for j in range(len(x_vals)))

    selected = [j for j, v in enumerate(x_vals) if v > 0.5]

    variable_values = {str(j): float(x_vals[j]) for j in range(len(x_vals))}

    solution = {
        "objective_value": objective,
        "selected_rotations": selected,
        "variable_values": variable_values,
    }
    return objective, solution


# ----------------------------------------------------------------------
# 3.  Greedy feasible start (optional, may return None)
# ----------------------------------------------------------------------
def _greedy_start(instance: dict, time_limit: float) -> List[int] | None:
    """
    Very cheap constructive heuristic:
    repeatedly pick a rotation that does not intersect already covered legs
    and has the smallest cost per newly covered leg.
    Tries a few random orderings until time runs out.
    Returns a binary list or None if it could not build a feasible solution.
    """
    n_rows = instance["dimensions"]["num_rows"]
    n_cols = instance["dimensions"]["num_cols"]
    costs = instance["cost_vector"]
    leg_lists: List[List[int]] = instance["constraint_matrix_A"]["columns"]
    leg_sets = [set(ls) for ls in leg_lists]

    has_base = instance.get("has_base_constraints", False)
    if has_base:
        base = instance["base_constraints"]
        D = base["D_matrix"]
        lower = base["lower_bounds_d1"]
        upper = base["upper_bounds_d2"]
        n_bases = base["num_bases"]

    # try several random permutations
    attempts = 0
    while time.time() < time_limit and attempts < 30:
        attempts += 1
        uncovered = set(range(n_rows))
        selected = [0] * n_cols

        # random order of rotations to break ties differently each attempt
        order = list(range(n_cols))
        random.shuffle(order)

        progress = True
        while uncovered and progress:
            progress = False
            best_idx = -1
            best_ratio = float("inf")

            for j in order:
                if selected[j]:
                    continue
                legs = leg_sets[j]
                if not legs:
                    continue
                if not legs <= uncovered:          # would overlap already covered leg
                    continue
                ratio = costs[j] / len(legs)
                if ratio < best_ratio:
                    best_ratio = ratio
                    best_idx = j

            if best_idx != -1:
                selected[best_idx] = 1
                uncovered -= leg_sets[best_idx]
                progress = True

        if uncovered:          # greedy failed for this ordering
            continue

        # check base constraints (if any)
        if has_base:
            ok = True
            for b in range(n_bases):
                total = sum(D[b][j] * selected[j] for j in range(n_cols))
                if total < lower[b] - 1e-9 or total > upper[b] + 1e-9:
                    ok = False
                    break
            if not ok:
                continue

        # feasible solution found
        return selected

    return None   # give up – let the MIP start from scratch


def start(instance: dict, m: Any, vars_: List[Any]) -> List[int] | None:
    """
    Return a feasible 0/1 vector (or None) to be used as a warm‑start for HiGHS.
    The helper respects the global deadline: it stops early if time is short.
    """
    # give the heuristic at most half of the remaining time
    # (the `deadline` is not passed to this function, so we use a small static budget)
    deadline = time.time() + 5.0          # 5 seconds for the greedy phase
    return _greedy_start(instance, deadline)


# ----------------------------------------------------------------------
# 4.  Plug everything into the provided helper
# ----------------------------------------------------------------------
from mip import exact

# the competition framework will import `work` from this module
work = exact(build, decode, start)
```
The sandbox says:
- tiny_instance: FAILED: exit code 1
  end of the output:
Traceback (most recent call last):
  File "/work/algorithm/optkit.py", line 55, in _child
    worker(instance, report, deadline)
    ~~~~~~^^^^^^^^^^^^^^^^^^^^^^^^^^^^
  File "/work/algorithm/optkit.py", line 65, in work
    importlib.import_module(name).work(*a)
    ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~^^^^
  File "/work/algorithm/mip.py", line 104, in bnb
    m, *extra = build(instance)
                ~~~~~^^^^^^^^^^
  File "/work/algorithm/part_searcher.py", line 27, in build
    from mip import Model, xsum, BINARY
ImportError: cannot import name 'Model' from 'mip' (/work/algorithm/mip.py)
no worker reported a solution

- make-97a9eaa39306-1: FAILED: exit code 1
  end of the output:
Traceback (most recent call last):
  File "/work/algorithm/optkit.py", line 55, in _child
    worker(instance, report, deadline)
    ~~~~~~^^^^^^^^^^^^^^^^^^^^^^^^^^^^
  File "/work/algorithm/optkit.py", line 65, in work
    importlib.import_module(name).work(*a)
    ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~^^^^
  File "/work/algorithm/mip.py", line 104, in bnb
    m, *extra = build(instance)
                ~~~~~^^^^^^^^^^
  File "/work/algorithm/part_searcher.py", line 27, in build
    from mip import Model, xsum, BINARY
ImportError: cannot import name 'Model' from 'mip' (/work/algorithm/mip.py)
no worker reported a solution

- make-97a9eaa39306-2: FAILED: exit code 1
  end of the output:
Traceback (most recent call last):
  File "/work/algorithm/optkit.py", line 55, in _child
    worker(instance, report, deadline)
    ~~~~~~^^^^^^^^^^^^^^^^^^^^^^^^^^^^
  File "/work/algorithm/optkit.py", line 65, in work
    importlib.import_module(name).work(*a)
    ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~^^^^
  File "/work/algorithm/mip.py", line 104, in bnb
    m, *extra = build(instance)
                ~~~~~^^^^^^^^^^
  File "/work/algorithm/part_searcher.py", line 27, in build
    from mip import Model, xsum, BINARY
ImportError: cannot import name 'Model' from 'mip' (/work/algorithm/mip.py)
no worker reported a solution

Find the cause and write the corrected complete solver. One Python code block.