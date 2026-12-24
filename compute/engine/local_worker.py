"""Run a single portable inference task from a durable local JSON request."""
import argparse
import json
from pathlib import Path
from .store import write_json
from .model_router import route

def run(request_path, result_path, model):
    request_path, result_path = Path(request_path), Path(result_path)
    if request_path.resolve() == result_path.resolve():
        raise ValueError("request and result must differ")
    request = json.loads(request_path.read_text(encoding="utf-8"))
    if not isinstance(request.get("id"), str) or not request["id"] or not isinstance(request.get("prompt"), str):
        raise ValueError("request requires id and prompt")
    # No gateway configuration is accepted from untrusted task files.
    result = route(request["prompt"], model, confidential=True)
    record = {"id": request["id"], "result": result}
    write_json(result_path, record)
    return record

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("request")
    p.add_argument("result")
    p.add_argument("--model", required=True)
    a = p.parse_args()
    record = run(a.request, a.result, a.model)
    raise SystemExit(2 if record["result"].get("status") == "paused" else 0)
