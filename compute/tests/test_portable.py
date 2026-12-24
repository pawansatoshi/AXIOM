"""The fixture was written by the app in Chromium (tests/tour.mjs) with test data, so this proves both sides fit."""
import json
import tempfile
import unittest
from pathlib import Path

from compute.engine.jobs import Queue
from compute.engine.knowledge_retrieval import search
from compute.engine.local_queue import tick
from compute.engine.portable import aes_cbc_decrypt, open_copy, restore
from compute.engine.store import Project

RAW = (Path(__file__).parent / "data" / "portable-from-browser.json").read_bytes()
PASS = "a long test passphrase"
COPY = open_copy(RAW, PASS)


class Portable(unittest.TestCase):
    def test_nist_vector(self):
        # NIST SP 800-38A, F.2.5 CBC-AES256, first block, followed by a padding block made with OpenSSL.
        key = bytes.fromhex("603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4")
        with self.assertRaises(ValueError):
            aes_cbc_decrypt(key, bytes(range(16)), bytes.fromhex("f58c4c04d6e5f1ba779eabfb5f7bfbd6"))
        two = bytes.fromhex("f58c4c04d6e5f1ba779eabfb5f7bfbd6485a5c81519cf378fa36d42b8547edc0")
        self.assertEqual(aes_cbc_decrypt(key, bytes(range(16)), two), bytes.fromhex("6bc1bee22e409f96e93d7e117393172a"))

    def test_wrong_passphrase_and_changed_bytes_are_refused(self):
        with self.assertRaisesRegex(ValueError, "wrong passphrase"):
            open_copy(RAW, PASS + "x")
        for field in ("data", "iv", "salt", "tag"):
            box = json.loads(RAW)
            box[field] = ("B" if box[field][0] == "A" else "A") + box[field][1:]
            with self.assertRaises(ValueError):
                open_copy(json.dumps(box), PASS)

    def test_continues_without_the_original_services(self):
        copy = json.loads(json.dumps(COPY))
        copy["state"]["tasks"]["task_open"] = {"kind": "ai_prompt", "status": "paused", "input": {"prompt": "2 + 40"}}
        with tempfile.TemporaryDirectory() as tmp:
            report = restore(copy, tmp)
            self.assertEqual((report["chats"], report["queued"]), (len(COPY["chats"]), 1))
            self.assertGreater(report["chats"], 0)
            project = Project(tmp, "axiom")
            self.assertTrue(search(project.path("knowledge.db"), "pump"))
            self.assertEqual(tick(project, "no-model-needed")["status"], "done")
            self.assertEqual(Queue(project).all()["task_open"]["state"], "done")
            with self.assertRaises(FileExistsError):
                restore(copy, tmp)

    def test_nothing_is_left_behind_after_a_failure_and_paths_cannot_escape(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                restore({**COPY, "memory": {"../../evil": {}}}, tmp)
            with self.assertRaises(KeyError):
                restore({**COPY, "memory": {"a": {"k": {}}}}, tmp)
            self.assertEqual(list(Path(tmp).iterdir()), [])
