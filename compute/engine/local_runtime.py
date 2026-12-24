"""Run the independent HTTP studio and queue scheduler together."""
import argparse
import os
import threading
import signal
from http.server import HTTPServer
from .local_api import handler
from .local_scheduler import serve
from .jobs import Queue
from .store import Project

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("root")
    p.add_argument("project")
    p.add_argument("--model",required=True)
    p.add_argument("--port",type=int,default=8765)
    a=p.parse_args()
    project=Project(a.root,a.project)
    stop=threading.Event()
    token=os.environ.get("AXIOM_LOCAL_API_TOKEN","")
    with HTTPServer(("127.0.0.1",a.port),handler(Queue(project),token)) as server:
        errors=[]
        def worker():
            try:
                serve(project,a.model,stop)
            except Exception as exc:
                errors.append(exc)
            finally:
                stop.set()
        thread=threading.Thread(target=worker,daemon=True)
        previous = signal.signal(signal.SIGTERM, lambda *_: stop.set())
        thread.start()
        server.timeout=1
        try:
            while not stop.is_set():
                server.handle_request()
        except KeyboardInterrupt:
            pass
        finally:
            stop.set()
            thread.join(125)
            signal.signal(signal.SIGTERM, previous)
        if thread.is_alive():
            raise RuntimeError("worker did not stop within inference timeout")
        if errors:
            raise RuntimeError("local scheduler failed") from errors[0]

if __name__=="__main__":
    main()
