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
    def test_header_crop_is_anchored_after_the_list_split(self):
        adapter = AvatarAdapter(checker())
        self.assertEqual(adapter._chat_header_avatar_box(RECT), (414, 34, 458, 78))

    def test_blank_header_is_rejected(self):
        adapter = AvatarAdapter(Image.new("RGB", (44, 44), "white"))
        self.assertFalse(adapter._avatar_like(adapter.image))
        self.assertIsNone(adapter._capture_group_avatar(RECT))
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
        payload = adapter._capture_group_avatar(RECT)
        self.assertIsNotNone(payload)
        image_base64, image_hash = payload
        self.assertTrue(image_base64)
        self.assertEqual(len(image_hash), 64)

    def test_group_avatars_lists_cached_payloads(self):
        adapter = AvatarAdapter(checker())
        adapter._group_avatars["测试群"] = adapter._capture_group_avatar(RECT)
        items = adapter.group_avatars()
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["name"], "测试群")
        self.assertTrue(items[0]["image_base64"])
        self.assertEqual(len(items[0]["image_hash"]), 64)


if __name__ == "__main__":
    unittest.main()
