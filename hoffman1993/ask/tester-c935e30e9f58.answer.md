```python
import numpy as np

def make(seed: int, size: float):
    """
    Random SPP instance generator.
    size≈1.0 → realistic hard instance,
    size≈0.3 → small instance.
    The returned dict follows the schema described in the prompt.
    """
    rnd = np.random.RandomState(seed)

    # ----- problem size -------------------------------------------------
    base_rows, base_cols = 200, 400          # reference size
    num_rows = max(5, int(base_rows * size))
    num_cols = max(10, int(base_cols * size))

    # ----- feasible (singleton) solution --------------------------------
    # rotation i (0‑based) covers exactly leg i for i < num_rows
    # extra rotations (if any) are added later.
    columns = [ [i] for i in range(num_rows) ]          # first num_rows rotations
    # add more rotations covering random subsets of legs
    extra = num_cols - num_rows
    for _ in range(extra):
        leg_set = rnd.choice(num_rows,
                             size=rnd.randint(1, min(5, num_rows)+1),
                             replace=False).tolist()
        leg_set.sort()
        columns.append(leg_set)

    # ----- costs ---------------------------------------------------------
    cost_vector = rnd.randint(10, 200, size=num_cols).tolist()

    # ----- optional base constraints ------------------------------------
    has_base_constraints = rnd.rand() < 0.6   # about 60 % of instances have them
    base_constraints = {}
    if has_base_constraints:
        # one constraint per base (≈10 % of legs)
        num_bases = max(1, int(num_rows * 0.1))
        num_constraints = num_bases

        # D matrix: hours away from base contributed by each rotation
        D = rnd.uniform(0.5, 5.0, size=(num_bases, num_cols)).tolist()

        # compute contribution of the guaranteed feasible solution
        # (the singleton rotations)
        contrib = np.zeros(num_bases)
        for r in range(num_rows):                 # rotation r is selected in the feasible solution
            contrib += np.array(D)[:, r]

        # bounds are tight around the feasible contribution (±10 %)
        lower = (0.9 * contrib).tolist()
        upper = (1.1 * contrib).tolist()

        base_constraints = {
            "num_bases": num_bases,
            "num_constraints": num_constraints,
            "D_matrix": D,
            "lower_bounds_d1": lower,
            "upper_bounds_d2": upper,
        }

    # ----- assemble instance ---------------------------------------------
    instance = {
        "dimensions": {
            "num_rows": num_rows,
            "num_cols": num_cols,
        },
        "cost_vector": cost_vector,
        "constraint_matrix_A": {
            "columns": columns,          # list per rotation
        },
        "has_base_constraints": has_base_constraints,
        "base_constraints": base_constraints,
    }
    return instance
```