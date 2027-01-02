# `genclass.logging_handler()`: a logging.Handler whose records become log lines with the trace and span open where
# they were logged; a record with exc_info also becomes an error.
#
# Invariants:
# - The app's own output stays what it was. Python prints records at WARNING and above on stderr itself
#   (logging.lastResort) while a logger has no handler; ours is one, so where it is the only one it hands the record to
#   lastResort, with or without a client. That is why its `level` is WARNING at most: `reports_from` is the level it
#   was given.
# - emit never raises and never calls handleError, so a reporting problem prints nothing and stops nothing.
# - Records logged by the SDK's own sender thread are left out (no record about sending records).
# - Of a record only the level, the formatted message, the time and the logger's name are read; never `extra` fields.

from __future__ import annotations

import logging
from typing import Any

from . import _state


class Handler(logging.Handler):
    """Sends log records to GenClass through the installed client; sends nothing while none is installed."""

    #: The level from which records are sent.
    reports_from: int = logging.NOTSET

    def setLevel(self, level: Any) -> None:
        super().setLevel(level)
        self.reports_from = self.level
        self.level = min(self.level, logging.WARNING)

    def handle(self, record: logging.LogRecord) -> Any:
        try:
            if self._alone(record):
                last = logging.lastResort
                if last is not None and record.levelno >= last.level:
                    last.handle(record)
        except Exception:
            pass
        return super().handle(record) if record.levelno >= self.reports_from else False

    def _alone(self, record: logging.LogRecord) -> bool:
        """Whether this is the first of our handlers the record's logger finds, and it finds no other kind."""
        root = logging.getLogger()
        at: Any = root.manager.loggerDict.get(record.name, root)
        first: Any = None
        while isinstance(at, logging.Logger):
            for handler in at.handlers:
                if not isinstance(handler, Handler):
                    return False
                first = first or handler
            at = at.parent if at.propagate else None
        return first is self

    def emit(self, record: logging.LogRecord) -> None:
        try:
            client = _state.active()
            if client is not None:
                client.log_record(record)
        except Exception:
            pass

    def handleError(self, record: logging.LogRecord) -> None:
        pass


def logging_handler(level: Any = logging.WARNING) -> logging.Handler:
    """
    A handler for records at `level` and above (WARNING by default): logging.getLogger().addHandler(handler), after the
    app has configured its own logging (logging.basicConfig does nothing once there is a handler).
    """
    handler = Handler()
    try:
        handler.setLevel(level)
    except Exception:
        handler.setLevel(logging.WARNING)
    return handler
