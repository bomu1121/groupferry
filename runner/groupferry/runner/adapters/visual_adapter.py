from __future__ import annotations

import ctypes
import difflib
import base64
import hashlib
import io
import json
import os
import random
import re
import shutil
import struct
import subprocess
import tempfile
import time
import unicodedata
from pathlib import Path
from typing import Any

from .base import AdapterError, SafetyError
from .image_vision import find_image_bubbles

_VK_CONTROL = 0x11
_VK_MENU = 0x12
_VK_A = 0x41
_VK_C = 0x43
_VK_F = 0x46
_VK_N = 0x4E
_VK_V = 0x56
_VK_RETURN = 0x0D
_VK_ESCAPE = 0x1B
_VK_BACK = 0x08
_TIME_LIKE = re.compile(
    r"^(昨天|今天|前天|星期[一二三四五六日]|\d{1,2}:\d{2}|\d{4}/\d{1,2}/\d{1,2}|[(\uFF08]\d+[)\uFF09])$"
)
_GROUP_HEADER = re.compile(r"^(?P<name>.+?)\s*[(\uFF08]\s*(?P<count>\d+)\s*[)\uFF09]\s*$")
_PICKER_ROW = re.compile(
    r"^(?P<name>.+?)\s*[(\uFF08]\s*(?P<count>\d{1,5})\s*[)\uFF09]$"
)
_PICKER_COUNT = re.compile(r"^[(\uFF08]\s*(?P<count>\d{1,5})\s*[)\uFF09]$")
_PICKER_LABELS = {
    "发起群聊",
    "选择一个已有群",
    "选择一个群",
    "选择群聊",
    "新建群聊",
    "群聊",
    "搜索",
    "联系人",
    "企业微信联系人",
    "进入群聊",
    "取消",
    "完成",
    "确定",
}
_GROUP_PREVIEW = re.compile(
    r"^\[[^\]]{1,12}条\]|^[^:：]{1,32}[:：]|群里|群聊|加入了群|撤回了一条消息|拍了拍"
)
_MERGE_ACTION_WORDS = ("合并转发", "合并", "转发")
# A scan opens every group-like session row to read its header, so it is
# bounded by the host's 3-minute sync timeout rather than by a hard row count.
MAX_SCAN_GROUPS = 120
MAX_SCAN_PAGES = 14
PICKER_IDLE_PAGES = 2
MAX_PICKER_PAGES = 30
SCAN_BUDGET_SECONDS = 150.0
SCAN_IDLE_PAGES = 2


def scan_stop_reason(
    page: int, groups_found: int, idle_pages: int, elapsed: float
) -> str:
    """Decide whether the group scan should stop after this page.

    The host gives a sync request three minutes, so a long list must stop on
    a time budget and still return what it has instead of running into a
    timeout with nothing to show.
    """
    if groups_found >= MAX_SCAN_GROUPS:
        return "limit"
    if idle_pages >= SCAN_IDLE_PAGES:
        return "idle"
    if elapsed >= SCAN_BUDGET_SECONDS:
        return "budget"
    if page + 1 >= MAX_SCAN_PAGES:
        return "pages"
    return ""
_FORWARD_SEND_WORDS = ("发送", "确定", "完成")

# WeChat can be covered by modal notices from another guard process (disk
# full, forced re-login). They sit above the chat list and swallow every
# synthetic click, so the runner clears them before scanning or sending.
# Each rule lists the notice phrases, the only labels that may be clicked,
# and whether the click starts a re-login flow.
_POPUP_NOTICE_WORDS = (
    "存储空间不足",
    "存储空间已满",
    "磁盘空间不足",
    "磁盘空间已满",
    "为了你的账号安全",
    "请重新登录",
)
_POPUP_RULES: tuple[tuple[tuple[str, ...], tuple[str, ...], str], ...] = (
    (
        ("存储空间不足", "存储空间已满", "磁盘空间不足", "磁盘空间已满"),
        ("知道了", "我知道了", "确定", "好的", "关闭"),
        "storage",
    ),
    (
        ("为了你的账号安全", "请重新登录"),
        ("进入微信", "重新登录", "我知道了", "知道了", "确定", "好的"),
        "relogin",
    ),
)


def _pixels_differ(before, after, threshold: float = 1.5) -> bool:
    """True when two small grayscale crops differ enough to be a real change."""
    if before is None or after is None:
        return False
    if getattr(before, "size", None) != getattr(after, "size", None):
        return True
    from PIL import ImageChops, ImageStat

    diff = ImageChops.difference(before, after)
    return sum(ImageStat.Stat(diff).mean) / 3 > threshold


def _crop_distance(before, after, shift: int = 2) -> float:
    """Mean pixel distance between two small crops, tolerating a 1-2px shift.

    WeChat redraws message rows at slightly different sub-pixel offsets after
    scrolling. A raw crop comparison then treats the same checkbox as a
    different one, which would make the merge selection click a ticked row a
    second time and deselect it.
    """
    if before is None or after is None:
        return float("inf")
    if getattr(before, "size", None) != getattr(after, "size", None):
        return float("inf")
    import numpy as np

    left = np.asarray(before.convert("L"), dtype=np.int16)
    right = np.asarray(after.convert("L"), dtype=np.int16)
    if left.shape != right.shape:
        return float("inf")
    height, width = left.shape
    best = float("inf")
    for dy in range(-shift, shift + 1):
        for dx in range(-shift, shift + 1):
            left_x = max(0, dx)
            left_y = max(0, dy)
            right_x = max(0, -dx)
            right_y = max(0, -dy)
            overlap_w = width - abs(dx)
            overlap_h = height - abs(dy)
            if overlap_w <= 0 or overlap_h <= 0:
                continue
            diff = left[
                left_y : left_y + overlap_h, left_x : left_x + overlap_w
            ] - right[right_y : right_y + overlap_h, right_x : right_x + overlap_w]
            best = min(best, float(np.mean(np.abs(diff))))
    return best


def _normalize(value: str) -> str:
    text = (value or "").strip()
    # WeChat renders some group names with compatibility characters that the
    # local DB stores differently: "求生²" in contact.db shows up as "求生2"
    # in the window (and OCR reads it back as "求生2"). NFKC unifies those.
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(r"[\s\u3000]+", "", text)
    text = re.sub(r"[(\uFF08]\d+[)\uFF09]$", "", text)
    text = re.sub(r"[『』「」《》【】\[\]()\uFF08\uFF09<>]", "", text)
    text = text.strip(".,;:!?~-_")
    return text


def _is_wechat_title(title: str) -> bool:
    """Accept both the Chinese and English window titles.

    WeChat 4.x on some installs titles the login card `Weixin` while the
    floating chat windows keep `微信`.  A title check that only accepts
    `微信`/`WeChat` therefore misses the real login card and probes the
    chat overlay instead.
    """
    lowered = (title or "").lower()
    return "微信" in (title or "") or "wechat" in lowered or "weixin" in lowered


def _enable_dpi_awareness() -> None:
    """Make window rectangles and screen grabs use physical pixels.

    Python starts DPI-unaware by default. On a scaled Windows desktop,
    GetWindowRect then reports logical coordinates while ImageGrab uses the
    physical framebuffer, so the login card can be cropped or focused at the
    wrong place. This must run before any window lookup.
    """
    if not hasattr(ctypes, "windll"):
        return
    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        set_context = getattr(user32, "SetProcessDpiAwarenessContext", None)
        if set_context is not None:
            set_context.argtypes = [ctypes.c_void_p]
            set_context.restype = ctypes.c_bool
            if set_context(ctypes.c_void_p(-4)):  # PER_MONITOR_AWARE_V2
                return
    except Exception:
        pass
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
        return
    except Exception:
        pass
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass


def _matches(actual: str, target: str) -> bool:
    left, right = _normalize(actual), _normalize(target)
    if not left or not right:
        return False
    if left == right:
        return True
    if min(len(left), len(right)) >= 3 and (left in right or right in left):
        return abs(len(left) - len(right)) <= 4
    return difflib.SequenceMatcher(None, left, right).ratio() >= 0.9


_TRAILING_WHEN = re.compile(
    r"(?:昨天|前天|星期[一二三四五六日天])?\s*\d{1,2}:\d{2}$"
)


def _strip_row_when(text: str) -> str:
    """Drop the timestamp WeChat glues onto a session title (e.g. 昨天23:46)."""
    cleaned = _TRAILING_WHEN.sub("", (text or "").strip())
    return cleaned.rstrip(" .\u2026-")


