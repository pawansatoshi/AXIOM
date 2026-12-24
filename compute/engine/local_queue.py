"""Portable queue execution without gateway credentials. One bounded task per invocation."""
import argparse
import uuid
from .jobs import Queue
from .store import Project
from .model_router import route

def tick(project, model):
    queue = Queue(project)
    worker = uuid.uuid4().hex
    claimed = queue.claim("local_inference", worker, 300)
    if claimed is None:
        return None
    key, job = claimed
    prompt = job["params"].get("prompt")
    if not isinstance(prompt, str):
        queue.finish(key, worker, False, reason="invalid prompt")
        return {"id": key, "status": "failed"}
    result = route(prompt, model, confidential=True)
    if result.get("status") == "paused":
        queue.defer(key, worker, 300, **result)
    else:
        queue.finish(key, worker, result.get("source") is not None, **result)
    return {"id": key, **result}

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("root")
    p.add_argument("project")
    p.add_argument("--model", required=True)
    a = p.parse_args()
    tick(Project(a.root, a.project), a.model)
