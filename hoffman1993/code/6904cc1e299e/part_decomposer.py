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
