from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import os
import platform
import shutil
import sys
import tempfile
import threading
import time
import traceback
import uuid
from pathlib import Path
from typing import Any

from .. import __version__
from .agent_login import AgentLoginError, DshLoginAgent
from .adapters.base import AdapterError, SendAdapter
from .adapters.simulated import SimulatedAdapter
from .client import FatalRunnerError, RunnerClient, RunnerClientError
from .humanize import HumanPacer
from .storage import MINIMUM_FREE_BYTES, maintain_local_storage


def log(message: str) -> None:
    line = f"[{time.strftime('%H:%M:%S')}] {message}"
    path = os.getenv("GROUPFERRY_RUNNER_LOG")
    if path:
        try:
            with open(path, "a", encoding="utf-8") as handle:
                handle.write(line + "\n")
        except OSError:
            pass
    try:
        print(line, flush=True)
    except (OSError, ValueError, AttributeError):
        pass


RUNNER_MUTEX_NAME = "GroupFerry.Runner.LiveInstance"


def _acquire_runner_mutex() -> tuple[int, bool]:
    """Keep a single live runner per machine.

    Every runner process reuses the persisted agent id, so two of them look
    like one agent to the controller. Both would claim jobs and drive the same
    WeChat window at once, which makes header checks fail mid-batch.
    """
    if os.name != "nt":
        return 0, False
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.restype = ctypes.c_void_p
    kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_bool, ctypes.c_wchar_p]
    handle = kernel32.CreateMutexW(None, False, RUNNER_MUTEX_NAME)
    return int(handle or 0), ctypes.get_last_error() == 183


def state_path() -> Path:
    override = os.getenv("GROUPFERRY_RUNNER_STATE")
    if override:
        return Path(override).expanduser()
    return Path.home() / ".groupferry" / "runner.json"


def load_agent_id() -> str:
    path = state_path()
    if path.is_file():
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
            if value.get("agent_id"):
                return str(value["agent_id"])
        except (OSError, ValueError):
            pass
    agent_id = f"agent_{uuid.uuid4().hex[:16]}"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"agent_id": agent_id}, ensure_ascii=False, indent=2), encoding="utf-8")
    return agent_id


