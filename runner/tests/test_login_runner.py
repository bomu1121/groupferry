from __future__ import annotations

import threading
import unittest

from groupferry.runner.cli import Runner


class NativeLoginAdapter:
    def __init__(self):
        self.calls = 0

    def login_probe(self):
        self.calls += 1
        return {
            "status": "qr_ready",
            "message": "已找到二维码",
            "image_base64": "cG5n",
            "image_hash": "hash",
            "width": 260,
            "height": 340,
        }


class LoginClient:
    def __init__(self):
        self.updates = []

    def login_update(self, *args):
        self.updates.append(args)
        return {"login": {"status": args[1]}}


class UnexpectedAgent:
    def capture(self, _session_id):
        raise AssertionError("native QR capture must not invoke the fallback agent")


class NativeLoginTests(unittest.TestCase):
    def test_runner_captures_qr_without_external_agent(self):
        runner = Runner.__new__(Runner)
        runner.adapter = NativeLoginAdapter()
        runner.client = LoginClient()
        runner.agent_login = UnexpectedAgent()
        runner.agent_id = "native-test"
        runner.verbose = False
        runner._login_session = ""
        runner._login_status = ""
        runner._login_hash = ""
        runner._login_signature = ""
        runner._login_checked_at = 0.0
        runner._login_last_upload_at = 0.0
        runner._agent_session = ""
        runner._agent_attempts = 0
        runner._agent_last_error = ""
        runner._login_ambiguous_since = 0.0
        runner._login_requested = threading.Event()

        active = runner._login_tick_locked(
            {"requested": True, "session_id": "native-session"}
        )

        self.assertTrue(active)
        self.assertEqual(runner.adapter.calls, 1)
        self.assertEqual(len(runner.client.updates), 1)
        self.assertEqual(runner.client.updates[0][1], "qr_ready")
        self.assertEqual(runner.client.updates[0][3], "cG5n")


if __name__ == "__main__":
    unittest.main()
