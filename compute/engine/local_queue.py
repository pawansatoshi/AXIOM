"""Portable queue execution without gateway credentials. One bounded task per invocation."""
import argparse
import uuid
from .jobs import Queue
from .store import Project
from .model_router import route
from .knowledge_router import try_question
from .knowledge_retrieval import search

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
    exact = try_question(prompt)
    if exact is None and prompt.startswith('reference:'):
        database = project.path('knowledge.db')
        if database.exists():
            exact = {'engine':'offline-reference','ai_used':False,'references':search(database,prompt[10:].strip())}
        else:
            exact = {'engine':'offline-reference','ai_used':False,'references':[], 'notice':'No reference corpus installed'}
    result = {**exact, 'source':'deterministic', 'status':'done'} if exact is not None else route(prompt, model, confidential=True)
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
