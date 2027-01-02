# genclass.django.Middleware with request objects shaped like Django's (Django is not installed here): the route comes
# from resolver_match.route; a regular expression route is not used.

from __future__ import annotations

import types
import unittest
from typing import Any, Dict, List

from collector_stub import Stub, make_client

import genclass
from genclass import wsgi
from genclass.django import Middleware, route_of


def request(route: Any, script: str = "") -> Any:
    match = types.SimpleNamespace(route=route) if route is not None else None
    return types.SimpleNamespace(resolver_match=match, META={"SCRIPT_NAME": script})


class DjangoRouteTest(unittest.TestCase):
    def test_route_of(self) -> None:
        self.assertEqual(route_of(request("orders/<int:pk>/")), "/orders/<int:pk>/")
        self.assertEqual(route_of(request("orders/<int:pk>/", "/shop")), "/shop/orders/<int:pk>/")
        self.assertIsNone(route_of(request("^articles/(?P<year>[0-9]{4})/$")))
        self.assertIsNone(route_of(request(None)))
        self.assertIsNone(route_of(object()))

    def test_process_view_names_the_route_of_the_request(self) -> None:
        stub = Stub()
        client = make_client(stub)
        try:
            mw = Middleware(lambda req: "response")

            def app(environ: Dict[str, Any], start_response: Any) -> List[bytes]:
                # what Django's handler does: resolve the URL, then call process_view
                self.assertIsNone(mw.process_view(request("api/users/<int:user_id>/"), None, (), {}))
                start_response("200 OK", [])
                return [b""]

            wsgi.Middleware(app)({"REQUEST_METHOD": "GET", "PATH_INFO": "/api/users/7/"}, lambda *a: None)
            self.assertTrue(genclass.flush(5))
            self.assertEqual(stub.records("spans")[0]["name"], "GET /api/users/<int:user_id>/")
        finally:
            client.close(1)
            stub.close()


class DjangoCaughtTest(unittest.TestCase):
    """Django answers a view's exception itself (a 500 page, a 404 for Http404): process_exception hands it over."""

    def setUp(self) -> None:
        self.stub = Stub()
        self.client = make_client(self.stub)
        self.mw = Middleware(lambda req: "response")

    def tearDown(self) -> None:
        self.client.close(2)
        self.stub.close()

    def django_app(self, exc: Exception, status: str) -> Any:
        mw = self.mw

        def app(environ: Dict[str, Any], start_response: Any) -> List[bytes]:
            # what Django's handler does: the view raises, process_exception is called, then Django answers itself
            try:
                raise exc
            except Exception as e:
                self.assertIsNone(mw.process_exception(request("orders/<int:pk>/"), e), "Django goes on as without GenClass")
            start_response(status, [])
            return [b""]

        return app

    def test_a_500_is_reported_and_a_404_is_not(self) -> None:
        class Http404(Exception):
            pass

        wsgi.Middleware(self.django_app(ZeroDivisionError("division by zero"), "500 Internal Server Error"))({"REQUEST_METHOD": "GET", "PATH_INFO": "/orders/1/"}, lambda *a: None)
        wsgi.Middleware(self.django_app(Http404("no order"), "404 Not Found"))({"REQUEST_METHOD": "GET", "PATH_INFO": "/orders/2/"}, lambda *a: None)
        self.assertTrue(genclass.flush(5))
        (err,) = self.stub.records("errors")
        self.assertEqual(err["type"], "ZeroDivisionError")
        self.assertIs(err["handled"], False)
        self.assertEqual(err["frames"][-1]["fn"].split(".")[-1], "app")
        self.assertEqual(sorted(s["status"] for s in self.stub.records("sessions")), ["errored", "ok"])

    def test_outside_a_request_it_does_nothing(self) -> None:
        self.assertIsNone(self.mw.process_exception(request(None), ValueError("x")))
        self.assertTrue(genclass.flush(5))
        self.assertEqual(self.stub.records("errors"), [])


if __name__ == "__main__":
    unittest.main()
