import json
import tempfile
import threading
import unittest
from unittest.mock import patch
from compute.engine.store import Busy
import urllib.request
import urllib.error
from http.server import HTTPServer
from compute.engine.local_api import handler
from compute.engine.jobs import Queue
from compute.engine.store import Project

class LocalApiTests(unittest.TestCase):
    def test_real_http_auth_and_idempotency(self):
        with tempfile.TemporaryDirectory() as root:
            q = Queue(Project(root,"demo"))
            token = "x"*32
            with HTTPServer(("127.0.0.1",0),handler(q,token)) as server:
                thread = threading.Thread(target=server.serve_forever,daemon=True)
                thread.start()
                base = "http://127.0.0.1:"+str(server.server_port)
                def call(path, data=None, auth=True):
                    headers = {"Authorization":"Bearer "+token} if auth else {}
                    req = urllib.request.Request(base+path,json.dumps(data).encode() if data is not None else None,headers)
                    with urllib.request.urlopen(req,timeout=5) as response:
                        return response.status,json.load(response)
                try:
                    with urllib.request.urlopen(base+"/",timeout=5) as page:
                        self.assertEqual(page.status,200)
                        self.assertEqual(page.headers["X-Frame-Options"],"DENY")
                        self.assertIn(b"AXIOM Local Studio",page.read())
                    with self.assertRaises(urllib.error.HTTPError) as e:
                        call("/tasks",auth=False)
                    self.assertEqual(e.exception.code,401)
                    self.assertEqual(call("/health")[0],200)
                    with patch.object(q,"add",side_effect=Busy("held")):
                        with self.assertRaises(urllib.error.HTTPError) as e:
                            call("/tasks",{"id":"busy","prompt":"test"})
                        self.assertEqual(e.exception.code,503)
                    self.assertEqual(call("/tasks",{"id":"one","prompt":"test"})[0],201)
                    with self.assertRaises(urllib.error.HTTPError) as e:
                        call("/tasks",{"id":"one","prompt":"different"})
                    self.assertEqual(e.exception.code,409)
                    self.assertEqual(call("/tasks")[1]["tasks"]["one"]["params"]["prompt"],"test")
                finally:
                    server.shutdown()
                    thread.join(5)
