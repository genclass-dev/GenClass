# Database spans for a DB-API 2.0 connection (PEP 249): `genclass.instrument_dbapi(connection, system)` returns a
# wrapper whose cursors make a span for each execute and executemany.
#
# Invariants:
# - Every call goes to the real connection or cursor with the app's own arguments, and its result or exception is
#   passed on unchanged (a cursor's execute that returns the cursor itself returns the wrapper, so chained calls stay
#   traced). Attributes are read and set on the real object; the wrappers report its class for isinstance.
# - The one thing the wrappers cannot pass for: a driver function written in C that checks the real type of a
#   connection or cursor it is given (sqlite3's Connection.backup, psycopg2's extensions.register_type,
#   extras.register_uuid, extras.register_default_json, extensions.quote_ident, sql.Composable.as_string) raises
#   TypeError with one. `__wrapped__` is the real object for those calls (README "Database spans").
# - A span is made only inside a trace (a span is open in the context).
# - The span carries the statement without its literals (the collector does the same again), the system's name, the
#   statement's first word and the rows the cursor reports. Never the parameters.
# - A statement is shaped once: the shapes of the last SHAPES_MAX statements of at most SHAPED_MAX characters are kept,
#   in memory only.
# - Without an active client the connection is returned as it is, and so is one whose methods are async.

from __future__ import annotations

from typing import Any, Callable, Dict, Optional, Tuple

from . import _state
from ._scrub import scrub, scrub_name
from ._trace import current_span
from ._util import one_line, sql_op, sql_shape

_TRACED = ("execute", "executemany", "executescript")
SHAPES_MAX = 500
SHAPED_MAX = 4000
#: (a statement, whether double quotes hold text in it) -> (its shape, its first word).
_shapes: Dict[Tuple[Any, bool], Tuple[str, str]] = {}
#: Systems whose double quotes hold text, not a name.
_MYSQL = ("mysql", "mariadb")


def _statement(args: Any, kwargs: Any) -> Any:
    """The statement of an execute call, given first or by one of the names drivers use."""
    if args:
        return args[0]
    for name in ("operation", "query", "sql", "statement", "sql_script"):
        if name in kwargs:
            return kwargs[name]
    return None


def _shape(statement: Any, mysql: bool) -> Tuple[str, str]:
    """A statement's shape ("query" for what is not text) and its first word."""
    key = (statement, mysql) if type(statement) in (str, bytes) and len(statement) <= SHAPED_MAX else None
    found = _shapes.get(key) if key is not None else None
    if found is None:
        shaped = scrub(sql_shape(statement, mysql))
        found = (shaped or "query", sql_op(shaped))
        if key is not None:
            if len(_shapes) >= SHAPES_MAX:
                _shapes.clear()
            _shapes[key] = found
    return found


def _rows(cursor: Any) -> Optional[int]:
    try:
        n = getattr(cursor, "rowcount", None)
        return n if isinstance(n, int) and not isinstance(n, bool) and n >= 0 else None
    except Exception:
        return None


def _traced(system: str, statement: Any, call: Callable[[], Any], rows_of: Callable[[Any], Any]) -> Any:
    span = None
    try:
        client = _state.active()
        parent = current_span() if client is not None else None
        if parent is not None:
            shaped, op = _shape(statement, system in _MYSQL)
            span = client.tracer.start(shaped, "client", "db", parent=parent)
            # already cut as set_attrs cuts them
            span.attrs.update({"db": system, "db.query": shaped})
            if op:
                span.attrs["db.op"] = op
    except Exception:
        span = None
    try:
        result = call()
    except BaseException as exc:
        if span is not None:
            try:
                span.fail(exc)
                span.end()
            except Exception:
                pass
        raise
    if span is not None:
        try:
            rows = _rows(rows_of(result))
            if rows is not None:
                span.set_attrs(rows=rows)
            span.end()
        except Exception:
            pass
    return result


