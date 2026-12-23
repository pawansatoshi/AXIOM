"""AXIOM gateway client for GitHub Actions jobs. GitHub's short-lived identity token is the only credential.

The gateway and the Google engine behind it live in gateway/ and engine/. A job here has the ci role: tasks, their
checkpoints and shared memory, all stored in the owner's private Google Drive.
"""
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

GATEWAY = "https://uaiw.pawansatoshi.workers.dev"
WAIT = {"busy", "engine_timeout", "engine_unreachable", "rate_limited"}


class GatewayError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(f"{code}: {message}")
        self.code = code


def identity():
    """A new token for every call, because they last only a few minutes."""
    url = f"{os.environ['ACTIONS_ID_TOKEN_REQUEST_URL']}&audience={urllib.parse.quote(GATEWAY, safe='')}"
    req = urllib.request.Request(url, headers={"Authorization": f"bearer {os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']}"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)["value"]


def tool(name, repeat=False, **args):
    """Call one gateway tool. Pass repeat=True only if doing it twice is harmless."""
    for n in range(4):
        req = urllib.request.Request(f"{GATEWAY}/api/v1/tools/{name}", json.dumps(args).encode(),
                                     {"Authorization": f"Bearer {identity()}", "Content-Type": "application/json",
                                      "User-Agent": "axiom-compute"})
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.load(r)["result"]
        except urllib.error.HTTPError as e:
            try:
                body = json.loads(e.read())
            except ValueError:
                body = {}
            code = body.get("error", f"http_{e.code}")
            if not (repeat and code in WAIT) or n == 3:
                raise GatewayError(code, body.get("message", "")) from None
        time.sleep(10 * (n + 1))
