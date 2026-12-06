# `@genclass.monitor(slug, ...)`: check-ins around each run of a scheduled job, for sync and async functions.
#
# Invariants:
# - The function is called with its own arguments and its result or exception is passed on unchanged.
# - Each run reports "in_progress" (with the schedule, so the monitor is created or updated), then "ok" or "error"
#   with the run's duration and the same id. A run that raised counts as "error", except SystemExit with code 0 or
#   None, which is a normal end.
# - Without an active client the function runs alone.

from __future__ import annotations

import functools
import inspect
from typing import Any, Callable, Optional, TypeVar

from . import _state
from ._client import monitor_config

F = TypeVar("F", bound=Callable[..., Any])


def _failed(exc: Optional[BaseException]) -> bool:
    if exc is None:
        return False
    if isinstance(exc, SystemExit):
        return exc.code not in (None, 0)
    return True


class _Run:
    __slots__ = ("client", "id", "t0", "slug")

    def __init__(self, client: Any, slug: str, run_id: Optional[str], t0: float) -> None:
        self.client = client
        self.slug = slug
        self.id = run_id
        self.t0 = t0


def _start(slug: str, config: Any) -> Optional[_Run]:
    try:
        client = _state.active()
        if client is None:
            return None
        run_id = client.check_in(slug, "in_progress", config=config)
        return _Run(client, slug, run_id or None, client.clock.monotonic())
    except Exception:
        return None


def _stop(run: Optional[_Run], exc: Optional[BaseException]) -> None:
    if run is None:
        return
    try:
        ms = max(0.0, (run.client.clock.monotonic() - run.t0) * 1000.0)
        run.client.check_in(run.slug, "error" if _failed(exc) else "ok", id=run.id, ms=ms)
    except Exception:
        pass


def monitor(
    slug: str,
    schedule: Any = None,
    margin_min: Optional[int] = None,
    max_runtime_min: Optional[int] = None,
    timezone: Optional[str] = None,
) -> Callable[[F], F]:
    """
    A decorator that reports each run of a scheduled job. `schedule` is a crontab text ("0 3 * * *") or a pair such
    as (15, "minute"); `margin_min` is how late a start may be, `max_runtime_min` how long a run may take.
    """
    try:
        config = monitor_config(None, schedule, margin_min, max_runtime_min, timezone)
    except Exception:
        config = None

    def decorate(fn: F) -> F:
        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def run_async(*args: Any, **kwargs: Any) -> Any:
                run = _start(slug, config)
                try:
                    result = await fn(*args, **kwargs)
                except BaseException as exc:
                    _stop(run, exc)
                    raise
                _stop(run, None)
                return result

            return run_async  # type: ignore[return-value]

        @functools.wraps(fn)
        def run_sync(*args: Any, **kwargs: Any) -> Any:
            run = _start(slug, config)
            try:
                result = fn(*args, **kwargs)
            except BaseException as exc:
                _stop(run, exc)
                raise
            _stop(run, None)
            return result

        return run_sync  # type: ignore[return-value]

    return decorate
