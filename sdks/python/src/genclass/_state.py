# The SDK's process state: the active client, and the context variables that carry the current span and the current
# server request through threads (when the app copies its context) and asyncio tasks (which copy it themselves).
#
# Invariants:
# - `current` is set only by Client.install and cleared only by Client.close; everything else reads it.
# - `active()` is None while no client is installed or the installed one is inert: every public function then does
#   nothing.

from __future__ import annotations

import contextvars
from typing import Any, Optional

#: The installed client (a genclass._client.Client), or None.
current: Any = None

#: The span that is open in this context (a genclass._trace.Span), or None.
SPAN: "contextvars.ContextVar[Any]" = contextvars.ContextVar("genclass_span", default=None)

#: The server request being answered in this context (a genclass._server.Request), or None.
REQUEST: "contextvars.ContextVar[Any]" = contextvars.ContextVar("genclass_request", default=None)


def active() -> Optional[Any]:
    """The installed client when it reports; None when there is none or it is inert."""
    client = current
    if client is None:
        return None
    try:
        return client if client.active else None
    except Exception:
        return None
