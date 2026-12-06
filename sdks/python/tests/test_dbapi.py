# instrument_dbapi with sqlite3: database spans with the statement without its literals, the rows, errors passed on;
# the wrapped connection and cursor behave as the real ones.

from __future__ import annotations

import json
import sqlite3
import unittest

from collector_stub import Stub, make_client

import genclass


class DbapiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = Stub()
        self.client = make_client(self.stub)
        self.conn = genclass.instrument_dbapi(sqlite3.connect(":memory:"), "sqlite")

    def tearDown(self) -> None:
        self.conn.close()
        self.client.close(2)
        self.stub.close()

    def db_spans(self) -> list:
        self.assertTrue(genclass.flush(5))
        return [s for s in self.stub.records("spans") if s.get("op") == "db"]

    def test_cursor_spans(self) -> None:
        with genclass.span("handler") as handler:
            cur = self.conn.cursor()
            cur.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, email TEXT, total REAL)")
            cur.executemany("INSERT INTO orders (email, total) VALUES (?, ?)", [("a@example.com", 10.5), ("b@example.com", 99)])
            self.assertIs(cur.execute("SELECT id, total FROM orders WHERE email = 'a@example.com' AND total > 5"), cur)
            self.assertEqual(cur.fetchall(), [(1, 10.5)])
        spans = self.db_spans()
        self.assertEqual(len(spans), 3)
        for s in spans:
            self.assertEqual(s["kind"], "client")
            self.assertEqual(s["parentId"], handler.span_id)
            self.assertEqual(s["attrs"]["db"], "sqlite")
        create, insert, select = spans
        self.assertEqual(create["attrs"]["db.op"], "CREATE")
        self.assertEqual(insert["attrs"]["db.op"], "INSERT")
        self.assertEqual(insert["attrs"]["rows"], 2)
        self.assertEqual(select["name"], "SELECT id, total FROM orders WHERE email = ? AND total > ?")
        self.assertEqual(select["attrs"]["db.query"], select["name"])
        raw = json.dumps([r["body"] for r in self.stub.requests])
        self.assertNotIn("example.com", raw, "parameters and literals never leave")
        self.assertNotIn("99", [str(v) for s in spans for v in s["attrs"].values()])

    def test_connection_execute_shortcut(self) -> None:
        with genclass.span("handler"):
            native = self.conn.execute("SELECT 1 + 1")
            self.assertIsInstance(native, sqlite3.Cursor)
            self.assertEqual(native.fetchone(), (2,))
            self.conn.executescript("CREATE TABLE t (x); INSERT INTO t VALUES (1);")
        names = [s["name"] for s in self.db_spans()]
        self.assertEqual(names, ["SELECT ? + ?", "CREATE TABLE t (x); INSERT INTO t VALUES (?);"])

    def test_the_wrapper_behaves_as_the_connection(self) -> None:
        self.assertIsInstance(self.conn, sqlite3.Connection)
        self.conn.row_factory = sqlite3.Row
        self.assertIs(self.conn.row_factory, sqlite3.Row)
        with self.conn as c:
            self.assertIs(c, self.conn)
            c.execute("CREATE TABLE t (x)")
            c.execute("INSERT INTO t VALUES (7)")
        cur = self.conn.cursor()
        self.assertIsInstance(cur, sqlite3.Cursor)
        cur.execute("SELECT x FROM t")
        rows = [row["x"] for row in cur]
        self.assertEqual(rows, [7])
        cur.arraysize = 5
        self.assertEqual(cur.arraysize, 5)
        self.assertFalse(hasattr(self.conn, "no_such_method"))
        self.assertEqual(self.db_spans(), [], "outside a trace no span is made")

    def test_an_error_is_passed_on_and_marks_the_span(self) -> None:
        with genclass.span("handler"):
            with self.assertRaises(sqlite3.OperationalError):
                self.conn.cursor().execute("SELECT * FROM missing_table WHERE id = 42")
        (span,) = self.db_spans()
        self.assertEqual(span["status"], "error")
        self.assertEqual(span["attrs"]["error"], "OperationalError")
        self.assertEqual(span["name"], "SELECT * FROM missing_table WHERE id = ?")

    def test_inert_returns_the_connection_itself(self) -> None:
        self.client.close(1)
        raw = sqlite3.connect(":memory:")
        try:
            self.assertIs(genclass.instrument_dbapi(raw, "sqlite"), raw)
        finally:
            raw.close()


if __name__ == "__main__":
    unittest.main()
