from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx


class RunnerClientError(RuntimeError):
    pass


class FatalRunnerError(RunnerClientError):
    pass


class RunnerClient:
    def __init__(self, server: str, token: str) -> None:
        self.server = server.rstrip("/")
        self.client = httpx.Client(
            base_url=self.server,
            headers={"X-Agent-Token": token},
            timeout=httpx.Timeout(40, connect=10),
        )

    def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        try:
            response = self.client.request(method, path, **kwargs)
        except httpx.HTTPError as exc:
            raise RunnerClientError(f"无法连接控制台：{exc}") from exc
        if response.status_code in {401, 403}:
            detail = _detail(response)
            raise FatalRunnerError(detail)
        if response.status_code >= 400:
            raise RunnerClientError(_detail(response))
        if not response.content:
            return None
        return response.json()

    def heartbeat(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._request("POST", "/api/runner/heartbeat", json=payload)

    def claim(self, payload: dict[str, Any]) -> dict[str, Any] | None:
        result = self._request("POST", "/api/runner/claim", json=payload)
        return result.get("job") if result else None

    def download_asset(self, asset_id: str) -> bytes:
        try:
            response = self.client.get(f"/api/runner/assets/{asset_id}")
        except httpx.HTTPError as exc:
            raise RunnerClientError(f"下载图片失败：{exc}") from exc
        if response.status_code in {401, 403}:
            raise FatalRunnerError(_detail(response))
        if response.status_code >= 400:
            raise RunnerClientError(_detail(response))
        return response.content

    def progress(self, job_id: str, message: str, payload: dict[str, Any] | None = None) -> None:
        self._request(
            "POST",
            f"/api/runner/jobs/{job_id}/progress",
            json={"message": message, "payload": payload or {}},
        )

    def complete(
        self,
        job_id: str,
        status: str,
        error: str | None = None,
        detail: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return self._request(
            "POST",
            f"/api/runner/jobs/{job_id}/complete",
            json={"status": status, "error": error, "detail": detail or {}},
        )

    def harvest_pending(self) -> dict[str, Any]:
        return self._request("GET", "/api/runner/harvest/pending") or {"enabled": False, "groups": []}

    def harvest_report(
        self, group_id: str, ok: bool, message: str = "", found: int = 0
    ) -> None:
        self._request(
            "POST",
            "/api/runner/harvest/report",
            json={"group_id": group_id, "ok": ok, "message": message, "found": found},
        )

    def harvest_collect(
        self,
        path: Path,
        group_name: str,
        sender: str = "",
        captured_at: str | None = None,
    ) -> dict[str, Any]:
        with path.open("rb") as handle:
            files = {"file": (path.name, handle, "image/png")}
            data = {"group_name": group_name, "sender": sender or ""}
            if captured_at:
                data["captured_at"] = captured_at
            return self._request("POST", "/api/runner/harvest/collect", files=files, data=data)

    def close(self) -> None:
        self.client.close()


def _detail(response: httpx.Response) -> str:
    try:
        data = response.json()
        detail = data.get("detail") or data.get("message")
        if detail:
            return str(detail)
    except ValueError:
        pass
    return f"控制台返回 HTTP {response.status_code}"

