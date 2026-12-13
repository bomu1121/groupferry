from __future__ import annotations

import threading
import unittest

from groupferry.runner.cli import Runner


class FakeAdapter:
    def __init__(self, names, complete):
        self.names = names
        self.groups_complete = complete
        self.groups_interrupted = False

    def list_groups(self, should_stop=None):
        return list(self.names)

    def group_avatars(self):
        return []


class FakeClient:
    def __init__(self):
        self.report = None

    def groups_pending(self):
        return {"requested": True}

    def groups_report(self, names, agent_id, error="", **kwargs):
        self.report = {
            "names": names,
            "agent_id": agent_id,
            "error": error,
            **kwargs,
        }
        return {}


class GroupSyncReportTests(unittest.TestCase):
    def make_runner(self, adapter):
        runner = object.__new__(Runner)
        runner.mode = "live"
        runner.adapter = adapter
        runner.client = FakeClient()
        runner.agent_id = "agent-test"
        runner.groups = []
        runner._login_requested = threading.Event()
        runner._desktop_busy = threading.Event()
        runner._group_checked_at = 0.0
        runner.heartbeat = lambda force=False: {}
        return runner

    def test_empty_incomplete_scan_is_reported_as_an_error(self):
        runner = self.make_runner(FakeAdapter([], complete=False))
        runner.groups_tick()
        self.assertEqual(runner.client.report["names"], [])
        self.assertIn("群选择器", runner.client.report["error"])

    def test_nonempty_scan_reports_groups_and_completeness(self):
        runner = self.make_runner(FakeAdapter(["测试群"], complete=True))
        runner.groups_tick()
        self.assertEqual(runner.client.report["names"], ["测试群"])
        self.assertTrue(runner.client.report["complete"])
        self.assertEqual(runner.client.report["error"], "")


if __name__ == "__main__":
    unittest.main()
