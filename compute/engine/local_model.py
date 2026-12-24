"""Explicitly local Ollama inference. No cloud fallback, API key, or automatic model download."""
import argparse
import json
import urllib.request

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def infer(model, prompt, timeout=120):
    if not isinstance(model, str) or not model or not isinstance(prompt, str):
        raise ValueError("model and prompt required")
    payload = json.dumps({"model": model, "prompt": prompt, "stream": False}).encode()
    req = urllib.request.Request("http://127.0.0.1:11434/api/generate", payload,
                                 {"Content-Type": "application/json"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(req, timeout=timeout) as response:
        result = json.load(response)
    if result.get("done") is not True or not isinstance(result.get("response"), str):
        raise RuntimeError("local inference did not complete")
    return result["response"]

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("model")
    p.add_argument("prompt")
    a = p.parse_args()
    print(infer(a.model, a.prompt))

if __name__ == "__main__":
    main()
