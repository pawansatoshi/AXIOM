"""Owner-hosted scheduler, independent of commercial AI clients."""
import argparse
import signal
import threading
from .local_queue import tick
from .store import Project

def serve(project, model, stop, interval=5):
    if interval < 1:
        raise ValueError("interval must be at least one second")
    while not stop.is_set():
        tick(project, model)
        stop.wait(interval)

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("root")
    p.add_argument("project")
    p.add_argument("--model", required=True)
    p.add_argument("--interval", type=int, default=5)
    a = p.parse_args()
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    serve(Project(a.root, a.project), a.model, stop, a.interval)

if __name__ == "__main__":
    main()
