import unittest
from unittest.mock import patch

from PIL import Image, ImageDraw

from groupferry.runner.adapters import visual_adapter
from groupferry.runner.adapters.visual_adapter import SafetyError, VisualAdapter


class FakeSelectionAdapter(VisualAdapter):
    """Drive the selection loop with a small, deterministic chat viewport."""

    def __init__(self, total: int, view: int = 2, wheel_rows: int = 1):
        self.total = total
        self.view = view
        self.wheel_rows = wheel_rows
        self.top = total - view
        self.selected = {total - 1}
        self.rect = (0, 0, 1000, 800)
        self.press_count = 0
        self.clicks = 0

    def _ui_scale(self) -> float:
        return 1.0

    def _park_pointer(self, rect):
        return None

    def _press(self, vk):
        self.press_count += 1

    def _record(self, action, **detail):
        return None

    def _message_area_digest(self, rect):
        return str(self.top).encode()

    def _wheel(self, x, y, steps):
        delta = max(1, abs(steps) // 2) * self.wheel_rows
        self.top += -delta if steps < 0 else delta
        self.top = max(0, min(self.total - self.view, self.top))

    def _rows(self):
        return [
            {
                "id": index,
                "y1": 100 + (index - self.top) * 100,
                "y2": 190 + (index - self.top) * 100,
                "kind": "message",
                "text": str(index),
            }
            for index in range(self.top, min(self.total, self.top + self.view))
        ]

    def _message_rows(self, rect):
        return self._rows()

    def _checkbox_crop(self, rect, row, circle_x):
        image = Image.new("L", (24, 24), 0)
        draw = ImageDraw.Draw(image)
        if row["id"] in self.selected:
            # A 1px offset on odd rows exercises the shift-tolerant diff.
            offset = row["id"] % 2
            draw.ellipse((3 + offset, 3, 21 + offset, 21), fill=210, outline=255)
        else:
            draw.ellipse((3, 3, 21, 21), outline=110)
        return image

    def _click(self, x, y):
        self.clicks += 1
        for row in self._rows():
            if row["y1"] <= y <= row["y2"]:
                if row["id"] in self.selected:
                    self.selected.remove(row["id"])
                else:
                    self.selected.add(row["id"])
                return
        raise AssertionError(f"click missed the message rows: {x}, {y}")


class MergeSelectionTests(unittest.TestCase):
    def setUp(self):
        self.sleep_patch = patch.object(
            visual_adapter.time, "sleep", lambda _seconds: None
        )
        self.sleep_patch.start()

    def tearDown(self):
        self.sleep_patch.stop()

    def test_selects_87_messages_across_pages(self):
        adapter = FakeSelectionAdapter(100, view=2)
        selected = adapter._select_recent_messages(
            adapter.rect, 87, adapter._rows()
        )

        self.assertEqual(87, selected)
        self.assertEqual(set(range(13, 100)), adapter.selected)
        self.assertEqual(86, adapter.clicks)

    def test_overshoot_does_not_skip_or_reselect(self):
        adapter = FakeSelectionAdapter(40, view=3, wheel_rows=2)
        selected = adapter._select_recent_messages(
            adapter.rect, 17, adapter._rows()
        )

        self.assertEqual(17, selected)
        self.assertEqual(set(range(23, 40)), adapter.selected)

    def test_shortfall_cancels_multiselect(self):
        adapter = FakeSelectionAdapter(12, view=2)

        with self.assertRaises(SafetyError) as caught:
            adapter._select_recent_messages(adapter.rect, 20, adapter._rows())

        self.assertIn("少于要合并的 20 条", str(caught.exception))
        self.assertEqual(set(range(12)), adapter.selected)
        self.assertEqual(1, adapter.press_count)

    def test_crop_distance_allows_small_shift(self):
        image = Image.new("L", (18, 18), 0)
        ImageDraw.Draw(image).ellipse((2, 2, 15, 15), fill=200)
        shifted = Image.new("L", (18, 18), 0)
        shifted.paste(image.crop((1, 1, 18, 18)).resize((17, 17)), (1, 1))

        self.assertLess(visual_adapter._crop_distance(image, shifted), 12.0)
        self.assertGreater(
            visual_adapter._crop_distance(
                image, Image.new("L", (18, 18), 255)
            ),
            100.0,
        )


if __name__ == "__main__":
    unittest.main()
