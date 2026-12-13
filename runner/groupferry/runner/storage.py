from __future__ import annotations

import os
import shutil
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path


MINIMUM_FREE_BYTES = 1_000_000_000


@dataclass(frozen=True)
class StorageMaintenance:
    free_before: int
    free_after: int
    removed_bytes: int


def _is_relative_to(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def _remove_contents(path: Path, allowed_root: Path) -> int:
    if not _is_relative_to(path, allowed_root) or not path.is_dir():
        return 0
    removed = 0
    for child in path.iterdir():
        try:
            if child.is_dir() and not child.is_symlink():
                size = sum(
                    item.stat().st_size
                    for item in child.rglob("*")
                    if item.is_file()
                )
                shutil.rmtree(child, ignore_errors=True)
            else:
                size = child.stat().st_size
                child.unlink(missing_ok=True)
            if not child.exists():
                removed += size
        except OSError:
            continue
    return removed


def maintain_local_storage(
    minimum_free_bytes: int = MINIMUM_FREE_BYTES,
    *,
    now: float | None = None,
) -> StorageMaintenance:
    """Clean only rebuildable caches when the system volume is low.

    WeChat blocks its group picker behind a modal when C: is full. The caches
    below are recreated by pip/npm and safe to discard. User documents,
    WeChat message databases and GroupFerry task artifacts are never touched.
    """
    if os.name != "nt":
        free = shutil.disk_usage(Path.home().anchor or "/").free
        return StorageMaintenance(free, free, 0)

    volume = shutil.disk_usage(os.environ.get("SystemDrive", "C:") + "\\")
    if volume.free >= minimum_free_bytes:
        return StorageMaintenance(volume.free, volume.free, 0)

    local = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    roaming = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming"))
    removed = 0
    for cache in (
        local / "pip" / "Cache",
        local / "npm-cache",
        local / "pnpm-cache",
    ):
        removed += _remove_contents(cache, local)
    for diagnostic_cache in (
        roaming / "Tencent" / "xwechat" / "log",
        roaming / "Tencent" / "xwechat" / "crashinfo",
    ):
        removed += _remove_contents(diagnostic_cache, roaming)

    cutoff = (now or time.time()) - 7 * 24 * 60 * 60
    temp = Path(tempfile.gettempdir())
    if _is_relative_to(temp, local):
        for child in temp.iterdir():
            try:
                if child.stat().st_mtime >= cutoff:
                    continue
                if child.is_dir() and not child.is_symlink():
                    size = sum(
                        item.stat().st_size
                        for item in child.rglob("*")
                        if item.is_file()
                    )
                    shutil.rmtree(child, ignore_errors=True)
                else:
                    size = child.stat().st_size
                    child.unlink(missing_ok=True)
                if not child.exists():
                    removed += size
            except OSError:
                continue

    after = shutil.disk_usage(os.environ.get("SystemDrive", "C:") + "\\").free
    return StorageMaintenance(volume.free, after, removed)
