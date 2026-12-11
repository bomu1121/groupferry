from __future__ import annotations

import unittest

from PIL import Image, ImageDraw

from groupferry.runner.adapters.visual_adapter import VisualAdapter, _is_wechat_title


class FakeAdapter(VisualAdapter):
    def __init__(
        self,
        texts=None,
        *,
        qr_found=False,
        mains=None,
        cards=None,
        blank=False,
        enter=True,
        foreground=None,
    ):
        self.texts = list(texts or [])
        self.qr_found = qr_found
        self.mains = list(mains or [])
        self.cards = None if cards is None else list(cards)
        self.blank = blank
        self.enter_result = enter
        self.foreground = foreground
        self._actions = []
        self._hwnd = 0
        self._login_refresh_at = 0.0
        self._login_launch_until = 0.0
        self._login_restore_at = 0.0
        self._login_process_running = False
        self._login_process_checked_at = 0.0

    def _login_windows(self):
        cards = self.cards
        if cards is None:
            cards = [] if self.mains else [(123, (100, 100, 520, 740))]
        return self.mains, cards

    def _window_state(self, hwnd):
        return False, True

    def _foreground_hwnd(self):
        return self.foreground or 0

    def _restore_wechat_windows(self):
        return False

    def _focus_login_window(self, hwnd):
        return None

    def _client_box(self, hwnd):
        return (100, 100, 520, 740)

    def _grab(self, box):
        image = Image.new("RGB", (box[2] - box[0], box[3] - box[1]), "white")
        if self.blank:
            return image
        draw = ImageDraw.Draw(image)
        draw.rectangle((70, 120, 350, 400), outline="black", width=8)
        return image

    def _ocr_items(self, image, origin=(0, 0), max_y=None):
        if not self.texts:
            return []
        return [
            {
                "text": self.texts.pop(0),
                "score": 0.9,
                "x1": 0,
                "y1": 0,
                "x2": 10,
                "y2": 10,
            }
        ]

    def _login_qr_crop(self, image):
        if not self.qr_found:
            return image, False
        return image.crop((40, 90, 300, 430)), True

    def _refresh_login_card(self, items):
        self._record("test.refresh")
        return True

    def _enter_if_needed(self):
        self._record("test.enter_clicked")
        return self.enter_result

    def _launch_wechat(self):
        return False

    def _wechat_process_state(self):
        return False


class LostWindowAdapter(FakeAdapter):
    def _client_box(self, hwnd):
        if hwnd == 2:
            raise RuntimeError("invalid window handle")
        return super()._client_box(hwnd)


class LoginProbeTests(unittest.TestCase):
    def test_weixin_english_title_is_accepted(self):
        self.assertTrue(_is_wechat_title("Weixin"))
        self.assertTrue(_is_wechat_title("微信"))
        self.assertTrue(_is_wechat_title("WeChat"))
        self.assertFalse(_is_wechat_title("求生2"))

    def test_phone_confirmation_hint_is_a_login_card(self):
        self.assertTrue(VisualAdapter._login_card_like("需在手机上完成"))
        self.assertTrue(VisualAdapter._login_card_like("已扫码，请在手机上确认登录"))

    def test_qr_is_sent_even_when_ocr_misses(self):
        result = FakeAdapter(qr_found=True).login_probe()
        self.assertEqual(result["status"], "qr_ready")
        self.assertTrue(result["image_base64"])
        self.assertEqual((result["width"], result["height"]), (260, 340))

    def test_textless_window_without_qr_is_not_treated_as_login_card(self):
        result = FakeAdapter().login_probe()
        self.assertEqual(result["status"], "waiting_agent")
        self.assertNotIn("image_base64", result)

    def test_white_capture_is_reported_as_blank(self):
        result = FakeAdapter(blank=True).login_probe()
        self.assertEqual(result["status"], "failed")
        self.assertIn("黑屏", result["message"])

    def test_logged_in_main_window_only_reads(self):
        adapter = FakeAdapter(mains=[(1, (100, 100, 900, 700))])
        result = adapter.login_probe()
        self.assertEqual(result["status"], "logged_in")
        self.assertFalse(any(item["action"] == "test.enter_clicked" for item in adapter.actions()))

    def test_failed_enter_is_not_reported_as_logged_in(self):
        adapter = FakeAdapter(
            ["进入微信"],
            cards=[(2, (100, 100, 520, 740))],
            enter=False,
        )
        result = adapter.login_probe()
        self.assertEqual(result["status"], "waiting_agent")
        self.assertIn("主窗口", result["message"])
        self.assertTrue(any(item["action"] == "test.enter_clicked" for item in adapter.actions()))

    def test_expired_card_refreshes_then_uploads_new_qr(self):
        adapter = FakeAdapter(["二维码已失效，点击刷新", "请使用手机微信扫码登录"], qr_found=True)
        result = adapter.login_probe()
        self.assertEqual(result["status"], "qr_ready")
        self.assertTrue(any(item["action"] == "test.refresh" for item in adapter.actions()))

    def test_scanned_prompt_moves_state_forward(self):
        result = FakeAdapter(["已扫码，请在手机上确认登录"], qr_found=True).login_probe()
        self.assertEqual(result["status"], "scanned")

    def test_landscape_login_card_is_not_mistaken_for_logged_in(self):
        # After a logout WeChat can keep the old main-window size and draw the
        # QR card inside it. The QR must win over the aspect-ratio guess.
        adapter = FakeAdapter(
            qr_found=True,
            mains=[(1, (100, 100, 1468, 1135))],
            cards=[],
        )
        result = adapter.login_probe()
        self.assertEqual(result["status"], "qr_ready")
        self.assertTrue(result["image_base64"])

    def test_portrait_card_wins_when_a_main_window_is_also_present(self):
        adapter = FakeAdapter(
            ["扫码登录"],
            qr_found=True,
            mains=[(1, (100, 100, 1468, 1135))],
            cards=[(2, (100, 100, 520, 740))],
        )
        result = adapter.login_probe()
        self.assertEqual(result["status"], "qr_ready")

    def test_foreground_main_window_wins_over_a_lingering_login_card(self):
        adapter = FakeAdapter(
            ["扫码登录"],
            qr_found=False,
            mains=[(1, (100, 100, 900, 700))],
            cards=[(2, (100, 100, 520, 740))],
            foreground=1,
        )
        result = adapter.login_probe()
        self.assertEqual(result["status"], "logged_in")
        self.assertFalse(result.get("image_base64"))

    def test_lost_window_is_skipped_instead_of_crashing_the_probe(self):
        adapter = LostWindowAdapter(
            qr_found=False,
            mains=[(1, (100, 100, 900, 700))],
            cards=[(2, (100, 100, 520, 740))],
        )
        result = adapter.login_probe()
        self.assertEqual(result["status"], "logged_in")
        self.assertTrue(
            any(item["action"] == "login.window_lost" for item in adapter.actions())
        )

    def test_group_scan_stops_before_touching_the_desktop(self):
        adapter = VisualAdapter.__new__(VisualAdapter)
        adapter.groups_interrupted = False
        result = adapter.list_groups(should_stop=lambda: True)
        self.assertEqual(result, [])
        self.assertTrue(adapter.groups_interrupted)

    def test_chat_text_never_triggers_enter_click(self):
        adapter = FakeAdapter(
            ["进入微信"],
            mains=[(1, (100, 100, 1468, 1135))],
            cards=[],
        )
        result = adapter.login_probe()
        self.assertEqual(result["status"], "logged_in")
        self.assertFalse(any(item["action"] == "test.enter_clicked" for item in adapter.actions()))


if __name__ == "__main__":
    unittest.main()
