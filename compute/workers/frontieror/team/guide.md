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
