"""Optional local gateways with native local inference fallback; no third-party packages."""
import json
import urllib.request
from urllib.parse import urlsplit
from .local_model import infer, NoRedirect

def gateway_infer(endpoint, key, model, prompt):
    url = urlsplit(endpoint)
    if url.scheme != "http" or url.hostname != "127.0.0.1" or url.username or url.password or url.query or url.fragment or url.path.rstrip("/") != "/v1":
        raise ValueError("only owner-hosted loopback /v1 endpoints are supported")
    req = urllib.request.Request(endpoint.rstrip("/") + "/chat/completions",
        json.dumps({"model": model, "messages": [{"role": "user", "content": prompt}], "stream": False}).encode(),
        {"Authorization": "Bearer " + key, "Content-Type": "application/json"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(req, timeout=60) as response:
        data = json.load(response)
    answer = data["choices"][0]["message"]["content"]
    if not isinstance(answer, str) or not answer.strip():
        raise ValueError("empty inference")
    return answer

def route(prompt, local_model, gateways=(), confidential=True):
    """Gateways are opt-in public-only routes with explicitly verified free-only configuration.
    Never pass private prompts to aggregators. No eligible route means pause, not fake output.
    """
    try:
        answer = infer(local_model, prompt)
        if answer.strip():
            return {"source": "local", "answer": answer}
    except (OSError, ValueError, RuntimeError, KeyError, TypeError):
        pass
    if not confidential:
        for g in gateways:
            if g.get("enabled") is not True or g.get("free_only_verified") is not True:
                continue
            try:
                answer = gateway_infer(g["endpoint"], g["key"], g["model"], prompt)
                return {"source": g["name"], "answer": answer}
            except (OSError, ValueError, RuntimeError, KeyError, TypeError, IndexError):
                continue
    return {"source": None, "status": "paused", "reason": "no eligible inference route"}

def main():
    """Read prompts from stdin; keys are supplied through environment variables."""
    import argparse
    import os
    import sys
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--local-model", default=os.environ.get("AXIOM_LOCAL_MODEL", ""))
    p.add_argument("--public", action="store_true", help="Explicitly allow public-only routes")
    a = p.parse_args()
    gateways = []
    for name in ("FREELLMAPI", "OMNIROUTE", "CUSTOM"):
        prefix = "AXIOM_" + name + "_"
        if os.environ.get(prefix + "FREE_ONLY_VERIFIED") != "true":
            continue
        endpoint, key, model = (os.environ.get(prefix + k) for k in ("ENDPOINT", "KEY", "MODEL"))
        if endpoint and key and model:
            gateways.append({"name": name, "enabled": True, "free_only_verified": True,
                             "endpoint": endpoint, "key": key, "model": model})
    result = route(sys.stdin.read(), a.local_model, gateways, confidential=not a.public)
    print(json.dumps(result))
    return 2 if result.get("status") == "paused" else 0

if __name__ == "__main__":
    raise SystemExit(main())
