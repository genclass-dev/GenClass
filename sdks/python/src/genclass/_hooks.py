# Automatic capture of exceptions nobody caught: sys.excepthook, threading.excepthook and an asyncio loop's exception
# handler.
#
# Invariants:
# - Hooks are chained, never replaced: the hook that was in place before (Python's own by default) is always called,
#   with the same arguments, and what it does (printing the traceback, exiting) is unchanged. What it raises goes on.
# - Only Exception subclasses are reported: KeyboardInterrupt, SystemExit and asyncio's CancelledError are not.
# - An exception that ends the main thread is queued first, the previous hook prints it, then the hook waits for it to
#   be sent; that wait and the atexit flush share EXIT_FLUSH_SECONDS in all, so the process ends with it sent or
#   given up. The hook waits only when the process is ending: not in the interactive interpreter (or under -i), and
#   not when it is called from another thread; then the exception is only queued.
# - On close, a hook still installed by us is put back to the previous one; a hook that someone wrapped after us stays,
#   and ours then only passes calls on.

from __future__ import annotations

import sys
import threading
import weakref
from typing import Any, Callable, List, Optional, Tuple

#: Seconds an uncaught exception that ends the process waits to be sent.
EXIT_FLUSH_SECONDS = 2.0


def process_ends() -> bool:
    """
    Whether sys.excepthook is being called for an exception that ends the process: in the main thread of a program
    that is not interactive. In the interactive interpreter (or under -i) the session goes on, and a call from another
    thread does not end the process.
    """
    try:
        if threading.current_thread() is not threading.main_thread():
            return False
        return not (getattr(sys.flags, "interactive", 0) or hasattr(sys, "ps1"))
    except Exception:
        return False


class Hooks:
    """The hooks one client installed."""

    def __init__(self, client: Any) -> None:
        self._client = client
        self.on = False
        self._sys_prev: Optional[Callable[..., Any]] = None
        self._sys_fn: Optional[Callable[..., Any]] = None
        self._thread_prev: Optional[Callable[..., Any]] = None
        self._thread_fn: Optional[Callable[..., Any]] = None
        self._loops: List[Tuple["weakref.ref[Any]", Callable[..., Any], Optional[Callable[..., Any]]]] = []

    def install(self) -> None:
        if self.on:
            return
        self.on = True
        client = self._client
        prev = sys.excepthook
        self._sys_prev = prev

        def genclass_excepthook(exc_type: Any, exc: Any, tb: Any) -> Any:
            reported = False
            try:
                if self.on and client.active and isinstance(exc, Exception):
                    reported = client.capture_exception(exc, handled=False, _tb=tb)
            except Exception:
                reported = False
            try:
                return prev(exc_type, exc, tb)
            finally:
                if reported and process_ends():
                    try:
                        client.flush_at_exit()
                    except Exception:
                        pass

        self._sys_fn = genclass_excepthook
        sys.excepthook = genclass_excepthook

        if hasattr(threading, "excepthook"):
            thread_prev = threading.excepthook
            self._thread_prev = thread_prev

            def genclass_threading_excepthook(args: Any) -> Any:
                try:
                    exc = getattr(args, "exc_value", None)
                    if self.on and client.active and isinstance(exc, Exception):
                        client.capture_exception(exc, handled=False, _tb=getattr(args, "exc_traceback", None))
                except Exception:
                    pass
                return thread_prev(args)

            self._thread_fn = genclass_threading_excepthook
            threading.excepthook = genclass_threading_excepthook

    def install_asyncio(self, loop: Any = None) -> bool:
        """Chains the loop's exception handler (the running loop when none is given). False when there is no loop."""
        try:
            if loop is None:
                import asyncio

                try:
                    loop = asyncio.get_running_loop()
                except RuntimeError:
                    return False
            prev = loop.get_exception_handler()
            if getattr(prev, "_genclass_client", None) is self._client:
                return True
            client = self._client

            def genclass_asyncio_handler(the_loop: Any, context: Any) -> Any:
                try:
                    exc = context.get("exception") if isinstance(context, dict) else None
                    if self.on and client.active and isinstance(exc, Exception):
                        client.capture_exception(exc, handled=False)
                except Exception:
                    pass
                if prev is not None:
                    return prev(the_loop, context)
                return the_loop.default_exception_handler(context)

            genclass_asyncio_handler._genclass_client = client  # type: ignore[attr-defined]
            loop.set_exception_handler(genclass_asyncio_handler)
            self._loops = [entry for entry in self._loops if entry[0]() is not None][:100]
            self._loops.append((weakref.ref(loop), genclass_asyncio_handler, prev))
            return True
        except Exception:
            return False

    def uninstall(self) -> None:
        if not self.on:
            return
        self.on = False
        try:
            if self._sys_fn is not None and sys.excepthook is self._sys_fn:
                sys.excepthook = self._sys_prev  # type: ignore[assignment]
        except Exception:
            pass
        try:
            if self._thread_fn is not None and threading.excepthook is self._thread_fn:
                threading.excepthook = self._thread_prev  # type: ignore[assignment]
        except Exception:
            pass
        for ref, handler, prev in self._loops:
            try:
                loop = ref()
                if loop is not None and not loop.is_closed() and loop.get_exception_handler() is handler:
                    loop.set_exception_handler(prev)
            except Exception:
                pass
        self._loops = []