class VisualAdapter:
    """Operate WeChat 4.2.x like a person: screenshot, clipboard, keyboard, mouse.

    WeChat 4.2 exposes no UIA/MSAA tree at all, so wxauto cannot work. Every
    chat switch is guarded twice: the search box must show the target, the
    first result row must show it, and the opened header must OCR back to it.
    """

    mode = "live"
    supports_merged_forward = True
    supports_harvest = True

    def __init__(self, typing: bool = True, debug: bool = False) -> None:
        if not hasattr(ctypes, "windll"):
            raise AdapterError("视觉适配器只能在 Windows 会话中运行")
        _enable_dpi_awareness()
        import win32con  # noqa: F401
        import win32clipboard  # noqa: F401
        import win32gui  # noqa: F401

        try:
            from PIL import ImageGrab  # noqa: F401
        except ImportError as exc:
            raise AdapterError("缺少 Pillow，无法截图") from exc
        try:
            from rapidocr_onnxruntime import RapidOCR  # noqa: F401
        except ImportError as exc:
            raise AdapterError("缺少 rapidocr-onnxruntime，无法校验群名") from exc

        self.typing = typing
        self.debug = debug
        self.group = ""
        self._actions: list[dict[str, Any]] = []
        self._ocr_engine = None
        self._last_text = ""
        self._before_send = None
        self._hwnd = 0
        self._login_launch_at = 0.0
        self._login_launch_until = 0.0
        self._login_refresh_at = 0.0
        self._login_restore_at = 0.0
        self._group_avatars: dict[str, tuple[str, str]] = {}
        self.groups_interrupted = False
        self._login_process_checked_at = 0.0
        self._login_process_running = False

    # ---------- low level ----------

    def _record(self, action: str, **detail: Any) -> None:
        self._actions.append({"action": action, **detail})

    @property
    def _win32gui(self):
        import win32gui

        return win32gui

    @property
    def _win32clipboard(self):
        import win32clipboard

        return win32clipboard

    def _ocr(self):
        if self._ocr_engine is None:
            from rapidocr_onnxruntime import RapidOCR

            self._ocr_engine = RapidOCR()
        return self._ocr_engine

    def _find_window(self) -> tuple[int, tuple[int, int, int, int]]:
        win32gui = self._win32gui
        found: list[tuple[int, tuple[int, int, int, int]]] = []

        def visit(hwnd: int, _extra: Any) -> bool:
            class_name = win32gui.GetClassName(hwnd) or ""
            if class_name != "WeChatMainWndForPC" and not class_name.startswith("Qt"):
                return True
            title = win32gui.GetWindowText(hwnd) or ""
            if not _is_wechat_title(title):
                return True
            rect = self._normal_window_rect(hwnd, win32gui.GetWindowRect(hwnd))
            width, height = rect[2] - rect[0], rect[3] - rect[1]
            if width >= 500 and height >= 400:
                found.append((hwnd, rect))
            return True

        win32gui.EnumWindows(visit, None)
        if not found:
            if self._restore_wechat_windows():
                win32gui.EnumWindows(visit, None)
        if not found and self._launch_wechat():
            deadline = time.monotonic() + 8
            while not found and time.monotonic() < deadline:
                time.sleep(0.5)
                win32gui.EnumWindows(visit, None)
        if not found:
            if self._enter_if_needed():
                win32gui.EnumWindows(visit, None)
        if not found:
            raise AdapterError("未找到微信 4.x 主窗口（是否已登录？）")
        return max(found, key=lambda item: (item[1][2] - item[1][0]) * (item[1][3] - item[1][1]))

    def _enter_if_needed(self) -> bool:
        """After a restart WeChat may sit on the account card. Click 进入微信.

        A forced-login notice can cover the card; its acknowledge button
        swallows the 进入微信 click, so clear the notice before clicking.
        """
        win32gui = self._win32gui
        candidates: list[tuple[int, tuple[int, int, int, int]]] = []

        def visit(hwnd: int, _extra: Any) -> bool:
            if win32gui.GetClassName(hwnd) != "Qt51514QWindowIcon":
                return True
            if "微信" not in (win32gui.GetWindowText(hwnd) or ""):
                return True
            rect = win32gui.GetWindowRect(hwnd)
            width, height = rect[2] - rect[0], rect[3] - rect[1]
            if 240 <= width <= 620 and 280 <= height <= 900 and height >= width:
                candidates.append((hwnd, rect))
            return True

        win32gui.EnumWindows(visit, None)
        if not candidates:
            return False
        hwnd, rect = max(candidates, key=lambda item: (item[1][2] - item[1][0]) * (item[1][3] - item[1][1]))
        try:
            win32gui.ShowWindow(hwnd, 9)
            win32gui.SetForegroundWindow(hwnd)
        except Exception:
            pass
        time.sleep(0.5)

        def wait_for_main(timeout: float = 20.0) -> bool:
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                time.sleep(1.0)
                found: list[int] = []

                def visit_main(candidate: int, _extra: Any) -> bool:
                    if win32gui.GetClassName(candidate) != "Qt51514QWindowIcon":
                        return True
                    if "微信" not in (win32gui.GetWindowText(candidate) or ""):
                        return True
                    current = win32gui.GetWindowRect(candidate)
                    if current[2] - current[0] >= 700 and current[3] - current[1] >= 500:
                        found.append(candidate)
                    return True

                win32gui.EnumWindows(visit_main, None)
                if found:
                    self._record("wechat.entered")
                    return True
            return False

        left, top, right, bottom = rect
        box = (left, top + int((bottom - top) * 0.42), right, bottom)
        items = self._ocr_items(
            self._scan_grab(box, hwnd),
            origin=(box[0], box[1]),
        )
        notice = self.dismiss_blocking_popup(rect, items, allow_escape=False)
        if notice is not None:
            self._record(
                "wechat.enter_notice",
                kind=notice.get("kind"),
                via=notice.get("via"),
            )
            if str(notice.get("via")) in {"进入微信", "重新登录"}:
                return wait_for_main()
            time.sleep(0.8)
            items = self._ocr_items(
                self._scan_grab(box, hwnd),
                origin=(box[0], box[1]),
            )
        hits = [item for item in items if "进入微信" in _normalize(item["text"])]
        if not hits:
            return False
        self._click_item(hits[0])
        self._record("wechat.enter_clicked")
        return wait_for_main()

    def _activate(self) -> tuple[int, tuple[int, int, int, int]]:
        user32 = ctypes.windll.user32
        hwnd, rect = self._find_window()
        self._hwnd = hwnd
        if user32.GetForegroundWindow() != hwnd:
            if not self._win32gui.IsWindowVisible(hwnd):
                self._win32gui.ShowWindow(hwnd, 5)  # SW_SHOW from tray
            else:
                self._win32gui.ShowWindow(hwnd, 9)  # SW_RESTORE
            for _ in range(3):
                try:
                    self._win32gui.SetForegroundWindow(hwnd)
                except Exception:
                    pass
                user32.keybd_event(_VK_MENU, 0, 0, 0)
                user32.keybd_event(_VK_MENU, 0, 2, 0)
                time.sleep(0.25)
                if user32.GetForegroundWindow() == hwnd:
                    break
            if user32.GetForegroundWindow() != hwnd:
                try:
                    user32.SwitchToThisWindow(hwnd, True)
                except Exception:
                    pass
                time.sleep(0.3)
        if user32.GetForegroundWindow() != hwnd:
            raise AdapterError("无法激活微信窗口，拒绝在没有焦点时发送")
        if self._win32gui.IsIconic(hwnd):
            time.sleep(0.35)
        rect = self._win32gui.GetWindowRect(hwnd)
        return hwnd, rect

    def _ui_scale(self) -> float:
        try:
            dpi = ctypes.windll.user32.GetDpiForWindow(self._hwnd)
            return max(1.0, float(dpi or 96) / 96.0)
        except Exception:
            return 1.0

    def _list_metrics(self, rect: tuple[int, int, int, int]) -> tuple[int, int, float]:
        left, _top, right, _bottom = rect
        scale = self._ui_scale()
        split = self._list_split(rect)
        list_left = left + int(90 * scale)
        list_right = max(list_left + int(40 * scale), split - int(6 * scale))
        return list_left, min(right, list_right), scale

    @staticmethod
    def _key(vk: int, up: bool = False) -> None:
        ctypes.windll.user32.keybd_event(vk, 0, 2 if up else 0, 0)

    def _combo(self, modifier: int, vk: int) -> None:
        self._key(modifier)
        self._key(vk)
        self._key(vk, True)
        self._key(modifier, True)

    def _press(self, vk: int) -> None:
        self._key(vk)
        self._key(vk, True)

    def _click(self, x: int, y: int) -> None:
        user32 = ctypes.windll.user32
        user32.SetCursorPos(int(x), int(y))
        time.sleep(0.12)
        user32.mouse_event(0x0002, 0, 0, 0, 0)
        time.sleep(0.05)
        user32.mouse_event(0x0004, 0, 0, 0, 0)

    def _right_click(self, x: int, y: int) -> None:
        user32 = ctypes.windll.user32
        user32.SetCursorPos(int(x), int(y))
        time.sleep(0.15)
        user32.mouse_event(0x0008, 0, 0, 0, 0)
        time.sleep(0.06)
        user32.mouse_event(0x0010, 0, 0, 0, 0)

    def _wheel(self, x: int, y: int, steps: int) -> None:
        user32 = ctypes.windll.user32
        user32.SetCursorPos(int(x), int(y))
        time.sleep(0.12)
        user32.mouse_event(0x0800, 0, 0, -120 * int(steps), 0)

    def _clipboard_text(self, text: str) -> None:
        clipboard = self._win32clipboard
        for attempt in range(5):
            try:
                clipboard.OpenClipboard()
                break
            except Exception:
                if attempt == 4:
                    raise AdapterError("无法写入剪贴板：剪贴板被其他程序占用")
                time.sleep(0.2)
        try:
            clipboard.EmptyClipboard()
            clipboard.SetClipboardText(text, clipboard.CF_UNICODETEXT)
        finally:
            clipboard.CloseClipboard()

    def _clipboard_file(self, path: Path) -> None:
        target = str(path.resolve())
        payload = struct.pack("<IiiII", 20, 0, 0, 0, 1)
        payload += (target + "\0").encode("utf-16le") + b"\0\0"
        clipboard = self._win32clipboard
        for attempt in range(5):
            try:
                clipboard.OpenClipboard()
                break
            except Exception:
                if attempt == 4:
                    raise AdapterError("无法写入剪贴板：剪贴板被其他程序占用")
                time.sleep(0.2)

        kernel32 = ctypes.windll.kernel32
        user32 = ctypes.windll.user32
        kernel32.GlobalAlloc.restype = ctypes.c_void_p
        kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
        kernel32.GlobalLock.restype = ctypes.c_void_p
        kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
        kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
        kernel32.GlobalFree.restype = ctypes.c_void_p
        kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
        user32.SetClipboardData.restype = ctypes.c_void_p
        user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]

        handle = kernel32.GlobalAlloc(0x0002 | 0x0040, len(payload))
        if not handle:
            clipboard.CloseClipboard()
            raise AdapterError("无法为图片分配剪贴板内存")
        owned = True
        try:
            pointer = kernel32.GlobalLock(handle)
            if not pointer:
                raise AdapterError("无法锁定图片剪贴板内存")
            try:
                ctypes.memmove(pointer, payload, len(payload))
            finally:
                kernel32.GlobalUnlock(handle)
            clipboard.EmptyClipboard()
            if not user32.SetClipboardData(15, handle):  # CF_HDROP
                raise AdapterError("无法把图片写入剪贴板")
            owned = False
        finally:
            clipboard.CloseClipboard()
            if owned:
                kernel32.GlobalFree(handle)

    def _grab(self, box: tuple[int, int, int, int]):
        from PIL import ImageGrab

        return ImageGrab.grab(bbox=box)

    def _window_capture_image(self, hwnd: int):
        """Capture a Qt window through Windows Graphics Capture.

        WeChat 4.x renders most of its client area through a GPU surface.
        ImageGrab can return an empty desktop for the same rectangle even when
        the user can see the picker. WGC asks the window compositor for that
        window's own frame and remains reliable while it is visible.
        """
        from PIL import Image
        from windows_capture import WindowsCapture

        captured: dict[str, Any] = {}
        capture = WindowsCapture(
            window_hwnd=int(hwnd),
            cursor_capture=False,
            draw_border=False,
        )

        @capture.event
        def on_frame_arrived(frame, capture_control):
            captured["bgr"] = frame.convert_to_bgr().frame_buffer.copy()
            capture_control.stop()

        @capture.event
        def on_closed():
            return None

        capture.start()
        frame = captured.get("bgr")
        if frame is None:
            raise AdapterError("微信窗口没有返回可读取的画面")
        import numpy as np

        return Image.fromarray(np.ascontiguousarray(frame[:, :, ::-1]))

    def _monitor_capture_image(self):
        """Capture the primary display when per-window WGC is unavailable."""
        from PIL import Image
        from windows_capture import WindowsCapture

        monitor_index = int(os.getenv("GROUPFERRY_CAPTURE_MONITOR", "1"))
        captured: dict[str, Any] = {}
        capture = WindowsCapture(
            monitor_index=monitor_index,
            cursor_capture=False,
            draw_border=False,
        )

        @capture.event
        def on_frame_arrived(frame, capture_control):
            captured["bgr"] = frame.convert_to_bgr().frame_buffer.copy()
            capture_control.stop()

        @capture.event
        def on_closed():
            return None

        capture.start()
        frame = captured.get("bgr")
        if frame is None:
            raise AdapterError("显示器没有返回可读取的画面")
        import numpy as np

        return Image.fromarray(np.ascontiguousarray(frame[:, :, ::-1]))

    def _monitor_grab(self, box: tuple[int, int, int, int]):
        image = self._monitor_capture_image()
        left, top, right, bottom = box
        crop = (
            max(0, min(image.width, left)),
            max(0, min(image.height, top)),
            max(0, min(image.width, right)),
            max(0, min(image.height, bottom)),
        )
        if crop[2] <= crop[0] or crop[3] <= crop[1]:
            raise AdapterError("抓取区域不在显示器内")
        return image.crop(crop)

    def _window_grab(
        self,
        box: tuple[int, int, int, int],
        hwnd: int | None = None,
    ):
        """Crop a screen-coordinate box from a WGC window frame."""
        target = int(hwnd or getattr(self, "_hwnd", 0) or 0)
        if not target:
            raise AdapterError("没有可用于窗口抓取的微信句柄")
        win32gui = self._win32gui
        image = self._window_capture_image(target)
        client_left, client_top = win32gui.ClientToScreen(target, (0, 0))
        client_right, client_bottom = win32gui.ClientToScreen(
            target,
            (image.width, image.height),
        )
        client_width = max(1, client_right - client_left)
        client_height = max(1, client_bottom - client_top)
        scale_x = image.width / client_width
        scale_y = image.height / client_height
        left, top, right, bottom = box
        crop = (
            max(0, min(image.width, round((left - client_left) * scale_x))),
            max(0, min(image.height, round((top - client_top) * scale_y))),
            max(0, min(image.width, round((right - client_left) * scale_x))),
            max(0, min(image.height, round((bottom - client_top) * scale_y))),
        )
        if crop[2] <= crop[0] or crop[3] <= crop[1]:
            raise AdapterError("抓取区域不在微信窗口内")
        return image.crop(crop)

    def _scan_grab(
        self,
        box: tuple[int, int, int, int],
        hwnd: int | None = None,
    ):
        """Prefer compositor capture for screens that GDI may leave blank."""
        try:
            return self._window_grab(box, hwnd)
        except Exception as exc:
            self._record(
                "capture.window_failed",
                error=str(exc)[:160],
                hwnd=int(hwnd or getattr(self, "_hwnd", 0) or 0),
            )
            try:
                return self._monitor_grab(box)
            except Exception as monitor_exc:
                self._record(
                    "capture.monitor_failed",
                    error=str(monitor_exc)[:160],
                )
                return self._grab(box)

    # ---------- login ----------

    def _normal_window_rect(
        self, hwnd: int, rect: tuple[int, int, int, int]
    ) -> tuple[int, int, int, int]:
        """Return the restore rectangle for a minimized/hidden window."""
        win32gui = self._win32gui
        try:
            if win32gui.IsIconic(hwnd):
                placement = win32gui.GetWindowPlacement(hwnd)
                normal = placement[4]
                left, top, right, bottom = normal
                if right - left > 0 and bottom - top > 0:
                    return (left, top, right, bottom)
        except Exception:
            pass
        return rect

    def _window_state(self, hwnd: int) -> tuple[bool, bool]:
        """Return (iconic, visible); tests may run without win32gui."""
        try:
            win32gui = self._win32gui
            return bool(win32gui.IsIconic(hwnd)), bool(win32gui.IsWindowVisible(hwnd))
        except Exception:
            return False, True

    def _foreground_hwnd(self) -> int:
        """Root window that currently owns the user's focus.

        After a successful scan WeChat can leave the old login card visible
        behind the newly opened chat window.  Card-first probing then keeps
        returning the stale QR forever.  The foreground root distinguishes
        "login card is still the active surface" from "the user is already in
        the chat window and the card is just a leftover".
        """
        try:
            win32gui = self._win32gui
            hwnd = int(win32gui.GetForegroundWindow() or 0)
            if not hwnd:
                return 0
            try:
                root = int(win32gui.GetAncestor(hwnd, 2) or hwnd)
            except Exception:
                root = hwnd
            return root
        except Exception:
            return 0

    def _login_windows(self) -> tuple[list[tuple[int, tuple[int, int, int, int]]], list[tuple[int, tuple[int, int, int, int]]]]:
        win32gui = self._win32gui
        mains: list[tuple[int, tuple[int, int, int, int]]] = []
        cards: list[tuple[int, tuple[int, int, int, int]]] = []
        tool_cards: list[tuple[int, tuple[int, int, int, int]]] = []

        def visit(hwnd: int, _extra: Any) -> bool:
            # WeChat destroys and recreates Qt windows while the login card
            # refreshes.  A handle can disappear between EnumWindows and the
            # rect query; skip it instead of aborting the whole probe.
            try:
                title = win32gui.GetWindowText(hwnd) or ""
                if not _is_wechat_title(title):
                    return True
                class_name = win32gui.GetClassName(hwnd) or ""
                # WeChat 4.x uses Qt windows, but the class name is not a
                # stable contract across versions. Title + size + QR evidence
                # is the real gate; only exclude embedded browser shells we
                # know are not the WeChat desktop window.
                if class_name.startswith("Chrome_WidgetWin"):
                    return True
                rect = self._normal_window_rect(hwnd, win32gui.GetWindowRect(hwnd))
                width, height = rect[2] - rect[0], rect[3] - rect[1]
                if width <= 0 or height <= 0:
                    return True
                # The logged-in chat window is landscape; the QR login card is
                # portrait. Size alone would confuse a scaled login window
                # with a main window, so keep the aspect ratio in the
                # decision.
                if width >= 480 and height >= 360 and width >= height * 1.15:
                    mains.append((hwnd, rect))
                elif 220 <= width <= 1100 and 260 <= height <= 1400:
                    # The real QR card is a normal QWindowIcon. Date pickers
                    # and menu popups use QWindowToolSaveBits and are often
                    # larger; try the normal card first so the probe does not
                    # spend its two candidate slots on a calendar.
                    if "ToolSaveBits" in class_name:
                        tool_cards.append((hwnd, rect))
                    else:
                        cards.append((hwnd, rect))
            except Exception:
                pass
            return True

        win32gui.EnumWindows(visit, None)
        return mains, cards + tool_cards

    def _restore_wechat_windows(self) -> bool:
        """Bring an existing hidden/minimized WeChat window back to the desktop.

        WeChat often keeps the login card minimized or hidden after a logout.
        EnumWindows still sees it, but its live rect is the 160px title bar, so
        size-based classification misses the card. Restore once, then let the
        normal probe re-enumerate at full size.
        """
        now = time.monotonic()
        if now - self._login_restore_at < 5:
            return False
        self._login_restore_at = now
        win32gui = self._win32gui
        restored = 0

        def visit(hwnd: int, _extra: Any) -> bool:
            nonlocal restored
            title = win32gui.GetWindowText(hwnd) or ""
            if not _is_wechat_title(title):
                return True
            class_name = win32gui.GetClassName(hwnd) or ""
            if class_name not in {"Qt51514QWindowIcon", "WeChatMainWndForPC"} and not class_name.startswith("Qt"):
                return True
            try:
                if win32gui.IsIconic(hwnd) or not win32gui.IsWindowVisible(hwnd):
                    win32gui.ShowWindow(hwnd, 9)  # SW_RESTORE
                    restored += 1
            except Exception:
                pass
            return True

        win32gui.EnumWindows(visit, None)
        if restored:
            self._record("login.restored", windows=restored)
            time.sleep(0.35)
        return restored > 0

    def _client_box(self, hwnd: int) -> tuple[int, int, int, int]:
        win32gui = self._win32gui
        try:
            left, top, right, bottom = win32gui.GetClientRect(hwnd)
            origin = win32gui.ClientToScreen(hwnd, (left, top))
            end = win32gui.ClientToScreen(hwnd, (right, bottom))
            if end[0] > origin[0] and end[1] > origin[1]:
                return (origin[0], origin[1], end[0], end[1])
        except Exception:
            pass
        return win32gui.GetWindowRect(hwnd)

    def _focus_login_window(self, hwnd: int) -> None:
        win32gui = self._win32gui
        try:
            if win32gui.IsIconic(hwnd):
                win32gui.ShowWindow(hwnd, 9)
            win32gui.ShowWindow(hwnd, 9)
            win32gui.BringWindowToTop(hwnd)
            win32gui.SetForegroundWindow(hwnd)
        except Exception:
            pass
        time.sleep(0.35)

    def _launch_wechat(self) -> bool:
        now = time.monotonic()
        if now - self._login_launch_at < 10:
            return False
        self._login_launch_at = now
        candidates = [
            os.getenv("GROUPFERRY_WECHAT_EXE", ""),
            r"D:\Program Files (x86)\Weixin\Weixin.exe",
            r"C:\Program Files\Tencent\Weixin\Weixin.exe",
            r"C:\Program Files (x86)\Tencent\WeChat\WeChat.exe",
            r"C:\Program Files\Tencent\WeChat\WeChat.exe",
            shutil.which("Weixin.exe") or "",
            shutil.which("WeChat.exe") or "",
        ]
        for candidate in candidates:
            if candidate and Path(candidate).is_file():
                try:
                    subprocess.Popen([candidate], close_fds=True)
                    self._record("login.wechat_launch", path=candidate)
                    self._login_launch_until = now + 25
                    self._login_process_running = True
                    self._login_process_checked_at = now
                    return True
                except OSError:
                    continue
        return False

    def _wechat_process_state(self) -> bool:
        now = time.monotonic()
        if now - self._login_process_checked_at < 10:
            return self._login_process_running
        self._login_process_running = self._wechat_process_running()
        self._login_process_checked_at = now
        return self._login_process_running

    @staticmethod
    def _wechat_process_running() -> bool:
        try:
            output = subprocess.check_output(
                ["tasklist", "/FO", "CSV", "/NH"],
                text=True,
                encoding="mbcs",
                errors="ignore",
                timeout=5,
            )
        except (OSError, subprocess.SubprocessError):
            return False
        lowered = output.lower()
        return "weixin.exe" in lowered or "wechat.exe" in lowered

    @staticmethod
    def _login_qr_crop(image):
        """Return (image, found). OpenCV is the OCR-independent fallback."""
        try:
            import cv2
            import numpy as np

            gray = cv2.cvtColor(np.array(image.convert("RGB")), cv2.COLOR_RGB2GRAY)
            points = cv2.QRCodeDetector().detect(gray)[1]
            if points is None:
                return image, False
            xs = points[0][:, 0]
            ys = points[0][:, 1]
            margin = 26
            box = (
                max(0, int(xs.min()) - margin),
                max(0, int(ys.min()) - margin),
                min(image.width, int(xs.max()) + margin),
                min(image.height, int(ys.max()) + margin),
            )
            if box[2] - box[0] < 120 or box[3] - box[1] < 120:
                return image, True
            return image.crop(box), True
        except Exception:
            return image, False

    def login_probe(self) -> dict[str, Any]:
        """Return a login snapshot without writing the QR to disk.

        The panel displays the login card at native size; no QR decoder is
        required on the host, which also avoids depending on OpenCV there.
        """
        for attempt in range(3):
            mains, cards = self._login_windows()

            # A logged-in WeChat normally hides or minimizes its chat window.
            # Do not restore/focus it just to prove it is logged in.
            visible_main = False
            for hwnd, _rect in mains:
                iconic, visible = self._window_state(hwnd)
                if visible and not iconic:
                    visible_main = True
                    break
            if mains and not cards and not visible_main:
                self._hwnd = max(
                    mains,
                    key=lambda item: (item[1][2] - item[1][0]) * (item[1][3] - item[1][1]),
                )[0]
                self._record("login.logged_in", hwnd=self._hwnd)
                return {"status": "logged_in", "message": "微信已登录，执行端可以继续领任务"}
            if not mains and not cards:
                if attempt == 0 and self._restore_wechat_windows():
                    continue
                if attempt == 0 and time.monotonic() < self._login_launch_until:
                    return {"status": "starting_wechat", "message": "正在启动微信登录窗口"}
                if attempt <= 1 and self._launch_wechat():
                    return {"status": "starting_wechat", "message": "正在启动微信登录窗口"}
                if self._wechat_process_state():
                    return {
                        "status": "starting_wechat",
                        "message": "微信进程在运行，但没找到可截图的登录窗口；请确认远端桌面已解锁，并把微信窗口留在桌面上",
                    }
                return {
                    "status": "waiting_agent",
                    "message": "没有找到微信登录窗口；请确认微信已安装或手动打开",
                }

            # A login card can be portrait (usual) or inherit the old
            # landscape window size after a logout. Try cards first, then
            # visible mains. On a main window only a real QR makes us treat it
            # as a login card; OCR text on a chat window is not trustworthy
            # enough to click anything.
            foreground = self._foreground_hwnd()
            foreground_main = any(hwnd == foreground for hwnd, _rect in mains)
            card_items = [(hwnd, rect, False) for hwnd, rect in cards]
            main_items = [(hwnd, rect, True) for hwnd, rect in mains]

            def by_area(items):
                return sorted(
                    items,
                    key=lambda item: -(
                        (item[1][2] - item[1][0]) * (item[1][3] - item[1][1])
                    ),
                )

            # A visible, foreground main window means the user is already in
            # WeChat; a card that happens to remain on screen is stale.  If
            # the login card is foreground (or win32 cannot tell us), keep the
            # old card-first behaviour so the QR is not mistaken for a chat
            # window during login.
            if foreground_main:
                candidates = by_area(main_items) + by_area(card_items)
            else:
                candidates = by_area(card_items) + by_area(main_items)
            saw_card = False
            blank_card = False
            retry = False
            lost_window = False
            for hwnd, _rect, is_main in candidates[:2]:
                try:
                    iconic, visible = self._window_state(hwnd)
                    if iconic or not visible:
                        self._focus_login_window(hwnd)
                    box = self._client_box(hwnd)
                    image = self._scan_grab(box, hwnd)
                except Exception as exc:
                    lost_window = True
                    self._record(
                        "login.window_lost",
                        hwnd=hwnd,
                        error=str(exc)[:200],
                    )
                    continue
                if self._login_image_blank(image):
                    self._record("login.blank", hwnd=hwnd)
                    if is_main:
                        self._hwnd = hwnd
                        self._record("login.logged_in", hwnd=hwnd)
                        return {"status": "logged_in", "message": "微信已登录，执行端可以继续领任务"}
                    blank_card = True
                    continue
                self._hwnd = hwnd
                items = self._ocr_items(image, origin=(box[0], box[1]))
                text = _normalize(" ".join(str(item["text"]) for item in items))
                image, qr_found = self._login_qr_crop(image)
                if is_main and any(
                    marker in text
                    for marker in ("请重新登录", "为了你的账号安全")
                ):
                    notice = self.dismiss_blocking_popup(
                        box, items, allow_escape=False
                    )
                    if notice is not None:
                        self._record(
                            "login.popup",
                            hwnd=hwnd,
                            kind=notice["kind"],
                            via=notice["via"],
                        )
                        retry = True
                        break
                    self._record("login.popup_unhandled", hwnd=hwnd)
                    return {
                        "status": "failed",
                        "message": "微信提示需要重新登录，但没识别到「进入微信」；请在远端手动点击后重试",
                    }
                if is_main and not qr_found:
                    self._record("login.logged_in", hwnd=hwnd)
                    return {"status": "logged_in", "message": "微信已登录，执行端可以继续领任务"}
                card_like = self._login_card_like(text)
                if not qr_found and not card_like:
                    self._record("login.not_card", hwnd=hwnd)
                    continue
                saw_card = True
                expired = any(
                    word in text for word in ("已过期", "二维码已失效", "网络错误")
                ) or ("二维码" in text and "刷新" in text)
                if expired and attempt == 0 and self._refresh_login_card(items):
                    self._record("login.refresh_clicked", hwnd=hwnd)
                    time.sleep(1.2)
                    retry = True
                    break
                if not is_main and "进入微信" in text and not qr_found:
                    entered = self._enter_if_needed()
                    self._record("login.enter", hwnd=hwnd, entered=entered)
                    if entered:
                        return {"status": "logged_in", "message": "微信已登录，执行端可以继续领任务"}
                    return {
                        "status": "waiting_agent",
                        "message": "已点击「进入微信」，但主窗口还没有出现；请确认远端桌面已解锁",
                    }
                buffer = io.BytesIO()
                image.save(buffer, format="PNG", optimize=True)
                raw = buffer.getvalue()
                digest = hashlib.sha256(raw).hexdigest()
                status = "qr_ready"
                message = (
                    "已找到二维码，请用手机微信扫描"
                    if qr_found
                    else "请用手机微信扫描登录卡上的二维码"
                )
                if expired:
                    status = "expired"
                    message = "二维码已失效，请重新获取"
                elif any(
                    word in text
                    for word in (
                        "已扫码",
                        "扫描成功",
                        "请在手机",
                        "确认登录",
                        "手机上确认",
                        "需在手机上完成",
                        "请在手机上完成",
                    )
                ):
                    status = "scanned"
                    message = "已扫码，请在手机上确认登录"
                self._record(
                    "login.qr",
                    hwnd=hwnd,
                    status=status,
                    width=image.width,
                    height=image.height,
                )
                return {
                    "status": status,
                    "message": message,
                    "image_base64": base64.b64encode(raw).decode("ascii"),
                    "image_hash": digest,
                    "width": image.width,
                    "height": image.height,
                }
            if retry:
                continue
            if lost_window and attempt < 2:
                # A Qt window disappeared mid-probe (usually the login card
                # refreshing). Re-enumerate rather than reporting a stale
                # main-window guess from the previous list.
                continue
            if blank_card and not mains:
                return {
                    "status": "failed",
                    "message": "登录窗截图是黑屏；远端桌面可能已锁屏，请解锁后重试",
                }
            if mains:
                self._hwnd = max(
                    mains,
                    key=lambda item: (item[1][2] - item[1][0]) * (item[1][3] - item[1][1]),
                )[0]
                self._record("login.logged_in", hwnd=self._hwnd)
                return {"status": "logged_in", "message": "微信已登录，执行端可以继续领任务"}
            if saw_card:
                return {"status": "waiting_agent", "message": "登录卡暂时无法截图，请稍后重试"}
            return {
                "status": "waiting_agent",
                "message": "找到微信窗口，但不像扫码登录卡；请手动打开微信登录页",
            }
        return {"status": "failed", "message": "登录二维码刷新失败，请重试或手动打开微信"}

    @staticmethod
    def _login_image_blank(image) -> bool:
        try:
            from PIL import ImageStat

            stats = ImageStat.Stat(image.convert("L"))
            mean = stats.mean[0]
            deviation = stats.stddev[0]
            return deviation < 3 and (mean < 8 or mean > 247)
        except Exception:
            return False

    @staticmethod
    def _login_card_like(text: str) -> bool:
        return any(
            word in text
            for word in (
                "扫码登录",
                "扫码",
                "微信登录",
                "二维码",
                "手机微信",
                "进入微信",
                # After a successful scan the QR is replaced by a phone
                # confirmation hint.  Treat it as a login card; otherwise the
                # probe reports "not a login card" and never reaches the
                # scanned branch below.
                "需在手机上完成",
                "请在手机上完成",
                "已扫码",
                "扫描成功",
                "确认登录",
                "手机上确认",
            )
        )

    def _refresh_login_card(self, items: list[dict[str, Any]]) -> bool:
        now = time.monotonic()
        if now - self._login_refresh_at < 4:
            return False
        words = ("刷新", "重新获取", "重新加载")
        hits = [
            item
            for item in items
            if any(word in _normalize(str(item.get("text") or "")) for word in words)
        ]
        if not hits:
            return False
        self._login_refresh_at = now
        self._click_item(max(hits, key=lambda item: item["y2"]))
        return True

    def _ocr_lines(self, image) -> list[tuple[str, float]]:
        return [(item["text"], item["score"]) for item in self._ocr_items(image)]

    def _ocr_items(
        self,
        image,
        origin: tuple[int, int] = (0, 0),
        max_y: int | None = None,
    ) -> list[dict[str, Any]]:
        """OCR a crop and keep screen-space boxes so results can be clicked."""
        from PIL import Image

        width, height = image.size
        factor = 4 if max(width, height) <= 900 else 2
        scaled = image.resize((max(width, 1) * factor, max(height, 1) * factor), Image.LANCZOS)
        result, _ = self._ocr()(scaled)
        origin_x, origin_y = origin
        items: list[dict[str, Any]] = []
        for item in result or []:
            try:
                box = item[0]
                text = str(item[1]).strip()
                score = float(item[2])
            except (IndexError, TypeError, ValueError):
                continue
            xs = [float(point[0]) / factor for point in box]
            ys = [float(point[1]) / factor for point in box]
            top = min(ys)
            if not text or (max_y is not None and top > max_y):
                continue
            items.append(
                {
                    "text": text,
                    "score": score,
                    "x1": origin_x + min(xs),
                    "y1": origin_y + top,
                    "x2": origin_x + max(xs),
                    "y2": origin_y + max(ys),
                }
            )
        return items

    def _click_item(self, item: dict[str, Any], jitter: int = 4) -> None:
        center_x = int((item["x1"] + item["x2"]) / 2)
        center_y = int((item["y1"] + item["y2"]) / 2)
        self._click(
            center_x + random.randint(-jitter, jitter),
            center_y + random.randint(-jitter, jitter),
        )

    def debug_dump(self, label: str, rect: tuple[int, int, int, int] | None = None) -> Path:
        """Save a window screenshot plus OCR boxes for calibration."""
        if rect is None:
            _, rect = self._activate()
        left, top, right, bottom = rect
        image = self._grab(rect)
        target = Path(tempfile.gettempdir()) / "groupferry-debug"
        target.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        image_path = target / f"{stamp}-{label}.png"
        image.save(image_path)
        items = self._ocr_items(image, origin=(left, top))
        (target / f"{stamp}-{label}.json").write_text(
            json.dumps({"rect": rect, "items": items}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        self._record("debug.dump", label=label, path=str(image_path), rect=rect)
        return image_path

    # ---------- chat ----------

    def _header_bands(self, rect: tuple[int, int, int, int]) -> list[tuple[int, int]]:
        """Candidate y offsets (from the window top) for the chat title row.

        WeChat 4.2 keeps the title row at a fixed pixel height below the window
        title bar. The old 8.5%-15.5% band reached into the message list, so a
        chat bubble could be OCRed instead of the title before a send. Crop
        close around the title first, then fall back to relative bands.
        """
        _, top, _, bottom = rect
        height = bottom - top
        scale = 1.0
        try:
            dpi = ctypes.windll.user32.GetDpiForWindow(self._hwnd)
            if dpi:
                scale = max(1.0, dpi / 96.0)
        except Exception:
            pass
        return [
            (int(36 * scale), int(82 * scale)),
            (int(height * 0.060), int(height * 0.115)),
            (int(height * 0.070), int(height * 0.140)),
        ]

    def _header_box(self, rect: tuple[int, int, int, int]) -> tuple[int, int]:
        """Return the x range of the chat title row.

        The session list is user-draggable, so a fixed 380px offset from the
        window edge sliced the first characters off long group names
        ("你们是我带过最差的一届" came back as "带过最差的一届"). This WeChat
        build also draws no avatar in the chat header, so leaving a 62px gap
        for one cuts another four or five characters. Start just inside the
        detected list split and leave room on the right for the menu buttons.
        """
        _left, _top, right, _bottom = rect
        scale = self._ui_scale()
        split = self._list_split(rect)
        header_left = split + int(8 * scale)
        header_right = max(header_left + 80, right - int(150 * scale))
        return header_left, header_right

    def _header_match(
        self, rect: tuple[int, int, int, int], target: str
    ) -> tuple[str, float, str]:
        """Find the chat title that matches ``target`` in the header row(s)."""
        _left, top, _right, _bottom = rect
        header_left, header_right = self._header_box(rect)
        fallback = ("", 0.0, "")
        for y1, y2 in self._header_bands(rect):
            image = self._grab((header_left, top + y1, header_right, top + y2))
            lines = [
                item
                for item in self._ocr_lines(image)
                if item[1] >= 0.30 and not _TIME_LIKE.match(_normalize(item[0]))
            ]
            if not lines:
                continue
            ranked = sorted(lines, key=lambda item: item[1], reverse=True)
            for text, score in ranked:
                if _matches(text, target):
                    return text, score, "exact"
            for text, score in ranked:
                accepted, level = self._header_accepted(text, target)
                if accepted:
                    return text, score, level
            if not fallback[0]:
                text, score = ranked[0]
                fallback = (text, score, "")
        return fallback

    def _header_accepted(self, actual: str, target: str) -> tuple[bool, str]:
        if _matches(actual, target):
            return True, "exact"
        left, right = _normalize(actual), _normalize(target)
        if min(len(left), len(right)) < 4 or abs(len(left) - len(right)) > 2:
            return False, ""
        ratio = difflib.SequenceMatcher(None, left, right).ratio()
        same_edges = left[:2] == right[:2] and left[-1] == right[-1]
        same_slots = sum(1 for index, char in enumerate(right) if index < len(left) and left[index] == char)
        if ratio >= 0.5 and same_edges and same_slots >= 3:
            return True, "fuzzy"
        return False, ""

    def _assert_header(self, target: str) -> str:
        _, rect = self._activate()
        actual, score, level = self._header_match(rect, target)
        if score < 0.45 or not level:
            raise SafetyError(
                f"发送前群名校验失败：期望「{target}」，截图识别为「{actual or '无法识别'}」"
            )
        if level != "exact":
            self._record("header.fuzzy", expected=target, actual=actual, score=score)
        return actual

    def _chat_header_text(self, rect: tuple[int, int, int, int]) -> str:
        """Return the raw chat title, including a group's member count."""
        _left, top, _right, _bottom = rect
        header_left, header_right = self._header_box(rect)
        y1, y2 = self._header_bands(rect)[0]
        box = (header_left, top + y1, header_right, top + y2)
        items = self._ocr_items(self._grab(box), origin=(box[0], box[1]))
        items = [item for item in items if item["score"] >= 0.30]
        items.sort(key=lambda item: (item["y1"], item["x1"]))
        return " ".join(item["text"] for item in items).strip()

    @staticmethod
    def _group_name_from_header(header: str) -> str:
        match = _GROUP_HEADER.match(header.strip())
        if not match:
            return ""
        if int(match.group("count")) < 2:
            return ""
        name = match.group("name").strip()
        return name if len(name) >= 2 else ""

    def _wait_search_result(self, target: str, rect: tuple[int, int, int, int], timeout: float = 4.0) -> None:
        item = self._wait_search_result_item(target, rect, timeout)
        # WeChat 4.2 ignores synthetic clicks that land on the title glyphs;
        # the avatar 32px to the left selects the row reliably.
        click_x = int(item["x1"]) - 30
        if click_x < rect[0] + 8:
            click_x = int((item["x1"] + item["x2"]) / 2)
        self._click(click_x, int((item["y1"] + item["y2"]) / 2))
        self._record(
            "search.clicked",
            text=item["text"],
            x=click_x,
            y=int((item["y1"] + item["y2"]) / 2),
        )

    def _wait_search_result_item(
        self, target: str, rect: tuple[int, int, int, int], timeout: float = 4.0
    ) -> dict[str, Any]:
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        # Search results live in the left panel under the search box. OCR the
        # actual rows and click the matching text box instead of guessing.
        box = (
            left + 5,
            top + int(height * 0.19),
            left + int(width * 0.52),
            top + int(height * 0.58),
        )
        deadline = time.monotonic() + timeout
        last = ""
        while time.monotonic() < deadline:
            items = self._ocr_items(self._grab(box), origin=(box[0], box[1]))
            last = " ".join(item["text"] for item in items)
            candidates = [
                item
                for item in items
                if item["score"] >= 0.45 and _matches(item["text"], target)
            ]
            if candidates:
                # Real chats sit at the top under the "群聊" header; the
                # "搜索网络结果" rows below repeat the same text and can score
                # slightly higher, so pick the topmost row inside that section
                # instead of ranking by OCR confidence.
                section_words = (
                    "群聊",
                    "联系人",
                    "聊天记录",
                    "搜索网络结果",
                    "收藏",
                    "公众号",
                    "朋友圈",
                    "服务号",
                )
                labels = [
                    item
                    for item in items
                    if item["score"] >= 0.45
                    and any(word in _normalize(item["text"]) for word in section_words)
                ]
                # Each row belongs to the nearest section header above it.
                # Real chats (群聊 / 联系人 / 公众号) are safe; rows under
                # 搜索网络结果 or 聊天记录 would open a browser or a
                # message-history panel instead of the conversation.
                labels.sort(key=lambda it: it["y1"])

                def section_of(item: dict[str, Any]) -> str:
                    above = [it for it in labels if it["y1"] <= item["y1"] + 4]
                    return _normalize(above[-1]["text"]) if above else ""

                pool = [
                    item
                    for item in candidates
                    if "搜索网络" not in section_of(item)
                    and "聊天记录" not in section_of(item)
                ]
                if not pool:
                    time.sleep(0.35)
                    continue
                best = min(pool, key=lambda item: item["y1"])
                self._record("search.result", text=last, matched=best["text"])
                return best
            time.sleep(0.35)
        raise SafetyError(f"搜索结果未出现「{target}」（识别到：{last or '空'}）")

    def _focus_search(self, rect: tuple[int, int, int, int]) -> None:
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        header = (left + 5, top + 5, left + int(width * 0.5), top + int(height * 0.22))
        items = self._ocr_items(self._grab(header), origin=(header[0], header[1]))
        hits = [item for item in items if "搜索" in _normalize(item["text"])]
        if hits:
            self._click_item(min(hits, key=lambda item: item["y1"]))
            self._record("search.focus", via="ocr", text=hits[0]["text"])
        else:
            self._click(left + int(width * 0.184), top + int(height * 0.147))
            self._record("search.focus", via="ratio")

    def _find_session_row(
        self, target: str, rect: tuple[int, int, int, int]
    ) -> dict[str, Any] | None:
        """Find ``target`` among the chat rows already visible on the left.

        Clicking a real row avoids the search dropdown, where network
        suggestions sit above the actual chat and can steal the click.
        """
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        # A leftover search dropdown overlays the first rows with network
        # suggestions that share the target text. Dismiss it by clicking the
        # empty composer: a global ESC hides WeChat 4.2 to the tray, and
        # clicking the transcript can open an image viewer.
        self._click(left + int(width * 0.62), bottom - int(height * 0.16))
        time.sleep(0.35)
        box = (
            left + int(width * 0.095),
            top + int(height * 0.20),
            left + int(width * 0.38),
            bottom - int(height * 0.02),
        )
        items = self._ocr_items(self._grab(box), origin=(box[0], box[1]))
        rows: list[dict[str, Any]] = []
        for item in items:
            text = _strip_row_when(str(item["text"]))
            if item["score"] < 0.5 or len(text.strip()) < 3:
                continue
            # OCR sometimes glues a preview on: "群名 某人: 说的话". The
            # title is the part before the first colon.
            head = re.split(r"[:：]", text, maxsplit=1)[0].strip()
            pick = ""
            for candidate in (text, head):
                if _TIME_LIKE.match(_normalize(candidate)):
                    continue
                if _matches(candidate, target):
                    pick = candidate
                    break
            if pick:
                rows.append({**item, "text": pick})
        if not rows:
            return None
        rows.sort(key=lambda item: item["y1"])
        return rows[0]

    def open_group(self, group: str) -> None:
        target = group.strip()
        if not target:
            raise AdapterError("目标群名称为空")
        hwnd, rect = self._activate()
        self._settle_blocking_popup(rect)
        self.group = target
        # Already inside it? Repeat harvests of the same group need no click.
        actual, score, level = self._header_match(rect, target)
        if score >= 0.45 and level:
            self._record(
                "chat.opened",
                group=target,
                engine="visual",
                header=actual,
                header_match=level,
                via="already-open",
                hwnd=hwnd,
            )
            return
        last_error: Exception | None = None
        # Fastest and safest: the chat row is already on screen.
        for attempt in range(2):
            row = self._find_session_row(target, rect)
            if not row:
                break
            # WeChat 4.2 ignores synthetic clicks on the title text; the
            # avatar strip on the same row selects the chat reliably.
            self._click(
                int(row["x1"]) - 32,
                int((row["y1"] + row["y2"]) / 2),
            )
            time.sleep(0.8 + random.random() * 0.3)
            actual, score, level = self._header_match(rect, target)
            if score >= 0.45 and level:
                self._record(
                    "chat.opened",
                    group=target,
                    engine="visual",
                    header=actual,
                    header_match=level,
                    via="session-list",
                    hwnd=hwnd,
                )
                if level != "exact":
                    self._record(
                        "header.fuzzy", expected=target, actual=actual, score=score
                    )
                return
            if self.debug:
                self.debug_dump(f"session-mismatch-{attempt + 1}", rect)
        for attempt in range(2):
            self._focus_search(rect)
            time.sleep(0.35 + random.random() * 0.2)
            composer = self._composer_pixels(rect)
            self._combo(_VK_CONTROL, _VK_A)
            time.sleep(0.15)
            self._clipboard_text(target)
            self._combo(_VK_CONTROL, _VK_V)
            time.sleep(0.9 + random.random() * 0.3)
            if _pixels_differ(composer, self._composer_pixels(rect)):
                # The click never reached the search box, so Ctrl+V landed in
                # the chat composer and left the group name as a draft. Clear
                # it before a later Enter would send it to a real group.
                self._clear_composer(rect)
                raise SafetyError(
                    "搜索框没有拿到焦点，群名被粘进了聊天输入框；已清空草稿，没有发送"
                )
            try:
                self._wait_search_result(target, rect)
            except SafetyError as exc:
                last_error = exc
                if self.debug:
                    self.debug_dump(f"search-miss-{attempt + 1}", rect)
                continue
            time.sleep(0.9 + random.random() * 0.3)
            actual, score, level = self._header_match(rect, target)
            if score >= 0.45 and level:
                self._record(
                    "chat.opened",
                    group=target,
                    engine="visual",
                    header=actual,
                    header_match=level,
                    hwnd=hwnd,
                )
                if level != "exact":
                    self._record("header.fuzzy", expected=target, actual=actual, score=score)
                return
            last_error = SafetyError(
                f"打开会话后群名校验失败：期望「{target}」，识别为「{actual or '无法识别'}」"
            )
            self._record(
                "chat.mismatch",
                expected=target,
                actual=actual,
                score=score,
                attempt=attempt + 1,
            )
            if self.debug:
                self.debug_dump(f"header-mismatch-{attempt + 1}", rect)
        raise last_error or SafetyError(f"无法打开目标会话「{target}」")

    def prepare_chat(self) -> None:
        hwnd, rect = self._activate()
        self._settle_blocking_popup(rect)
        self._scroll_to_bottom(rect)
        self._record("chat.bottom", group=self.group)

    def _message_box(self, rect: tuple[int, int, int, int]):
        left, top, right, bottom = rect
        return (left + 340, bottom - 470, right - 20, bottom - 110)

    def _composer_pixels(self, rect: tuple[int, int, int, int]):
        """Small grayscale crop of just the chat input box.

        Only the composer lives in this band, so a changed crop means text
        landed there, while a new incoming message above never trips it.
        """
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        box = (
            left + int(width * 0.44),
            top + int(height * 0.77),
            right - int(width * 0.03),
            top + int(height * 0.87),
        )
        return self._grab(box).convert("L").resize((120, 24))

    def _clear_composer(self, rect: tuple[int, int, int, int]) -> bool:
        """Select all in the input box and delete it. Never presses Enter."""
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        before = self._composer_pixels(rect)
        self._click(left + int(width * 0.62), bottom - int(height * 0.16))
        time.sleep(0.15)
        self._combo(_VK_CONTROL, _VK_A)
        time.sleep(0.12)
        self._press(_VK_BACK)
        time.sleep(0.15)
        if _pixels_differ(before, self._composer_pixels(rect)):
            self._record("composer.cleared")
            return True
        return False

    def _snapshot(self, rect: tuple[int, int, int, int]):
        from PIL import Image

        image = self._grab(self._message_box(rect)).convert("L").resize((160, 80))
        return image

    def _text_visible(self, rect: tuple[int, int, int, int], text: str) -> bool:
        needle = _normalize(text)[:12]
        if len(needle) < 2:
            return False
        lines = self._ocr_lines(self._grab(self._message_box(rect)))
        haystack = _normalize("".join(line for line, _score in lines))
        return needle in haystack

    def wait_delivery(self, timeout: float = 8.0) -> bool | None:
        _, rect = self._activate()
        from PIL import ImageChops, ImageStat

        deadline = time.monotonic() + timeout
        confirmed = False
        wrong_chat = ""
        while time.monotonic() < deadline:
            if self._last_text and self._text_visible(rect, self._last_text):
                _, score, level = self._header_match(rect, self.group)
                if score >= 0.45 and level:
                    confirmed = True
                else:
                    wrong_chat = self._chat_header_text(rect) or "无法识别"
                break
            if self._before_send is not None:
                diff = ImageChops.difference(self._before_send, self._snapshot(rect))
                if sum(ImageStat.Stat(diff).mean) / 3 > 1.5:
                    # Pixels changing only proves the pane moved; it could be
                    # another chat, a search result, or a stray click. Never
                    # call that a delivery unless the header is still ours.
                    _, score, level = self._header_match(rect, self.group)
                    if score >= 0.45 and level:
                        confirmed = True
                    else:
                        wrong_chat = self._chat_header_text(rect) or "无法识别"
                    break
            time.sleep(0.4)
        if confirmed and not wrong_chat:
            self._record("delivery.confirmed", group=self.group)
            return True
        if wrong_chat:
            self._record("delivery.wrong_chat", group=self.group, actual=wrong_chat)
        else:
            self._record("delivery.unverified", group=self.group)
        return None

    def send_text(self, text: str) -> None:
        if not text.strip():
            raise AdapterError("文本内容为空")
        if _normalize(text) == _normalize(self.group):
            raise SafetyError("拒绝把群名本身当成消息发送")
        hwnd, rect = self._activate()
        self._settle_blocking_popup(rect)
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        self._assert_header(self.group)
        # A draft left behind by an earlier run would be glued to this text,
        # so start from an empty input box.
        self._clear_composer(rect)
        self._before_send = self._snapshot(rect)
        self._last_text = text
        composer = self._composer_pixels(rect)
        self._click(left + int(width * 0.75), bottom - int(height * 0.11))
        time.sleep(0.2)
        self._clipboard_text(text)
        self._combo(_VK_CONTROL, _VK_V)
        time.sleep(0.45)
        # Re-check right before Enter: the 0.45s paste window is enough for a
        # second process to switch chats and swallow the message elsewhere.
        self._assert_header(self.group)
        landed = _pixels_differ(composer, self._composer_pixels(rect))
        if not landed:
            landed = self._text_visible(rect, text)
        if not landed:
            raise SafetyError("粘贴的内容没有进入聊天输入框，已放弃回车")
        self._press(_VK_RETURN)
        time.sleep(0.35)
        if self._text_visible(rect, text):
            self._record("text.sent", group=self.group, chars=len(text), engine="visual")
        else:
            self._record("text.queued", group=self.group, chars=len(text), engine="visual")

    def send_image(self, path: Path) -> None:
        if not path.is_file():
            raise AdapterError(f"图片不存在：{path}")
        hwnd, rect = self._activate()
        self._settle_blocking_popup(rect)
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        self._assert_header(self.group)
        self._before_send = self._snapshot(rect)
        self._last_text = ""
        self._click(left + int(width * 0.75), bottom - int(height * 0.11))
        time.sleep(0.2)
        self._clipboard_file(path)
        self._combo(_VK_CONTROL, _VK_V)
        time.sleep(1.2)
        self._assert_header(self.group)
        self._press(_VK_RETURN)
        time.sleep(0.5)
        self._record("image.sent", group=self.group, name=path.name, engine="visual")

    # ---------- harvest images from watched groups ----------

    def _chat_pane(self, rect: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        return (
            self._list_split(rect),
            top + int(height * 0.10),
            right - 8,
            bottom - int(height * 0.27),
        )

    def _list_split(self, rect: tuple[int, int, int, int]) -> int:
        """Find the x where the conversation list ends and the chat starts.

        The list width is not a fixed ratio (users can drag it), so detect the
        divider from pixels: chat background is white, list background is grey.
        """
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        key = (width, height)
        cached = getattr(self, "_split_cache", None)
        if cached and cached[0] == key:
            return cached[1]
        split = None
        try:
            import numpy as np

            image = self._grab(rect).convert("RGB")
            grey = np.asarray(image, dtype=np.int16).mean(axis=2)
            rows, cols = grey.shape
            band = grey[int(rows * 0.25) : int(rows * 0.75), :]
            white = (band > 250).mean(axis=0)
            start = max(0, int(cols * 0.28))
            stop = min(cols - 30, int(cols * 0.70))
            for x in range(start, stop):
                if white[x : x + 30].min() > 0.85:
                    split = left + x
                    break
        except Exception:
            split = None
        if split is None:
            split = left + int(width * 0.38)
        self._split_cache = (key, split)
        return split

    def _weixin_windows(self) -> set[int]:
        win32gui = self._win32gui
        user32 = ctypes.windll.user32
        found: set[int] = set()

        def visit(hwnd: int, _extra: Any) -> bool:
            try:
                if not user32.IsWindowVisible(hwnd):
                    return True
                if win32gui.GetClassName(hwnd) != "Qt51514QWindowIcon":
                    return True
                rect = win32gui.GetWindowRect(hwnd)
                if rect[2] - rect[0] >= 120 and rect[3] - rect[1] >= 120:
                    found.add(hwnd)
            except Exception:
                pass
            return True

        win32gui.EnumWindows(visit, None)
        return found

    def _group_creation_window(self) -> int:
        win32gui = self._win32gui
        matches: list[tuple[int, tuple[int, int, int, int]]] = []

        def visit(hwnd: int, _extra: Any) -> bool:
            try:
                if not win32gui.IsWindowVisible(hwnd):
                    return True
                if "发起群聊" not in (win32gui.GetWindowText(hwnd) or ""):
                    return True
                rect = win32gui.GetWindowRect(hwnd)
                if rect[2] - rect[0] >= 300 and rect[3] - rect[1] >= 240:
                    matches.append((hwnd, rect))
            except Exception:
                pass
            return True

        win32gui.EnumWindows(visit, None)
        if not matches:
            return 0
        return max(
            matches,
            key=lambda item: (item[1][2] - item[1][0])
            * (item[1][3] - item[1][1]),
        )[0]

    def _wait_new_window(self, before: set[int], timeout: float = 2.8) -> int:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            current = self._weixin_windows()
            fresh = [hwnd for hwnd in current - before if hwnd != self._hwnd]
            if fresh:
                return max(
                    fresh,
                    key=lambda hwnd: (
                        (win32gui_rect := self._win32gui.GetWindowRect(hwnd))[2]
                        - win32gui_rect[0]
                    )
                    * (win32gui_rect[3] - win32gui_rect[1]),
                )
            time.sleep(0.25)
        return 0

    def _clear_clipboard(self) -> None:
        clipboard = self._win32clipboard
        for attempt in range(4):
            try:
                clipboard.OpenClipboard()
                try:
                    clipboard.EmptyClipboard()
                finally:
                    clipboard.CloseClipboard()
                return
            except Exception:
                time.sleep(0.15)

    def _clipboard_image(self):
        from PIL import Image, ImageGrab

        clip = ImageGrab.grabclipboard()
        if isinstance(clip, Image.Image):
            return clip.convert("RGBA") if clip.mode in {"RGBA", "LA", "P"} else clip.convert("RGB")
        if isinstance(clip, list):
            for item in clip:
                try:
                    path = Path(str(item))
                    if path.is_file():
                        with Image.open(path) as opened:
                            return opened.convert("RGB")
                except Exception:
                    continue
        return None

    def _close_viewer(self, hwnd: int) -> None:
        win32gui = self._win32gui
        if not hwnd or not win32gui.IsWindow(hwnd):
            return
        try:
            win32gui.SetForegroundWindow(hwnd)
            time.sleep(0.2)
            # ESC only ever goes to the viewer; sent to the main window it
            # hides WeChat 4.2 to the tray.
            if ctypes.windll.user32.GetForegroundWindow() == hwnd:
                self._press(_VK_ESCAPE)
        except Exception:
            pass
        time.sleep(0.45)
        if win32gui.IsWindow(hwnd) and ctypes.windll.user32.IsWindowVisible(hwnd):
            ctypes.windll.user32.PostMessageW(hwnd, 0x0010, 0, 0)
            time.sleep(0.35)

    def _sender_above(
        self,
        items: list[dict[str, Any]],
        box: tuple[int, int, int, int],
    ) -> str:
        x1, y1, x2, _y2 = box
        hits = [
            item
            for item in items
            if item["score"] >= 0.45
            and item["y2"] <= y1 + 3
            and item["y1"] >= y1 - 30
            and item["x2"] >= x1 - 6
            and item["x1"] <= x2 + 6
        ]
        text = " ".join(str(item["text"]).strip() for item in sorted(hits, key=lambda value: value["y1"]))
        return text.strip()[:24]

    def harvest_images(
        self,
        group: str,
        limit: int = 4,
        screens: int = 4,
        should_stop=None,
    ) -> dict[str, Any]:
        """Open one watched group and collect up to ``limit`` pictures.

        Newest messages are often text, so walk back a few screens. Every
        picture is clicked open in WeChat's own viewer, copied with Ctrl+C
        and saved from the clipboard. Anything without a viewer window
        (stickers, videos, chat-record cards) is skipped rather than guessed
        at.
        """
        from PIL import ImageChops, ImageDraw, ImageStat

        workdir = Path(tempfile.mkdtemp(prefix="gf-harvest-"))
        shots: list[dict[str, Any]] = []
        seen_hashes: set[str] = set()
        keywords = (
            "聊天记录",
            "转账",
            "红包",
            "文件",
            "链接",
            "语音",
            "视频",
            "小程序",
            "群公告",
        )
        try:
            self.open_group(group)
            self.prepare_chat()
            hwnd, rect = self._activate()
            # A crashed or interrupted run can leave an image viewer open;
            # it covers the chat and swallows every later click.
            for stray in self._weixin_windows() - {hwnd}:
                self._close_viewer(stray)
            pane = self._chat_pane(rect)
            pane_center = (
                pane[0] + (pane[2] - pane[0]) // 2,
                pane[1] + (pane[3] - pane[1]) // 2,
            )
            previous = None
            interrupted = False
            for screen in range(max(1, screens)):
                if should_stop is not None and should_stop():
                    self._record("harvest.interrupted", group=group, screen=screen)
                    interrupted = True
                    break
                if len(shots) >= limit:
                    break
                pane_image = self._grab(pane)
                if previous is not None:
                    delta = ImageStat.Stat(
                        ImageChops.difference(
                            pane_image.convert("L"), previous.convert("L")
                        )
                    ).mean[0]
                    if delta < 0.4:
                        self._record("harvest.top", group=group, screen=screen)
                        break
                previous = pane_image
                if self.debug:
                    pane_image.save(workdir / f"pane-{screen}.png")
                bubbles = find_image_bubbles(pane_image)
                items = self._ocr_items(pane_image, origin=(pane[0], pane[1]))
                self._record(
                    "harvest.scan", group=group, bubbles=len(bubbles), screen=screen
                )

                candidates: list[tuple[dict[str, Any], str]] = []
                for bubble in sorted(
                    bubbles, key=lambda value: value["y2"], reverse=True
                ):
                    box = (
                        pane[0] + bubble["x1"],
                        pane[1] + bubble["y1"],
                        pane[0] + bubble["x2"],
                        pane[1] + bubble["y2"],
                    )
                    inside = [
                        item
                        for item in items
                        if item["score"] >= 0.35
                        and box[0] <= (item["x1"] + item["x2"]) / 2 <= box[2]
                        and box[1] <= (item["y1"] + item["y2"]) / 2 <= box[3]
                    ]
                    joined = " ".join(str(item["text"]) for item in inside)
                    if any(keyword in joined for keyword in keywords):
                        continue
                    candidates.append((bubble, self._sender_above(items, box)))
                    if len(candidates) >= limit * 2:
                        break

                if self.debug and candidates:
                    marked = pane_image.copy()
                    painter = ImageDraw.Draw(marked)
                    for bubble, _sender in candidates:
                        painter.rectangle(
                            (bubble["x1"], bubble["y1"], bubble["x2"], bubble["y2"]),
                            outline=(220, 60, 60),
                            width=3,
                        )
                    marked.save(workdir / f"bubbles-{screen}.png")

                for bubble, sender in candidates:
                    if should_stop is not None and should_stop():
                        self._record("harvest.interrupted", group=group, screen=screen)
                        interrupted = True
                        break
                    if len(shots) >= limit:
                        break
                    self._activate()
                    self._clear_clipboard()
                    before = self._weixin_windows()
                    center_x = pane[0] + (bubble["x1"] + bubble["x2"]) // 2
                    center_y = pane[1] + (bubble["y1"] + bubble["y2"]) // 2
                    self._click(center_x, center_y)
                    viewer = self._wait_new_window(before)
                    if not viewer:
                        # First click sometimes only focuses; videos and
                        # not-yet-downloaded pictures never open a viewer.
                        time.sleep(0.5)
                        self._click(center_x, center_y)
                        viewer = self._wait_new_window(before, timeout=2.5)
                    if not viewer:
                        self._record(
                            "harvest.skip",
                            group=group,
                            reason="no-viewer",
                            sender=sender,
                        )
                        continue
                    time.sleep(0.45)
                    self._combo(_VK_CONTROL, _VK_C)
                    time.sleep(0.55)
                    image = self._clipboard_image()
                    self._close_viewer(viewer)
                    if image is None:
                        self._record(
                            "harvest.skip",
                            group=group,
                            reason="no-clipboard-image",
                            sender=sender,
                        )
                        continue

                    buffer = io.BytesIO()
                    image.save(buffer, format="PNG")
                    data = buffer.getvalue()
                    digest = hashlib.sha256(data).hexdigest()
                    if digest in seen_hashes:
                        continue
                    seen_hashes.add(digest)
                    target = workdir / f"{len(shots):02d}.png"
                    target.write_bytes(data)
                    shots.append(
                        {
                            "path": str(target),
                            "sha256": digest,
                            "width": image.width,
                            "height": image.height,
                            "sender": sender,
                        }
                    )
                    self._record(
                        "harvest.got",
                        group=group,
                        sender=sender,
                        width=image.width,
                        height=image.height,
                    )

                if len(shots) < limit and screen + 1 < screens:
                    self._wheel(pane_center[0], pane_center[1], -5)
                    time.sleep(0.9)
            return {
                "workdir": str(workdir),
                "shots": shots,
                "interrupted": interrupted,
            }
        except Exception:
            shutil.rmtree(str(workdir), ignore_errors=True)
            raise

    # ---------- multi-select + merged forward ----------

    def _screen_items(self) -> list[dict[str, Any]]:
        from PIL import ImageGrab

        return self._ocr_items(ImageGrab.grab(), origin=(0, 0))

    @staticmethod
    def _word_hit(item: dict[str, Any], words: tuple[str, ...]) -> bool:
        text = _normalize(item["text"])
        return any(word in text for word in words)

    def _find_word_item(
        self,
        words: tuple[str, ...],
        items: list[dict[str, Any]] | None = None,
        min_score: float = 0.30,
    ) -> dict[str, Any] | None:
        items = self._screen_items() if items is None else items
        hits = [
            item
            for item in items
            if item["score"] >= min_score and self._word_hit(item, words)
        ]
        if not hits:
            return None
        return max(hits, key=lambda item: item["score"])

    def _wait_word_item(
        self,
        words: tuple[str, ...],
        timeout: float = 6.0,
        min_score: float = 0.30,
    ) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        last = ""
        while time.monotonic() < deadline:
            items = self._screen_items()
            last = " ".join(item["text"] for item in items)[:120]
            hit = self._find_word_item(words, items, min_score=min_score)
            if hit:
                return hit
            time.sleep(0.4)
        raise SafetyError(f"界面上没有出现「{words[0]}」（识别到：{last or '空'}）")

    def _message_bands(self, rect: tuple[int, int, int, int]) -> list[tuple[int, int]]:
        """Find outgoing message row bands from the message area pixels."""
        from PIL import Image

        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        box = (
            left + int(width * 0.38),
            top + int(height * 0.10),
            right - int(width * 0.06),
            bottom - int(height * 0.26),
        )
        image = self._grab(box).convert("L")
        pixels = image.load()
        image_width, image_height = image.size
        rows: list[bool] = []
        for y in range(image_height):
            dark = 0
            for x in range(image_width):
                if pixels[x, y] < 242:
                    dark += 1
            rows.append(dark / max(1, image_width) > 0.02)
        bands: list[tuple[int, int]] = []
        start: int | None = None
        gap = 0
        for y, active in enumerate(rows):
            if active:
                if start is None:
                    start = y
                gap = 0
            elif start is not None:
                gap += 1
                if gap >= 10:
                    if y - gap - start >= 8:
                        bands.append((box[1] + start, box[1] + y - gap))
                    start = None
                    gap = 0
        if start is not None and image_height - start >= 8:
            bands.append((box[1] + start, box[1] + image_height))
        return bands

    def _window_items(self) -> tuple[tuple[int, int, int, int], list[dict[str, Any]]]:
        """OCR the screen but keep only what lies inside the WeChat window.

        Without this filter, words like 搜索 match the Windows taskbar search
        box and clicks land outside WeChat.
        """
        hwnd, rect = self._activate()
        self._settle_blocking_popup(rect)
        left, top, right, bottom = rect
        items = [
            item
            for item in self._screen_items()
            if left - 8 <= item["x1"]
            and item["x2"] <= right + 8
            and top - 8 <= item["y1"]
            and item["y2"] <= bottom + 8
        ]
        return rect, items

    def _wait_window_word(
        self,
        words: tuple[str, ...],
        timeout: float = 6.0,
        min_score: float = 0.30,
        predicate=None,
    ) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        last = ""
        while time.monotonic() < deadline:
            rect, items = self._window_items()
            last = " ".join(item["text"] for item in items)[:120]
            hits = [
                item
                for item in items
                if item["score"] >= min_score
                and self._word_hit(item, words)
                and (predicate is None or predicate(item, rect))
            ]
            if hits:
                return max(hits, key=lambda item: item["score"])
            time.sleep(0.4)
        raise SafetyError(f"界面上没有出现「{words[0]}」（识别到：{last or '空'}）")

    def _popup_label(
        self,
        items: list[dict[str, Any]],
        anchor: dict[str, Any],
        labels: tuple[str, ...],
    ) -> dict[str, Any] | None:
        """Pick the closest allowed button belonging to one notice."""
        anchor_x = (float(anchor["x1"]) + float(anchor["x2"])) / 2
        anchor_y = (float(anchor["y1"]) + float(anchor["y2"])) / 2
        anchor_text = _normalize(str(anchor["text"]))
        hits: list[tuple[float, dict[str, Any]]] = []
        for item in items:
            text = _normalize(str(item["text"]))
            if (
                not text
                or text == anchor_text
                or float(item.get("score", 0)) < 0.45
                # OCR can split one notice into two lines; the second line is
                # still notice text, not a button.
                or any(word in text for word in _POPUP_NOTICE_WORDS)
            ):
                continue
            for label in labels:
                if label in text and len(text) <= len(label) + 6:
                    x = (float(item["x1"]) + float(item["x2"])) / 2
                    y = (float(item["y1"]) + float(item["y2"])) / 2
                    # Dialog buttons sit at or below the notice text. A chat
                    # line above the notice must not supply the click target.
                    if y < anchor_y - 20:
                        break
                    hits.append((abs(x - anchor_x) + abs(y - anchor_y), item))
                    break
        if not hits:
            return None
        distance, item = min(hits, key=lambda pair: pair[0])
        # A same-named button on an unrelated card must not be clicked.
        return item if distance <= 900 else None

    @staticmethod
    def _popup_centered(
        item: dict[str, Any], rect: tuple[int, int, int, int]
    ) -> bool:
        left, top, right, bottom = rect
        width = max(1, right - left)
        height = max(1, bottom - top)
        x = (float(item["x1"]) + float(item["x2"])) / 2
        y = (float(item["y1"]) + float(item["y2"])) / 2
        # A modal notice is centered. Chat rows also contain phrases like
        # 存储空间不足, so only the middle band may use the Escape fallback.
        return (
            left + width * 0.28 <= x <= left + width * 0.72
            and top + height * 0.28 <= y <= top + height * 0.72
        )

    def dismiss_blocking_popup(
        self,
        rect: tuple[int, int, int, int] | None = None,
        items: list[dict[str, Any]] | None = None,
        allow_escape: bool = True,
    ) -> dict[str, Any] | None:
        """Close a modal notice that would swallow clicks.

        Returns a small record when a known notice was handled, or None when
        the screen is clean. Only labels listed for that notice are clicked:
        a re-login notice may click 进入微信, but destructive labels such as
        退出登录 are never used. If no button can be found, a notice in the
        central band is closed with Escape instead of a guessed point.
        """
        if items is None:
            if rect is None:
                _hwnd, rect = self._activate()
            items = self._ocr_items(self._grab(rect), origin=(rect[0], rect[1]))
        visible = [
            item
            for item in items
            if float(item.get("score", 0)) >= 0.30
            and str(item.get("text", "")).strip()
        ]
        for markers, labels, kind in _POPUP_RULES:
            notice = next(
                (
                    item
                    for item in visible
                    if any(
                        marker in _normalize(str(item["text"]))
                        for marker in markers
                    )
                ),
                None,
            )
            if notice is None:
                continue
            label = self._popup_label(visible, notice, labels)
            action = "popup.relogin" if kind == "relogin" else "popup.dismissed"
            notice_text = str(notice["text"]).strip()[:80]
            if label is not None:
                self._click_item(label, jitter=3)
                time.sleep(0.8)
                self._record(
                    action,
                    kind=kind,
                    notice=notice_text,
                    via=str(label["text"]).strip()[:40],
                )
                return {
                    "kind": kind,
                    "notice": notice_text,
                    "via": str(label["text"]).strip()[:40],
                }
            if (
                allow_escape
                and rect is not None
                and self._popup_centered(notice, rect)
            ):
                self._press(_VK_ESCAPE)
                time.sleep(0.6)
                self._record(action, kind=kind, notice=notice_text, via="escape")
                return {"kind": kind, "notice": notice_text, "via": "escape"}
        return None

    def _settle_blocking_popup(
        self,
        rect: tuple[int, int, int, int],
        attempts: int = 2,
        window_capture: bool = False,
    ) -> dict[str, Any] | None:
        handled: dict[str, Any] | None = None
        for _ in range(attempts):
            image = (
                self._scan_grab(rect)
                if window_capture
                else self._grab(rect)
            )
            items = self._ocr_items(image, origin=(rect[0], rect[1]))
            handled = self.dismiss_blocking_popup(rect, items)
            if handled is None:
                return None
        return handled

    def _scroll_to_bottom(self, rect: tuple[int, int, int, int]) -> None:
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        x = left + int(width * 0.62)
        y = top + int(height * 0.45)
        box = (left + 10, top + int(height * 0.10), right - 10, bottom - int(height * 0.30))
        previous: bytes | None = None
        for _ in range(8):
            self._wheel(x, y, 20)
            time.sleep(0.55)
            shot = self._grab(box).convert("L").resize((96, 72))
            current = shot.tobytes()
            if previous is not None and current == previous:
                break
            previous = current
        time.sleep(0.5)

    def _message_rows(self, rect: tuple[int, int, int, int]) -> list[dict[str, Any]]:
        """Split the visible message area into rows and ignore timestamps."""
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        bands = [band for band in self._message_bands(rect) if band[1] - band[0] >= 8]
        items = self._screen_items()
        rows: list[dict[str, Any]] = []
        for y1, y2 in bands:
            inside = [
                item
                for item in items
                if item["score"] >= 0.35
                and y1 - 4 <= (item["y1"] + item["y2"]) / 2 <= y2 + 4
                and item["x1"] >= left + width * 0.36
                and item["x2"] <= right + 4
            ]
            compact = [_normalize(item["text"]) for item in inside if _normalize(item["text"])]
            right_aligned = [item for item in inside if item["x2"] >= left + width * 0.62]
            band_height = y2 - y1
            kind = self._row_kind(compact, bool(right_aligned), band_height)
            rows.append({"y1": y1, "y2": y2, "kind": kind, "text": " ".join(compact)[:60]})
        return rows

    @staticmethod
    def _row_kind(compact: list[str], right_aligned: bool, band_height: int) -> str:
        """Classify one pixel band as a message row or a divider.

        A centered timestamp also sits in the right half of the panel, so the
        right-aligned heuristic alone turns "13:09" into a message. Anchoring
        the merge right-click on that empty row makes WeChat open the wrong
        menu, so timestamps must always be dividers.
        """
        is_time = bool(compact) and all(
            _TIME_LIKE.match(text) or text in {"查看更多消息", "以下为新消息"} for text in compact
        )
        if is_time and band_height <= 30:
            return "divider"
        if right_aligned or band_height >= 40 or not compact:
            return "message"
        return "divider"

    def _enter_multiselect(self, rect: tuple[int, int, int, int], anchor: dict[str, Any]) -> None:
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        anchor_y = int((anchor["y1"] + anchor["y2"]) / 2)
        anchor_x = right - int(width * 0.11)
        self._right_click(anchor_x, anchor_y)
        item = self._wait_window_word(("多选",), timeout=5.0)
        self._click_item(item)
        self._record("merge.multiselect", menu=item["text"], x=anchor_x, y=anchor_y)
        time.sleep(0.9)

    def _select_recent_messages(
        self, rect: tuple[int, int, int, int], count: int, rows: list[dict[str, Any]]
    ) -> int:
        if count <= 0:
            raise SafetyError("合并转发至少要选择一条消息")
        left, _top, right, _bottom = rect
        width = right - left
        messages = [row for row in rows if row["kind"] == "message"]
        if not messages:
            raise SafetyError("消息区没有识别到可合并的消息")
        circle_x = left + int(round(width * 0.405))
        try:
            selected = self._select_recent_messages_paged(rect, count, messages, circle_x)
        except Exception:
            # Leave WeChat in its normal chat view instead of a half-selected
            # multi-select session that would swallow the next user action.
            self._press(_VK_ESCAPE)
            time.sleep(0.4)
            self._record("merge.selection_cancelled", circle_x=circle_x)
            raise
        self._record("merge.selected", count=selected, circle_x=circle_x)
        return selected

    def _park_pointer(self, rect: tuple[int, int, int, int]) -> None:
        """Move the cursor off message rows so hover styling cannot skew crops."""
        left, top, right, _bottom = rect
        try:
            ctypes.windll.user32.SetCursorPos(
                int(left + (right - left) / 2),
                int(top + 12),
            )
        except Exception:
            pass

    def _message_area_digest(self, rect: tuple[int, int, int, int]) -> bytes:
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        content_top = top + int(height * 0.10)
        content_bottom = bottom - int(height * 0.26)
        box = (
            left + int(width * 0.38),
            content_top,
            right - int(width * 0.06),
            content_bottom,
        )
        content = self._grab(box).convert("L").resize((160, 120)).tobytes()
        # The scrollbar can keep moving even when two pages of images look
        # identical, so include its strip in the "did we scroll?" check.
        scrollbar = self._grab(
            (right - int(width * 0.03), content_top, right - 4, content_bottom)
        ).convert("L").resize((8, 120)).tobytes()
        return content + scrollbar

    def _checkbox_crop(
        self,
        rect: tuple[int, int, int, int],
        row: dict[str, Any],
        circle_x: int,
    ):
        radius = max(8, int(round(10 * self._ui_scale())))
        center_y = int((row["y1"] + row["y2"]) / 2)
        box = (
            int(circle_x) - radius,
            center_y - radius,
            int(circle_x) + radius + 1,
            center_y + radius + 1,
        )
        return self._grab(box).convert("L")

    @staticmethod
    def _checkbox_state(
        patch,
        selected_templates: list[Any],
        unselected_templates: list[Any],
    ) -> bool | None:
        """Classify one checkbox crop against known ticked/unticked samples.

        Comparing with both samples copes with light/dark themes and DPI
        changes without hard-coding WeChat's accent colour.
        """
        if patch is None:
            return None
        nearest_selected = min(
            (_crop_distance(patch, item) for item in selected_templates),
            default=float("inf"),
        )
        nearest_unselected = min(
            (_crop_distance(patch, item) for item in unselected_templates),
            default=float("inf"),
        )
        if selected_templates and unselected_templates:
            if abs(nearest_selected - nearest_unselected) < 1.0:
                return None
            return nearest_selected < nearest_unselected
        if selected_templates:
            return nearest_selected <= 6.0
        return None

    def _select_recent_messages_paged(
        self,
        rect: tuple[int, int, int, int],
        count: int,
        messages: list[dict[str, Any]],
        circle_x: int,
    ) -> int:
        """Tick the newest ``count`` messages, scrolling up as needed.

        A chat only exposes one viewport to OCR. Selecting 87 images therefore
        has to carry the selection across scroll pages instead of treating the
        two visible rows as the whole history.
        """
        width = rect[2] - rect[0]
        height = rect[3] - rect[1]
        wheel_x = rect[0] + int(width * 0.62)
        wheel_y = rect[1] + int(height * 0.45)

        self._park_pointer(rect)
        anchor = messages[-1]
        anchor_patch = self._checkbox_crop(rect, anchor, circle_x)
        unselected_templates = [
            patch
            for patch in (
                self._checkbox_crop(rect, row, circle_x)
                for row in list(reversed(messages[:-1]))[:3]
            )
            if patch is not None
        ]
        # WeChat normally ticks the right-clicked row as soon as 多选 opens.
        # If this install did not, the anchor crop still matches the empty
        # checkboxes above it; click it once before extending the selection.
        if anchor_patch is not None and unselected_templates:
            nearest_unselected = min(
                _crop_distance(anchor_patch, item) for item in unselected_templates
            )
            if nearest_unselected <= 3.5:
                self._click(circle_x, int((anchor["y1"] + anchor["y2"]) / 2))
                time.sleep(0.45)
                self._park_pointer(rect)
                anchor_patch = self._checkbox_crop(rect, anchor, circle_x)
        selected_templates = [anchor_patch] if anchor_patch is not None else []
        selected = 1
        pages = 0
        up_steps = -4
        down_attempts = 0
        idle_up = 0
        max_pages = max(20, count * 3 + 20)

        while selected < count and pages < max_pages:
            self._park_pointer(rect)
            current = [
                row for row in self._message_rows(rect) if row["kind"] == "message"
            ]
            if not current:
                raise SafetyError(
                    f"多选时只选到 {selected} 条，少于要合并的 {count} 条；"
                    "已退出多选，没有发送"
                )
            patches = [self._checkbox_crop(rect, row, circle_x) for row in current]
            states = [
                self._checkbox_state(patch, selected_templates, unselected_templates)
                for patch in patches
            ]

            # Selection always runs newest -> oldest, so ticked rows form one
            # contiguous block at the bottom of the viewport. Anything above
            # that block is still unselected.
            suffix_start = len(current)
            for index in range(len(current) - 1, -1, -1):
                if states[index] is not True:
                    break
                suffix_start = index
            if suffix_start > 0:
                for index in range(min(suffix_start, 3)):
                    patch = patches[index]
                    if patch is not None:
                        unselected_templates.append(patch)
                if len(unselected_templates) > 8:
                    del unselected_templates[1:-7]

            if suffix_start == len(current):
                # The scroll overshot the oldest ticked row. Move back down
                # until the selected block is visible again; no clicks here.
                down_attempts += 1
                if down_attempts > 40:
                    raise SafetyError(
                        f"多选时只选到 {selected} 条，少于要合并的 {count} 条；"
                        "已退出多选，没有发送"
                    )
                # A full up-step may be larger than the viewport. Recover with
                # a smaller down-step so the oldest selected row cannot be
                # skipped, then use a gentler up-step on the next page.
                up_steps = min(-1, up_steps + 1)
                before = self._message_area_digest(rect)
                self._wheel(wheel_x, wheel_y, 1)
                time.sleep(0.55)
                if self._message_area_digest(rect) == before:
                    raise SafetyError(
                        f"多选时只选到 {selected} 条，少于要合并的 {count} 条；"
                        "已退出多选，没有发送"
                    )
                pages += 1
                continue

            down_attempts = 0
            clicked = 0
            for index in range(suffix_start - 1, -1, -1):
                if selected >= count:
                    break
                if states[index] is True:
                    continue
                row = current[index]
                row_y = int((row["y1"] + row["y2"]) / 2)
                before_patch = patches[index]
                self._click(circle_x, row_y)
                time.sleep(0.35)
                self._park_pointer(rect)
                after_patch = self._checkbox_crop(rect, row, circle_x)
                if (
                    before_patch is not None
                    and after_patch is not None
                    and _crop_distance(before_patch, after_patch) <= 2.0
                ):
                    self._click(circle_x, row_y)
                    time.sleep(0.35)
                    self._park_pointer(rect)
                    after_patch = self._checkbox_crop(rect, row, circle_x)
                    if (
                        before_patch is not None
                        and after_patch is not None
                        and _crop_distance(before_patch, after_patch) <= 2.0
                    ):
                        raise SafetyError(
                            f"多选时第 {selected + 1} 条没有勾上，已退出多选，没有发送"
                        )
                if after_patch is not None:
                    selected_templates.append(after_patch)
                    if len(selected_templates) > 8:
                        del selected_templates[1:-7]
                states[index] = True
                selected += 1
                clicked += 1
            self._record(
                "merge.select_page",
                selected=selected,
                page=pages,
                visible=len(current),
                clicked=clicked,
            )
            if selected >= count:
                break

            before = self._message_area_digest(rect)
            self._wheel(wheel_x, wheel_y, up_steps)
            time.sleep(0.6)
            after = self._message_area_digest(rect)
            if after == before:
                idle_up += 1
                if idle_up >= 2:
                    raise SafetyError(
                        f"多选时只选到 {selected} 条，少于要合并的 {count} 条；"
                        "暂存会话里没有更多历史消息"
                    )
                self._wheel(wheel_x, wheel_y, up_steps)
                time.sleep(0.6)
                if self._message_area_digest(rect) == before:
                    raise SafetyError(
                        f"多选时只选到 {selected} 条，少于要合并的 {count} 条；"
                        "暂存会话里没有更多历史消息"
                    )
            else:
                idle_up = 0
            pages += 1

        if selected < count:
            raise SafetyError(
                f"多选时只选到 {selected} 条，少于要合并的 {count} 条；"
                "已退出多选，没有发送"
            )
        return selected

    def _forward_dialog_target(self, target: str) -> None:
        """Pick the target row in the forward dialog and confirm it."""
        deadline = time.monotonic() + 8.0
        while time.monotonic() < deadline:
            rect, items = self._window_items()
            if any("发送给" in _normalize(item["text"]) for item in items if item["score"] >= 0.40):
                break
            time.sleep(0.4)
        else:
            raise SafetyError("合并转发对话框没有出现")
        left, top, right, bottom = rect
        width, height = right - left, bottom - top

        def in_row_list(item: dict[str, Any]) -> bool:
            cx = (item["x1"] + item["x2"]) / 2
            cy = (item["y1"] + item["y2"]) / 2
            return (
                left + width * 0.03 <= cx <= left + width * 0.46
                and top + height * 0.14 <= cy <= bottom - height * 0.10
            )

        chosen: dict[str, Any] | None = None
        deadline = time.monotonic() + 8.0
        searched = False
        while time.monotonic() < deadline:
            rect, items = self._window_items()
            candidates = [
                item
                for item in items
                if item["score"] >= 0.40
                and "发送给" not in item["text"]
                and _matches(item["text"], target)
                and in_row_list(item)
            ]
            if candidates:
                chosen = max(candidates, key=lambda item: (item["score"], -item["y1"]))
                break
            if not searched and time.monotonic() > deadline - 5.0:
                # Fallback: the group is not in 最近聊天, so use the dialog's
                # own search box (never the Windows taskbar one).
                boxes = [
                    item
                    for item in items
                    if item["score"] >= 0.30
                    and self._word_hit(item, ("搜索", "查找"))
                    and (item["y1"] + item["y2"]) / 2 < top + height * 0.20
                ]
                if boxes:
                    box = min(boxes, key=lambda item: item["y1"])
                    main_composer = self._composer_pixels(rect)
                    self._click_item(box)
                    time.sleep(0.4)
                    self._combo(_VK_CONTROL, _VK_A)
                    time.sleep(0.15)
                    self._clipboard_text(target)
                    self._combo(_VK_CONTROL, _VK_V)
                    self._record("merge.target_search", target=target, box=box["text"])
                    time.sleep(1.4)
                    if _pixels_differ(main_composer, self._composer_pixels(rect)):
                        self._clear_composer(rect)
                        raise SafetyError(
                            "转发对话框的搜索框没有拿到焦点，名字被粘进了聊天输入框；已清空草稿，没有发送"
                        )
                    searched = True
                    deadline = max(deadline, time.monotonic() + 5.0)
            time.sleep(0.4)
        if not chosen:
            raise SafetyError(f"转发列表里没有找到「{target}」")
        row_y = int((chosen["y1"] + chosen["y2"]) / 2)
        radio_x = int(chosen["x1"]) - 52
        self._click(radio_x, row_y)
        self._record("merge.target_picked", target=target, matched=chosen["text"], x=radio_x, y=row_y)
        time.sleep(0.9)

        rect, items = self._window_items()
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        confirmed = [
            item
            for item in items
            if _matches(item["text"], target)
            and (item["x1"] + item["x2"]) / 2 > left + width * 0.50
            and (item["y1"] + item["y2"]) / 2 < bottom - height * 0.20
        ]
        self._record("merge.target_confirmed", target=target, confirmed=bool(confirmed))
        if not confirmed:
            raise SafetyError(f"转发对话框没有确认「{target}」")

    def merge_forward(self, target: str, count: int) -> None:
        """Select the last ``count`` staged messages and merge-forward them to ``target``."""
        hwnd, rect = self._activate()
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        self._scroll_to_bottom(rect)
        time.sleep(0.6)
        rows = self._message_rows(rect)
        messages = [row for row in rows if row["kind"] == "message"]
        if not messages:
            raise SafetyError("消息区没有识别到可合并的消息")
        self._record("merge.anchor", via="row", y=messages[-1]["y1"], text=messages[-1]["text"])
        self._enter_multiselect(rect, messages[-1])
        bar = self._wait_window_word(("合并转发",), timeout=6.0, min_score=0.25)
        rows = self._message_rows(rect)
        selected = self._select_recent_messages(rect, count, rows)
        bar = self._wait_window_word(("合并转发",), timeout=4.0, min_score=0.25)
        self._click_item(bar)
        self._record("merge.action", count=selected)
        time.sleep(1.3)
        self._forward_dialog_target(target)
        # The chat input also has a grey 发送 button behind the modal, so the
        # real one is the 发送 that shares a row with 取消.
        deadline = time.monotonic() + 6.0
        send: dict[str, Any] | None = None
        while time.monotonic() < deadline:
            rect_now, items = self._window_items()
            cancel_rows = [
                (item["y1"] + item["y2"]) / 2
                for item in items
                if item["score"] >= 0.35 and "取消" in _normalize(item["text"])
            ]
            candidates = []
            for item in items:
                text = _normalize(item["text"])
                if item["score"] < 0.35 or "发送" not in text or text == "发送给":
                    continue
                cy = (item["y1"] + item["y2"]) / 2
                if cy < rect_now[1] + (rect_now[3] - rect_now[1]) * 0.75:
                    continue
                if any(abs(cy - cancel_y) <= 16 for cancel_y in cancel_rows):
                    candidates.append(item)
            if candidates:
                send = max(candidates, key=lambda item: item["score"])
                break
            time.sleep(0.4)
        if not send:
            raise SafetyError("转发对话框里没有找到「发送」按钮")
        self._click_item(send)
        self._record("merge.sent", target=target, count=selected, button=send["text"])
        time.sleep(1.2)

    def verify_merged_forward(self, target: str) -> bool | None:
        self.open_group(target)
        time.sleep(0.9)
        hwnd, rect = self._activate()
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        box = (
            left + int(width * 0.36),
            top + int(height * 0.10),
            right - 10,
            bottom - int(height * 0.26),
        )
        items = self._ocr_items(self._grab(box), origin=(box[0], box[1]))
        joined = " ".join(_normalize(item["text"]) for item in items)
        if "聊天记录" in joined:
            self._record("merge.verified", target=target)
            return True
        self._record("merge.unverified", target=target)
        return None

    def _group_candidates(
        self, items: list[dict[str, Any]], rect: tuple[int, int, int, int]
    ) -> list[dict[str, Any]]:
        """Rows whose preview looks like a group message (sender: text)."""
        left, top, right, bottom = rect
        height = bottom - top
        list_left, list_right, _scale = self._list_metrics(rect)
        min_y = top + int(height * 0.11)
        max_y = bottom - 12
        candidates: list[dict[str, Any]] = []
        for item in sorted(items, key=lambda value: (value["y1"], value["x1"])):
            text = str(item["text"]).strip()
            if item["score"] < 0.35 or not text:
                continue
            if item["x1"] < list_left or item["x1"] > list_right:
                continue
            if item["y1"] < min_y or item["y2"] > max_y:
                continue
            compact = _normalize(text)
            if (
                not compact
                or "搜索" in compact
                or _TIME_LIKE.match(compact)
                or _TRAILING_WHEN.fullmatch(compact)
            ):
                continue
            if _GROUP_PREVIEW.search(text):
                candidates.append(item)
        return candidates

    def _session_avatar_box(
        self, item: dict[str, Any], size: int = 30
    ) -> tuple[int, int, int, int]:
        """Return the avatar square left of a list row's title text.

        WeChat 4.2 draws no avatar in the chat header; the only place a group
        avatar exists is the row list (the session list and the 发起群聊
        picker). The row avatar is a small rounded square ending a few pixels
        before the title, so anchor the crop to the OCR box instead of a
        fixed offset from the window edge.
        """
        scale = self._ui_scale()
        width = int(size * scale)
        x2 = int(item["x1"]) - int(8 * scale)
        y1 = int(item["y1"]) - int(8 * scale)
        return (x2 - width, y1, x2, y1 + width)

    @staticmethod
    def _avatar_like(image) -> bool:
        """Reject blank headers, separators and text-only crops."""
        try:
            from PIL import ImageStat

            if image.width < 24 or image.height < 24:
                return False
            grey = image.convert("L")
            stats = ImageStat.Stat(grey)
            mean = stats.mean[0]
            deviation = stats.stddev[0]
            return 4.0 <= deviation <= 90.0 and 8.0 <= mean <= 250.0
        except Exception:
            return False

    @staticmethod
    def _encode_group_avatar(image) -> tuple[str, str]:
        from PIL import Image

        square = image.convert("RGB").resize((72, 72), Image.Resampling.LANCZOS)
        buffer = io.BytesIO()
        square.save(buffer, format="PNG", optimize=True)
        raw = buffer.getvalue()
        digest = hashlib.sha256(raw).hexdigest()
        return base64.b64encode(raw).decode("ascii"), digest

    def _capture_row_avatar(
        self,
        item: dict[str, Any],
        size: int = 30,
        hwnd: int | None = None,
        frame_image=None,
        frame_box: tuple[int, int, int, int] | None = None,
    ) -> tuple[str, str] | None:
        try:
            avatar_box = self._session_avatar_box(item, size)
            if frame_image is not None and frame_box is not None:
                frame_left, frame_top, frame_right, frame_bottom = frame_box
                scale_x = frame_image.width / max(1, frame_right - frame_left)
                scale_y = frame_image.height / max(1, frame_bottom - frame_top)
                crop = (
                    round((avatar_box[0] - frame_left) * scale_x),
                    round((avatar_box[1] - frame_top) * scale_y),
                    round((avatar_box[2] - frame_left) * scale_x),
                    round((avatar_box[3] - frame_top) * scale_y),
                )
                image = frame_image.crop(crop)
            else:
                image = self._scan_grab(avatar_box, hwnd)
        except Exception:
            return None
        if not self._avatar_like(image):
            self._record("avatar.skipped")
            return None
        return self._encode_group_avatar(image)

    def group_avatars(self) -> list[dict[str, str]]:
        """Return avatars captured during the most recent list_groups call."""
        return [
            {"name": name, "image_base64": image, "image_hash": digest}
            for name, (image, digest) in self._group_avatars.items()
        ]

    @staticmethod
    def _picker_rows(
        items: list[dict[str, Any]],
    ) -> list[tuple[str, int, dict[str, Any]]]:
        """Return possible picker rows, with or without an OCR member count.

        The caller validates the avatar to the left of each candidate.  Some
        WeChat 4.2 builds do not expose the member count to OCR, and requiring
        it caused an opened picker to look empty and silently fall back to the
        recent-session list.
        """
        rows: list[tuple[str, int, dict[str, Any]]] = []
        candidates: list[tuple[str, dict[str, Any]]] = []
        counts: list[tuple[int, dict[str, Any]]] = []
        for item in items:
            text = str(item["text"]).strip()
            match = _PICKER_ROW.match(text)
            if match:
                rows.append(
                    (match.group("name").strip(), int(match.group("count")), item)
                )
                continue
            count_match = _PICKER_COUNT.match(text)
            if count_match:
                counts.append((int(count_match.group("count")), item))
                continue
            if (
                len(text) >= 2
                and text not in _PICKER_LABELS
                and not _TIME_LIKE.match(_normalize(text))
            ):
                candidates.append((text, item))
        counted_names: set[int] = set()
        for count, item in counts:
            middle = (item["y1"] + item["y2"]) / 2
            same_row = [
                other
                for other in items
                if other["x2"] <= item["x1"] + 4
                and abs((other["y1"] + other["y2"]) / 2 - middle) <= 10
                and len(str(other["text"]).strip()) >= 2
            ]
            if not same_row:
                continue
            name_item = max(same_row, key=lambda other: other["x2"])
            rows.append((str(name_item["text"]).strip(), count, name_item))
            counted_names.add(id(name_item))
        rows.extend(
            (name, 0, item)
            for name, item in candidates
            if id(item) not in counted_names
        )
        return rows

    def _park_cursor(self, rect: tuple[int, int, int, int], scale: float) -> None:
        """Move the mouse off the list so WeChat hides its hover link."""
        _left, _top, right, bottom = rect
        ctypes.windll.user32.SetCursorPos(
            int(right - 120 * scale), int(bottom - 150 * scale)
        )

    def _close_group_picker(
        self,
        rect: tuple[int, int, int, int],
        hwnd: int | None = None,
    ) -> None:
        left, top, right, bottom = rect
        scale = self._ui_scale()
        box = (
            left + int(20 * scale),
            top + int(30 * scale),
            right - int(8 * scale),
            bottom - int(8 * scale),
        )
        for _ in range(3):
            items = self._ocr_items(
                self._scan_grab(box, hwnd),
                origin=(box[0], box[1]),
            )
            cancel = next(
                (item for item in items if str(item["text"]).strip() == "取消"),
                None,
            )
            if cancel is None:
                return
            self._click_item(cancel)
            time.sleep(0.8)
        if hwnd and "发起群聊" in str(
            self._win32gui.GetWindowText(hwnd) or ""
        ):
            try:
                self._win32gui.PostMessageW(hwnd, 0x0010, 0, 0)
            except Exception:
                pass

    def _scan_group_picker(
        self,
        rect: tuple[int, int, int, int],
        should_stop=None,
    ) -> tuple[list[str], bool]:
        """Open WeChat's group creation window and enumerate every group."""
        def stopped() -> bool:
            return bool(should_stop is not None and should_stop())

        if stopped():
            self.groups_interrupted = True
            return [], False
        scale = self._ui_scale()
        self._combo(_VK_CONTROL, 0x31)
        time.sleep(0.35)
        self._combo(_VK_CONTROL, _VK_N)
        deadline = time.monotonic() + 4.0
        picker_hwnd = 0
        while time.monotonic() < deadline:
            if stopped():
                self.groups_interrupted = True
                return [], False
            picker_hwnd = self._group_creation_window()
            if picker_hwnd:
                break
            time.sleep(0.25)
        if not picker_hwnd:
            raise AdapterError("微信没有打开「发起群聊」窗口")
        try:
            self._win32gui.ShowWindow(picker_hwnd, 9)
            self._win32gui.SetForegroundWindow(picker_hwnd)
        except Exception:
            pass
        time.sleep(0.5)
        dialog = tuple(self._win32gui.GetWindowRect(picker_hwnd))
        if stopped():
            self._close_group_picker(dialog, picker_hwnd)
            self.groups_interrupted = True
            return [], False
        entry = None
        for _ in range(3):
            items = self._ocr_items(
                self._monitor_grab(dialog),
                origin=(dialog[0], dialog[1]),
            )
            entry = next(
                (
                    item
                    for item in items
                    if any(
                        label in str(item["text"])
                        for label in ("选择一个已有群", "选择一个群", "选择群聊")
                    )
                ),
                None,
            )
            if entry is not None:
                break
            time.sleep(0.45)
        if entry is None:
            self._close_group_picker(dialog, picker_hwnd)
            raise AdapterError("没有找到「选择一个已有群」")
        self._click_item(entry)
        time.sleep(1.1)
        if stopped():
            self._close_group_picker(dialog, picker_hwnd)
            self.groups_interrupted = True
            return [], False

        names: list[str] = []
        seen: set[str] = set()
        idle = 0
        complete = False
        started = time.monotonic()
        for page in range(MAX_PICKER_PAGES):
            if stopped():
                self._close_group_picker(dialog, picker_hwnd)
                self.groups_interrupted = True
                return [], False
            self._park_cursor(dialog, scale)
            time.sleep(0.2)
            image = self._monitor_grab(dialog)
            items = self._ocr_items(
                image,
                origin=(dialog[0], dialog[1]),
            )
            added = 0
            for name, count, item in self._picker_rows(items):
                if len(name) < 2 or name in _PICKER_LABELS or count == 0:
                    self._record("groups.rejected_picker", name=name, count=count)
                    continue
                avatar = self._capture_row_avatar(
                    item,
                    hwnd=picker_hwnd,
                    frame_image=image,
                    frame_box=dialog,
                )
                if avatar is None and count < 2:
                    self._record(
                        "groups.unverified_picker_row",
                        name=name,
                        count=count,
                    )
                    continue
                key = _normalize(name)
                if not key or key in seen:
                    continue
                seen.add(key)
                names.append(name)
                if avatar is not None:
                    self._group_avatars[name] = avatar
                added += 1
                if len(names) >= MAX_SCAN_GROUPS:
                    break
            if stopped():
                self._close_group_picker(dialog, picker_hwnd)
                self.groups_interrupted = True
                return [], False
            idle = 0 if added else idle + 1
            self._record(
                "groups.scan",
                page=page + 1,
                source="picker",
                added=added,
                found=len(names),
                idle=idle,
            )
            if len(names) >= MAX_SCAN_GROUPS or idle >= PICKER_IDLE_PAGES:
                complete = True
                break
            if time.monotonic() - started >= SCAN_BUDGET_SECONDS:
                break
            if page + 1 >= MAX_PICKER_PAGES:
                break
            picker_left, picker_top, picker_right, picker_bottom = dialog
            self._wheel(
                picker_left + max(40, int((picker_right - picker_left) * 0.35)),
                picker_top + max(60, int((picker_bottom - picker_top) * 0.55)),
                10,
            )
            time.sleep(0.8)
        self._close_group_picker(dialog, picker_hwnd)
        return names, complete

    def _scan_session_groups(
        self,
        rect: tuple[int, int, int, int],
        should_stop=None,
    ) -> list[str]:
        """Fallback: open every group-like row in the recent session list."""
        def stopped() -> bool:
            return bool(should_stop is not None and should_stop())

        if stopped():
            self.groups_interrupted = True
            return []
        left, top, right, bottom = rect
        width, height = right - left, bottom - top
        scale = self._ui_scale()
        list_x = left + int(200 * scale)
        self._click(left + int(62 * scale), top + int(height * 0.177))
        time.sleep(0.8)
        self._wheel(list_x, top + int(height * 0.45), -20)
        time.sleep(0.8)
        groups: list[str] = []
        seen_previews: set[str] = set()
        started = time.monotonic()
        idle_pages = 0
        for page in range(MAX_SCAN_PAGES):
            image = self._grab(rect)
            items = self._ocr_items(image, origin=(left, top))
            candidates = self._group_candidates(items, rect)
            new_candidates = 0
            for item in candidates:
                if stopped():
                    self.groups_interrupted = True
                    break
                key = _normalize(str(item["text"]))
                if not key or key in seen_previews:
                    continue
                seen_previews.add(key)
                new_candidates += 1
                self._click_item(item)
                time.sleep(0.8 + random.random() * 0.2)
                header = self._chat_header_text(rect)
                name = self._group_name_from_header(header)
                if name:
                    if name not in groups:
                        groups.append(name)
                    self._record("groups.found", name=name, header=header)
                elif header:
                    self._record("groups.rejected", header=header)
                if len(groups) >= MAX_SCAN_GROUPS:
                    break
                if time.monotonic() - started >= SCAN_BUDGET_SECONDS:
                    break
            if self.groups_interrupted:
                break
            idle_pages = 0 if new_candidates else idle_pages + 1
            stop = scan_stop_reason(
                page, len(groups), idle_pages, time.monotonic() - started
            )
            self._record(
                "groups.scan",
                page=page + 1,
                candidates=new_candidates,
                found=len(groups),
                stop=stop,
            )
            if stop:
                break
            self._wheel(list_x, top + int(height * 0.45), 5)
            time.sleep(0.75)
        if not self.groups_interrupted:
            self._wheel(list_x, top + int(height * 0.45), -20)
        return groups

    def list_groups(self, should_stop=None) -> list[str]:
        """Enumerate every group the account is in.

        The session list only holds recently active chats, so an account with
        dozens of groups would report three or four. WeChat's
        发起群聊 → 选择一个已有群 dialog lists every group and draws its
        avatar. Only this authoritative picker is accepted. If it cannot be
        opened or read, fail the sync instead of presenting recent chats as
        the account's group list.
        """
        self.groups_interrupted = False
        if should_stop is not None and should_stop():
            self.groups_interrupted = True
            return []
        hwnd, rect = self._activate()
        for stray in self._weixin_windows() - {hwnd}:
            self._close_viewer(stray)
        if self._foreground_hwnd() != hwnd:
            hwnd, rect = self._activate()
        handled_popup = self._settle_blocking_popup(
            rect,
            window_capture=True,
        )
        if handled_popup is not None:
            self._record(
                "groups.popup_blocked",
                kind=handled_popup.get("kind"),
                notice=handled_popup.get("notice"),
                via=handled_popup.get("via"),
            )
            if handled_popup.get("kind") == "storage":
                raise AdapterError(
                    "微信提示存储空间已满，群同步被弹窗阻断；"
                    "请清理执行端 C 盘后重试"
                )
        self._group_avatars = {}
        self.groups_complete = False
        groups: list[str] = []
        complete = False
        try:
            groups, complete = self._scan_group_picker(rect, should_stop)
        except Exception as exc:
            self._record("groups.picker_failed", error=str(exc))
            picker_hwnd = self._group_creation_window()
            if picker_hwnd:
                picker_rect = tuple(
                    self._win32gui.GetWindowRect(picker_hwnd)
                )
                self._close_group_picker(picker_rect, picker_hwnd)
            else:
                self._close_group_picker(rect)
            raise
        if self.groups_interrupted:
            return []
        if groups:
            self.groups_complete = complete
        self._record(
            "groups.synced",
            count=len(groups),
            names=groups,
            complete=self.groups_complete,
            hwnd=hwnd,
        )
        return groups

    def capabilities(self) -> dict[str, Any]:
        return {
            "text": True,
            "images": True,
            "harvest": True,
            "typing": bool(self.typing),
            "group_verification": True,
            "group_sync": "visual-scan",
            "humanized": True,
            "delivery_check": True,
            "engine": "visual-uia-free",
            "wechat": "4.2.x",
            "login": True,
        }

    def actions(self) -> list[dict[str, Any]]:
        return list(self._actions)

    def close(self) -> None:
        self._ocr_engine = None
        self._before_send = None
