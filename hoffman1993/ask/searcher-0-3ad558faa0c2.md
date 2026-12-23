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

Optional helpers for integer programs, `from intmodel import Mip, exact, lns, cpsat`. This is our own small module, not
python-mip: there is no Model, xsum, add_var, optimize or status. It has only what is listed here.

* `m = Mip()`; `v = m.var(lo, hi, cost, integer)` returns an index; `m.row([(v, coefficient), ...], lo=..., hi=...)`.
  Costs are minimised, so negate them to maximise.
* `exact(build, decode, start)` returns a `work` function that runs HiGHS. `build(instance)` returns `(m, *extra)`,
  `decode(instance, x, *extra)` returns `(objective, solution)`, `start(instance, m, *extra)` returns a feasible x or None.
* `cpsat(build, decode)` does the same with CP-SAT. All variables must then be integers with integer coefficients.
* `lns(build, decode, parts, start)` keeps most integer variables fixed and re-solves the rest, repeatedly.
  `parts(instance, m, extra, rng, sizes, x)` returns `(kind, array of variable indexes to free)`, where `sizes[kind]` is the
  share of the problem to free and adapts by itself.
* Example: `work = lns(build, decode, parts, start)` at the end of the file.

A complete example, for choosing items of the greatest value within a capacity:

```python
import numpy as np
from intmodel import Mip, exact

def build(d):
    m = Mip()
    take = [m.var(0, 1, -v, True) for v in d["values"]]      # minimised, so the value is negative
    m.row([(take[i], w) for i, w in enumerate(d["weights"])], hi=d["capacity"])
    return m, take

def decode(d, x, take):                                      # take is what build returned after m
    chosen = [i for i, v in enumerate(take) if x[v] > 0.5]
    value = sum(d["values"][i] for i in chosen)
    return value, {"objective_value": value, "chosen": chosen}

def start(d, m, take):                                       # a feasible x, or None
    return np.zeros(len(m.lo))

work = exact(build, decode, start)
```

Time limit: 60 s.

You are the team's searcher. Pick a compact encoding, a fast incremental evaluation in numba and simulated annealing with restarts from the best solution. Handle hard constraints by construction, not by penalties, wherever possible.
Write the solver. One Python code block.