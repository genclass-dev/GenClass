# `genclass.logging_handler()`: a logging.Handler whose records become log lines with the trace and span open where
# they were logged; a record with exc_info also becomes an error.
#
# Invariants:
# - emit never raises and never calls handleError, so a reporting problem prints nothing and stops nothing.
# - Records logged by the SDK's own sender thread are left out (no record about sending records).
# - Of a record only the level, the formatted message, the time and the logger's name are read; never `extra` fields.

from __future__ import annotations

import logging
from typing import Any

from . import _state


class Handler(logging.Handler):
    """Sends log records to GenClass through the installed client; does nothing while none is installed."""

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
    """A handler for records at `level` and above (WARNING by default): logging.getLogger().addHandler(handler)."""
    try:
        return Handler(level)
    except Exception:
        return Handler(logging.WARNING)
