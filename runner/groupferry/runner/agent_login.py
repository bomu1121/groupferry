"""Drive the remote DeepSeek Harness agent to fetch a WeChat login QR.

The runner used to own every pixel-level decision.  A remote desktop changes
without notice (floating chat windows, disk notices, a login card that has
already been scanned), so the login request is handed to a general agent with
a narrow desktop toolkit.  The deterministic probe remains the fallback.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path
from typing import Any

MAX_IMAGE_BYTES = 4 * 1024 * 1024
VALID_STATUS = {
    "waiting_agent",
    "starting_wechat",
    "qr_ready",
    "scanned",
    "logged_in",
    "expired",
    "failed",
}


class AgentLoginError(RuntimeError):
    pass


def _agent_root() -> Path:
    raw = os.getenv("GROUPFERRY_AGENT_DIR")
    if raw:
        path = Path(raw).expanduser()
    elif os.name == "nt":
        path = Path(r"C:\groupferry-runner\agent-tools")
    else:
        path = Path.cwd() / "agent-tools"
    path.mkdir(parents=True, exist_ok=True)
    return path


class DshLoginAgent:
    def __init__(
        self,
        *,
        node: str,
        dsh: str,
        home: str,
        profile: str,
        workdir: str,
        timeout: float = 120.0,
    ) -> None:
        self.node = node
        self.dsh = dsh
        self.home = home
        self.profile = profile
        self.workdir = workdir
        self.timeout = timeout

    @classmethod
    def from_env(cls) -> DshLoginAgent | None:
        mode = os.getenv("GROUPFERRY_LOGIN_AGENT", "dsh").strip().lower()
        if mode in {"", "0", "off", "false", "disabled", "none"}:
            return None
        node = os.getenv("GROUPFERRY_DSH_NODE", r"C:\Program Files\nodejs\node.exe")
        dsh = os.getenv(
            "GROUPFERRY_DSH_BIN",
            r"C:\dafeiyu-bot\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js",
        )
        if not Path(node).is_file() or not Path(dsh).is_file():
            return None
        return cls(
            node=node,
            dsh=dsh,
            home=os.getenv("GROUPFERRY_DSH_HOME", r"C:\dafeiyu-bot\dsh-home"),
            profile=os.getenv("GROUPFERRY_DSH_PROFILE", "qr-agent"),
            workdir=os.getenv("GROUPFERRY_DSH_WORKDIR", r"C:\groupferry-runner"),
            timeout=float(os.getenv("GROUPFERRY_DSH_TIMEOUT", "120")),
        )

    def _prompt(self, session_id: str) -> str:
        tool = str(Path(self.workdir) / "agent_tools.py")
        python = os.getenv("GROUPFERRY_AGENT_PYTHON", r"C:\py312\python.exe")
        root = _agent_root()
        return f"""你在 10_1_0_5 的交互式 Windows 桌面会话里，唯一任务是获取微信登录二维码并留下结果文件。

硬性限制：
- 不要发送任何微信消息，不要退出登录，不要结束微信进程。
- 只操作微信登录卡和遮挡它的窗口；不要点击通讯录、聊天列表或设置。
- 不要读、改、创建任何 .py 源码；工具输出里的警告直接忽略。
- 不要解释过程，不要猜测坐标，不要连续重复同一个命令。
- probe 会写 login-result.json；不要用 Test-Path/Get-Item/status 再验证文件。

固定工具（在 pwsh 里逐条执行）：
  {python} {tool} probe
  {python} {tool} snapshot
  {python} {tool} move-blockers
  {python} {tool} move-overlays
  {python} {tool} focus
  {python} {tool} dismiss-popup

结果文件：
  {root / "snapshot.json"}
  {root / "probe.json"}
  {root / "login-result.json"}

