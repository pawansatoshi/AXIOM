"""Authenticated loopback API for portable queue access. Never exposes a shell."""
import argparse
import hmac
import json
import os
import re
from pathlib import Path
from http.server import BaseHTTPRequestHandler, HTTPServer
from .jobs import Queue
from .store import Project, Busy

def handler(queue, token):
    if not token or len(token) < 32:
        raise ValueError("local API token must have at least 32 characters")
    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(10)
        def log_message(self, *args):
            pass
        def reply(self, status, data):
            body = json.dumps(data).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        def authorized(self):
            if hmac.compare_digest(self.headers.get("Authorization", "").encode(), ("Bearer "+token).encode()):
                return True
            self.reply(401, {"error":"unauthorized"})
            return False
        def do_GET(self):
            if self.path == '/':
                body = Path(__file__).with_name('local_studio.html').read_bytes()
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('X-Content-Type-Options', 'nosniff')
                self.send_header('X-Frame-Options', 'DENY')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if not self.authorized():
                return
            if self.path == "/health":
                self.reply(200, {"ok":True,"runtime":"local"})
            elif self.path == "/tasks":
                self.reply(200, {"tasks":queue.all()})
            else:
                self.reply(404, {"error":"not found"})
        def do_POST(self):
            if not self.authorized():
                return
            if self.path != "/tasks":
                self.reply(404, {"error":"not found"})
                return
            try:
                n = int(self.headers.get("Content-Length", "0"))
                if not 0 < n <= 65536:
                    raise ValueError()
                data = json.loads(self.rfile.read(n))
                key, prompt = data["id"], data["prompt"]
                if not isinstance(key,str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}",key) or not isinstance(prompt,str):
                    raise ValueError()
            except (ValueError, KeyError, TypeError):
                self.reply(400, {"error":"invalid request"})
                return
            try:
                created = queue.add(key,"local_inference",prompt=prompt)
            except Busy:
                self.reply(503, {"error":"queue busy; retry shortly"})
                return
            self.reply(201 if created else 409, {"id":key,"created":created})
    return Handler

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("root")
    p.add_argument("project")
    p.add_argument("--port",type=int,default=8765)
    a = p.parse_args()
    token = os.environ.get("AXIOM_LOCAL_API_TOKEN","")
    with HTTPServer(("127.0.0.1",a.port),handler(Queue(Project(a.root,a.project)),token)) as server:
        server.serve_forever()

if __name__ == "__main__":
    main()
