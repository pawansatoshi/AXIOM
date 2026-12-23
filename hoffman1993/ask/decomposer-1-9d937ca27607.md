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

You are the team's decomposer. Your solver:
```python
"""
Set‑Partitioning for Airline Crew Scheduling (minimise)

The model is a pure binary set‑partitioning problem with optional
“base” utilisation constraints.

Variables
    x_j ∈ {0,1} – 1 if rotation j is selected
Parameters
    c_j – cost of rotation j
    A[i,j] – 1 if rotation j covers flight‑leg i, else 0
    D[b,j] – hours away from base contributed by rotation j to base b
    d1_b , d2_b – lower / upper bound for the weighted sum at base b

Constraints
    ∑_j A[i,j]·x_j = 1                         ∀ flight‑leg i          (exact cover)
    d1_b ≤ ∑_j D[b,j]·x_j ≤ d2_b               ∀ base b (optional)
Objective
    minimise ∑_j c_j·x_j
"""

import time
from mip import Model, xsum, BINARY, MINIMIZE, OptimizationStatus


def work(instance, report, deadline):
    """
    Build a MIP model with the python‑mip (CBC) solver, solve it within the
    remaining time and report the best feasible solution (and the optimal
    one if proven).

    Parameters
    ----------
    instance : dict
        Parsed JSON instance (see problem statement).
    report : callable
        report(objective, solution) – called for every feasible solution.
        report(objective, solution, final=True) – called once when optimal.
    deadline : float
        Unix time after which the function must return.
    """

    # ------------------------------------------------------------------
    # 1.  Parse the instance
    # ------------------------------------------------------------------
    dims = instance["dimensions"]
    n_rows = int(dims["num_rows"])          # number of flight legs
    n_cols = int(dims["num_cols"])          # number of candidate rotations

    cost = [float(v) for v in instance["cost_vector"]]

    # columns[i] = list of leg indices covered by rotation i (already sorted)
    col_legs = instance["constraint_matrix_A"]["columns"]

    # Build a reverse index: for each leg, which rotations cover it?
    row_to_cols = [[] for _ in range(n_rows)]
    for j, legs in enumerate(col_legs):
        for i in legs:
            row_to_cols[i].append(j)

    # ------------------------------------------------------------------
    # 2.  Optional base‑utilisation data
    # ------------------------------------------------------------------
    has_base = instance.get("has_base_constraints", False)
    if has_base:
        base = instance["base_constraints"]
        n_bases = int(base["num_bases"])
        D = [[float(v) for v in row] for row in base["D_matrix"]]
        d1 = [float(v) for v in base["lower_bounds_d1"]]
        d2 = [float(v) for v in base["upper_bounds_d2"]]
    else:
        n_bases = 0

    # ------------------------------------------------------------------
    # 3.  Build the MIP model
    # ------------------------------------------------------------------
    m = Model(sense=MINIMIZE, solver_name="CBC")
    m.verbose = 0                     # silence solver output

    # binary decision variables
    x = [m.add_var(var_type=BINARY, obj=cost[j]) for j in range(n_cols)]

    # exact‑cover constraints: each leg must be covered exactly once
    for i in range(n_rows):
        cols = row_to_cols[i]
        if not cols:                     # infeasible instance – no covering rotation
            # report infeasibility immediately
            solution = {
                "objective_value": float("inf"),
                "selected_rotations": [],
                "variable_values": {}
            }
            report(float("inf"), solution, final=True)
            return
        m += (xsum(x[j] for j in cols) == 1)

    # base utilisation constraints (if any)
    if has_base:
        for b in range(n_bases):
            expr = xsum(D[b][j] * x[j] for j in range(n_cols))
            m += (expr >= d1[b])
            m += (expr <= d2[b])

    # ------------------------------------------------------------------
    # 4.  Solve – respect the global deadline
    # ------------------------------------------------------------------
    remaining = deadline - time.time() - 0.5          # keep a small safety margin
    if remaining > 0:
        m.max_seconds = remaining

    # start optimisation
    m.optimize()

    # ------------------------------------------------------------------
    # 5.  Extract the best solution found (CBC always keeps the incumbent)
    # ------------------------------------------------------------------
    if m.num_solutions == 0:           # no feasible solution found within the time limit
        # nothing to report – the platform will treat the run as a failure
        return

    best_obj = m.objective_value

    # Build the required JSON‑compatible answer
    selected = [j for j in range(n_cols) if x[j].x >= 0.5]
    var_vals = {str(j): float(x[j].x) for j in range(n_cols)}

    solution = {
        "objective_value": best_obj,
        "selected_rotations": selected,
        "variable_values": var_vals
    }

    # first (and possibly only) feasible solution
    report(best_obj, solution)

    # ------------------------------------------------------------------
    # 6.  Report optimality if proven by the solver
    # ------------------------------------------------------------------
    if m.status == OptimizationStatus.OPTIMAL:
        report(best_obj, solution, final=True)

    # End of work()
```
The sandbox says:
- tiny_instance: FAILED: exit code 1
  end of the output:
^^^^^^^^^^^^^^^^^^^^^^^
  File "<frozen importlib._bootstrap>", line 1406, in _gcd_import
  File "<frozen importlib._bootstrap>", line 1371, in _find_and_load
  File "<frozen importlib._bootstrap>", line 1342, in _find_and_load_unlocked
  File "<frozen importlib._bootstrap>", line 938, in _load_unlocked
  File "<frozen importlib._bootstrap_external>", line 759, in exec_module
  File "<frozen importlib._bootstrap>", line 491, in _call_with_frames_removed
  File "/work/algorithm/part_decomposer.py", line 23, in <module>
    from mip import Model, xsum, BINARY, MINIMIZE, OptimizationStatus
ImportError: cannot import name 'Model' from 'mip' (/work/algorithm/mip.py)
no worker reported a solution

- make-97a9eaa39306-1: FAILED: exit code 1
  end of the output:
^^^^^^^^^^^^^^^^^^^^^^^
  File "<frozen importlib._bootstrap>", line 1406, in _gcd_import
  File "<frozen importlib._bootstrap>", line 1371, in _find_and_load
  File "<frozen importlib._bootstrap>", line 1342, in _find_and_load_unlocked
  File "<frozen importlib._bootstrap>", line 938, in _load_unlocked
  File "<frozen importlib._bootstrap_external>", line 759, in exec_module
  File "<frozen importlib._bootstrap>", line 491, in _call_with_frames_removed
  File "/work/algorithm/part_decomposer.py", line 23, in <module>
    from mip import Model, xsum, BINARY, MINIMIZE, OptimizationStatus
ImportError: cannot import name 'Model' from 'mip' (/work/algorithm/mip.py)
no worker reported a solution

- make-97a9eaa39306-2: FAILED: exit code 1
  end of the output:
^^^^^^^^^^^^^^^^^^^^^^^
  File "<frozen importlib._bootstrap>", line 1406, in _gcd_import
  File "<frozen importlib._bootstrap>", line 1371, in _find_and_load
  File "<frozen importlib._bootstrap>", line 1342, in _find_and_load_unlocked
  File "<frozen importlib._bootstrap>", line 938, in _load_unlocked
  File "<frozen importlib._bootstrap_external>", line 759, in exec_module
  File "<frozen importlib._bootstrap>", line 491, in _call_with_frames_removed
  File "/work/algorithm/part_decomposer.py", line 23, in <module>
    from mip import Model, xsum, BINARY, MINIMIZE, OptimizationStatus
ImportError: cannot import name 'Model' from 'mip' (/work/algorithm/mip.py)
no worker reported a solution

Find the cause and write the corrected complete solver. One Python code block.