class Runner:
    def __init__(
        self,
        server: str,
        token: str,
        mode: str,
        name: str,
        *,
        relay: dict[str, str] | None = None,
        typing: bool = True,
        once: bool = False,
        verbose: bool = False,
        pacer: HumanPacer | None = None,
    ) -> None:
        self.server = server
        self.mode = mode
        self.name = name
        self.once = once
        self.verbose = verbose
        self.agent_id = load_agent_id()
        self.token = token
        self.client = RunnerClient(server, token, relay=relay)
        self.adapter: SendAdapter = self._build_adapter(typing)
        self.pacer = pacer or HumanPacer(live=(mode == "live"))
        self.last_heartbeat = 0.0
        self.last_harvest_check = 0.0
        self._heartbeat_stop = threading.Event()
        self._heartbeat_thread: threading.Thread | None = None
        self._heartbeat_client: RunnerClient | None = None
        self._login_session = ""
        self._login_status = ""
        self._login_hash = ""
        self._login_signature = ""
        self._login_checked_at = 0.0
        self._login_last_upload_at = 0.0
        self.agent_login = DshLoginAgent.from_env() if mode == "live" else None
        self._login_requested = threading.Event()
        self._login_watch_stop = threading.Event()
        self._login_watch_thread: threading.Thread | None = None
        self._login_watch_client: RunnerClient | None = None
        self._login_lock = threading.Lock()
        # Set while a scan/send owns the desktop.  The login watch thread
        # waits for it before handing the desktop to the remote agent.
        self._desktop_busy = threading.Event()
        # A failing desktop agent is slow and touches the physical session.
        # Retry at most twice per host login session, then stay on the
        # deterministic probe instead of restarting it every 1.2 seconds.
        self._agent_session = ""
        self._agent_attempts = 0
        self._agent_last_error = ""
        self._login_ambiguous_since = 0.0
        # Groups are refreshed on demand from the controller. The scan is
        # expensive and touches the chat list, so it never runs on a timer.
        self.groups: list[str] = []
        self._group_checked_at = 0.0

    def _build_adapter(self, typing: bool) -> SendAdapter:
        if self.mode == "simulated":
            return SimulatedAdapter()
        from .adapters.visual_adapter import VisualAdapter

        return VisualAdapter(typing=typing)

    def heartbeat(self, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self.last_heartbeat < 8:
            return
        self._send_heartbeat()
        self.last_heartbeat = now

    def _send_heartbeat(self) -> None:
        payload = {
            "agent_id": self.agent_id,
            "name": self.name,
            "mode": self.mode,
            "version": __version__,
            "capabilities": self.adapter.capabilities(),
            "groups": self.groups,
        }
        self.client.heartbeat(payload)

    def _start_heartbeat_thread(self) -> None:
        if self._heartbeat_thread and self._heartbeat_thread.is_alive():
            return

        self._heartbeat_client = RunnerClient(self.server, self.token, relay=self.client.relay)

        def beat() -> None:
            client = self._heartbeat_client
            if client is None:
                return
            while not self._heartbeat_stop.wait(8):
                try:
                    client.heartbeat(
                        {
                            "agent_id": self.agent_id,
                            "name": self.name,
                            "mode": self.mode,
                            "version": __version__,
                            "capabilities": self.adapter.capabilities(),
                            "groups": list(self.groups),
                        }
                    )
                except Exception as exc:
                    if self.verbose:
                        log(f"后台心跳失败，稍后重试：{exc}")

        self._heartbeat_thread = threading.Thread(
            target=beat,
            name="groupferry-heartbeat",
            daemon=True,
        )
        self._heartbeat_thread.start()

    def _start_login_watch_thread(self) -> None:
        """Notice a login request even while harvesting is blocking the loop."""
        if self._login_watch_thread and self._login_watch_thread.is_alive():
            return
        self._login_watch_client = RunnerClient(
            self.server, self.token, relay=self.client.relay
        )

        def watch() -> None:
            client = self._login_watch_client
            if client is None:
                return
            while not self._login_watch_stop.wait(1.5):
                try:
                    pending = client.login_pending()
                except Exception:
                    continue
                if not pending.get("requested"):
                    self._login_requested.clear()
                    continue
                self._login_requested.set()
                # An in-flight group scan checks this flag between clicks.
                # Give it a moment to close its picker so the login card is
                # not competing with a scan for the foreground.
                for _ in range(24):
                    if not self._desktop_busy.is_set():
                        break
                    time.sleep(0.25)
                try:
                    self.login_tick(pending)
                except Exception as exc:
                    if self.verbose:
                        log(f"登录请求处理失败：{exc}")

        self._login_watch_thread = threading.Thread(
            target=watch,
            name="groupferry-login-watch",
            daemon=True,
        )
        self._login_watch_thread.start()

    def run(self) -> int:
        log(f"执行端 {self.name} 已启动，模式：{self.mode}，控制台：{self.server}")
        self._start_heartbeat_thread()
        self._start_login_watch_thread()
        empty_claims = 0
        while True:
            try:
                self.heartbeat()
                if self.login_tick():
                    time.sleep(1.5)
                    continue
                self.groups_tick()
                job = self.client.claim({"agent_id": self.agent_id, "name": self.name, "mode": self.mode})
                if not job:
                    self.harvest_tick()
                    empty_claims += 1
                    if self.once and empty_claims >= 3:
                        return 0
                    time.sleep(2)
                    continue
                empty_claims = 0
                self.execute(job)
                if self.once:
                    return 0
            except FatalRunnerError as exc:
                log(f"执行端被控制台拒绝：{exc}")
                return 2
            except RunnerClientError as exc:
                log(f"控制台连接失败，稍后重试：{exc}")
                time.sleep(3)
            except KeyboardInterrupt:
                log("执行端已停止")
                return 0

    def login_tick(self, pending: dict[str, Any] | None = None) -> bool:
        """Serialize login work between the main loop and the watch thread."""
        if not self._login_lock.acquire(blocking=False):
            return bool(self._login_session)
        try:
            return self._login_tick_locked(pending)
        finally:
            self._login_lock.release()

    def _login_tick_locked(self, pending: dict[str, Any] | None = None) -> bool:
        """Capture a QR/login state only while the host asks for it."""
        now = time.monotonic()
        if now - self._login_checked_at < 1.2:
            return bool(self._login_session)
        self._login_checked_at = now
        if pending is None:
            try:
                pending = self.client.login_pending()
            except FatalRunnerError:
                raise
            except RunnerClientError as exc:
                if self.verbose:
                    log(f"登录请求检查跳过：{exc}")
                return False
        if not pending.get("requested"):
            self._login_session = ""
            self._login_status = ""
            self._login_hash = ""
            self._login_signature = ""
            self._login_last_upload_at = 0.0
            self._login_ambiguous_since = 0.0
            return False
        session_id = str(pending.get("session_id") or "")
        if not session_id:
            return False
        self._login_requested.set()
        if not hasattr(self.adapter, "login_probe"):
            self.client.login_update(
                session_id,
                "failed",
                "当前执行端是演练模式，不能抓取微信二维码；请用 -Mode live -ConfirmLive 重启",
                agent_id=self.agent_id,
            )
            self._login_session = ""
            return False
        self._login_session = session_id
        if session_id != self._agent_session:
            self._agent_session = session_id
            self._agent_attempts = 0
            self._agent_last_error = ""
            self._login_status = ""
            self._login_hash = ""
            self._login_signature = ""
            self._login_last_upload_at = 0.0
            self._login_ambiguous_since = 0.0
        agent_probe = False
        probe: dict[str, Any] = {}
        status = ""
        # Native capture is the product path.  It sees the same desktop as
        # WeChat and returns the QR bytes directly through the relay.  The
        # optional agent is only consulted after the native probe reports an
        # obstructed or ambiguous state.
        try:
            probe = self.adapter.login_probe()
            status = str(probe.get("status") or "failed")
        except Exception as exc:
            log(f"登录窗口直接探测失败：{exc}")
            if self.agent_login is None:
                self.client.login_update(
                    session_id,
                    "failed",
                    f"登录窗口探测失败：{exc}",
                    agent_id=self.agent_id,
                )
                self._login_session = ""
                return False
        if (
            (not probe or status in {"waiting_agent", "failed", "expired"})
            and self.agent_login is not None
            and self._agent_attempts == 0
        ):
            self._agent_attempts += 1
            log(f"直接探测不可用，启用兜底 agent（第 {self._agent_attempts}/2 次）")
            try:
                agent_result = self.agent_login.capture(session_id)
                if agent_result:
                    probe = agent_result
                    status = str(probe.get("status") or "failed")
                    agent_probe = True
            except AgentLoginError as exc:
                self._agent_last_error = str(exc)
                log(f"兜底 agent 取码失败：{exc}")
            except Exception as exc:
                self._agent_last_error = str(exc)
                log(f"兜底 agent 取码异常：{exc}")
        if not probe:
            self.client.login_update(
                session_id,
                "failed",
                self._agent_last_error or "无法读取微信登录窗口",
                agent_id=self.agent_id,
            )
            self._login_session = ""
            return False

        ambiguous = status in {"waiting_agent", "failed", "expired"}
        if ambiguous:
            if self._login_ambiguous_since == 0:
                self._login_ambiguous_since = now
        else:
            self._login_ambiguous_since = 0

        # A live QR must not be replaced by a transient "waiting" probe while
        # the user is scanning.  Keep the host's image and retry the agent only
        # when the ambiguous desktop state persists.
        keep_live_qr = (
            status in {"waiting_agent", "failed"}
            and self._login_status in {"qr_ready", "scanned"}
        )
        if (
            keep_live_qr
            and self._login_ambiguous_since
            and self.agent_login is not None
            and self._agent_attempts < 2
            and now - self._login_ambiguous_since >= 25
        ):
            self._agent_attempts += 1
            log(
                f"登录状态持续不明确，再次交给远端 agent 取码"
                f"（第 {self._agent_attempts}/2 次，session={session_id}）"
            )
            try:
                agent_result = self.agent_login.capture(session_id)
                if agent_result:
                    candidate = str(agent_result.get("status") or "failed")
                    if candidate not in {"waiting_agent", "failed"}:
                        probe = agent_result
                        status = candidate
                        agent_probe = True
                        self._login_ambiguous_since = 0
            except AgentLoginError as exc:
                self._agent_last_error = str(exc)
                log(f"远端 agent 取码失败：{exc}")
            except Exception as exc:
                self._agent_last_error = str(exc)
                log(f"远端 agent 取码异常：{exc}")
        if keep_live_qr and status in {"waiting_agent", "failed"}:
            if self.verbose:
                log(f"保留已展示的二维码（probe={status}），继续等待扫码/确认")
            return True
        image_hash = str(probe.get("image_hash") or "")
        signature = f"{status}|{image_hash}"
        changed = signature != self._login_signature
        now_upload = time.monotonic()
        should_upload = changed and (
            status != "qr_ready"
            or status != self._login_status
            or now_upload - self._login_last_upload_at >= 3.0
        )
        if should_upload:
            result = self.client.login_update(
                session_id,
                status,
                str(probe.get("message") or ""),
                str(probe.get("image_base64") or ""),
                image_hash,
                int(probe.get("width") or 0),
                int(probe.get("height") or 0),
                self.agent_id,
            )
            self._login_last_upload_at = now_upload
            self._login_status = status
            self._login_hash = image_hash
            self._login_signature = signature
            source = "agent" if agent_probe else "probe"
            log(f"登录状态（{source}）：{status} — {probe.get('message') or ''}")
            remote = (result or {}).get("login") or {}
            remote_status = str(remote.get("status") or "")
            if remote_status and remote_status != status:
                log(f"宿主登录状态为 {remote_status}（本地上报 {status}）")
            if remote_status in {"expired", "failed", "logged_in", "cancelled"} and remote_status != status:
                log(f"登录会话已由宿主结束：{remote_status}")
                self._login_session = ""
                return False
        if status in {"logged_in", "expired", "failed"}:
            self._login_session = ""
            self._login_requested.clear()
            return False
        return True

    def groups_tick(self) -> None:
        """Scan groups only when the host explicitly asks for it."""
        if self._login_requested.is_set():
            return
        if self.mode != "live" or not hasattr(self.adapter, "list_groups"):
            return
        now = time.monotonic()
        if now - self._group_checked_at < 3.0:
            return
        self._group_checked_at = now
        try:
            pending = self.client.groups_pending()
        except FatalRunnerError:
            raise
        except RunnerClientError as exc:
            if self.verbose:
                log(f"群同步请求检查跳过：{exc}")
            return
        if not pending.get("requested"):
            return
        log("收到群同步请求，开始读取微信完整群列表")
        self._desktop_busy.set()
        try:
            names = self.adapter.list_groups(
                should_stop=self._login_requested.is_set
            )
        except Exception as exc:
            log(f"群同步失败：{exc}")
            try:
                self.client.groups_report([], self.agent_id, f"群同步失败：{exc}")
            except RunnerClientError as report_error:
                log(f"群同步失败结果回传失败：{report_error}")
            return
        finally:
            self._desktop_busy.clear()
        if getattr(self.adapter, "groups_interrupted", False):
            log("巡群已中断：收到登录请求")
            try:
                self.client.groups_report(
                    [],
                    self.agent_id,
                    "群同步已中断：读取微信登录状态优先，请登录后重新同步",
                )
            except RunnerClientError as report_error:
                log(f"群同步中断结果回传失败：{report_error}")
            return
        self.groups = list(names)
        avatars = []
        if hasattr(self.adapter, "group_avatars") and not self._login_requested.is_set():
            self._desktop_busy.set()
            try:
                avatars = self.adapter.group_avatars()
            except Exception as exc:
                log(f"群头像读取失败，只同步群名：{exc}")
                avatars = []
            finally:
                self._desktop_busy.clear()
        complete = bool(getattr(self.adapter, "groups_complete", False))
        if not self.groups and not complete:
            message = "群同步失败：群选择器没有返回可验证的微信群列表"
            log(message)
            try:
                self.client.groups_report([], self.agent_id, message)
            except RunnerClientError as exc:
                log(f"群同步失败结果回传失败：{exc}")
            return
        suffix = "（完整列表）" if complete else ""
        log(f"群同步完成，共 {len(self.groups)} 个群，{len(avatars)} 个头像{suffix}")
        try:
            self.client.groups_report(
                self.groups, self.agent_id, avatars=avatars, complete=complete
            )
        except RunnerClientError as exc:
            log(f"群同步结果回传失败：{exc}")
            return
        self.heartbeat(force=True)

    def harvest_tick(self) -> None:
        """Ask the console which watched groups are due, then collect images."""
        if self._login_requested.is_set():
            return
        if self.mode != "live" or not getattr(self.adapter, "supports_harvest", False):
            return
        now = time.monotonic()
        if now - self.last_harvest_check < 10:
            return
        self.last_harvest_check = now
        try:
            pending = self.client.harvest_pending()
        except FatalRunnerError:
            raise
        except RunnerClientError as exc:
            if self.verbose:
                log(f"巡群检查跳过：{exc}")
            return
        if not pending.get("enabled"):
            return
        for group in pending.get("groups", [])[:2]:
            self._harvest_group(group)
            if self.once:
                return

    def _harvest_group(self, group: dict[str, Any]) -> None:
        group_id = str(group.get("id") or "")
        name = str(group.get("name") or "")
        if not group_id or not name:
            return
        log(f"巡群：{name}")
        found = 0
        try:
            self.heartbeat(force=True)
            self._desktop_busy.set()
            try:
                result = self.adapter.harvest_images(
                    name, limit=4, should_stop=self._login_requested.is_set
                )
            finally:
                self._desktop_busy.clear()
            workdir = result.get("workdir")
            shots = result.get("shots") or []
            for shot in shots:
                payload = self.client.harvest_collect(
                    Path(shot["path"]),
                    name,
                    str(shot.get("sender") or ""),
                    str(shot.get("captured_at") or "") or None,
                )
                if payload.get("created"):
                    found += 1
            self.client.harvest_report(group_id, True, "", found)
            log(f"巡群完成：{name}，新收 {found} 张")
            if workdir:
                shutil.rmtree(str(workdir), ignore_errors=True)
            self.heartbeat(force=True)
        except FatalRunnerError:
            raise
        except Exception as exc:
            if self.verbose:
                log(f"巡群失败：{name}：{exc}")
            try:
                self.client.harvest_report(group_id, False, str(exc), found)
            except (RunnerClientError, FatalRunnerError):
                pass

    def _safe_progress(self, job_id: str, message: str, payload: dict[str, Any] | None = None) -> None:
        try:
            self.client.progress(job_id, message, payload)
        except FatalRunnerError:
            raise
        except RunnerClientError as exc:
            if self.verbose:
                log(f"进度上报失败（不阻塞发送）：{exc}")

    def execute(self, job: dict[str, Any]) -> None:
        job_id = job["id"]
        payload = job.get("payload") or {}
        group = (payload.get("group") or {}).get("name") or job.get("group_name") or ""
        items = payload.get("items") or []
        settings = payload.get("settings") or {}
        workdir = Path(tempfile.mkdtemp(prefix="groupferry-"))
        sent_detail: list[str] = []
        log(f"领取任务 {job_id}：{len(items)} 条内容 →「{group}」")
        try:
            if not group:
                raise AdapterError("任务缺少目标群名称")
            if not items:
                raise AdapterError("任务没有可发送内容")

            prepared: list[dict[str, Any]] = []
            for position, item in enumerate(items, start=1):
                if item.get("type") == "text":
                    prepared.append(item)
                    continue
                asset = item.get("asset") or {}
                asset_id = asset.get("id")
                if not asset_id:
                    raise AdapterError("图片素材缺少 ID")
                data = self.client.download_asset(asset_id)
                expected = asset.get("sha256")
                actual = hashlib.sha256(data).hexdigest()
                if expected and actual != expected:
                    raise AdapterError(f"图片校验失败：{asset.get('original_name') or asset_id}")
                suffix = Path(str(asset.get("original_name") or "image.png")).suffix or ".png"
                target = workdir / f"{position:02d}{suffix}"
                target.write_bytes(data)
                prepared.append({**item, "path": target})

            text_count = sum(1 for item in prepared if item.get("type") == "text")
            image_count = sum(1 for item in prepared if item.get("type") == "image")
            summary = "、".join(
                part for part in (
                    f"{text_count} 段文字" if text_count else "",
                    f"{image_count} 张图片" if image_count else "",
                ) if part
            )
            if (
                self.mode == "live"
                and len(prepared) > 1
                and getattr(self.adapter, "supports_merged_forward", False)
            ):
                segments = self._build_segments(prepared)
                plan = [
                    {"mode": mode, "count": len(segment)}
                    for mode, segment in segments
                ]
                self._safe_progress(
                    job_id,
                    "这一趟按 " + self._plan_text(segments) + " 发",
                    {"segments": plan},
                )
                sent_detail = self._execute_segments(job_id, segments, group, settings)
                self.client.complete(
                    job_id,
                    "sent",
                    detail={
                        "items": len(prepared),
                        "mode": self.mode,
                        "group": group,
                        "humanized": True,
                        "merged_forward": any(mode == "merge" and len(seg) > 1 for mode, seg in segments),
                        "segments": plan,
                        "actions": self._adapter_actions(),
                    },
                )
                log(f"任务完成：{group}（{self._plan_text(segments)}）")
                return

            self._safe_progress(job_id, f"内容备好：{summary}，准备打开「{group}」")
            self._send_items_individually(job_id, prepared, group, settings, sink=sent_detail)

            self.client.complete(
                job_id,
                "sent",
                detail={
                    "items": len(sent_detail),
                    "mode": self.mode,
                    "group": group,
                    "humanized": True,
                    "actions": self._adapter_actions(),
                },
            )
            log(f"任务完成：{group}（{len(sent_detail)} 条）")
        except Exception as exc:
            if self.verbose:
                traceback.print_exc()
            message = str(exc) or exc.__class__.__name__
            if sent_detail:
                message = f"已发出 {len(sent_detail)} 条后失败：{message}"
            log(f"任务失败：{group or job_id} — {message}")
            self._safe_progress(job_id, f"发送失败：{message}", {"error": message})
            try:
                self.client.complete(
                    job_id,
                    "failed",
                    error=message,
                    detail={
                        "mode": self.mode,
                        "group": group,
                        "sent_before_failure": len(sent_detail),
                        "actions": self._adapter_actions(),
                    },
                )
            except (RunnerClientError, FatalRunnerError) as report_error:
                log(f"无法回传失败结果：{report_error}")
        finally:
            shutil.rmtree(workdir, ignore_errors=True)

    def close(self) -> None:
        self._heartbeat_stop.set()
        if self._heartbeat_thread:
            self._heartbeat_thread.join(timeout=2)
        if self._heartbeat_client:
            self._heartbeat_client.close()
        self.adapter.close()
        self.client.close()

    @staticmethod
    def _build_segments(prepared: list[dict[str, Any]]) -> list[tuple[str, list[dict[str, Any]]]]:
        """Group consecutive items that share the same send mode.

        Items arrive in basket order, so a run of "merge" items becomes one
        chat-record card while a "single" run is sent one by one. A merge run
        with a single item is sent plainly; a one-message card is not useful.
        """
        segments: list[list[Any]] = []
        for item in prepared:
            mode = "single" if str(item.get("mode") or "").lower() == "single" else "merge"
            if segments and segments[-1][0] == mode:
                segments[-1][1].append(item)
            else:
                segments.append([mode, [item]])
        return [(mode, items) for mode, items in segments]

    @staticmethod
    def _plan_text(segments: list[tuple[str, list[dict[str, Any]]]]) -> str:
        cards = [len(items) for mode, items in segments if mode == "merge" and len(items) > 1]
        singles = sum(
            len(items) for mode, items in segments if mode == "single" or len(items) == 1
        )
        parts: list[str] = []
        if cards:
            parts.append("、".join(f"{count} 条合并" for count in cards))
        if singles:
            parts.append(f"{singles} 条单发")
        return " + ".join(parts) or "逐条发"

    @staticmethod
    def _describe_items(items: list[dict[str, Any]]) -> str:
        text_count = sum(1 for item in items if item.get("type") == "text")
        image_count = len(items) - text_count
        return "、".join(
            part
            for part in (
                f"{text_count} 段文字" if text_count else "",
                f"{image_count} 张图片" if image_count else "",
            )
            if part
        )

    def _execute_segments(
        self,
        job_id: str,
        segments: list[tuple[str, list[dict[str, Any]]]],
        group: str,
        settings: dict[str, Any],
    ) -> list[str]:
        sent: list[str] = []
        total = len(segments)
        for order, (mode, items) in enumerate(segments, start=1):
            label = f"第 {order}/{total} 段"
            if mode == "merge" and len(items) > 1:
                self._execute_merged(
                    job_id,
                    items,
                    group,
                    settings,
                    self._describe_items(items),
                    label=label,
                )
                sent.extend("merge" for _ in items)
            else:
                self._send_items_individually(
                    job_id, items, group, settings, label=label, sink=sent
                )
        return sent

    def _send_items_individually(
        self,
        job_id: str,
        items: list[dict[str, Any]],
        group: str,
        settings: dict[str, Any],
        label: str = "",
        sink: list[str] | None = None,
    ) -> list[str]:
        sent: list[str] = []
        prefix = f"{label}：" if label else ""
        self.adapter.open_group(group)
        self._safe_progress(job_id, f"{prefix}已打开「{group}」，群名核对通过")
        prepare = getattr(self.adapter, "prepare_chat", None)
        if callable(prepare):
            prepare()
            self._safe_progress(job_id, f"{prefix}已滑到最新消息，开始逐条发送")
        settle = self.pacer.opened_chat()
        if self.mode == "live":
            self._safe_progress(job_id, f"{prefix}停 {settle:.1f} 秒，像人一样先看一眼窗口")
        for index, item in enumerate(items, start=1):
            self.pacer.before_item(index - 1)
            if item["type"] == "text":
                self.adapter.send_text(item["text"])
                sent.append("text")
                if sink is not None:
                    sink.append("text")
                self._safe_progress(
                    job_id,
                    f"{prefix}[{index}/{len(items)}] 文字已输入并发出" if self.mode == "live"
                    else f"{prefix}[{index}/{len(items)}] 演练：文字已模拟发出",
                )
                delay_pair = settings.get("text_delay_ms", [500, 1200])
            else:
                self.adapter.send_image(item["path"])
                sent.append("image")
                if sink is not None:
                    sink.append("image")
                self._safe_progress(
                    job_id,
                    f"{prefix}[{index}/{len(items)}] 图片已发出" if self.mode == "live"
                    else f"{prefix}[{index}/{len(items)}] 演练：图片已模拟发出",
                )
                delay_pair = settings.get("item_delay_ms", [800, 1800])
            verify = getattr(self.adapter, "wait_delivery", None)
            if callable(verify):
                verified = verify()
                if verified is True:
                    self._safe_progress(job_id, f"{prefix}[{index}/{len(items)}] 已确认新消息出现在聊天窗口")
            if index < len(items):
                try:
                    low, high = int(delay_pair[0]), int(delay_pair[1])
                except (TypeError, ValueError, IndexError):
                    low, high = 500, 1200
                delay = self.pacer.pause_between(
                    low, high, minimum_ms=800 if self.mode == "live" else 0
                )
                if self.mode == "live" and delay >= 1.5:
                    self._safe_progress(job_id, f"{prefix}停 {delay:.1f} 秒，再发下一条")
        self.pacer.after_item()
        return sent

    def _execute_merged(
        self,
        job_id: str,
        prepared: list[dict[str, Any]],
        group: str,
        settings: dict[str, Any],
        summary: str,
        label: str = "",
    ) -> None:
        staging = (os.getenv("GROUPFERRY_STAGING_CHAT") or "文件传输助手").strip() or "文件传输助手"
        if staging == group:
            staging = "文件传输助手"
        prefix = f"{label}：" if label else ""
        self._safe_progress(
            job_id,
            f"{prefix}组装开始：先把 {summary} 按顺序发到「{staging}」暂存",
        )
        self.adapter.open_group(staging)
        prepare = getattr(self.adapter, "prepare_chat", None)
        if callable(prepare):
            prepare()
        settle = self.pacer.opened_chat()
        if self.mode == "live":
            self._safe_progress(job_id, f"停 {settle:.1f} 秒，像人一样先看一眼窗口")

        for index, item in enumerate(prepared, start=1):
            self.pacer.before_item(index - 1)
            if item["type"] == "text":
                self.adapter.send_text(item["text"])
            else:
                self.adapter.send_image(item["path"])
            self._safe_progress(
                job_id,
                f"[{index}/{len(prepared)}] 已放进暂存会话",
            )
            if index < len(prepared):
                self.pacer.pause_between(500, 900, minimum_ms=450)

        self._safe_progress(
            job_id,
            f"{len(prepared)} 条已排好，开始多选并合并转发到「{group}」",
        )
        merge = getattr(self.adapter, "merge_forward", None)
        if not callable(merge):
            raise AdapterError("当前执行端不支持合并转发")
        merge(group, len(prepared))
        self._safe_progress(job_id, f"已把聊天记录合并转发到「{group}」")

        confirm = getattr(self.adapter, "verify_merged_forward", None)
        if callable(confirm):
            try:
                ok = confirm(group)
            except Exception as exc:
                ok = None
                self._safe_progress(job_id, f"合并结果核对未完成：{exc}")
            if ok is True:
                self._safe_progress(job_id, "已在目标会话看到聊天记录卡片")
            elif ok is None:
                self._safe_progress(job_id, "没能自动确认卡片，已记录合并动作")

    def _adapter_actions(self) -> list[dict[str, Any]]:
        method = getattr(self.adapter, "actions", None)
        return method() if callable(method) else []


def main() -> None:
    parser = argparse.ArgumentParser(description="群渡虚拟机执行端")
    parser.add_argument("--server", default=os.getenv("GROUPFERRY_SERVER", "http://127.0.0.1:8788"))
    parser.add_argument("--token", default=os.getenv("GROUPFERRY_AGENT_TOKEN", "ferry-dev-token-change-me"))
    parser.add_argument("--relay", default=os.getenv("GROUPFERRY_RELAY", ""))
    parser.add_argument("--room", default=os.getenv("GROUPFERRY_RELAY_ROOM", ""))
    parser.add_argument("--code", default=os.getenv("GROUPFERRY_RELAY_CODE", ""))
    parser.add_argument("--mode", choices=["simulated", "live"], default="simulated")
    parser.add_argument("--name", default=os.getenv("GROUPFERRY_RUNNER_NAME", f"{platform.node()} · 微信执行端"))
    parser.add_argument("--once", action="store_true", help="领取并执行一个任务后退出")
    parser.add_argument("--no-typing", action="store_true", help="真实发送时直接粘贴，不使用逐字模拟")
    parser.add_argument("--confirm-live", action="store_true", help="确认真实操作微信客户端")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    if args.mode == "live" and not args.confirm_live:
        print("拒绝启动：真实模式需要同时添加 --confirm-live，并在群渡面板开启真实发送总开关。", file=sys.stderr)
        raise SystemExit(2)
    relay = None
    if args.relay:
        if not args.room or not args.code:
            print("使用中继时必须同时提供 --room 和 --code。", file=sys.stderr)
            raise SystemExit(2)
        relay = {"url": args.relay, "room": args.room, "code": args.code}

    mutex = 0
    if args.mode == "live":
        mutex, already = _acquire_runner_mutex()
        if already:
            log("已有一个真实执行端在运行，本进程退出。")
            raise SystemExit(3)
        try:
            maintenance = maintain_local_storage()
            if maintenance.removed_bytes:
                log(
                    "已清理执行端可重建缓存 "
                    f"{maintenance.removed_bytes / (1024 * 1024):.0f} MB，"
                    f"C 盘剩余 {maintenance.free_after / (1024**3):.2f} GB"
                )
            elif maintenance.free_before < MINIMUM_FREE_BYTES:
                log(
                    "C 盘剩余空间偏低，可重建缓存已无可清理内容；"
                    "微信可能拒绝打开群列表"
                )
        except OSError as exc:
            log(f"执行端缓存清理跳过：{exc}")

    runner = Runner(
        args.server,
        args.token,
        args.mode,
        args.name,
        relay=relay,
        typing=not args.no_typing,
        once=args.once,
        verbose=args.verbose,
    )
    try:
        raise SystemExit(runner.run())
    finally:
        runner.close()
        if mutex:
            try:
                kernel32 = ctypes.WinDLL("kernel32")
                kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
                kernel32.CloseHandle(mutex)
            except Exception:
                pass


if __name__ == "__main__":
    main()

