# instrument_dbapi with sqlite3: database spans with the statement without its literals, the rows, errors passed on;
# the wrapped connection and cursor behave as the real ones.

from __future__ import annotations

import json
import sqlite3
import time
import unittest
from typing import Any

from collector_stub import Stub, make_client

import genclass
from genclass import _dbapi
from genclass._util import sql_op, sql_shape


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

    def test_wrapped_is_the_real_connection_and_cursor(self) -> None:
        raw = sqlite3.connect(":memory:")
        try:
            conn = genclass.instrument_dbapi(raw, "sqlite")
            self.assertIsNot(conn, raw)
            self.assertIs(conn.__wrapped__, raw)
            self.assertIs(type(conn.__wrapped__), sqlite3.Connection)
            cur = conn.cursor()
            self.assertIs(type(cur.__wrapped__), sqlite3.Cursor)
            self.assertIs(cur.__wrapped__.connection, raw)
            with genclass.span("handler"):
                cur.__wrapped__.execute("SELECT 1")
            self.assertEqual(self.db_spans(), [], "the real cursor makes no span")
        finally:
            raw.close()

    def test_a_driver_function_that_checks_the_real_type_takes_wrapped(self) -> None:
        # sqlite3's backup checks its target's real type in C, as psycopg2's register_type and quote_ident do
        self.conn.execute("CREATE TABLE t (x)")
        self.conn.execute("INSERT INTO t VALUES (7)")
        self.conn.commit()
        copy = sqlite3.connect(":memory:")
        try:
            self.conn.backup(copy)  # from the wrapper: its own method, called on the real connection
            self.assertEqual(copy.execute("SELECT x FROM t").fetchall(), [(7,)])
        finally:
            copy.close()
        source = sqlite3.connect(":memory:")
        try:
            source.execute("CREATE TABLE u (y)")
            source.execute("INSERT INTO u VALUES (8)")
            source.commit()
            with self.assertRaises(TypeError):
                source.backup(self.conn)  # the documented limit: C sees the wrapper's own type
            source.backup(self.conn.__wrapped__)
        finally:
            source.close()
        self.assertEqual(self.conn.execute("SELECT y FROM u").fetchall(), [(8,)])

    def test_a_connection_with_async_methods_is_returned_as_it_is(self) -> None:
        class AsyncConnection:
            async def __aenter__(self) -> "AsyncConnection":
                return self

        conn = AsyncConnection()
        self.assertIs(genclass.instrument_dbapi(conn, "postgresql"), conn)

    def test_a_statement_seen_again_is_shaped_once(self) -> None:
        shaped = []
        real = _dbapi.sql_shape

        def counting(*args: Any) -> str:
            shaped.append(args[0])
            return real(*args)

        _dbapi.sql_shape = counting
        try:
            with genclass.span("handler"):
                cur = self.conn.cursor()
                for i in range(200):
                    cur.execute("SELECT 7 AS seen_again WHERE 1 = ?", (i,))
        finally:
            _dbapi.sql_shape = real
        self.assertEqual(len(shaped), 1)
        spans = self.db_spans()
        self.assertEqual(len(spans), 200)
        self.assertEqual({s["attrs"]["db.query"] for s in spans}, {"SELECT ? AS seen_again WHERE ? = ?"})
        self.assertLessEqual(len(_dbapi._shapes), _dbapi.SHAPES_MAX)

    def test_inert_returns_the_connection_itself(self) -> None:
        self.client.close(1)
        raw = sqlite3.connect(":memory:")
        try:
            self.assertIs(genclass.instrument_dbapi(raw, "sqlite"), raw)
        finally:
            raw.close()


class Driver:
    """A stand-in for a driver whose cursor takes any statement (psycopg2 passes bytes from execute_values)."""

    rowcount = 1

    def cursor(self) -> "Driver":
        return self

    def execute(self, statement: Any, params: Any = None) -> None:
        return None


