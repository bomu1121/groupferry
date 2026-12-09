from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from .base import AdapterError, SafetyError


class WxAutoAdapter:
    """Legacy wxauto bridge for older WeChat 3.9 deployments.

    WeChat 4.2.x no longer exposes a usable UI tree, so the live runner uses
    ``VisualAdapter`` instead. This class is kept for 3.9 installs only. Only
    the exact chat name reported by WeChat is trusted; a fuzzy search hit is a
    hard failure rather than silently sending to the wrong chat.
    """

    mode = "live"

    def __init__(self, typing: bool = True, debug: bool = False) -> None:
        try:
            import wxauto4 as wxauto

            self.engine = "wxauto4"
            try:
                from wxauto4.param import WxParam

                WxParam.TELEMETRY_ENABLED = False
            except Exception:
                pass
        except ImportError:
            try:
                import wxauto

                self.engine = "wxauto"
            except ImportError as exc:
                raise AdapterError(
                    "未安装 wxauto4。请在虚拟机 Python 环境执行：pip install wxauto4"
                ) from exc
        self._wechat_class = wxauto.WeChat
        self.typing = typing
        self.debug = debug
        self.wx = None
        self.group = ""
        self._actions: list[dict[str, Any]] = []
        self._last_message_count: int | None = None

    def _record(self, action: str, **detail: Any) -> None:
        self._actions.append({"action": action, **detail})

    def _client(self):
        if self.wx is None:
            try:
                try:
                    self.wx = self._wechat_class(debug=self.debug, resize=False)
                except TypeError:
                    self.wx = self._wechat_class(debug=self.debug)
            except Exception as exc:
                raise AdapterError(f"无法连接微信窗口：{exc}") from exc
            required = ("ChatWith", "SendMsg", "SendFiles", "GetAllMessage")
            missing = [name for name in required if not callable(getattr(self.wx, name, None))]
            if self.engine == "wxauto4":
                if not callable(getattr(self.wx, "ChatInfo", None)):
                    missing.append("ChatInfo")
            elif not callable(getattr(self.wx, "CurrentChat", None)):
                missing.append("CurrentChat")
            if missing:
                raise AdapterError(f"wxauto 接口不完整，缺少：{', '.join(missing)}")
            self._record(
                "wechat.ready",
                engine=self.engine,
                nickname=str(getattr(self.wx, "nickname", "")),
            )
        return self.wx

    def _focus(self) -> None:
        client = self._client()
        method = getattr(client, "_show", None)
        if callable(method):
            method()
            self._record("wechat.focus")
            return
        uia = getattr(client, "UiaAPI", None)
        switch = getattr(uia, "SwitchToThisWindow", None)
        if callable(switch):
            switch()
            self._record("wechat.focus")
            return
        self._record("wechat.focus-unavailable")

    def _current_chat(self) -> str:
        client = self._client()
        if self.engine == "wxauto4":
            info = client.ChatInfo() or {}
            if isinstance(info, dict):
                for key in ("chat_name", "name", "who"):
                    value = info.get(key)
                    if value:
                        return str(value).strip()
                for value in info.values():
                    if isinstance(value, str) and value.strip() == self.group:
                        return value.strip()
            return ""
        value = client.CurrentChat()
        return str(value).strip() if value else ""

    def _assert_current_chat(self) -> None:
        actual = self._current_chat()
        if actual != self.group:
            raise SafetyError(
                f"发送前群名校验失败：期望「{self.group}」，当前窗口是「{actual or '未知'}」"
            )

    def open_group(self, group: str) -> None:
        target = group.strip()
        if not target:
            raise AdapterError("目标群名称为空")
        client = self._client()
        self._focus()
        self.group = target
        try:
            client.ChatWith(target, exact=True)
        except TypeError:
            client.ChatWith(target, timeout=5)

        actual = ""
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            try:
                actual = self._current_chat()
            except Exception:
                actual = ""
            if actual == target:
                break
            time.sleep(0.2)
        if actual != target:
            self.group = ""
            raise SafetyError(f"群名校验失败：期望「{target}」，当前窗口是「{actual or '未知'}」")

        self._last_message_count = self._message_count()
        self._record("chat.opened", group=target, engine=self.engine)

    def prepare_chat(self) -> None:
        client = self._client()
        chat_box = getattr(client, "C_MsgList", None) or getattr(client, "ChatBox", None)
        wheel = getattr(chat_box, "WheelDown", None)
        if callable(wheel):
            try:
                wheel(wheelTimes=10, waitTime=0.05)
                self._record("chat.bottom", group=self.group)
            except Exception:
                self._record("chat.bottom-skipped", group=self.group)
        else:
            self._record("chat.bottom-unavailable", group=self.group)

    def _message_count(self) -> int | None:
        client = self._client()
        try:
            messages = client.GetAllMessage()
        except Exception:
            return None
        return len(messages) if isinstance(messages, list) else None

    def wait_delivery(self, timeout: float = 8.0) -> bool | None:
        """Best-effort check that a new message appeared after a send."""

        before = self._last_message_count
        if before is None:
            self._record("delivery.unverified")
            return None
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            current = self._message_count()
            if current is not None and current > before:
                self._last_message_count = current
                self._record("delivery.confirmed", messages=current)
                return True
            time.sleep(0.35)
        self._record("delivery.unverified", reason="no-new-message-observed")
        return None

    @staticmethod
    def _ensure_success(result: Any, action: str) -> None:
        if result is False:
            raise AdapterError(f"{action}失败")
        status = getattr(result, "get", None)
        if callable(status):
            try:
                value = result.get("status")
            except Exception:
                value = None
            if value and str(value) != "成功":
                message = result.get("message") or value
                raise AdapterError(f"{action}失败：{message}")

    def send_text(self, text: str) -> None:
        client = self._client()
        if not text.strip():
            raise AdapterError("文本内容为空")
        self._assert_current_chat()
        self._record("text.sending", chars=len(text))
        kwargs: dict[str, Any] = {"msg": text, "clear": True}
        if self.engine == "wxauto" and self.typing:
            kwargs["typing"] = True
        try:
            result = client.SendMsg(**kwargs)
        except TypeError:
            kwargs.pop("typing", None)
            result = client.SendMsg(**kwargs)
        self._ensure_success(result, "发送文本")
        self._record("text.sent", chars=len(text))

    def send_image(self, path: Path) -> None:
        client = self._client()
        self._assert_current_chat()
        self._record("image.sending", name=path.name)
        result = client.SendFiles(filepath=str(path))
        self._ensure_success(result, "发送图片")
        self._record("image.sent", name=path.name, bytes=path.stat().st_size)

    def list_groups(self) -> list[str]:
        client = self._client()
        if self.engine == "wxauto4":
            method = getattr(client, "GetSession", None)
            if not callable(method):
                return []
            try:
                sessions = method()
            except Exception:
                return []
            names: list[str] = []
            for item in sessions or []:
                name = getattr(item, "name", None) or getattr(item, "nickname", None)
                if name and str(name).strip():
                    names.append(str(name).strip())
            return names
        method = getattr(client, "GetSessionList", None)
        if not callable(method):
            return []
        try:
            sessions = method(reset=True)
        except Exception:
            return []
        if isinstance(sessions, dict):
            return [str(name) for name in sessions if str(name).strip()]
        return []

    def capabilities(self) -> dict[str, Any]:
        return {
            "text": True,
            "images": True,
            "typing": bool(self.typing),
            "group_verification": True,
            "group_sync": "sessions",
            "humanized": True,
            "delivery_check": True,
            "engine": self.engine,
            "wechat": "4.x" if self.engine == "wxauto4" else "3.9.x",
        }

    def actions(self) -> list[dict[str, Any]]:
        return list(self._actions)

    def close(self) -> None:
        self.wx = None
