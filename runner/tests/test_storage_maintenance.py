from __future__ import annotations

import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from groupferry.runner.storage import maintain_local_storage


class StorageMaintenanceTests(unittest.TestCase):
    def test_only_clears_rebuildable_caches_and_old_temp_files(self):
        with tempfile.TemporaryDirectory() as temp_root:
            root = Path(temp_root)
            local = root / "AppData" / "Local"
            roaming = root / "AppData" / "Roaming"
            pip_cache = local / "pip" / "Cache"
            wechat_log = roaming / "Tencent" / "xwechat" / "log"
            temp = local / "Temp"
            user_file = root / "Documents" / "note.txt"
            pip_cache.mkdir(parents=True)
            wechat_log.mkdir(parents=True)
            temp.mkdir(parents=True)
            user_file.parent.mkdir(parents=True)
            (pip_cache / "wheel.bin").write_bytes(b"cache")
            (wechat_log / "session.log").write_bytes(b"log")
            (temp / "old.tmp").write_bytes(b"old")
            (temp / "new.tmp").write_bytes(b"new")
            user_file.write_bytes(b"keep")
            old = time.time() - 10 * 24 * 60 * 60
            os.utime(temp / "old.tmp", (old, old))

            usage = type("Usage", (), {"free": 100})
            with (
                patch.dict(
                    os.environ,
                    {
                        "LOCALAPPDATA": str(local),
                        "APPDATA": str(roaming),
                        "SystemDrive": "C:",
                    },
                ),
                patch(
                    "groupferry.runner.storage.shutil.disk_usage",
                    side_effect=[usage, usage],
                ),
                patch(
                    "groupferry.runner.storage.tempfile.gettempdir",
                    return_value=str(temp),
                ),
            ):
                maintain_local_storage(
                    minimum_free_bytes=1_000,
                    now=time.time(),
                )

            self.assertFalse((pip_cache / "wheel.bin").exists())
            self.assertFalse((wechat_log / "session.log").exists())
            self.assertFalse((temp / "old.tmp").exists())
            self.assertTrue((temp / "new.tmp").exists())
            self.assertTrue(user_file.exists())

    def test_does_not_scan_caches_when_space_is_sufficient(self):
        usage = type("Usage", (), {"free": 2_000})
        with patch(
            "groupferry.runner.storage.shutil.disk_usage",
            return_value=usage,
        ) as disk_usage:
            result = maintain_local_storage(minimum_free_bytes=1_000)
        self.assertEqual(result.removed_bytes, 0)
        disk_usage.assert_called_once()


if __name__ == "__main__":
    unittest.main()
