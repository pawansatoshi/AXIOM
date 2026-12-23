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

You are the team's scheduler. Your solver:
```python
import time
from typing import List, Dict, Any

# ------------------------------------------------------------
#  Set‑partitioning model for crew‑rotation scheduling
# ------------------------------------------------------------
def work(instance: Dict[str, Any], report, deadline: float) -> None:
    """
    Solve the set‑partitioning crew‑scheduling problem.

    Parameters
    ----------
    instance : dict
        Parsed JSON instance (see problem statement).
    report : callable
        report(objective, solution)  – first feasible solution and any improvements.
        report(objective, solution, final=True) – called when optimality is proved.
    deadline : float
        Unix time after which the function must return.
    """
    import numpy as np
    from mip import Model, xsum, BINARY, MINIMIZE, OptimizationStatus

    # ------------------------------------------------------------------
    #  Parse instance
    # ------------------------------------------------------------------
    dims = instance["dimensions"]
    n_rows: int = dims["num_rows"]          # number of flight legs
    n_cols: int = dims["num_cols"]          # number of candidate rotations

    costs: np.ndarray = np.asarray(instance["cost_vector"], dtype=float)

    # columns[i] = list of leg indices covered by rotation i
    columns: List[List[int]] = instance["constraint_matrix_A"]["columns"]

    # ------------------------------------------------------------------
    #  Build leg → rotations adjacency (needed for constraints)
    # ------------------------------------------------------------------
    leg_to_rot: List[List[int]] = [[] for _ in range(n_rows)]
    for rot, legs in enumerate(columns):
        for leg in legs:
            leg_to_rot[leg].append(rot)

    # ------------------------------------------------------------------
    #  QUICK FEASIBLE SOLUTION (greedy exact‑cover)
    # ------------------------------------------------------------------
    uncovered = set(range(n_rows))
    selected: set[int] = set()
    rot_leg_sets: List[set] = [set(legs) for legs in columns]

    # simple greedy: cheapest cost per newly covered leg
    while uncovered:
        best_rot = None
        best_ratio = None
        for r, leg_set in enumerate(rot_leg_sets):
            new_legs = leg_set & uncovered
            if not new_legs:
                continue
            ratio = costs[r] / len(new_legs)
            if best_ratio is None or ratio < best_ratio:
                best_ratio = ratio
                best_rot = r
        if best_rot is None:               # no rotation can cover remaining legs → infeasible
            break
        selected.add(best_rot)
        uncovered -= rot_leg_sets[best_rot]

    # Build and report the greedy solution (if it covers everything)
    if not uncovered:
        greedy_obj = float(costs[list(selected)].sum())
        greedy_solution = {
            "objective_value": greedy_obj,
            "selected_rotations": sorted(selected),
            "variable_values": {str(j): (1.0 if j in selected else 0.0) for j in range(n_cols)},
        }
        report(greedy_obj, greedy_solution)

    # ------------------------------------------------------------------
    #  Time check – return early if we are out of time
    # ------------------------------------------------------------------
    if time.time() >= deadline:
        return

    # ------------------------------------------------------------------
    #  Build exact MIP model (HiGHS via python‑mip)
    # ------------------------------------------------------------------
    m = Model(sense=MINIMIZE, solver_name="GRB")   # GRB falls back to HiGHS if not present
    x = [m.add_var(var_type=BINARY, lb=0, ub=1, obj=costs[j]) for j in range(n_cols)]

    # 1) exact‑cover constraints: each leg must be covered by exactly one rotation
    for leg in range(n_rows):
        rot_list = leg_to_rot[leg]
        if not rot_list:                # impossible instance – nothing to do
            return
        m += xsum(x[r] for r in rot_list) == 1

    # 2) optional base utilisation constraints
    if instance.get("has_base_constraints"):
        base = instance["base_constraints"]
        D = np.asarray(base["D_matrix"], dtype=float)          # shape [num_bases, num_cols]
        lower = np.asarray(base["lower_bounds_d1"], dtype=float)
        upper = np.asarray(base["upper_bounds_d2"], dtype=float)
        num_bases = base["num_bases"]
        for b in range(num_bases):
            m += xsum(D[b, j] * x[j] for j in range(n_cols)) >= lower[b]
            m += xsum(D[b, j] * x[j] for j in range(n_cols)) <= upper[b]

    # ------------------------------------------------------------------
    #  Time limit for the optimiser
    # ------------------------------------------------------------------
    remaining = deadline - time.time()
    if remaining > 0.5:                     # keep a small safety margin
        m.max_seconds = remaining - 0.2

    #  Warm‑start with the greedy solution (if feasible)
    if not uncovered:
        for j in range(n_cols):
            x[j].start = 1 if j in selected else 0

    # ------------------------------------------------------------------
    #  Optimize
    # ------------------------------------------------------------------
    m.optimize()
    status = m.status

    # ------------------------------------------------------------------
    #  Report final (or best feasible) solution found by the MIP
    # ------------------------------------------------------------------
    if status in (OptimizationStatus.OPTIMAL, OptimizationStatus.FEASIBLE):
        chosen = [j for j in range(n_cols) if x[j].x >= 0.99]
        obj = float(costs[chosen].sum())
        final_solution = {
            "objective_value": obj,
            "selected_rotations": sorted(chosen),
            "variable_values": {str(j): (1.0 if j in chosen else 0.0) for j in range(n_cols)},
        }
        report(obj, final_solution, final=(status == OptimizationStatus.OPTIMAL))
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
  File "/work/algorithm/part_scheduler.py", line 22, in work
    from mip import Model, xsum, BINARY, MINIMIZE, OptimizationStatus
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
  File "/work/algorithm/part_scheduler.py", line 22, in work
    from mip import Model, xsum, BINARY, MINIMIZE, OptimizationStatus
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
  File "/work/algorithm/part_scheduler.py", line 22, in work
    from mip import Model, xsum, BINARY, MINIMIZE, OptimizationStatus
ImportError: cannot import name 'Model' from 'mip' (/work/algorithm/mip.py)
no worker reported a solution

Find the cause and write the corrected complete solver. One Python code block.