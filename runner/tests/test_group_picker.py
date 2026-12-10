from __future__ import annotations

import unittest

from groupferry.runner.adapters.visual_adapter import VisualAdapter


def box(text, x1, y1, x2=None, y2=None):
    return {
        "text": text,
        "x1": x1,
        "y1": y1,
        "x2": x1 + 120 if x2 is None else x2,
        "y2": y1 + 15 if y2 is None else y2,
        "score": 0.95,
    }


class GroupPickerRowTests(unittest.TestCase):
    def test_parses_a_name_with_member_count(self):
        rows = VisualAdapter._picker_rows(
            [box("你们是我带过最差的一届 (31)", 248, 215)]
        )
        self.assertEqual([(name, count) for name, count, _ in rows], [("你们是我带过最差的一届", 31)])

    def test_parses_full_width_parentheses(self):
        rows = VisualAdapter._picker_rows([box("萍子GVG赛博斗蛐蛐群（32）", 248, 215)])
        self.assertEqual([(name, count) for name, count, _ in rows], [("萍子GVG赛博斗蛐蛐群", 32)])

    def test_joins_a_count_ocr_split_from_its_name(self):
        items = [
            box("咸鱼-萍佬议事厅", 246, 365, x2=330),
            box("(8)", 336, 365, x2=352),
        ]
        rows = VisualAdapter._picker_rows(items)
        self.assertEqual([(name, count) for name, count, _ in rows], [("咸鱼-萍佬议事厅", 8)])
        self.assertEqual(rows[0][2]["x1"], 246)

    def test_ignores_the_header_row(self):
        rows = VisualAdapter._picker_rows([box("选择一个已有群", 206, 154)])
        self.assertEqual(rows, [])


if __name__ == "__main__":
    unittest.main()
