"""Small, deterministic desktop tools for the remote login agent.

The remote side is intentionally allowed to be driven by a general agent
(DeepSeek Harness in this deployment).  The agent should not have to invent
window coordinates or OCR rules, though: these commands expose the existing
visual adapter as a narrow, auditable toolkit.  Every command writes JSON
under ``GROUPFERRY_AGENT_DIR`` so the runner can read a result even when the
agent's stdout is noisy.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

# Scheduled tasks and agent sandboxes may start us with an unrelated working
# directory.  Keep the deployed package importable from the script location.
_HERE = str(Path(__file__).resolve().parent)
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def agent_dir() -> Path:
    raw = os.getenv("GROUPFERRY_AGENT_DIR")
    if raw:
        path = Path(raw).expanduser()
    elif os.name == "nt":
        path = Path(r"C:\groupferry-runner\agent-tools")
    else:
        path = Path.cwd() / "agent-tools"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _atomic_json(path: Path, value: Any) -> None:
    temporary = path.with_suffix(path.suffix + ".tmp")
    text = json.dumps(value, ensure_ascii=False, indent=2)
    temporary.write_text(text, encoding="utf-8")
    try:
        for attempt in range(5):
            try:
                os.replace(temporary, path)
                return
            except OSError:
                if attempt == 4:
                    raise
                time.sleep(0.15 * (attempt + 1))
    finally:
        try:
            temporary.unlink()
        except OSError:
            pass


def _safe_json(path: Path, value: Any) -> None:
    """Write a non-contract file; never fail the tool over a transient lock."""
    try:
        _atomic_json(path, value)
    except OSError:
        try:
            path.write_text(
                json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8"
            )
        except OSError:
            pass


def _adapter():
    from groupferry.runner.adapters.visual_adapter import VisualAdapter

    return VisualAdapter(typing=False, debug=False)


def _window_rows() -> list[dict[str, Any]]:
    import win32gui

    rows: list[dict[str, Any]] = []
    process_names: dict[int, str] = {}

    def visit(hwnd: int, _extra: Any) -> bool:
        try:
            title = (win32gui.GetWindowText(hwnd) or "").strip()
            class_name = win32gui.GetClassName(hwnd) or ""
            if not title and class_name not in {"Qt51514QWindowIcon"}:
                return True
            iconic = bool(win32gui.IsIconic(hwnd))
            if iconic:
                left, top, right, bottom = win32gui.GetWindowPlacement(hwnd)[4]
            else:
                left, top, right, bottom = win32gui.GetWindowRect(hwnd)
            width = right - left
            height = bottom - top
            if width < 80 or height < 40:
                return True
            process_name = process_names.get(hwnd)
            if process_name is None:
                process_name = _process_name(hwnd)
                process_names[hwnd] = process_name
            rows.append(
                {
                    "hwnd": int(hwnd),
                    "title": title,
                    "class": class_name,
                    "process": process_name,
                    "left": int(left),
                    "top": int(top),
                    "right": int(right),
                    "bottom": int(bottom),
                    "width": int(width),
                    "height": int(height),
                    "visible": bool(win32gui.IsWindowVisible(hwnd)),
                    "iconic": iconic,
                }
            )
        except Exception:
            pass
        return True

    win32gui.EnumWindows(visit, None)
    rows.sort(key=lambda row: row["width"] * row["height"], reverse=True)
    return rows


def _process_name(hwnd: int) -> str:
    """Best-effort executable name, used to recognise untitled WeChat windows.

    WeChat 4.x floating chat windows often carry only the chat name as their
    title.  Filtering by title alone therefore misses exactly the windows that
    cover the login card.
    """
    import ctypes
    from ctypes import wintypes

    try:
        pid = wintypes.DWORD()
        ctypes.windll.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not pid.value:
            return ""
        handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid.value)
        if not handle:
            return ""
        try:
            buffer = ctypes.create_unicode_buffer(1024)
            size = wintypes.DWORD(len(buffer))
            ok = ctypes.windll.kernel32.QueryFullProcessImageNameW(
                handle, 0, buffer, ctypes.byref(size)
            )
            return buffer.value if ok else ""
        finally:
            ctypes.windll.kernel32.CloseHandle(handle)
    except Exception:
        return ""


def _wechat(row: dict[str, Any]) -> bool:
    title = str(row.get("title") or "").lower()
    process = str(row.get("process") or "").lower().replace("\\", "/")
    return (
        "微信" in title
        or "wechat" in title
        or process.endswith("/weixin.exe")
        or process.endswith("/wechat.exe")
    )


def _classify(rows: list[dict[str, Any]]) -> dict[str, Any]:
    mains: list[dict[str, Any]] = []
    cards: list[dict[str, Any]] = []
    for row in rows:
        if not _wechat(row) or row["class"].startswith("Chrome_WidgetWin"):
            continue
        width, height = row["width"], row["height"]
        if width >= 480 and height >= 360 and width >= height * 1.15:
            mains.append(row)
        elif (
            220 <= width <= 1100
            and 260 <= height <= 1400
            and height >= width * 0.72
        ):
            cards.append(row)
    # The login card is a normal QWindowIcon.  The date picker and menu
    # popups are QWindowToolSaveBits and can be larger than the login card;
    # preferring the normal window keeps move-overlays from dragging the QR
    # card itself off to the side.
    login = max(
        cards,
        key=lambda row: (
            "ToolSaveBits" not in row["class"],
            row["width"] * row["height"],
        ),
        default=None,
    )
    main = max(mains, key=lambda row: row["width"] * row["height"], default=None)
    overlays: list[dict[str, Any]] = []
    blockers: list[dict[str, Any]] = []
    if login:
        login_area = login["width"] * login["height"]
        for row in rows:
            if row is login or row is main:
                continue
            if not row.get("visible") or row.get("iconic"):
                continue
            overlap_x = min(row["right"], login["right"]) - max(row["left"], login["left"])
            overlap_y = min(row["bottom"], login["bottom"]) - max(row["top"], login["top"])
            if overlap_x <= 20 or overlap_y <= 20:
                continue
            if _wechat(row):
                if row["width"] < 560 or row["height"] < 300:
                    overlays.append(row)
                continue
            if _system_window(row):
                continue
            if overlap_x * overlap_y >= login_area * 0.05:
                blockers.append(row)
    return {
        "login": login,
        "main": main,
        "overlays": overlays,
        "blockers": blockers,
    }


def _system_window(row: dict[str, Any]) -> bool:
    title = str(row.get("title") or "")
    class_name = str(row.get("class") or "")
    if class_name in {"Shell_TrayWnd", "Progman", "WorkerW"}:
        return True
    return title in {"Program Manager", "Windows 输入体验"} or title.startswith("MS_")


def _summary(rows: list[dict[str, Any]], classified: dict[str, Any], text: str) -> dict[str, Any]:
    return {
        "login_card": classified["login"],
        "main_window": classified["main"],
        "overlays": classified["overlays"],
        "blockers": classified["blockers"],
        "window_titles": [row["title"] for row in rows[:30]],
        "ocr_text": text[:4000],
    }


def cmd_snapshot(_args: argparse.Namespace) -> int:
    from PIL import ImageGrab

    root = agent_dir()
    screen: dict[str, Any] = {}
    image = None
    try:
        image = ImageGrab.grab()
        screen = {"width": image.width, "height": image.height}
        try:
            image.save(root / "snapshot.png")
        except Exception as exc:
            # The PNG is diagnostic only.  A locked file or a full disk must
            # not prevent the JSON window list from reaching the agent.
            screen["png_error"] = str(exc)[:200]
    except Exception as exc:
        screen = {"error": str(exc)[:200]}
    adapter = _adapter()
    try:
        items = adapter._screen_items()
    except Exception:
        items = []
    text = " ".join(
        str(item.get("text") or "").strip()
        for item in items
        if float(item.get("score") or 0) >= 0.30
    )
    rows = _window_rows()
    classified = _classify(rows)
    payload = {
        "taken_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "screen": screen,
        "windows": rows,
        "ocr_items": items[:300],
        "summary": _summary(rows, classified, text),
    }
    _safe_json(root / "snapshot.json", payload)
    print(json.dumps(payload["summary"], ensure_ascii=False))
    return 0


def cmd_probe(_args: argparse.Namespace) -> int:
    root = agent_dir()
    adapter = _adapter()
    result: dict[str, Any]
    last_error = ""
    for attempt in range(2):
        try:
            result = dict(adapter.login_probe())
            break
        except Exception as exc:
            last_error = str(exc)[:300]
            if attempt == 0:
                time.sleep(0.6)
    else:
        # Always leave a contract file.  The agent's status command must not
        # see "missing" just because a Qt window vanished mid-probe.
        result = {
            "status": "failed",
            "message": f"登录探测失败：{last_error or '未知错误'}",
            "image_base64": "",
            "image_hash": "",
            "width": 0,
            "height": 0,
        }
    image_base64 = str(result.get("image_base64") or "")
    if image_base64:
        raw = base64.b64decode(image_base64)
        if not result.get("image_hash"):
            result["image_hash"] = hashlib.sha256(raw).hexdigest()
    result["captured_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    result["actions"] = adapter.actions()
    _atomic_json(root / "login-result.json", result)
    summary = {key: value for key, value in result.items() if key != "image_base64"}
    _safe_json(root / "probe.json", summary)
    print(json.dumps(summary, ensure_ascii=False))
    return 0


def cmd_status(_args: argparse.Namespace) -> int:
    """Print only the status token, so the agent never has to parse JSON."""
    path = agent_dir() / "login-result.json"
    try:
        result = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        print("missing")
        return 1
    print(str(result.get("status") or "failed"))
    return 0


def cmd_inspect(_args: argparse.Namespace) -> int:
    """Save each login candidate plus its OCR text for troubleshooting."""
    root = agent_dir()
    adapter = _adapter()
    mains, cards = adapter._login_windows()
    entries: list[dict[str, Any]] = []
    for kind, windows in (("card", cards), ("main", mains)):
        for hwnd, _rect in windows:
            box = adapter._client_box(hwnd)
            image = adapter._grab(box)
            image_path = root / f"inspect-{hwnd}.png"
            image.save(image_path)
            items = adapter._ocr_items(image, origin=(box[0], box[1]))
            text = " ".join(str(item.get("text") or "") for item in items)
            cropped, qr_found = adapter._login_qr_crop(image)
            qr_path = ""
            if qr_found:
                qr_target = root / f"inspect-{hwnd}-qr.png"
                cropped.save(qr_target)
                qr_path = str(qr_target)
            entries.append(
                {
                    "kind": kind,
                    "hwnd": hwnd,
                    "box": list(box),
                    "image": str(image_path),
                    "qr_found": qr_found,
                    "qr_image": qr_path,
                    "ocr_text": text[:2000],
                }
            )
    payload = {"login_candidates": entries}
    _safe_json(root / "inspect.json", payload)
    print(json.dumps(payload, ensure_ascii=False))
    return 0


def cmd_move_overlays(_args: argparse.Namespace) -> int:
    import ctypes
    import win32con
    import win32gui

    root = agent_dir()
    rows = _window_rows()
    classified = _classify(rows)
    login = classified["login"]
    moved: list[dict[str, Any]] = []
    if login:
        screen_width = ctypes.windll.user32.GetSystemMetrics(0)
        for row in classified["overlays"]:
            target_left = max(0, screen_width - row["width"] - 24)
            target_top = 24 + 100 * len(moved)
            try:
                win32gui.SetWindowPos(
                    row["hwnd"],
                    win32con.HWND_TOP,
                    target_left,
                    target_top,
                    0,
                    0,
                    win32con.SWP_NOSIZE
                    | win32con.SWP_NOACTIVATE
                    | win32con.SWP_SHOWWINDOW,
                )
                moved.append(
                    {
                        "hwnd": row["hwnd"],
                        "title": row["title"],
                        "to": [target_left, target_top],
                    }
                )
            except Exception as exc:
                moved.append({"hwnd": row["hwnd"], "error": str(exc)})
    payload = {"moved": moved, "login_card": login}
    _safe_json(root / "move-overlays.json", payload)
    print(json.dumps(payload, ensure_ascii=False))
    return 0


def cmd_move_blockers(_args: argparse.Namespace) -> int:
    """Minimise non-WeChat windows that cover the login card.

    The DeepSeek Harness node child used to create a console window on top of
    the desktop.  Minimising is reversible, unlike killing the process, and
    keeps the login card visible for the next probe.
    """
    import win32con
    import win32gui

    root = agent_dir()
    rows = _window_rows()
    classified = _classify(rows)
    login = classified["login"]
    handled: list[dict[str, Any]] = []
    if login:
        for row in classified["blockers"]:
            try:
                win32gui.ShowWindow(row["hwnd"], win32con.SW_MINIMIZE)
                handled.append(
                    {
                        "hwnd": row["hwnd"],
                        "title": row["title"],
                        "process": row["process"],
                        "action": "minimize",
                    }
                )
            except Exception as exc:
                handled.append({"hwnd": row["hwnd"], "error": str(exc)})
    payload = {"handled": handled, "login_card": login}
    _safe_json(root / "move-blockers.json", payload)
    print(json.dumps(payload, ensure_ascii=False))
    return 0


def cmd_focus(_args: argparse.Namespace) -> int:
    root = agent_dir()
    rows = _window_rows()
    classified = _classify(rows)
    login = classified["login"]
    if not login:
        payload = {"ok": False, "message": "没有找到竖屏微信登录卡"}
    else:
        adapter = _adapter()
        adapter._focus_login_window(login["hwnd"])
        payload = {"ok": True, "hwnd": login["hwnd"], "title": login["title"]}
    _safe_json(root / "focus.json", payload)
    print(json.dumps(payload, ensure_ascii=False))
    return 0


def cmd_dismiss_popup(_args: argparse.Namespace) -> int:
    root = agent_dir()
    adapter = _adapter()
    rows = _window_rows()
    classified = _classify(rows)
    login = classified["login"]
    if not login:
        payload = {"handled": False, "message": "没有找到微信登录卡"}
    else:
        rect = (login["left"], login["top"], login["right"], login["bottom"])
        image = adapter._grab(rect)
        items = adapter._ocr_items(image, origin=(rect[0], rect[1]))
        notice = adapter.dismiss_blocking_popup(rect, items, allow_escape=True)
        payload = {"handled": notice is not None, "notice": notice}
    _safe_json(root / "dismiss-popup.json", payload)
    print(json.dumps(payload, ensure_ascii=False))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="groupferry-agent-tools")
    sub = parser.add_subparsers(dest="command", required=True)
    for name, handler in (
        ("snapshot", cmd_snapshot),
        ("probe", cmd_probe),
        ("status", cmd_status),
        ("inspect", cmd_inspect),
        ("move-overlays", cmd_move_overlays),
        ("move-blockers", cmd_move_blockers),
        ("focus", cmd_focus),
        ("dismiss-popup", cmd_dismiss_popup),
    ):
        command = sub.add_parser(name)
        command.set_defaults(handler=handler)
    args = parser.parse_args(argv)
    return args.handler(args)


if __name__ == "__main__":
    raise SystemExit(main())
