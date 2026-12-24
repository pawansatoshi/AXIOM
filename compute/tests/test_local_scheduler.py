import threading
import unittest
from unittest.mock import patch
from compute.engine.local_scheduler import serve

class SchedulerTests(unittest.TestCase):
    def test_stop_after_task(self):
        stop = threading.Event()
        with patch("compute.engine.local_scheduler.tick", side_effect=lambda *_: stop.set()) as tick:
            serve("project", "model", stop)
            tick.assert_called_once_with("project", "model")

    def test_invalid_interval(self):
        with self.assertRaises(ValueError):
            serve("project", "model", threading.Event(), 0)
