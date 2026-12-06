# Stack frames as the protocol reports them, from a traceback or from a live stack.
#
# Invariants:
# - Of a frame only the function's name, the file and the line are read. Never its local variables (`f_locals` is
#   not touched), never a source line (`linecache` is not used).
# - Order: the caller first, the frame that raised last (the protocol's order). The last FRAMES_MAX frames are kept.
# - A file is reported relative to site-packages, to the standard library, to the working directory (as it was when
#   the client was made) or to an entry of sys.path, in that order; else its last two parts. So a home directory's
#   name leaves the machine only when it is part of one of those relative paths.
# - `app` is true for a file outside site-packages and outside the standard library.
# - The SDK's own frames are left out.

from __future__ import annotations

import os
import sys
import sysconfig
from collections import deque
from types import CodeType, FrameType, TracebackType
from typing import Any, Deque, Dict, List, Optional, Tuple

FRAMES_MAX = 50
_WALK_MAX = 5000
_CACHE_MAX = 4000

_SDK_DIR = os.path.dirname(os.path.abspath(__file__)).replace("\\", "/") + "/"


def _norm(path: str) -> str:
    return path.replace("\\", "/").rstrip("/")


def _stdlib_dirs() -> List[str]:
    out: List[str] = []
    try:
        paths = sysconfig.get_paths()
        for name in ("stdlib", "platstdlib"):
            value = paths.get(name)
            if value:
                out.append(_norm(value))
    except Exception:
        pass
    try:
        out.append(_norm(os.path.dirname(os.__file__)))
    except Exception:
        pass
    seen: List[str] = []
    for d in out:
        for candidate in (d, _norm(os.path.realpath(d))):
            if candidate and candidate not in seen:
                seen.append(candidate)
    return seen


class Paths:
    """Where files stand on this machine: read once, when the client is made."""

    def __init__(self, cwd: Optional[str] = None) -> None:
        try:
            self.cwd = _norm(cwd if cwd is not None else os.getcwd())
        except Exception:
            self.cwd = ""
        self.stdlib = _stdlib_dirs()
        self._cache: Dict[str, Tuple[str, bool]] = {}

    def file(self, filename: Any) -> Tuple[str, bool]:
        """A code object's file as it is reported, and whether it is the app's own code."""
        if not isinstance(filename, str) or not filename:
            return "", False
        hit = self._cache.get(filename)
        if hit is not None:
            return hit
        try:
            out = self._file(filename)
        except Exception:
            out = (_norm(filename).rsplit("/", 1)[-1][:120], True)
        if len(self._cache) >= _CACHE_MAX:
            self._cache.clear()
        self._cache[filename] = out
        return out

    def _file(self, filename: str) -> Tuple[str, bool]:
        if filename.startswith("<"):
            # "<stdin>", "<string>" are the app's; "<frozen importlib._bootstrap>" is the interpreter's
            return filename[:120], not filename.startswith("<frozen")
        path = _norm(filename)
        for candidate in self._candidates(filename, path):
            for marker in ("/site-packages/", "/dist-packages/"):
                i = candidate.rfind(marker)
                if i >= 0:
                    return candidate[i + len(marker) :][:120], False
            for std in self.stdlib:
                if candidate.startswith(std + "/"):
                    return candidate[len(std) + 1 :][:120], False
            if self.cwd and candidate.startswith(self.cwd + "/"):
                return candidate[len(self.cwd) + 1 :][:120], True
            if not os.path.isabs(candidate) and not (len(candidate) > 1 and candidate[1] == ":"):
                # a relative file is relative to the working directory the code was started in
                return candidate.lstrip("./")[:120] or candidate[:120], True
            best = ""
            for entry in sys.path:
                if not isinstance(entry, str) or not entry:
                    continue
                root = _norm(entry)
                if len(root) > len(best) and candidate.startswith(root + "/"):
                    best = root
            if best:
                return candidate[len(best) + 1 :][:120], True
        return "/".join(path.split("/")[-2:])[:120], True

    @staticmethod
    def _candidates(filename: str, path: str) -> List[str]:
        """The path as the code names it, then with its links resolved (a temporary folder is often a link)."""
        out = [path]
        try:
            real = _norm(os.path.realpath(filename))
            if real and real != path:
                out.append(real)
        except Exception:
            pass
        return out


def _frame(paths: Paths, code: CodeType, line: Optional[int]) -> Dict[str, Any]:
    name = getattr(code, "co_qualname", None) or code.co_name
    file, app = paths.file(code.co_filename)
    out: Dict[str, Any] = {"fn": str(name)[:100]}
    if file:
        out["file"] = file
    if isinstance(line, int) and line > 0:
        out["line"] = line
    if app:
        out["app"] = True
    return out


def _is_sdk(code: CodeType) -> bool:
    try:
        return code.co_filename.replace("\\", "/").startswith(_SDK_DIR)
    except Exception:
        return False


def from_traceback(paths: Paths, tb: Optional[TracebackType]) -> List[Dict[str, Any]]:
    """The frames of a traceback: the caller first, the frame that raised last; at most the last FRAMES_MAX."""
    kept: Deque[Tuple[CodeType, Optional[int]]] = deque(maxlen=FRAMES_MAX)
    walked = 0
    while tb is not None and walked < _WALK_MAX:
        walked += 1
        code = tb.tb_frame.f_code
        if not _is_sdk(code):
            kept.append((code, tb.tb_lineno))
        tb = tb.tb_next
    return [_frame(paths, code, line) for code, line in kept]


def from_stack(paths: Paths, frame: Optional[FrameType]) -> List[Dict[str, Any]]:
    """The frames of a live stack from its innermost frame: the caller first, the innermost last."""
    inner_first: List[Tuple[CodeType, Optional[int]]] = []
    walked = 0
    while frame is not None and walked < _WALK_MAX:
        walked += 1
        code = frame.f_code
        if not _is_sdk(code) and len(inner_first) < FRAMES_MAX:
            inner_first.append((code, frame.f_lineno))
        frame = frame.f_back
    inner_first.reverse()
    return [_frame(paths, code, line) for code, line in inner_first]


def from_coroutine(paths: Paths, coro: Any) -> List[Dict[str, Any]]:
    """
    Where a suspended coroutine waits: its own frame first, then the frame of each coroutine it awaits, the
    innermost last.
    """
    kept: List[Tuple[CodeType, Optional[int]]] = []
    seen = 0
    while coro is not None and seen < 200:
        seen += 1
        frame = getattr(coro, "cr_frame", None) or getattr(coro, "gi_frame", None) or getattr(coro, "ag_frame", None)
        if frame is not None:
            code = frame.f_code
            if not _is_sdk(code):
                kept.append((code, frame.f_lineno))
        coro = getattr(coro, "cr_await", None) or getattr(coro, "gi_yieldfrom", None) or getattr(coro, "ag_await", None)
    return [_frame(paths, code, line) for code, line in kept[-FRAMES_MAX:]]
