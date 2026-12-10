from __future__ import annotations

import unittest

from groupferry.runner.adapters.visual_adapter import _VK_ESCAPE, VisualAdapter

RECT = (0, 0, 1000, 800)


def box(text: str, x1: int, y1: int, x2: int, y2: int, score: float = 0.9):
    return {"text": text, "score": score, "x1": x1, "y1": y1, "x2": x2, "y2": y2}


class FakeAdapter(VisualAdapter):
    def __init__(self, items):
        super().__init__(typing=False)
        self.items = list(items)
        self.clicks: list[tuple[int, int]] = []
        self.keys: list[int] = []

    def _grab(self, rect):
        return None

    def _ocr_items(self, image, origin=(0, 0), max_y=None):
        return [dict(item) for item in self.items]

    def _click(self, x, y):
        self.clicks.append((int(x), int(y)))

    def _press(self, vk):
        self.keys.append(vk)


class PopupDismissTests(unittest.TestCase):
    def test_storage_notice_clicks_its_acknowledge_button(self):
        adapter = FakeAdapter(
            [
                box("微信存储空间不足，请清理后重试", 250, 300, 750, 340),
                box("知道了", 600, 500, 680, 540),
            ]
        )
        result = adapter.dismiss_blocking_popup(RECT)
        self.assertEqual(result["kind"], "storage")
        self.assertEqual(result["via"], "知道了")
        self.assertEqual(len(adapter.clicks), 1)
        self.assertEqual(adapter.keys, [])
        self.assertTrue(
            any(item["action"] == "popup.dismissed" for item in adapter.actions())
        )

    def test_relogin_notice_enters_login_flow(self):
        adapter = FakeAdapter(
            [
                box("为了你的账号安全，请重新登录", 250, 300, 750, 340),
                box("进入微信", 450, 500, 550, 540),
            ]
        )
        result = adapter.dismiss_blocking_popup(RECT)
        self.assertEqual(result["kind"], "relogin")
        self.assertEqual(result["via"], "进入微信")
        self.assertEqual(len(adapter.clicks), 1)
        self.assertTrue(
            any(item["action"] == "popup.relogin" for item in adapter.actions())
        )

    def test_relogin_notice_acknowledges_before_entering(self):
        adapter = FakeAdapter(
            [
                box("为了你的账号安全，请重新登录", 250, 300, 750, 340),
                box("进入微信", 450, 500, 550, 540),
                box("我知道了", 450, 420, 550, 460),
            ]
        )
        result = adapter.dismiss_blocking_popup(RECT)
        self.assertEqual(result["kind"], "relogin")
        self.assertEqual(result["via"], "我知道了")
        self.assertEqual(len(adapter.clicks), 1)

    def test_destructive_label_is_never_clicked(self):
        adapter = FakeAdapter(
            [
                box("为了你的账号安全，请重新登录", 250, 300, 750, 340),
                box("退出登录", 450, 500, 550, 540),
            ]
        )
        result = adapter.dismiss_blocking_popup(RECT)
        self.assertEqual(result["via"], "escape")
        self.assertEqual(adapter.clicks, [])
        self.assertEqual(adapter.keys, [_VK_ESCAPE])

    def test_notice_without_a_button_falls_back_to_escape(self):
        adapter = FakeAdapter(
            [box("微信存储空间不足，请清理后重试", 250, 300, 750, 340)]
        )
        result = adapter.dismiss_blocking_popup(RECT)
        self.assertEqual(result["via"], "escape")
        self.assertEqual(adapter.clicks, [])
        self.assertEqual(adapter.keys, [_VK_ESCAPE])

    def test_chat_text_outside_center_band_is_ignored(self):
        adapter = FakeAdapter(
            [box("群里有人说：微信存储空间不足", 120, 620, 660, 650)]
        )
        self.assertIsNone(adapter.dismiss_blocking_popup(RECT))
        self.assertEqual(adapter.clicks, [])
        self.assertEqual(adapter.keys, [])

    def test_clean_screen_does_nothing(self):
        adapter = FakeAdapter([box("今天下午三点开会", 200, 400, 600, 440)])
        self.assertIsNone(adapter.dismiss_blocking_popup(RECT))
        self.assertEqual(adapter.clicks, [])
        self.assertEqual(adapter.keys, [])

    def test_low_confidence_notice_is_ignored(self):
        adapter = FakeAdapter(
            [
                box("存储空间不足", 250, 300, 750, 340, score=0.1),
                box("知道了", 600, 500, 680, 540),
            ]
        )
        self.assertIsNone(adapter.dismiss_blocking_popup(RECT))
        self.assertEqual(adapter.clicks, [])




    def test_split_notice_line_is_not_used_as_button(self):
        adapter = FakeAdapter(
            [
                box("为了你的账号安全", 250, 300, 750, 335),
                box("请重新登录", 250, 345, 750, 380),
                box("进入微信", 450, 440, 550, 480),
            ]
        )
        result = adapter.dismiss_blocking_popup(RECT)
        self.assertEqual(result["via"], "进入微信")
        self.assertEqual(len(adapter.clicks), 1)

class LoginFlowAdapter(FakeAdapter):
    """Main window shows a re-login notice, then becomes a normal chat."""

    def __init__(self):
        first = [
            box("为了你的账号安全，请重新登录", 250, 300, 750, 340),
            box("进入微信", 450, 440, 550, 480),
        ]
        super().__init__(first)
        self.ocr_calls = 0

    def _login_windows(self):
        return [(7, RECT)], []

    def _window_state(self, hwnd):
        return False, True

    def _client_box(self, hwnd):
        return RECT

    def _grab(self, box):
        from PIL import Image, ImageDraw

        image = Image.new("RGB", (box[2] - box[0], box[3] - box[1]), "white")
        ImageDraw.Draw(image).rectangle((40, 40, 200, 200), fill="black")
        return image

    def _ocr_items(self, image, origin=(0, 0), max_y=None):
        self.ocr_calls += 1
        if self.ocr_calls == 1:
            return [dict(item) for item in self.items]
        return []

    def _login_qr_crop(self, image):
        return image, False


class LoginPopupIntegrationTests(unittest.TestCase):
    def test_relogin_notice_is_dismissed_before_reporting_logged_in(self):
        adapter = LoginFlowAdapter()
        result = adapter.login_probe()
        self.assertEqual(result["status"], "logged_in")
        self.assertEqual(len(adapter.clicks), 1)
        self.assertTrue(
            any(item["action"] == "login.popup" for item in adapter.actions())
        )


if __name__ == "__main__":
    unittest.main()


