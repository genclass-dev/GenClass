# The GenClass SDK for Python: errors, traces, logs, metrics and job check-ins from a Python app, sent to a GenClass
# collector in `genclass-ingest/1` (docs/platform/PROTOCOL.md). Standard library only.
#
# Invariants:
# - The SDK never changes what the app does and never raises into it, with one exception the app opts into:
#   instrument_dbapi returns a stand-in for the connection, which a driver function that checks the real type in C
#   refuses (`conn.__wrapped__` is the real one; genclass._dbapi). Every function here returns at once and does
#   nothing while no client is installed or the installed one is inert (no key, enabled=False).
# - Hooks are chained, never replaced; patches call the original; a failing collector costs dropped records only.
# - Sending happens in one daemon thread; nothing here waits on the network, except flush() and close(), whose wait is
#   bounded by their timeout.

from __future__ import annotations

from typing import Any, Mapping, Optional, Sequence

from . import _dbapi, _http, _state
from ._client import Client
from ._cron import monitor
from ._hosts import HostRule, is_private_host
from ._logging import logging_handler
from ._server import set_route
from ._trace import Span, SpanScope, current_span, format_traceparent, parse_traceparent
from ._version import SDK, VERSION

__version__ = VERSION

__all__ = [
    "Client",
    "Span",
    "SDK",
    "VERSION",
    "capture_exception",
    "check_in",
    "close",
    "count",
    "current_span",
    "distribution",
    "flush",
    "format_traceparent",
    "gauge",
    "get_client",
    "init",
    "install_asyncio",
    "instrument_dbapi",
    "instrument_http",
    "is_private_host",
    "log",
    "logging_handler",
    "monitor",
    "parse_traceparent",
    "set_route",
    "span",
    "traceparent",
]

def init(
    key: Optional[str] = None,
    endpoint: Optional[str] = None,
    service: Optional[str] = None,
    release: Optional[str] = None,
    environment: Optional[str] = None,
    enabled: bool = True,
    debug: bool = False,
    flush_seconds: float = 5,
    traces_sample_rate: float = 0.2,
    propagate_to: Optional[Sequence[HostRule]] = None,
    server_timing: bool = True,
    checks: bool = True,
) -> Client:
    """
    Starts reporting. key, endpoint, service, release and environment fall back to GENCLASS_KEY, GENCLASS_ENDPOINT,
    GENCLASS_SERVICE, GENCLASS_RELEASE and GENCLASS_ENVIRONMENT; the other options have no environment variable. The
    endpoint defaults to https://genclass.dev/api (records go to <endpoint>/v1/ingest). Without a key the client is
    inert. Chains sys.excepthook, threading.excepthook and the running asyncio loop's handler, and flushes at exit
    (waiting at most 2 s). Returns the client: client.flush(timeout), client.close().
    """
    try:
        client = Client(
            key=key,
            endpoint=endpoint,
            service=service,
            release=release,
            environment=environment,
            enabled=enabled,
            debug=debug,
            flush_seconds=flush_seconds,
            traces_sample_rate=traces_sample_rate,
            propagate_to=propagate_to,
            server_timing=server_timing,
            checks=checks,
        )
    except Exception:
        client = Client(enabled=False)
    return client.install()


def get_client() -> Optional[Client]:
    """The installed client, or None."""
    current = _state.current
    return current if isinstance(current, Client) else None


def flush(timeout: float = 2.0) -> bool:
    """Sends what the installed client holds, waiting at most `timeout` seconds. True when nothing is left."""
    client = get_client()
    return client.flush(timeout) if client is not None else True


def close(timeout: float = 2.0) -> None:
    """Sends what is held (waiting at most `timeout` seconds) and stops: hooks and patches are undone."""
    client = get_client()
    if client is not None:
        client.close(timeout)


