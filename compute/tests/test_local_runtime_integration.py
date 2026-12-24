import json
import tempfile
import threading
import unittest
import urllib.request
from unittest.mock import patch
from http.server import HTTPServer
from compute.engine.local_api import handler
from compute.engine.local_queue import tick
from compute.engine.store import Project
from compute.engine.jobs import Queue

class RuntimeIntegrationTests(unittest.TestCase):
    def test_http_to_persistent_result(self):
        with tempfile.TemporaryDirectory() as root:
            project=Project(root,"demo")
            token="x"*32
            with HTTPServer(("127.0.0.1",0),handler(Queue(project),token)) as server:
                thread=threading.Thread(target=server.serve_forever,daemon=True)
                thread.start()
                url="http://127.0.0.1:"+str(server.server_port)+"/tasks"
                headers={"Authorization":"Bearer "+token}
                try:
                    req=urllib.request.Request(url,json.dumps({"id":"demo","prompt":"hello"}).encode(),headers)
                    with urllib.request.urlopen(req,timeout=5) as response:
                        self.assertEqual(response.status,201)
                    with patch("compute.engine.local_queue.route",return_value={"status":"done","source":"local","response":"fixture"}):
                        tick(project,"test-model")
                    with urllib.request.urlopen(urllib.request.Request(url,headers=headers),timeout=5) as response:
                        job=json.load(response)["tasks"]["demo"]
                    self.assertEqual(job["state"],"done")
                    self.assertEqual(job["result"]["response"],"fixture")
                    self.assertEqual(Queue(Project(root,"demo")).all()["demo"]["state"],"done")
                finally:
                    server.shutdown()
                    thread.join(5)
