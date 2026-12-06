# `genclass.django.Middleware`: names the request's route after Django's URL resolver (`resolver_match.route`, such as
# "orders/<int:pk>/"), for the span the WSGI or ASGI middleware made, and hands it the exceptions of views, which
# Django answers itself (a 500 page) so that they never reach that middleware. Add it to MIDDLEWARE; it changes
# nothing else.
#
# Invariants:
# - It only reads `request.resolver_match` and the exception Django passes to process_exception; it never changes the
#   request or the response, never answers in Django's place (process_exception returns None) and never raises.
# - A view's exception is reported with the request only when the request ends with a status of 500 or more: an
#   Http404 or a PermissionDenied, which Django answers with a 404 or a 403, is not reported.
# - A route that is a regular expression (re_path) is not used: the path with `:id` parts is reported instead.
# - Importing this module imports Django (it is only named in a Django project's settings).

from __future__ import annotations

from typing import Any, Optional

from ._server import note_caught, set_route

try:  # pragma: no cover - only when Django is installed
    from django.utils.deprecation import MiddlewareMixin as _Base
except Exception:  # pragma: no cover

    class _Base:  # type: ignore[no-redef]
        def __init__(self, get_response: Any = None) -> None:
            self.get_response = get_response

        def __call__(self, request: Any) -> Any:
            return self.get_response(request)


def route_of(request: Any) -> Optional[str]:
    """The route Django matched for the request ("/orders/<int:pk>/"); None without one or for a regular expression."""
    try:
        match = getattr(request, "resolver_match", None)
        route = getattr(match, "route", None) if match is not None else None
        if not isinstance(route, str) or not route or route.startswith("^") or "(?P<" in route:
            return None
        script = getattr(request, "META", {}).get("SCRIPT_NAME") or ""
        path = "/" + route.lstrip("/")
        return (script.rstrip("/") + path) if isinstance(script, str) and script else path
    except Exception:
        return None


class Middleware(_Base):  # type: ignore[misc,valid-type]
    """Django middleware: MIDDLEWARE = [..., "genclass.django.Middleware"]."""

    def process_view(self, request: Any, view_func: Any, view_args: Any, view_kwargs: Any) -> None:
        try:
            route = route_of(request)
            if route:
                set_route(route)
        except Exception:
            pass
        return None

    def process_exception(self, request: Any, exception: Any) -> None:
        """A view raised: noted for the request's report; Django goes on to answer as it would without GenClass."""
        try:
            note_caught(exception)
        except Exception:
            pass
        return None
