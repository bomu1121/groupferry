from __future__ import annotations

import base64
import hashlib
import io
import unittest

from PIL import Image, ImageDraw

from groupferry.runner.adapters.visual_adapter import VisualAdapter

RECT = (0, 0, 1200, 800)


class AvatarAdapter(VisualAdapter):
    def __init__(self, image):
        self.image = image
        self._actions = []
        self._group_avatars = {}
        self._split = 400

    def _grab(self, box):
        return self.image.copy()

    def _list_split(self, rect):
        return self._split

    def _ui_scale(self):
        return 1.0


def checker(size=44, dark=False):
    image = Image.new("RGB", (size, size), "white")
    draw = ImageDraw.Draw(image)
    for y in range(0, size, 8):
        for x in range(0, size, 8):
            if (x // 8 + y // 8) % 2 == 0:
                draw.rectangle((x, y, x + 7, y + 7), fill="#c8503c")
            else:
                draw.rectangle((x, y, x + 7, y + 7), fill="#2878be")
    return image


class GroupAvatarTests(unittest.TestCase):
    def test_row_avatar_box_sits_left_of_the_title(self):
        adapter = AvatarAdapter(checker())
        item = {"x1": 248, "y1": 215}
        self.assertEqual(adapter._session_avatar_box(item), (210, 207, 240, 237))

    def test_row_avatar_box_follows_a_scaled_window(self):
        adapter = AvatarAdapter(checker())
        adapter._ui_scale = lambda: 1.25
        item = {"x1": 310, "y1": 269}
        self.assertEqual(adapter._session_avatar_box(item), (263, 259, 300, 296))

    def test_title_crop_starts_at_the_list_split(self):
        adapter = AvatarAdapter(checker())
        left, right = adapter._header_box(RECT)
        self.assertEqual((left, right), (408, 1050))

    def test_title_crop_moves_with_a_dragged_session_list(self):
        adapter = AvatarAdapter(checker())
        adapter._split = 300
        left, right = adapter._header_box(RECT)
        self.assertEqual((left, right), (308, 1050))

    def test_blank_header_is_rejected(self):
        adapter = AvatarAdapter(Image.new("RGB", (44, 44), "white"))
        self.assertFalse(adapter._avatar_like(adapter.image))
        self.assertIsNone(adapter._capture_row_avatar({"x1": 248, "y1": 215}))
        self.assertTrue(
            any(item["action"] == "avatar.skipped" for item in adapter.actions())
        )

    def test_tiny_crop_is_rejected(self):
        adapter = AvatarAdapter(checker(size=12))
        self.assertFalse(adapter._avatar_like(adapter.image))

    def test_colored_crop_is_encoded_as_72px_png(self):
        adapter = AvatarAdapter(checker())
        encoded, digest = adapter._encode_group_avatar(adapter.image)
        raw = base64.b64decode(encoded)
        self.assertEqual(hashlib.sha256(raw).hexdigest(), digest)
        restored = Image.open(io.BytesIO(raw))
        self.assertEqual((restored.width, restored.height), (72, 72))

    def test_capture_returns_payload_for_a_real_crop(self):
        adapter = AvatarAdapter(checker())
        payload = adapter._capture_row_avatar({"x1": 248, "y1": 215})
        self.assertIsNotNone(payload)
        image_base64, image_hash = payload
        self.assertTrue(image_base64)
        self.assertEqual(len(image_hash), 64)

    def test_capture_reuses_the_group_picker_frame(self):
        adapter = AvatarAdapter(checker())
        frame = Image.new("RGB", (800, 600), "white")
        frame.paste(checker(), (10, 107))
        payload = adapter._capture_row_avatar(
            {"x1": 248, "y1": 215},
            frame_image=frame,
            frame_box=(200, 100, 1000, 700),
        )
        self.assertIsNotNone(payload)

    def test_group_avatars_lists_cached_payloads(self):
        adapter = AvatarAdapter(checker())
        adapter._group_avatars["测试群"] = adapter._capture_row_avatar(
            {"x1": 248, "y1": 215}
        )
        items = adapter.group_avatars()
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["name"], "测试群")
        self.assertTrue(items[0]["image_base64"])
        self.assertEqual(len(items[0]["image_hash"]), 64)


if __name__ == "__main__":
    unittest.main()
