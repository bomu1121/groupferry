from __future__ import annotations

import argparse
import ctypes
import json
import os
import subprocess
import sys
import time
from pathlib import Path


ROOM_IDLE_LIMIT_SECONDS = 12 * 60 * 60
MUTEX_NAME = "GroupFerry.RelaySupervisor.LiveInstance"


def log(message: str, path: Path) -> None:
    line = f"[{time.strftime('%H:%M:%S')}] [supervisor] {message}"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8", buffering=1) as stream:
        stream.write(line + "\n")


def acquire_mutex() -> tuple[int, bool]:
    if os.name != "nt":
        return 0, False
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.restype = ctypes.c_void_p
    kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_bool, ctypes.c_wchar_p]
    handle = kernel32.CreateMutexW(None, False, MUTEX_NAME)
    return int(handle or 0), ctypes.get_last_error() == 183


def latest_room(state_path: Path, now: float | None = None) -> tuple[str, str] | None:
    try:
        payload = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    rooms = payload.get("rooms")
    if not isinstance(rooms, dict):
        return None
    now_ms = (time.time() if now is None else now) * 1000
    candidates: list[tuple[int, str, str]] = []
    for room_id, room in rooms.items():
        if not isinstance(room, dict):
            continue
        code = room.get("runner_code")
        last_active = room.get("last_active_unix_ms")
        if (
            not isinstance(room_id, str)
            or not isinstance(code, str)
            or not code
            or not isinstance(last_active, (int, float))
        ):
            continue
        if now_ms - float(last_active) >= ROOM_IDLE_LIMIT_SECONDS * 1000:
            continue
        candidates.append((int(last_active), room_id, code))
    if not candidates:
        return None
    _, room_id, code = max(candidates, key=lambda item: item[0])
    return room_id, code


def runner_command(args: argparse.Namespace, room: str, code: str) -> list[str]:
    return [
        str(args.python),
        str(args.runner_root / "bootstrap.py"),
        "--server",
        args.server,
        "--token",
        args.token,
        "--relay",
        args.relay,
        "--room",
        room,
        "--code",
        code,
        "--mode",
        "live",
        "--confirm-live",
        "--verbose",
    ]


def start_runner(args: argparse.Namespace, room: str, code: str, log_path: Path) -> subprocess.Popen:
    log_file = log_path.open("a", encoding="utf-8", buffering=1)
    creation_flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    process = subprocess.Popen(
        runner_command(args, room, code),
        cwd=args.runner_root,
        stdin=subprocess.DEVNULL,
        stdout=log_file,
        stderr=log_file,
        creationflags=creation_flags,
    )
    # The child owns the descriptor after spawn.
    log_file.close()
    log(f"runner started for room {room} (pid {process.pid})", log_path)
    return process


def stop_runner(process: subprocess.Popen, log_path: Path) -> None:
    if process.poll() is not None:
        return
    log(f"stopping runner pid {process.pid}", log_path)
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Keep GroupFerry on the latest persisted relay room")
    parser.add_argument("--state", required=True, type=Path)
    parser.add_argument("--runner-root", required=True, type=Path)
    parser.add_argument("--python", required=True, type=Path)
    parser.add_argument("--relay", default="http://10.88.0.1:8787")
    parser.add_argument("--server", default="http://127.0.0.1:8788")
    parser.add_argument("--token", default="relay-managed-by-host")
    parser.add_argument("--log", required=True, type=Path)
    parser.add_argument("--poll-seconds", type=float, default=3.0)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    _, already_running = acquire_mutex()
    if already_running:
        log("another supervisor is already running", args.log)
        return 0
    if not args.python.is_file():
        log(f"python not found: {args.python}", args.log)
        return 2
    args.runner_root.mkdir(parents=True, exist_ok=True)
    log(
        f"started; state={args.state} root={args.runner_root} relay={args.relay}",
        args.log,
    )

    process: subprocess.Popen | None = None
    active_room = ""
    retry_at = 0.0
    while True:
        selected = latest_room(args.state)
        now = time.monotonic()
        if selected is not None:
            room, code = selected
            if room != active_room:
                if process is not None:
                    stop_runner(process, args.log)
                    process = None
                active_room = room
                retry_at = 0.0
            elif process is not None and process.poll() is not None:
                log(
                    f"runner exited with code {process.returncode}; restarting",
                    args.log,
                )
                process = None
                retry_at = now + 3
        if process is None and selected is not None and now >= retry_at:
            room, code = selected
            active_room = room
            try:
                process = start_runner(args, room, code, args.log)
            except OSError as error:
                log(f"runner start failed: {error}; retrying", args.log)
                retry_at = now + 3
        time.sleep(max(0.5, args.poll_seconds))


if __name__ == "__main__":
    sys.exit(main())
