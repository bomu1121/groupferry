from __future__ import annotations

import base64
import hashlib
import os
import unittest
from unittest.mock import patch

from groupferry.runner.agent_login import AgentLoginError, DshLoginAgent
from groupferry.runner.agent_tools import _classify


def _row(
    hwnd: int,
    title: str,
    class_name: str,
    left: int,
    top: int,
    width: int,
    height: int,
    process: str = r"C:\Program Files\Tencent\Weixin\Weixin.exe",
) -> dict:
    return {
        "hwnd": hwnd,
        "title": title,
        "class": class_name,
        "process": process,
        "left": left,
        "top": top,
        "right": left + width,
        "bottom": top + height,
        "width": width,
        "height": height,
        "visible": True,
        "iconic": False,
    }


class AgentClassifyTests(unittest.TestCase):
    def test_normal_qwindow_icon_is_the_login_card(self):
        rows = [
            _row(1, "微信", "Qt51514QWindowIcon", 100, 100, 296, 388),
            _row(2, "Weixin", "Qt51514QWindowToolSaveBits", 50, 50, 328, 408),
        ]
        classified = _classify(rows)
        self.assertEqual(classified["login"]["hwnd"], 1)

    def test_small_wechat_popup_is_an_overlay(self):
        rows = [
            _row(1, "微信", "Qt51514QWindowIcon", 100, 100, 296, 388),
            _row(2, "Weixin", "Qt51514QWindowToolSaveBits", 360, 300, 246, 70),
        ]
        classified = _classify(rows)
        self.assertEqual(classified["login"]["hwnd"], 1)
        self.assertEqual([row["hwnd"] for row in classified["overlays"]], [2])

    def test_non_wechat_window_over_the_card_is_a_blocker(self):
        rows = [
            _row(1, "微信", "Qt51514QWindowIcon", 100, 100, 296, 388),
            _row(
                3,
                r"C:\Program Files\nodejs\node.exe",
                "ConsoleWindowClass",
                0,
                0,
                900,
                700,
                process=r"C:\Program Files\nodejs\node.exe",
            ),
        ]
        classified = _classify(rows)
        self.assertEqual([row["hwnd"] for row in classified["blockers"]], [3])


class AgentLoginValidationTests(unittest.TestCase):
    def test_external_agent_is_disabled_by_default(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(DshLoginAgent.from_env())

    def test_accepts_qr_ready_and_recomputes_hash(self):
        raw = b"png-bytes"
        result = DshLoginAgent._validate(
            {
                "status": "qr_ready",
                "image_base64": base64.b64encode(raw).decode("ascii"),
            }
        )
        self.assertEqual(result["image_hash"], hashlib.sha256(raw).hexdigest())

    def test_rejects_unknown_status(self):
        with self.assertRaises(AgentLoginError):
            DshLoginAgent._validate({"status": "thinking"})

    def test_rejects_hash_mismatch(self):
        with self.assertRaises(AgentLoginError):
            DshLoginAgent._validate(
                {
                    "status": "qr_ready",
                    "image_base64": base64.b64encode(b"png").decode("ascii"),
                    "image_hash": "0" * 64,
                }
            )


if __name__ == "__main__":
    unittest.main()
