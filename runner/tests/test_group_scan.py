from __future__ import annotations

import unittest

from groupferry.runner.adapters import visual_adapter as adapter_module
from groupferry.runner.adapters.visual_adapter import scan_stop_reason


class GroupScanBudgetTests(unittest.TestCase):
    def test_keeps_paging_while_a_page_adds_candidates(self):
        self.assertEqual(scan_stop_reason(page=0, groups_found=3, idle_pages=0, elapsed=5.0), "")

    def test_one_idle_page_is_tolerated(self):
        # OCR can miss a page while the list is still scrolling, so a single
        # candidate-free page must not cut the scan short.
        self.assertEqual(scan_stop_reason(page=1, groups_found=3, idle_pages=1, elapsed=9.0), "")

    def test_two_idle_pages_stop_the_scan(self):
        self.assertEqual(
            scan_stop_reason(page=2, groups_found=3, idle_pages=2, elapsed=12.0), "idle"
        )

    def test_group_limit_stops_before_paging_again(self):
        self.assertEqual(
            scan_stop_reason(
                page=0, groups_found=adapter_module.MAX_SCAN_GROUPS, idle_pages=0, elapsed=1.0
            ),
            "limit",
        )

    def test_time_budget_wins_over_page_count(self):
        self.assertEqual(
            scan_stop_reason(
                page=0,
                groups_found=1,
                idle_pages=0,
                elapsed=adapter_module.SCAN_BUDGET_SECONDS,
            ),
            "budget",
        )

    def test_page_cap_is_the_last_stop(self):
        last = adapter_module.MAX_SCAN_PAGES - 1
        self.assertEqual(scan_stop_reason(page=last, groups_found=1, idle_pages=0, elapsed=1.0), "pages")

    def test_budget_leaves_room_for_the_host_timeout(self):
        # The host marks a sync request failed after 180 seconds; the runner
        # must finish its own scan before that so the report still arrives.
        self.assertLess(adapter_module.SCAN_BUDGET_SECONDS, 180.0)


if __name__ == "__main__":
    unittest.main()
