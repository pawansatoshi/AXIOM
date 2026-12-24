```python
# -*- coding: utf-8 -*-
"""
Set‑Partitioning for Airline Crew Scheduling (minimise)

The file defines ``work(instance, report, deadline)`` using the tiny
``intmodel`` MIP wrapper that ships with the competition kit.
The model is a pure 0‑1 set‑partitioning problem with optional
base‑utilisation side‑constraints.

Author:  ChatGPT
"""

import numpy as np
from intmodel import Mip, exact


# ----------------------------------------------------------------------
#  Model construction
# ----------------------------------------------------------------------
def build(d):
    """
    Build a binary integer program for the given instance ``d``.
    Returns a tuple ``(m, var_index_list)`` where ``m`` is a ``Mip`` object
    and ``var_index_list`` is the list of variable indices (one per rotation)
    that will be needed later by ``decode``.
    """
    m = Mip()

    # ------------------------------------------------------------------
    # variables – one binary variable per rotation
    # ------------------------------------------------------------------
    costs = d["cost_vector"]                     # list of length num_cols
    var_idx = [m.var(0, 1, c, True) for c in costs]   # minimise, so cost is positive

    num_legs = d["dimensions"]["num_rows"]
    num_rot  = d["dimensions"]["num_cols"]

    # ------------------------------------------------------------------
    # Build the exact‑cover constraints (one per flight leg)
    # ------------------------------------------------------------------
    # For each leg we need the list of rotations that cover it.
    # The instance stores, for each rotation, the list of covered legs.
    # We invert this relation once (O(#non‑zeros)).
    leg_to_rot = [[] for _ in range(num_legs)]
    for r, leg_list in enumerate(d["constraint_matrix_A"]["columns"]):
        for leg in leg_list:
            leg_to_rot[leg].append((var_idx[r], 1))

    for leg, coeffs in enumerate(leg_to_rot):
        # each leg must be covered exactly once
        m.row(coeffs, lo=1, hi=1)

    # ------------------------------------------------------------------
    # Optional base utilisation constraints
    # ------------------------------------------------------------------
    if d.get("has_base_constraints", False):
        base = d["base_constraints"]
        D = np.array(base["D_matrix"], dtype=float)          # shape [num_bases, num_cols]
        lower = np.array(base["lower_bounds_d1"], dtype=float)
        upper = np.array(base["upper_bounds_d2"], dtype=float)

        num_bases = base["num_bases"]
        for b in range(num_bases):
            coeffs = [(var_idx[r], D[b, r]) for r in range(num_rot) if D[b, r] != 0.0]
            # bounds are strict positive rationals, but the solver works with
            # floating‑point coefficients – HiGHS accepts them.
            m.row(coeffs, lo=lower[b], hi=upper[b])

    # ``var_idx`` is needed later to decode the solution.
    return m, var_idx


# ----------------------------------------------------------------------
#  Decode a solution vector returned by the solver
# ----------------------------------------------------------------------
def decode(d, x, var_idx):
    """
    Transform the raw variable vector ``x`` (list/array of values) into
    a human‑readable solution dictionary and compute the objective value.
    """
    # binary decisions (tolerate tiny numerical noise)
    selected = [i for i, v in enumerate(var_idx) if x[v] > 0.5]

    # total cost = sum(cost_i * x_i)
    total_cost = float(sum(d["cost_vector"][i] for i in selected))

    solution = {
        "objective_value": total_cost,
        "selected_rotations": selected,
        "variable_values": {str(i): (1.0 if i in selected else 0.0) for i in range(len(var_idx))}
    }
    return total_cost, solution


# ----------------------------------------------------------------------
#  Simple (optional) start heuristic – we just return ``None``.
#  The exact solver will start from scratch.
# ----------------------------------------------------------------------
def start(d, m, var_idx):
    """Return a feasible solution vector or ``None`` if we have none."""
    return None


# ----------------------------------------------------------------------
#  Export the work function expected by the competition harness.
# ----------------------------------------------------------------------
work = exact(build, decode, start)
```