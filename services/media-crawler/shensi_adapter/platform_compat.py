"""Cross-platform OS primitives for Shensi desktop Sidecar (POSIX + Windows)."""

from __future__ import annotations

import errno
import os
import stat
import subprocess
import sys
from pathlib import Path

if os.name == "nt":
    import ctypes
    import msvcrt
else:
    import fcntl


def is_windows() -> bool:
    return os.name == "nt" or sys.platform == "win32"


def fchmod_if_supported(descriptor: int, mode: int) -> None:
    if hasattr(os, "fchmod"):
        os.fchmod(descriptor, mode)


def chmod_if_posix(path: Path, mode: int) -> None:
    if not is_windows():
        os.chmod(path, mode)


def fsync_directory(directory: Path) -> None:
    if is_windows():
        return
    flags = os.O_RDONLY
    if hasattr(os, "O_CLOEXEC"):
        flags |= os.O_CLOEXEC
    if hasattr(os, "O_DIRECTORY"):
        flags |= os.O_DIRECTORY
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    descriptor = os.open(directory, flags)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def lock_file(descriptor: int, *, blocking: bool) -> None:
    if is_windows():
        os.lseek(descriptor, 0, os.SEEK_SET)
        mode = msvcrt.LK_LOCK if blocking else msvcrt.LK_NBLCK
        try:
            msvcrt.locking(descriptor, mode, 1)
        except OSError as error:
            if not blocking:
                raise OSError(errno.EAGAIN, "Resource temporarily unavailable") from error
            raise
    else:
        flag = fcntl.LOCK_EX if blocking else (fcntl.LOCK_EX | fcntl.LOCK_NB)
        fcntl.flock(descriptor, flag)


def unlock_file(descriptor: int) -> None:
    if is_windows():
        try:
            os.lseek(descriptor, 0, os.SEEK_SET)
            msvcrt.locking(descriptor, msvcrt.LK_UNLCK, 1)
        except OSError:
            pass
    else:
        fcntl.flock(descriptor, fcntl.LOCK_UN)


def assert_owner_only_file(metadata: os.stat_result, *, exact_mode: int | None = None, label: str = "file") -> None:
    if not stat.S_ISREG(metadata.st_mode):
        raise RuntimeError(f"{label} must be a regular file")
    if is_windows():
        return
    if metadata.st_mode & 0o077 or metadata.st_uid != os.getuid():
        raise RuntimeError(f"{label} must be owner-only")
    if exact_mode is not None and stat.S_IMODE(metadata.st_mode) != exact_mode:
        raise RuntimeError(f"{label} must have mode {exact_mode:04o}")


def assert_owner_only_dir(metadata: os.stat_result, *, label: str = "directory") -> None:
    if not stat.S_ISDIR(metadata.st_mode):
        raise RuntimeError(f"{label} must be a directory")
    if is_windows():
        return
    if stat.S_IMODE(metadata.st_mode) != 0o700:
        raise RuntimeError(f"{label} must have mode 0700")
    if metadata.st_uid != os.getuid():
        raise RuntimeError(f"{label} must be owned by the current user")


def windows_process_alive(pid: int) -> bool:
    if pid <= 0 or not is_windows():
        return False
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    STILL_ACTIVE = 259
    kernel32 = ctypes.windll.kernel32
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return False
    try:
        exit_code = ctypes.c_ulong(0)
        if not kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
            return True
        return exit_code.value == STILL_ACTIVE
    finally:
        kernel32.CloseHandle(handle)


def terminate_windows_process_tree(pid: int, *, force: bool = False) -> None:
    if pid <= 0 or not is_windows():
        return
    args = ["taskkill.exe", "/PID", str(int(pid)), "/T"]
    if force:
        args.append("/F")
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        subprocess.run(
            args,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=5,
            check=False,
            creationflags=creationflags,
        )
    except OSError:
        pass