def capture_exception(
    exc: Optional[BaseException] = None,
    handled: bool = True,
    level: str = "error",
    route: Optional[str] = None,
    fingerprint: Optional[Sequence[str]] = None,
) -> bool:
    """Reports an exception, the one being handled when `exc` is None. True when it was queued."""
    client = _state.active()
    if client is None:
        return False
    try:
        return bool(client.capture_exception(exc, handled=handled, level=level, route=route, fingerprint=fingerprint))
    except Exception:
        return False


def install_asyncio(loop: Any = None) -> bool:
    """Chains the asyncio exception handler of `loop`, the running loop when None. False when there is none."""
    client = _state.active()
    if client is None:
        return False
    try:
        return bool(client.install_asyncio(loop))
    except Exception:
        return False


def span(name: str, op: Optional[str] = None, **attrs: Any) -> SpanScope:
    """
    A span around a block (`with genclass.span("charge"):`, also `async with`) or around each call of a function
    (`@genclass.span("charge")`, sync or async). Attributes the collector keeps: method, route, status, host, db,
    db.op, db.query, db.name, rows, msg.system, msg.dest, rpc.system, rpc.method, error, bytes, cache, fn, retry, cold.
    """
    return SpanScope(name, op, attrs)


def traceparent() -> Optional[str]:
    """The span open in this context as a `traceparent` value, for a request the app sends itself; None outside a trace."""
    current = current_span()
    return current.traceparent() if current is not None else None


def instrument_http() -> bool:
    """
    Client spans for outgoing requests made with http.client (and so urllib, urllib3 and requests), with a
    `traceparent` header for the hosts `propagate_to` allows. Undone by close(). False when no client reports.
    """
    client = _state.active()
    if client is None:
        return False
    try:
        if _http.install():
            client.http_on = True
            return True
    except Exception:
        pass
    return False


def instrument_dbapi(connection: Any, system: str) -> Any:
    """
    A stand-in for a DB-API connection whose cursors make database spans (system: "postgresql", "mysql", "sqlite"...).
    It passes isinstance, but a driver function written in C that checks the connection's real type (sqlite3's
    backup, psycopg2's register_type, register_uuid, quote_ident, as_string) raises TypeError with it: give those
    `conn.__wrapped__`, the real connection (a cursor has `__wrapped__` too).
    """
    return _dbapi.instrument(connection, system)


def log(level: Any, message: Any, **attrs: Any) -> bool:
    """One log line with the trace and span open here; at most 16 attributes. True when it was queued."""
    client = _state.active()
    if client is None:
        return False
    return bool(client.log(level, message, attrs))


def count(name: str, value: float = 1, unit: Optional[str] = None, tags: Optional[Mapping[str, Any]] = None) -> bool:
    """Adds to a counter; points with the same name, unit and tags are summed until the next send."""
    client = _state.active()
    return bool(client.metric("counter", name, value, unit, tags)) if client is not None else False


def gauge(name: str, value: float, unit: Optional[str] = None, tags: Optional[Mapping[str, Any]] = None) -> bool:
    """Sets a gauge; the last value per name, unit and tags is sent."""
    client = _state.active()
    return bool(client.metric("gauge", name, value, unit, tags)) if client is not None else False


def distribution(name: str, value: float, unit: Optional[str] = None, tags: Optional[Mapping[str, Any]] = None) -> bool:
    """Records one value of a distribution (a duration, a size); every point is sent."""
    client = _state.active()
    return bool(client.metric("distribution", name, value, unit, tags)) if client is not None else False


def check_in(slug: str, status: str, id: Optional[str] = None, ms: Optional[float] = None, config: Optional[Mapping[str, Any]] = None) -> Optional[str]:
    """
    Reports a scheduled job: status "in_progress" when it starts, then "ok" or "error" with the same id. Returns that
    id (a new one for a start without one), or None when nothing was sent.
    """
    client = _state.active()
    if client is None:
        return None
    return client.check_in(slug, status, id=id, ms=ms, config=config)