class ShapeTest(unittest.TestCase):
    """No word of a value is in a statement's shape, however the statement is written or cut."""

    VALUES = ("Alice", "Martin", "depression", "biopsy", "tiger")

    def assert_no_value(self, shape: str) -> None:
        for word in self.VALUES:
            self.assertNotIn(word, shape)

    def test_values_are_gone_and_the_shape_is_kept(self) -> None:
        cases = {
            "SELECT id FROM t WHERE name = 'Alice' AND n = 5": "SELECT id FROM t WHERE name = ? AND n = ?",
            # bytes, as psycopg2's execute_values, execute_batch and mogrify give them
            b"INSERT INTO \"patients\" (name, note) VALUES ('Alice Martin','depression'),('Alice','tiger')": 'INSERT INTO "patients" (name, note) VALUES (?),(?)',
            # a literal longer than what is read, and one longer than the shape
            "INSERT INTO letters (body) VALUES ('Dear Alice Martin, your biopsy" + " x" * 20000 + "')": "INSERT INTO letters (body) VALUES (?",
            "UPDATE letters SET body = 'Dear Alice" + " biopsy" * 500 + "' WHERE id = 5": "UPDATE letters SET body = ? WHERE id = ?",
            # a backslash before a quote ends the text in one database and not in another: nothing after it is kept
            "SELECT * FROM f WHERE dir = 'C:\\' AND name = 'Alice Martin' AND pw = 'tiger'": "SELECT * FROM f WHERE dir = ?",
            "SELECT * FROM f WHERE a = 'Alice\\'s' AND b = 1": "SELECT * FROM f WHERE a = ?",
            "SELECT * FROM f WHERE a = 'C:\\\\' AND b = 'tiger' AND c = 1": "SELECT * FROM f WHERE a = ? AND b = ? AND c = ?",
            "SELECT 'it''s Alice', 1": "SELECT ?, ?",
            # PostgreSQL's dollar quotes, Oracle's q quotes
            "SELECT $$Alice's biopsy$$, $1": "SELECT ?, ?",
            "DO $body$ BEGIN PERFORM 'Alice'; END $body$ LANGUAGE plpgsql": "DO ? LANGUAGE plpgsql",
            "SELECT $a$Alice $$ Martin": "SELECT ?",
            "SELECT q'[Alice's biopsy]' FROM dual": "SELECT q?",
            # an apostrophe in a comment or a quoted name opens nothing
            "SELECT a -- don't, Alice\nFROM t WHERE b = 'Martin'": "SELECT a FROM t WHERE b = ?",
            "/* Alice's report */ SELECT a FROM t WHERE b = 'Martin'": "SELECT a FROM t WHERE b = ?",
            "SELECT `it's` FROM t WHERE b = 'Martin'": "SELECT ? FROM t WHERE b = ?",
            'SELECT "Order"."Id" FROM "Order" WHERE x = "Alice Martin"': 'SELECT "Order"."Id" FROM "Order" WHERE x = ?',
            'SELECT "id" FROM t WHERE "name" = "Alice" AND t.x LIKE "Martin" AND "a"."b" = "c"."d"': 'SELECT "id" FROM t WHERE "name" = ? AND t.x LIKE ? AND "a"."b" = "c"."d"',
            "SELECT `a` FROM `orders`": "SELECT `a` FROM `orders`",
            # an open quote
            "SELECT * FROM t WHERE a = 'Alice": "SELECT * FROM t WHERE a = ?",
            'SELECT * FROM t WHERE a = "Alice Martin': "SELECT * FROM t WHERE a = ?",
            # numbers and lists; digits in a name stay
            "SELECT col12, t2.a1 FROM t2 WHERE x IN (1, 2, 3) AND y = -4.5e-3 AND z = 0xFF AND w > .5": "SELECT col12, t2.a1 FROM t2 WHERE x IN (?) AND y = ? AND z = ? AND w > ?",
            "SELECT * FROM t WHERE id IN (" + ", ".join(map(str, range(5000))) + ")": "SELECT * FROM t WHERE id IN (?)",
            "SELECT a FROM t WHERE b = %s AND c = %(name)s AND d = :name": "SELECT a FROM t WHERE b = %s AND c = %(name)s AND d = :name",
        }
        for statement, shape in cases.items():
            with self.subTest(str(statement)[:60]):
                got = sql_shape(statement)
                self.assertEqual(got, shape)
                self.assert_no_value(got)
                self.assertEqual(sql_shape(got), got, "the collector shapes it again: nothing changes")
        self.assertEqual(sql_shape("SELECT a FROM t WHERE b = \"Alice\" # don't\n AND c = 'Martin'", True), "SELECT a FROM t WHERE b = ? AND c = ?")

    def test_what_is_not_a_statement_has_no_shape(self) -> None:
        class Composed:
            def __repr__(self) -> str:
                return "Composed([SQL('SELECT '), Literal('Alice')])"

        for value in (None, 5, Composed(), ["SELECT 'Alice'"]):
            self.assertEqual(sql_shape(value), "")
            self.assertEqual(sql_op(value), "")

    def test_what_is_sent(self) -> None:
        stub = Stub()
        client = make_client(stub)
        try:
            for system in ("postgresql", "mysql"):
                cur = genclass.instrument_dbapi(Driver(), system).cursor()
                with genclass.span("handler", **{"db.query": b"SELECT 'Alice' FROM a"}):
                    cur.execute(b"INSERT INTO patients (name) VALUES ('Alice Martin')")
                    cur.execute("INSERT INTO letters (body) VALUES ('Dear Alice Martin, your biopsy" + " x" * 3000 + "')")
                    cur.execute('SELECT id FROM t WHERE name = "Alice Martin"')
                    cur.execute(object())
            self.assertTrue(genclass.flush(5))
        finally:
            client.close(2)
            stub.close()
        self.assert_no_value(json.dumps([r["body"] for r in stub.requests]))
        spans = [s for s in stub.records("spans") if s.get("op") == "db"]
        self.assertEqual(
            [s["name"] for s in spans[:4]],
            ["INSERT INTO patients (name) VALUES (?)", "INSERT INTO letters (body) VALUES (?)", "SELECT id FROM t WHERE name = ?", "query"],
        )
        self.assertEqual([s["attrs"].get("db.op") for s in spans[:4]], ["INSERT", "INSERT", "SELECT", None])
        handler = [s for s in stub.records("spans") if s["name"] == "handler"][0]
        self.assertEqual(handler["attrs"]["db.query"], "SELECT ? FROM a")

    def test_bounded_time(self) -> None:
        pieces = ("'", "''", "\\'", "'a',", '"', '""', "`", "$", "$$", "$a$", "$a", "/*", "/**/", "*/", "--", "-1", "1e", "0x", "q'", "?,", "(?", "a.", "\\", " ")
        for a in pieces:
            for b in ("", "x", "'", "\\"):
                for lead in ("", "'", "$a$"):
                    s = lead + (a + b) * 100000
                    start = time.perf_counter()
                    sql_shape(s)
                    self.assertLess(time.perf_counter() - start, 0.25, (lead, a, b))


if __name__ == "__main__":
    unittest.main()
