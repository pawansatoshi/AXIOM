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
