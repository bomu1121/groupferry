from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx


class RunnerClientError(RuntimeError):
    pass


class FatalRunnerError(RunnerClientError):
    pass


class RunnerClient:
    def __init__(
        self,
        server: str,
        token: str,
        relay: dict[str, str] | None = None,
    ) -> None:
        self.server = server.rstrip("/")
        self.client = httpx.Client(
            base_url=self.server,
            headers={"X-Agent-Token": token},
            timeout=httpx.Timeout(40, connect=10),
        )
        self.relay = relay or None
        self.relay_client = None
        if self.relay:
            self.relay_client = httpx.Client(
                base_url=self.relay["url"].rstrip("/"),
                timeout=httpx.Timeout(60, connect=15),
            )

    def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        if self.relay:
            return self._relay_request(method, path, **kwargs)
        try:
            response = self.client.request(method, path, **kwargs)
        except httpx.HTTPError as exc:
            raise RunnerClientError(f"无法连接控制台：{exc}") from exc
        return self._handle(response)

    def _relay_request(self, method: str, path: str, **kwargs: Any) -> Any:
        return self._handle(self._relay_response(method, path, **kwargs))

    def _relay_response(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        assert self.relay_client is not None and self.relay is not None
        request = self.client.build_request(method, path, **kwargs)
        body = request.read()
        import base64

        payload = {
            "code": self.relay["code"],
            "method": method,
            "path": path,
            "content_type": request.headers.get("content-type", "application/json"),
            "body_base64": base64.b64encode(body).decode("ascii"),
        }
        try:
            response = self.relay_client.post(
                f"/v1/groupferry/rooms/{self.relay['room']}/call",
                json=payload,
            )
        except httpx.HTTPError as exc:
            raise RunnerClientError(f"无法连接中继：{exc}") from exc
        if response.status_code >= 400:
            raise RunnerClientError(_detail(response))
        data = response.json()
        body_bytes = base64.b64decode(str(data.get("body_base64") or ""))
        fake = httpx.Response(
            int(data.get("status") or 500),
            content=body_bytes,
            headers={"content-type": str(data.get("content_type") or "application/json")},
        )
        return fake

    def _handle(self, response: httpx.Response) -> Any:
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
        path = f"/api/runner/assets/{asset_id}"
        if self.relay:
            response = self._relay_response("GET", path)
            if response.status_code in {401, 403}:
                raise FatalRunnerError(_detail(response))
            if response.status_code >= 400:
                raise RunnerClientError(_detail(response))
            return response.content
        try:
            response = self.client.get(path)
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

    def login_pending(self) -> dict[str, Any]:
        return self._request("GET", "/api/runner/login") or {"requested": False}

    def groups_pending(self) -> dict[str, Any]:
        return self._request("GET", "/api/runner/groups") or {"requested": False}

    def groups_report(
        self,
        names: list[str],
        agent_id: str,
        error: str = "",
        avatars: list[dict[str, str]] | None = None,
        complete: bool = False,
    ) -> dict[str, Any]:
        return self._request(
            "POST",
            "/api/runner/groups/report",
            json={
                "names": names,
                "avatars": avatars or [],
                "agent_id": agent_id,
                "error": error,
                "complete": complete,
            },
        )

    def login_update(
        self,
        session_id: str,
        status: str,
        message: str = "",
        image_base64: str = "",
        image_hash: str = "",
        width: int = 0,
        height: int = 0,
        agent_id: str = "",
    ) -> dict[str, Any]:
        return self._request(
            "POST",
            "/api/runner/login/update",
            json={
                "session_id": session_id,
                "status": status,
                "message": message,
                "image_base64": image_base64,
                "image_hash": image_hash,
                "width": width,
                "height": height,
                "agent_id": agent_id,
            },
        )

    def close(self) -> None:
        self.client.close()
        if self.relay_client is not None:
            self.relay_client.close()


def _detail(response: httpx.Response) -> str:
    try:
        data = response.json()
        detail = data.get("detail") or data.get("message")
        if detail:
            return str(detail)
    except ValueError:
        pass
    return f"控制台返回 HTTP {response.status_code}"

