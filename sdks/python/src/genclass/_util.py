# Shared pieces of the SDK: the clock, the id source, the re-entry check of a lock, and the cuts made to a record's
# values before it is queued.
#
# Invariants:
# - Every function here is pure apart from Clock, Ids and the check `reentry_check` returns, takes any input, and never
#   raises.
# - The cuts mirror what the collector keeps (docs/platform/PROTOCOL.md section 4), so less leaves the app: a route is
#   a path with no host, query or fragment and with `:id` for a part that names one thing; a database statement has
#   no literals; text and lists have a length limit. The collector cleans every record again.
# - Every pattern has bounded repeats and runs on text of at most TEXT_MAX characters.

from __future__ import annotations

import math
import os
import re
import sys
import time
import uuid
from typing import Any, Callable, Dict, Mapping, Optional

TEXT_MAX = 2000
MESSAGE_MAX = 300
LOG_BODY_MAX = 1000
NAME_MAX = 120
ATTRS_MAX = 16
TAGS_MAX = 8

LEVELS = ("fatal", "error", "warning", "info", "debug", "trace")
_LEVEL_ALIASES = {"warn": "warning", "critical": "fatal", "err": "error", "log": "info", "notice": "info", "exception": "error"}

# The span attributes the collector keeps (model.ts SPAN_ATTRS). Any other name is dropped before it is queued.
SPAN_ATTRS = frozenset(
    [
        "method",
        "route",
        "status",
        "host",
        "db",
        "db.op",
        "db.query",
        "db.name",
        "rows",
        "msg.system",
        "msg.dest",
        "rpc.system",
        "rpc.method",
        "error",
        "bytes",
        "cache",
        "fn",
        "retry",
        "cold",
    ]
)


class Clock:
    """The time source of a client: wall time for a record's `ts`, a monotonic time for durations and waits."""

    def time(self) -> float:
        """Seconds since the epoch."""
        return time.time()

    def monotonic(self) -> float:
        """Seconds on a clock that never goes back."""
        return time.monotonic()


class Ids:
    """The source of trace ids (32 hex characters) and span ids (16 hex characters), never all zeros."""

    def trace_id(self) -> str:
        return uuid.uuid4().hex

    def span_id(self) -> str:
        value = os.urandom(8).hex()
        return value if value != "0" * 16 else "0" * 15 + "1"


def _never() -> bool:
    return False


def reentry_check(lock: Any) -> Callable[[], bool]:
    """
    For a threading.RLock: a function that says whether this thread holds it already. Called before the lock is taken,
    True means the call re-entered a change in progress on this thread: a signal handler (Python runs them in the main
    thread between two steps of whatever it was doing) or a finalizer that runs in the middle of it. Without the lock's
    own check (another Python) the answer is always False, and the re-entered call takes the re-entrant lock as usual.
    """
    check = getattr(lock, "_is_owned", None)
    return check if callable(check) else _never


def debug(enabled: bool, message: str) -> None:
    """One line about the SDK's own work on stderr, only when the client was made with debug=True."""
    if not enabled:
        return
    try:
        sys.stderr.write("[genclass] " + message + "\n")
    except Exception:
        pass


def text(value: Any, limit: int) -> str:
    """A value as text of at most `limit` characters; "" when it has no text form."""
    try:
        s = value if isinstance(value, str) else str(value)
    except Exception:
        return ""
    return s[:limit]


def one_line(value: Any, limit: int) -> str:
    """Text on one line (runs of white space become one space), cut to `limit` characters."""
    s = text(value, TEXT_MAX)
    return " ".join(s.split())[:limit]


