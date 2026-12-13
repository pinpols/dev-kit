"""Subprocess execution without a shell and without process leaks."""
from __future__ import annotations

import os
import signal
import subprocess
import threading
import time
from dataclasses import dataclass, field

_ACTIVE_LOCK = threading.Lock()
_ACTIVE_PROCS: set[subprocess.Popen] = set()


def terminate_active() -> None:
    """Terminate child process groups started by this process (Ctrl-C path)."""
    with _ACTIVE_LOCK:
        procs = list(_ACTIVE_PROCS)
    for proc in procs:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass


@dataclass
class ProcessResult:
    argv: list[str]
    exit_code: int | None
    stdout: bytes = b""
    stderr: bytes = b""
    elapsed_ms: int = 0
    timed_out: bool = False
    error: str = ""
    env_keys: list[str] = field(default_factory=list)

    @property
    def stderr_text(self) -> str:
        return self.stderr.decode("utf-8", "replace")


def run_process(
    argv: list[str],
    *,
    timeout: float,
    cwd: str | os.PathLike | None = None,
    env: dict[str, str] | None = None,
) -> ProcessResult:
    """Run ``argv`` in a new process group, killing the whole group on timeout.

    The scanner may spawn child processes; killing only the parent would leave
    children behind.  No shell is involved, so arguments stay as an array.
    """
    started = time.monotonic()
    try:
        proc = subprocess.Popen(
            argv,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=cwd,
            env=env,
            stdin=subprocess.DEVNULL,
            start_new_session=True,
        )
    except FileNotFoundError as exc:
        return ProcessResult(
            argv=argv,
            exit_code=None,
            elapsed_ms=int((time.monotonic() - started) * 1000),
            error=str(exc),
        )
    except OSError as exc:
        return ProcessResult(
            argv=argv,
            exit_code=None,
            elapsed_ms=int((time.monotonic() - started) * 1000),
            error=str(exc),
        )

    with _ACTIVE_LOCK:
        _ACTIVE_PROCS.add(proc)
    timed_out = False
    try:
        stdout, stderr = proc.communicate(timeout=max(0.1, timeout))
    except KeyboardInterrupt:
        terminate_active()
        proc.communicate()
        raise
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except OSError:
            pass
        try:
            stdout, stderr = proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                pass
            stdout, stderr = proc.communicate(timeout=5)
    finally:
        with _ACTIVE_LOCK:
            _ACTIVE_PROCS.discard(proc)
    elapsed_ms = int((time.monotonic() - started) * 1000)
    return ProcessResult(
        argv=argv,
        exit_code=None if timed_out else proc.returncode,
        stdout=stdout or b"",
        stderr=stderr or b"",
        elapsed_ms=elapsed_ms,
        timed_out=timed_out,
    )
