from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from .base import AdapterError


class SimulatedAdapter:
    mode = "simulated"

    def __init__(self) -> None:
        self.group = ""
        self._actions: list[dict[str, Any]] = []

    def _record(self, action: str, **detail: Any) -> None:
        self._actions.append({"action": action, **detail})

    def open_group(self, group: str) -> None:
        if not group.strip():
            raise AdapterError("目标群名称为空")
        self.group = group
        time.sleep(0.08)
        self._record("chat.opened", group=group)

    def prepare_chat(self) -> None:
        if not self.group:
            raise AdapterError("还没有打开目标群")
        time.sleep(0.03)
        self._record("chat.bottom", group=self.group)

    def send_text(self, text: str) -> None:
        if not self.group:
            raise AdapterError("还没有打开目标群")
        if not text.strip():
            raise AdapterError("文本内容为空")
        time.sleep(0.08)
        self._record("text.sent", chars=len(text))

    def send_image(self, path: Path) -> None:
        if not self.group:
            raise AdapterError("还没有打开目标群")
        if not path.is_file():
            raise AdapterError(f"图片文件不存在：{path}")
        time.sleep(0.1)
        self._record("image.sent", name=path.name, bytes=path.stat().st_size)

    def wait_delivery(self) -> bool:
        if not self.group:
            raise AdapterError("还没有打开目标群")
        time.sleep(0.05)
        self._record("delivery.confirmed", group=self.group)
        return True

    def list_groups(self) -> list[str]:
        return []

    def capabilities(self) -> dict[str, Any]:
        return {
            "text": True,
            "images": True,
            "typing": True,
            "group_verification": True,
            "simulated": True,
            "humanized": True,
            "delivery_check": True,
        }

    def actions(self) -> list[dict[str, Any]]:
        return list(self._actions)

    def close(self) -> None:
        return None

