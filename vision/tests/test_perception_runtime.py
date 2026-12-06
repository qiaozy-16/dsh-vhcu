"""v1.1.3 perception runtime: observe/wait snapshots (no pixels)."""

from __future__ import annotations

import io
import threading
import time
import unittest

from vhcu_daemon.protocol import Protocol
from vhcu_daemon.runner import Runner
from vhcu_daemon.sources import FakeSource, Frame


class _StaticSource:
    """A source that never changes, so wait_for_change must time out."""

    name = "static"

    def __init__(self, width=96, height=64):
        self.width = width
        self.height = height
        self._frame = Frame(width, height, 4, b"\x20\x30\x40\xff" * (width * height))

    def grab(self) -> Frame:
        return self._frame

    def close(self) -> None:
        pass


def _protocol() -> Protocol:
    return Protocol(stream=io.StringIO())


def _wait_until(predicate, timeout=2.0, interval=0.02) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return False


class ObserveTest(unittest.TestCase):
    def test_observe_reports_frame_identity_without_pixels(self):
        runner = Runner(
            _protocol(),
            source_factory=lambda *args, **kwargs: _StaticSource(),
            width=96,
            height=64,
        )
        try:
            runner.start("static", fps=10)
            self.assertTrue(_wait_until(lambda: runner.observe()["available"]))
            snapshot = runner.observe()
            self.assertEqual(snapshot["state"], "running")
            self.assertTrue(snapshot["running"])
            self.assertTrue(snapshot["available"])
            self.assertGreater(snapshot["frame_id"], 0)
            self.assertEqual(snapshot["width"], 96)
            self.assertEqual(snapshot["height"], 64)
            self.assertIn("change_id", snapshot)
            self.assertNotIn("data", snapshot)
        finally:
            runner.stop("test")


class FramePinTest(unittest.TestCase):
    def test_observed_frame_survives_ring_advance(self):
        runner = Runner(
            _protocol(),
            source_factory=lambda *args, **kwargs: _StaticSource(),
            width=96,
            height=64,
        )
        try:
            runner.start("static", fps=15)
            self.assertTrue(_wait_until(lambda: runner.observe()["available"]))
            pinned = runner.observe()["frame_id"]
            self.assertTrue(_wait_until(lambda: runner.observe(pin=False)["frame_id"] > pinned + 6))
            self.assertIsNotNone(runner.frame_by_seq(pinned), "pinned frame was evicted")
        finally:
            runner.stop("test")


class WaitForChangeTest(unittest.TestCase):
    def test_wait_returns_next_diff(self):
        runner = Runner(
            _protocol(),
            source_factory=lambda *args, **kwargs: FakeSource(width=96, height=64, block=16),
            width=96,
            height=64,
        )
        try:
            runner.start("fake", fps=15)
            self.assertTrue(_wait_until(lambda: runner.observe()["available"]))
            snapshot = runner.observe()
            result = runner.wait_for_change(snapshot["change_id"], timeout_ms=1500)
            self.assertTrue(result["changed"], result)
            self.assertEqual(result["reason"], "change")
            self.assertGreater(result["change_id"], snapshot["change_id"])
            self.assertGreater(result["frame_id"], 0)
        finally:
            runner.stop("test")

    def test_wait_times_out_on_static_screen(self):
        runner = Runner(
            _protocol(),
            source_factory=lambda *args, **kwargs: _StaticSource(),
            width=96,
            height=64,
        )
        try:
            runner.start("static", fps=10)
            self.assertTrue(_wait_until(lambda: runner.observe()["available"]))
            result = runner.wait_for_change(None, timeout_ms=120)
            self.assertFalse(result["changed"])
            self.assertTrue(result["timed_out"])
            self.assertEqual(result["reason"], "timeout")
        finally:
            runner.stop("test")

    def test_stop_wakes_waiter(self):
        runner = Runner(
            _protocol(),
            source_factory=lambda *args, **kwargs: _StaticSource(),
            width=96,
            height=64,
        )
        runner.start("static", fps=10)
        self.assertTrue(_wait_until(lambda: runner.observe()["available"]))
        results = []

        def wait() -> None:
            results.append(runner.wait_for_change(None, timeout_ms=5000))

        thread = threading.Thread(target=wait, daemon=True)
        thread.start()
        time.sleep(0.1)
        runner.stop("test")
        thread.join(timeout=2.0)
        self.assertFalse(thread.is_alive())
        self.assertEqual(len(results), 1)
        self.assertFalse(results[0]["changed"])
        self.assertEqual(results[0]["reason"], "stopped")


if __name__ == "__main__":
    unittest.main()
