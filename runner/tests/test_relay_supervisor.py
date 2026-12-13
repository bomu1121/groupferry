import json
import tempfile
import time
import unittest
from pathlib import Path

from relay_supervisor import latest_room


class RelaySupervisorTests(unittest.TestCase):
    def test_selects_latest_active_room(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "relay.json"
            now = time.time()
            path.write_text(
                json.dumps(
                    {
                        "rooms": {
                            "old-room": {
                                "runner_code": "111111",
                                "last_active_unix_ms": int(now * 1000) - 3600_000,
                            },
                            "new-room": {
                                "runner_code": "222222",
                                "last_active_unix_ms": int(now * 1000) - 5_000,
                            },
                        }
                    }
                ),
                encoding="utf-8",
            )
            self.assertEqual(latest_room(path, now), ("new-room", "222222"))

    def test_ignores_idle_and_invalid_rooms(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "relay.json"
            now = time.time()
            path.write_text(
                json.dumps(
                    {
                        "rooms": {
                            "expired": {
                                "runner_code": "111111",
                                "last_active_unix_ms": int((now - 13 * 3600) * 1000),
                            },
                            "missing-code": {
                                "last_active_unix_ms": int(now * 1000),
                            },
                        }
                    }
                ),
                encoding="utf-8",
            )
            self.assertIsNone(latest_room(path, now))

    def test_missing_state_is_not_fatal(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertIsNone(latest_room(Path(root) / "missing.json"))


if __name__ == "__main__":
    unittest.main()
