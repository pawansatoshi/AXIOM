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

    def test_lock_contention_retries(self):
        from compute.engine.store import Busy
        stop = threading.Event()
        def attempt(*args):
            if tick.call_count == 1:
                raise Busy("held")
            stop.set()
        with patch("compute.engine.local_scheduler.tick", side_effect=attempt) as tick:
            serve("project", "model", stop, interval=1)
            self.assertEqual(tick.call_count, 2)
