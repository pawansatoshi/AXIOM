"""Read-only local runtime readiness; no network except loopback."""
import json
import urllib.request
from .local_model import NoRedirect

def health(timeout=5):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        with opener.open("http://127.0.0.1:11434/api/tags", timeout=timeout) as response:
            data = json.load(response)
        models = data["models"]
        if not isinstance(models, list):
            raise ValueError("invalid model inventory")
        names = [m["name"] for m in models if isinstance(m, dict) and isinstance(m.get("name"), str)]
        return {"reachable": True, "models": names, "inference_verified": False}
    except (OSError, ValueError, KeyError, TypeError):
        return {"reachable": False, "models": [], "inference_verified": False}

if __name__ == "__main__":
    print(json.dumps(health()))