def finite(value: Any) -> Optional[float]:
    """The value as a number when it is a finite int or float (never a bool); else None."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        return value if math.isfinite(value) else None
    except Exception:
        return None


def level_name(value: Any, fallback: str = "error") -> str:
    """A protocol level from a name ("warn", "CRITICAL") or a logging module number (30, 40)."""
    if isinstance(value, bool):
        return fallback
    if isinstance(value, (int, float)):
        if value >= 50:
            return "fatal"
        if value >= 40:
            return "error"
        if value >= 30:
            return "warning"
        if value >= 20:
            return "info"
        if value >= 10:
            return "debug"
        return "trace"
    if isinstance(value, str):
        s = value.strip().lower()
        if s in LEVELS:
            return s
        return _LEVEL_ALIASES.get(s, fallback)
    return fallback


_ID_PART = re.compile(r"^(?:[0-9]+|[0-9a-f]{8,}|[0-9a-f-]{32,}|[a-z0-9_-]{24,})$", re.IGNORECASE)
_SCHEME_HOST = re.compile(r"^[a-z][a-z0-9+.-]{0,30}://[^/?#]{0,300}", re.IGNORECASE)


def clean_route(value: Any) -> str:
    """
    A path as it is reported: no host, query or fragment, at most 12 parts of at most 60 characters, and `:id` for a
    part that names one thing (a number, a long hex or token, anything with an `@`). A template part
    (`:id`, `{id}`, `[id]`, `<int:id>`, `*`) stays as it is. "/" for anything without a path.
    """
    s = text(value, TEXT_MAX)
    s = _SCHEME_HOST.sub("", s, count=1)
    for mark in ("?", "#"):
        i = s.find(mark)
        if i >= 0:
            s = s[:i]
    out = []
    for part in s.split("/"):
        part = part.strip()
        if not part:
            continue
        if len(out) >= 12:
            break
        if part[0] in ":{[*<":
            out.append(part[:60])
        elif _ID_PART.match(part) or "@" in part or "%40" in part:
            out.append(":id")
        else:
            out.append(part[:60])
    return "/" + "/".join(out)


def route_template(value: Any) -> str:
    """
    A route template a framework or the app gave, as it is reported: one line, and clean_route's cuts (no host, query
    or fragment, `:id` for a part that names one thing, template parts kept), with a trailing slash kept.
    """
    s = one_line(value, 300)
    for mark in ("?", "#"):
        i = s.find(mark)
        if i >= 0:
            s = s[:i]
    out = clean_route(s)
    if s.endswith("/") and out != "/":
        out += "/"
    return out


#: Characters of a statement that are read, built (before a list of values is folded) and kept.
SQL_READ_MAX = 20000
SQL_BUILT_MAX = 1000
SQL_SHAPE_MAX = 300


def _sql_cut(comments: str) -> "re.Pattern[str]":
    """
    A value, a quoted name or a comment, where a statement read from left to right has come to: a quote inside one of
    them opens nothing. Each repeat ends at a character the next part cannot start with, so a statement is read once.
    """
    return re.compile(
        r"(?P<text>(?<![qQ])'[^'\\]*(?:(?:''|\\[^'])[^'\\]*)*')"
        r'|(?P<name>"[^"\\]*(?:(?:""|\\[^"])[^"\\]*)*"|`[^`]*`)'
        r"|(?P<comment>" + comments + r"/\*[^*]*\*+(?:[^/*][^*]*\*+)*/)"
        r"|(?P<number>(?:(?<![\w$.)])-)?\.?\d[\w.]*(?:(?<=[eE])[+-]\d+)?|\$\d+)"
        r"|(?P<dollar>\$(?P<tag>(?:[^\W\d]\w*)?)\$)"
        r"""|(?P<open>['"`]|/\*)"""
        r"|(?P<other>[^\w])"
    )


# Words (with the digits, dots and dollar signs in them) and signs that start nothing _sql_cut looks for.
_SQL_PLAIN = re.compile(r"""(?:[^\W\d][\w$.]*|[^\w'"`$/#.\-]+)*""")
_SQL_CUT = _sql_cut(r"--[^\n]*|")
_SQL_CUT_MYSQL = _sql_cut(r"--[^\n]*|#[^\n]*|")
_SQL_NAME = re.compile(r"""^(?:"[A-Za-z_][A-Za-z0-9_.]{0,62}"|`[^`'"]{1,80}`)$""")
# What stands before a value and not before a name: many databases read "Alice" as a text when it names no column.
_SQL_COMPARES = re.compile(r"(?:[=<>\[]|\b(?:like|ilike|regexp|rlike))\s*$", re.IGNORECASE)
_SQL_LIST = re.compile(r"\(\s?\?(?:\s?,\s?\?){1,1000}\s?(?:\)|,?\s?$)")
_SQL_OP = re.compile(r"^\s*([A-Za-z]{1,12})\b", re.ASCII)


def _statement_text(value: Any) -> str:
    """The first SQL_READ_MAX characters of a statement given as text or bytes; "" for anything else (its text form may hold values)."""
    try:
        if isinstance(value, str):
            return value[:SQL_READ_MAX]
        if isinstance(value, (bytes, bytearray, memoryview)):
            return bytes(value[:SQL_READ_MAX]).decode("utf-8", "replace")
    except Exception:
        pass
    return ""


def _is_value(s: str, start: int, end: int) -> bool:
    """Whether a word in double quotes stands where a value does: after a comparison, and not in front of a column (`"t"."id"`)."""
    return s[end : end + 1] != "." and _SQL_COMPARES.search(s[max(0, start - 20) : start]) is not None


def sql_shape(value: Any, mysql: bool = False) -> str:
    """
    A database statement (text or bytes) without its values: quoted text, dollar-quoted text and numbers become `?`, a
    list of them one `?`, comments go. A quoted name ("orders") stays, but not right after a comparison and not with
    `mysql`, where double quotes hold text (and `#` starts a comment). The values go first, then the shape is cut to 300 characters. Nothing is kept
    after a text whose end is not certain: one still open where reading stops, or one with a backslash before a quote,
    which ends the text in some databases and not in others.
    """
    s = _statement_text(value)
    cut = _SQL_CUT_MYSQL if mysql else _SQL_CUT
    out = []
    at = built = 0
    while built < SQL_BUILT_MAX:
        plain = _SQL_PLAIN.match(s, at)
        end = plain.end() if plain is not None else at
        out.append(s[at:end])
        built += end - at
        m = cut.match(s, end)
        if m is None:
            break
        at = m.end()
        what, found, piece, certain = m.lastgroup, m.group(0), "?", True
        if what == "comment":
            # some databases nest comments and others do not
            piece, certain = " ", "/*" not in found[2:]
        elif what == "other" or (what == "name" and _SQL_NAME.match(found) and not (found[0] == '"' and (mysql or _is_value(s, end, at)))):
            piece = found
        elif what == "dollar":
            end = s.find(found, at)
            at, certain = end + len(found), end >= 0
        elif what == "open":
            piece, certain = "" if found == "/*" else "?", False
        out.append(piece)
        built += len(piece)
        if not certain:
            break
    shaped = " ".join("".join(out).split())
    return _SQL_LIST.sub("(?)", shaped)[:SQL_SHAPE_MAX].strip()


def sql_op(value: Any) -> str:
    """The first word of a statement in capitals (SELECT, INSERT); "" when it does not start with a word."""
    m = _SQL_OP.match(_statement_text(value)[:200])
    return m.group(1).upper() if m else ""


_KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_.-]{0,39}$")
_METRIC_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_.:/-]{0,99}$")
_METRIC_UNIT = re.compile(r"^[A-Za-z%/_.{}0-9-]{1,24}$")


