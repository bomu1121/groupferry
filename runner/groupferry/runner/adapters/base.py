from __future__ import annotations

from pathlib import Path
from typing import Any, Protocol


class AdapterError(RuntimeError):
    pass


class SafetyError(AdapterError):
    pass


class SendAdapter(Protocol):
    mode: str

    def open_group(self, group: str) -> None: ...

    def prepare_chat(self) -> None: ...

    def send_text(self, text: str) -> None: ...

    def send_image(self, path: Path) -> None: ...

    def wait_delivery(self) -> bool | None: ...

    def list_groups(self) -> list[str]: ...

    def capabilities(self) -> dict[str, Any]: ...

    def actions(self) -> list[dict[str, Any]]: ...

    def close(self) -> None: ...

