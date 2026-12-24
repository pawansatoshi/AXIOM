"""Proves the independent runtime with a real open-weight model: HTTP API, queue, scheduler and inference on this
computer. Then the model is stopped, and work must pause instead of leaving the computer or inventing an answer.
Needs Ollama on 127.0.0.1:11434. Not part of the unit tests: python3 -m compute.tests.live_local_ai MODEL [STOP COMMAND...]"""
import json
import os
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

def main():
    model, stop = sys.argv[1], sys.argv[2:]
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    token = secrets.token_hex(24)

    def call(path, body=None):
        req = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path), json.dumps(body).encode() if body else None,
                                     {"Authorization": "Bearer " + token, "Content-Type": "application/json"})
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=30) as r:
            return json.load(r)

    def wait(key, done, seconds=240):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            task = call("/tasks")["tasks"][key]
            if done(task):
                return task
            time.sleep(1)
        raise SystemExit("FAILED: %s after %d s: %s" % (key, seconds, json.dumps(task)))

    with tempfile.TemporaryDirectory() as root:
        proc = subprocess.Popen([sys.executable, "-m", "compute.engine.local_runtime", root, "live", "--model", model, "--port", str(port)],
                                env=dict(os.environ, AXIOM_LOCAL_API_TOKEN=token))
        try:
            for _ in range(50):
                try:
                    call("/health")
                    break
                except OSError:
                    time.sleep(.2)
            start = time.monotonic()
            call("/tasks", {"id": "answer", "prompt": "Private note: the launch city is the capital of France. Name the launch city in one word."})
            task = wait("answer", lambda t: t.get("state") in ("done", "failed"))
            text = json.dumps(task)
            print("ANSWERED in %.1f s: %s" % (time.monotonic() - start, text))
            if task["state"] != "done" or '"source": "local"' not in text or "paris" not in text.lower():
                raise SystemExit("FAILED: no correct answer from the local model")
            if stop:
                subprocess.run(stop, check=True, stdout=subprocess.DEVNULL)
                call("/tasks", {"id": "offline", "prompt": "Private note: name the capital of Italy."})
                task = wait("offline", lambda t: "paused" in json.dumps(t) or t.get("state") in ("done", "failed"))
                print("WITHOUT THE MODEL: " + json.dumps(task))
                if task.get("state") in ("done", "failed") or "rome" in json.dumps(task).lower():
                    raise SystemExit("FAILED: the task did not pause")
        finally:
            proc.send_signal(signal.SIGTERM)
            proc.wait(timeout=130)
    print("OK: %s ran on this computer. This is a test, not a server that keeps running." % model)

if __name__ == "__main__":
    main()
