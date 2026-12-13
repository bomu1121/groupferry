from __future__ import annotations

import unittest

from groupferry.runner.adapters.visual_adapter import AdapterError, VisualAdapter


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


class PickerFailureAdapter(VisualAdapter):
    def __init__(self):
        self._actions = []
        self._group_avatars = {}
        self.groups_interrupted = False
        self.groups_complete = False
        self.session_fallback_called = False

    def _activate(self):
        return 1, (0, 0, 1000, 700)

    def _settle_blocking_popup(self, _rect, **_kwargs):
        return None

    def _scan_group_picker(self, _rect, _should_stop=None):
        raise AdapterError("没有找到「选择一个已有群」")

    def _close_group_picker(self, _rect):
        return None

    def _scan_session_groups(self, _rect, _should_stop=None):
        self.session_fallback_called = True
        return ["错误的三条会话"]

    def _record(self, action, **detail):
        self._actions.append({"action": action, **detail})


class PickerFailureTests(unittest.TestCase):
    def test_picker_failure_does_not_write_recent_sessions_as_groups(self):
        adapter = PickerFailureAdapter()
        with self.assertRaises(AdapterError):
            adapter.list_groups()
        self.assertFalse(adapter.session_fallback_called)
        self.assertEqual(adapter._group_avatars, {})
        self.assertTrue(
            any(item["action"] == "groups.picker_failed" for item in adapter.actions())
        )

    def test_keeps_a_group_name_when_member_count_is_not_ocrd(self):
        rows = VisualAdapter._picker_rows([box("读书群", 248, 215)])
        self.assertEqual(
            [(name, count) for name, count, _ in rows],
            [("读书群", 0)],
        )

    def test_ignores_dialog_actions(self):
        rows = VisualAdapter._picker_rows(
            [
                box("发起群聊", 248, 120),
                box("取消", 600, 700),
                box("完成", 680, 700),
            ]
        )
        self.assertEqual(rows, [])


if __name__ == "__main__":
    unittest.main()