def metric_name(value: Any) -> Optional[str]:
    """The name when it is one the collector keeps (letters, digits and `_ . : / -`); else None."""
    return value if isinstance(value, str) and _METRIC_NAME.match(value) else None


def metric_unit(value: Any) -> Optional[str]:
    return value if isinstance(value, str) and _METRIC_UNIT.match(value) else None


def pairs(values: Optional[Mapping[Any, Any]], limit: int, text_only: bool, text_max: int) -> Dict[str, Any]:
    """
    A small set of named values (a log's attributes, a metric's tags): keys of letters, digits and `_ . -`, at most
    `limit` of them; a value is text (cut), a finite number or a boolean. With text_only every value is text.
    """
    out: Dict[str, Any] = {}
    if not isinstance(values, Mapping):
        return out
    for key, value in values.items():
        if len(out) >= limit:
            break
        if not isinstance(key, str) or not _KEY.match(key) or value is None:
            continue
        if isinstance(value, bool):
            out[key] = ("true" if value else "false") if text_only else value
        elif isinstance(value, (int, float)):
            number = finite(value)
            if number is None:
                continue
            out[key] = str(number) if text_only else number
        else:
            s = one_line(value, text_max)
            if s:
                out[key] = s
    return out


def span_attrs(values: Optional[Mapping[Any, Any]]) -> Dict[str, Any]:
    """The attributes of a span that are reported: SPAN_ATTRS names with a text, number or boolean value."""
    out: Dict[str, Any] = {}
    if not isinstance(values, Mapping):
        return out
    for key, value in values.items():
        if key not in SPAN_ATTRS or value is None:
            continue
        if isinstance(value, bool):
            out[key] = value
        elif isinstance(value, (int, float)):
            number = finite(value)
            if number is not None:
                out[key] = number
        else:
            # a statement loses its values before any cut, never after one
            s = sql_shape(value) if key == "db.query" else one_line(value, 300)
            if s:
                out[key] = s
    return out