class TracedCursor:
    """A DB-API cursor whose execute and executemany make database spans."""

    __slots__ = ("_genclass_cursor", "_genclass_system")

    def __init__(self, cursor: Any, system: str) -> None:
        object.__setattr__(self, "_genclass_cursor", cursor)
        object.__setattr__(self, "_genclass_system", system)

    @property  # type: ignore[misc]
    def __class__(self) -> Any:  # noqa: D105
        return self._genclass_cursor.__class__

    @property
    def __wrapped__(self) -> Any:
        """The real cursor, for a driver function that checks its type in C (its calls make no span)."""
        return self._genclass_cursor

    def __getattr__(self, name: str) -> Any:
        real = self._genclass_cursor
        value = getattr(real, name)
        if name in _TRACED and callable(value):
            system = self._genclass_system
            me = self

            def run(*args: Any, **kwargs: Any) -> Any:
                def call() -> Any:
                    out = value(*args, **kwargs)
                    return me if out is real else out

                return _traced(system, _statement(args, kwargs), call, lambda _result: real)

            try:
                run.__name__ = name
                run.__doc__ = getattr(value, "__doc__", None)
            except Exception:
                pass
            return run
        return value

    def __setattr__(self, name: str, value: Any) -> None:
        setattr(self._genclass_cursor, name, value)

    def __delattr__(self, name: str) -> None:
        delattr(self._genclass_cursor, name)

    def __iter__(self) -> Any:
        return iter(self._genclass_cursor)

    def __next__(self) -> Any:
        return next(self._genclass_cursor)

    def __enter__(self) -> Any:
        out = self._genclass_cursor.__enter__()
        return self if out is self._genclass_cursor else out

    def __exit__(self, *exc: Any) -> Any:
        return self._genclass_cursor.__exit__(*exc)

    def __repr__(self) -> str:
        return repr(self._genclass_cursor)


class TracedConnection:
    """A DB-API connection whose cursors (and execute shortcuts, where the driver has them) make database spans."""

    __slots__ = ("_genclass_conn", "_genclass_system")

    def __init__(self, connection: Any, system: str) -> None:
        object.__setattr__(self, "_genclass_conn", connection)
        object.__setattr__(self, "_genclass_system", system)

    @property  # type: ignore[misc]
    def __class__(self) -> Any:  # noqa: D105
        return self._genclass_conn.__class__

    @property
    def __wrapped__(self) -> Any:
        """
        The real connection, for a driver function that checks its type in C: sqlite3's `backup(target)`, psycopg2's
        `register_type(oid, conn)`, `register_uuid(conn_or_curs=conn)`, `quote_ident(s, conn)`, `as_string(conn)`.
        What runs on it directly makes no span.
        """
        return self._genclass_conn

    def cursor(self, *args: Any, **kwargs: Any) -> Any:
        real = self._genclass_conn.cursor(*args, **kwargs)
        return TracedCursor(real, self._genclass_system)

    def __getattr__(self, name: str) -> Any:
        value = getattr(self._genclass_conn, name)
        if name in _TRACED and callable(value):
            system = self._genclass_system

            def run(*args: Any, **kwargs: Any) -> Any:
                return _traced(system, _statement(args, kwargs), lambda: value(*args, **kwargs), lambda result: result)

            try:
                run.__name__ = name
                run.__doc__ = getattr(value, "__doc__", None)
            except Exception:
                pass
            return run
        return value

    def __setattr__(self, name: str, value: Any) -> None:
        setattr(self._genclass_conn, name, value)

    def __delattr__(self, name: str) -> None:
        delattr(self._genclass_conn, name)

    def __enter__(self) -> Any:
        out = self._genclass_conn.__enter__()
        return self if out is self._genclass_conn else out

    def __exit__(self, *exc: Any) -> Any:
        return self._genclass_conn.__exit__(*exc)

    def __repr__(self) -> str:
        return repr(self._genclass_conn)


def instrument(connection: Any, system: Any) -> Any:
    """The connection wrapped for database spans; the connection itself when no client is active or it is None."""
    try:
        if connection is None or _state.active() is None:
            return connection
        if type(connection) is TracedConnection:
            return connection
        if hasattr(type(connection), "__aenter__"):
            # an async driver's cursors are awaited; the wrappers are not made for that
            return connection
        name = scrub_name(one_line(system, 40).lower()) or "sql"
        return TracedConnection(connection, name)
    except Exception:
        return connection
