**Solution file (`solution.py`)**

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