流程：
1. 执行 probe。probe 的输出就是结果，并且已经写 login-result.json。
2. 如果 probe 输出里的 status 是 qr_ready、scanned 或 logged_in，立即只回复 DONE 并停止；不要再执行 status，也不要再验证文件。
3. 如果 status 是 waiting_agent 或 failed：执行 snapshot。
   - blockers 不为空（控制台、终端或浏览器遮住登录卡）：执行 move-blockers。
   - overlays 不为空（微信浮动聊天窗遮住登录卡）：执行 move-overlays。
   - 然后重新 probe；变成 qr_ready/scanned/logged_in 就回复 DONE。
4. 如果 status 是 expired：执行 focus，再 probe。
5. 如果状态仍是 waiting_agent/failed 且登录卡提示“存储空间不足/请重新登录”：执行 dismiss-popup，再 probe。
6. 最多 4 轮。不要反复点击，不要猜测坐标。
7. status 工具只在 probe 没有输出时使用；默认不要调用。
8. login-result.json 已由 probe 写好，不需要额外验证；只回复 DONE。

最终必须让 login-result.json 存在，并只回复 DONE。
登录会话 id：{session_id}
"""

    def capture(self, session_id: str) -> dict[str, Any]:
        root = _agent_root()
        result_path = root / "login-result.json"
        try:
            result_path.unlink()
        except FileNotFoundError:
            pass
        log_path = root / "dsh-login.log"
        env = os.environ.copy()
        env.update(
            {
                "DSH_HOME": self.home,
                "TEMP": r"C:\Temp",
                "TMP": r"C:\Temp",
                "NODE_OPTIONS": env.get(
                    "NODE_OPTIONS", "--max-old-space-size=768"
                ),
                "GROUPFERRY_AGENT_DIR": str(root),
            }
        )
        Path(r"C:\Temp").mkdir(parents=True, exist_ok=True)
        started = time.monotonic()
        with log_path.open("a", encoding="utf-8") as log:
            log.write(
                f"\n[{time.strftime('%H:%M:%S')}] dsh login start session={session_id}\n"
            )
            log.flush()
            try:
                creationflags = 0
                if os.name == "nt":
                    # pythonw has no console.  Without this flag Windows gives
                    # the node child a brand-new black console window, which
                    # lands on top of the very WeChat card the agent is trying
                    # to inspect and makes the next probe fail.
                    creationflags = subprocess.CREATE_NO_WINDOW
                completed = subprocess.run(
                    [self.node, self.dsh, self.profile, self._prompt(session_id)],
                    cwd=self.workdir,
                    env=env,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    creationflags=creationflags,
                    timeout=self.timeout,
                    check=False,
                )
            except subprocess.TimeoutExpired as exc:
                raise AgentLoginError(
                    f"远端 agent 超时（{int(self.timeout)}s）；已回退到确定性探测"
                ) from exc
            log.write(
                f"[{time.strftime('%H:%M:%S')}] dsh exit={completed.returncode} "
                f"elapsed={time.monotonic() - started:.1f}s\n"
            )
        if not result_path.is_file():
            raise AgentLoginError("远端 agent 没有写出 login-result.json")
        try:
            result = json.loads(result_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise AgentLoginError(f"login-result.json 不可读：{exc}") from exc
        finally:
            # The result file carries the QR bytes.  Keep the contract between
            # the agent and runner, but do not leave a scannable code on disk.
            try:
                result_path.unlink()
            except OSError:
                pass
        return self._validate(result)

    @staticmethod
    def _validate(result: dict[str, Any]) -> dict[str, Any]:
        status = str(result.get("status") or "failed")
        if status not in VALID_STATUS:
            raise AgentLoginError(f"agent 返回了未知登录状态：{status}")
        image = str(result.get("image_base64") or "")
        if image:
            if len(image) > MAX_IMAGE_BYTES * 4 // 3 + 16:
                raise AgentLoginError("agent 返回的二维码图片过大")
            try:
                raw = base64.b64decode(image, validate=True)
            except Exception as exc:
                raise AgentLoginError(f"agent 返回的二维码不是合法 base64：{exc}") from exc
            digest = hashlib.sha256(raw).hexdigest()
            if result.get("image_hash") and result["image_hash"] != digest:
                raise AgentLoginError("agent 返回的二维码哈希不一致")
            result["image_hash"] = digest
        return result
