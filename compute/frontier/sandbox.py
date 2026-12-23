"""Run generated or downloaded code in a separate, limited process. This is the only way frontier code runs untrusted text.

What it does, and what `isolation()` reports so that results say how they were produced:
* an empty environment, so no credential or token can be read from it;
* a fresh temporary working folder, deleted afterwards, and the interpreter in isolated mode (-I);
* CPU, memory, file size and process limits, and a wall-clock timeout;
* no network, by running inside a new network namespace with `unshare -rn` where the kernel allows it.
  Where it does not, `run(..., network="required-off")` refuses to start instead of running with network.

A static check such as ideas.problem() is useful to reject obvious mistakes early, but it is not a security boundary.
"""
import functools
import json
import os
import resource
import shutil
import subprocess
import sys
import tempfile

PROBE = "import socket\ntry:\n    socket.create_connection(('1.1.1.1', 53), 2)\n    print('open')\nexcept OSError:\n    print('closed')\n"


class SandboxError(RuntimeError):
    pass


@functools.lru_cache(maxsize=1)
def isolation():
    """{'network': 'namespace' | 'none', 'unshare': path or None}. Proven by a real connection attempt."""
    tool = shutil.which("unshare")
    if tool:
        try:
            r = subprocess.run([tool, "-rn", sys.executable, "-I", "-c", PROBE], capture_output=True, text=True,
                               timeout=20, env={})
            if r.returncode == 0 and r.stdout.strip() == "closed":
                return {"network": "namespace", "unshare": tool}
        except (OSError, subprocess.TimeoutExpired):
            pass
    return {"network": "none", "unshare": None}


def _limits(cpu, memory):
    def apply():
        resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu))
        resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
        resource.setrlimit(resource.RLIMIT_FSIZE, (1 << 20, 1 << 20))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        os.setsid()
    return apply


def run(code, payload, seconds=10, memory=1 << 30, network="required-off"):
    """Run Python `code` that reads JSON from stdin and prints JSON. Returns (value, report).

    network: "required-off" refuses to run without a network namespace; "best-effort" runs anyway and says so.
    """
    iso = isolation()
    if network == "required-off" and iso["network"] != "namespace":
        raise SandboxError("no network isolation on this machine, so untrusted code is not run")
    with tempfile.TemporaryDirectory(prefix="axiom-sbx-") as d:
        cmd = [sys.executable, "-I", "-S", "-c", code]
        if iso["unshare"]:
            cmd = [iso["unshare"], "-rn", *cmd]
        try:
            r = subprocess.run(cmd, input=json.dumps(payload), capture_output=True, text=True, cwd=d, env={},
                               timeout=seconds, preexec_fn=_limits(max(1, int(seconds)), memory))
        except subprocess.TimeoutExpired:
            return None, {"ok": False, "error": "timeout", "network": iso["network"]}
    report = {"ok": r.returncode == 0, "network": iso["network"], "returncode": r.returncode,
              "stderr": r.stderr[-500:]}
    if r.returncode:
        return None, report
    try:
        return json.loads(r.stdout), report
    except ValueError:
        return None, {**report, "ok": False, "error": "output is not JSON"}
