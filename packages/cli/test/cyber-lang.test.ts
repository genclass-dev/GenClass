// `genclass cyber`: the holes in a backend that is not JavaScript (src/cyber/lang.mjs): Python, PHP, Ruby, Go, Java,
// Kotlin, C# and the pages they draw. Each line of a table is a small project and what must be named in it, at which
// line; a hole stands beside its safe twin, for which nothing at all may be named.
import { describe, expect, it } from "vitest";
import * as lang from "../src/cyber/lang.mjs";
import { isolate } from "./helpers.js";
import { named } from "./cyber-repo.js";

isolate();

type Files = Record<string, string>;
type Case = [what: string, files: Files, want: Record<string, (number | string)[]>];
type Place = { file: string; line: number; text: string; from?: string; fix?: string };
type Repo = { files: Map<string, string>; conf: Map<string, string> };

/** A project in memory, sorted into code and configuration as repo.mjs sorts one. */
const repoIn = (files: Files): Repo => {
  const conf = ([p]: [string, string]) => /Dockerfile|Gemfile|compose|\.ruby-version|Procfile|\.ya?ml$/.test(p);
  const all = Object.entries(files);
  return { files: new Map(all.filter((x) => !conf(x))), conf: new Map(all.filter(conf)) };
};
const holes = (files: Files) => lang.holes(repoIn(files)) as Map<string, Place[]>;
/** Lines alone when the project is one file, "path:line" when it is several. */
const seen = (files: Files) => Object.fromEntries([...holes(files)].map(([id, list]) => [id, list.map((p) => (Object.keys(files).length > 1 ? `${p.file}:${p.line}` : p.line))]));

const indent = (body: string, by: string) => body.split("\n").map((l) => (l ? by + l : l)).join("\n");
const FL = "from flask import Flask, request, redirect, render_template, render_template_string, send_file, session\nimport os, sqlite3, subprocess, requests, pickle, yaml\napp = Flask(__name__)\n";
/** The body of a Flask route; its first line is line 6. */
const flask = (body: string, route = "@app.route('/x', methods=['GET', 'POST'])\ndef x():"): Files => ({ "app.py": `${FL}${route}\n${indent(body, "    ")}\n` });
const FA = "from fastapi import FastAPI, Depends, UploadFile, File, Form, Query\nfrom pydantic import BaseModel, HttpUrl\nimport httpx, os, shutil, sqlite3\napp = FastAPI()\n";
/** What comes after the top of a FastAPI app, from line 5. */
const fast = (body: string): Files => ({ "main.py": FA + body });
/** A PHP page, from line 2. */
const php = (body: string): Files => ({ "public/x.php": `<?php\n${body}\n` });
/** The body of a Laravel controller's method, from line 8. */
const ctl = (body: string): Files => ({ "app/Http/Controllers/AController.php": `<?php\nnamespace App\\Http\\Controllers;\nuse Illuminate\\Http\\Request;\nclass AController extends Controller\n{\n    public function x(Request $request)\n    {\n${indent(body, "        ")}\n    }\n}\n` });
/** The body of a Rails action, from line 3. */
const rb = (body: string): Files => ({ "app/controllers/items_controller.rb": `class ItemsController < ApplicationController\n  def index\n${indent(body, "    ")}\n  end\nend\n` });
/** The body of a Go handler, from line 7 (8 with one more import). */
const go = (body: string, imp = ""): Files => ({ "main.go": `package main\nimport (\n\t"net/http"\n\t"fmt"\n${imp ? `\t${imp}\n` : ""})\nfunc h(w http.ResponseWriter, r *http.Request) {\n${indent(body, "\t")}\n}\n` });
/** The inside of a Spring controller, from line 5. */
const java = (body: string): Files => ({ "src/main/java/a/AController.java": `package a;\nimport org.springframework.web.bind.annotation.*;\n@RestController\npublic class AController {\n${indent(body, "    ")}\n}\n` });
const kt = (body: string): Files => ({ "src/main/kotlin/A.kt": `package a\nimport org.springframework.web.bind.annotation.*\n@RestController\nclass AController(val jdbc: JdbcTemplate) {\n${indent(body, "    ")}\n}\n` });
/** The inside of an ASP.NET controller, from line 4. */
const cs = (body: string): Files => ({ "Controllers/AController.cs": `using Microsoft.AspNetCore.Mvc;\n[ApiController]\npublic class AController : ControllerBase {\n${indent(body, "    ")}\n}\n` });

const FLASK: Case[] = [
  ["f-string sql", flask('username = request.form["username"]\nconn = sqlite3.connect("x.db")\ncur = conn.cursor()\ncur.execute(f"SELECT * FROM users WHERE username = \'{username}\'")\nreturn "ok"'), { "sql-visitor": [9] }],
  ["a value passed next to the query", flask('username = request.form["username"]\ncur.execute("SELECT * FROM users WHERE username = ?", (username,))\nreturn "ok"'), {}],
  ["a query put in a variable with %", flask('u = request.form.get("u")\np = request.form.get("p")\nquery = "SELECT * FROM users WHERE u = \'%s\' AND p = \'%s\'" % (u, p)\nrow = db.execute(query).fetchone()\nreturn "ok"'), { "sql-visitor": [9] }],
  [".format", flask('u = request.args.get("u", "").strip()\nq = "SELECT * FROM t WHERE u = \'{}\'".format(u)\ncursor.execute(q)\nreturn "ok"'), { "sql-visitor": [8] }],
  ["+", flask('cursor.execute("DELETE FROM t WHERE id = " + request.args.get("id"))\nreturn "ok"'), { "sql-visitor": [6] }],
  ["a number made with int()", flask('id = int(request.args.get("id"))\ncursor.execute(f"DELETE FROM t WHERE id = {id}")\nreturn "ok"'), {}],
  ["a number asked for with type=int", flask('page = request.args.get("page", 1, type=int)\ncursor.execute(f"SELECT * FROM t LIMIT 10 OFFSET {page * 10}")\ncursor.execute(f"SELECT * FROM t WHERE x = {page}")\nreturn "ok"'), {}],
  ["allow list sort", flask('sort = request.args.get("sort", "id")\nif sort not in ("id", "name"):\n    sort = "id"\ncursor.execute(f"SELECT * FROM t ORDER BY {sort}")\nreturn "ok"'), {}],
  ["a column to sort by", flask('sort = request.args.get("sort", "id")\ncursor.execute(f"SELECT * FROM t ORDER BY {sort}")\nreturn "ok"'), { "sql-visitor": [7] }],
  ["dict lookup sort", flask('sort = SORTS.get(request.args.get("sort"), "id")\ncursor.execute(f"SELECT * FROM t ORDER BY {sort}")\nreturn "ok"'), {}],
  ["one of two fixed words", flask('d = "DESC" if request.args.get("d") == "desc" else "ASC"\ncursor.execute(f"SELECT * FROM t ORDER BY id {d}")\nreturn "ok"'), {}],
  ["question marks joined for a list", flask('ids = request.json["ids"]\nmarks = ",".join("?" for _ in ids)\ncursor.execute(f"SELECT * FROM t WHERE id IN ({marks})", ids)\nreturn "ok"'), {}],
  ["question marks repeated for a list", flask('ids = request.get_json()["ids"]\nmarks = ",".join(["?"] * len(ids))\ncursor.execute(f"SELECT * FROM t WHERE id IN ({marks})", ids)\nreturn "ok"'), {}],
  ["ids joined", flask('ids = request.get_json()["ids"]\ncursor.execute(f"SELECT * FROM t WHERE id IN ({\',\'.join(ids)})")\nreturn "ok"'), { "sql-visitor": [7] }],
  ["dynamic columns", flask('data = request.get_json()\nsets = ", ".join(f"{k} = ?" for k in data.keys())\ncursor.execute(f"UPDATE t SET {sets} WHERE id = ?", (*data.values(), 1))\nreturn "ok"'), { "sql-visitor": [8] }],
  ["dynamic columns checked", flask('data = request.get_json()\nsets = ", ".join(f"{k} = ?" for k in data if k in ALLOWED)\ncursor.execute(f"UPDATE t SET {sets} WHERE id = ?", (*data.values(), 1))\nreturn "ok"'), {}],
  ["conditions list", flask('q = request.args.get("q")\nconditions = ["active = 1"]\nif q:\n    conditions.append(f"name LIKE \'%{q}%\'")\nsql = "SELECT * FROM t WHERE " + " AND ".join(conditions)\ncursor.execute(sql)\nreturn "ok"'), { "sql-visitor": [11] }],
  ["conditions with params", flask('q = request.args.get("q")\nsql = "SELECT * FROM t WHERE 1 = 1"\nparams = []\nif q:\n    sql += " AND name LIKE ?"\n    params.append(f"%{q}%")\ncursor.execute(sql, params)\nreturn "ok"'), {}],
  ["sqlalchemy text", flask('q = request.args.get("q")\nrows = db.session.execute(text(f"SELECT * FROM t WHERE name = \'{q}\'"))\nreturn "ok"'), { "sql-visitor": [7] }],
  ["sqlalchemy bound", flask('q = request.args.get("q")\nrows = db.session.execute(text("SELECT * FROM t WHERE name = :q"), {"q": q})\nreturn "ok"'), {}],
  ["helper in file", { "app.py": `${FL}def find(name):\n    return db.execute(f"SELECT * FROM users WHERE name = '{name}'").fetchall()\n\n@app.route('/x')\ndef x():\n    return jsonify(find(request.args["name"]))\n` }, { "sql-visitor": [5] }],
  ["helper other file", { "app.py": `${FL}from db import find_user\n@app.route('/x')\ndef x():\n    n = request.args["name"]\n    return jsonify(find_user(n))\n`, "db.py": "import sqlite3\ndef find_user(name):\n    cur = sqlite3.connect('x').cursor()\n    cur.execute(\"SELECT * FROM users WHERE name = '\" + name + \"'\")\n    return cur.fetchone()\n" }, { "sql-visitor": ["db.py:4"] }],
  ["helper checked first", { "app.py": `${FL}from db import find_user\n@app.route('/x')\ndef x():\n    n = request.args["name"]\n    if not n.isalnum():\n        abort(400)\n    return jsonify(find_user(n))\n`, "db.py": "import sqlite3\ndef find_user(name):\n    if not name.isalnum():\n        return None\n    cur = sqlite3.connect('x').cursor()\n    cur.execute(\"SELECT * FROM users WHERE name = '\" + name + \"'\")\n    return cur.fetchone()\n" }, {}],
  ["a function that pastes what it is given, called from nowhere seen", { "app.py": `${FL}\n`, "db.py": "import sqlite3\ndef find_user(name):\n    cur = sqlite3.connect('x').cursor()\n    cur.execute(\"SELECT * FROM users WHERE name = '\" + name + \"'\")\n    return cur.fetchone()\n" }, { "sql-pasted": ["db.py:4"] }],
  ["os.system", flask('host = request.args.get("host")\nos.system("ping -c 1 " + host)\nreturn "ok"'), { "command-visitor": [7] }],
  ["subprocess shell", flask('host = request.json.get("host")\nout = subprocess.check_output(f"ping -c 1 {host}", shell=True, text=True)\nreturn out'), { "command-visitor": [7] }],
  ["subprocess list", flask('host = request.json.get("host")\nout = subprocess.run(["ping", "-c", "1", host], capture_output=True)\nreturn "ok"'), {}],
  ["subprocess sh -c", flask('cmd = request.json["cmd"]\nsubprocess.run(["bash", "-c", cmd])\nreturn "ok"'), { "command-visitor": [7] }],
  ["shlex quote", flask('host = shlex.quote(request.json.get("host"))\nsubprocess.run(f"ping {host}", shell=True)\nreturn "ok"'), {}],
  ["eval", flask('expr = request.form["expr"]\nresult = eval(expr)\nreturn str(result)'), { "eval-visitor": [7] }],
  ["literal_eval", flask('expr = request.form["expr"]\nresult = ast.literal_eval(expr)\nmodel.eval()\ndf.eval(expr)\nreturn str(result)'), {}],
  ["pickle", flask('obj = pickle.loads(base64.b64decode(request.cookies.get("prefs")))\nreturn "ok"'), { "unserialize-visitor": [6] }],
  ["pickle upload", flask('f = request.files["model"]\nmodel = pickle.load(f)\nreturn "ok"'), { "unserialize-visitor": [7] }],
  ["pickle own file", flask('with open("model.pkl", "rb") as f:\n    model = pickle.load(f)\nreturn "ok"'), {}],
  ["yaml full", flask('cfg = yaml.load(request.data, Loader=yaml.Loader)\nreturn "ok"'), { "unserialize-visitor": [6] }],
  ["yaml safe", flask('cfg = yaml.load(request.data, Loader=yaml.SafeLoader)\ncfg = yaml.safe_load(request.data)\nreturn "ok"'), {}],
  ["a template made of the visitor's words", flask('name = request.args.get("name")\nreturn render_template_string(f"<h1>Hello {name}</h1>")'), { "template-visitor": [7] }],
  ["a fixed template with the words as data", flask('name = request.args.get("name")\nreturn render_template_string("<h1>Hello {{ name }}</h1>", name=name)'), {}],
  ["html return", flask('name = request.args.get("name")\nreturn f"<h1>Hello {name}</h1>"'), { "html-visitor": [7] }],
  ["html return escaped", flask('name = escape(request.args.get("name"))\nreturn f"<h1>Hello {name}</h1>"'), {}],
  ["json return", flask('name = request.args.get("name")\nreturn {"name": name}'), {}],
  ["json return 2", flask('name = request.args.get("name")\nreturn jsonify({"message": f"Hello {name}"}), 200'), {}],
  ["error text", flask('name = request.args.get("name")\nreturn f"No user called {name}", 404'), { "html-visitor": [7] }],
  ["send_file", flask('name = request.args.get("file")\nreturn send_file(os.path.join("reports", name))'), { "file-visitor": [7] }],
  ["send_from_directory", flask('name = request.args.get("file")\nreturn send_from_directory("reports", name)'), {}],
  ["one part of an address cannot hold a slash", flask('return send_file(f"reports/{name}")', "@app.route('/r/<name>')\ndef x(name):"), {}],
  ["<path:name> can", flask('return send_file(f"reports/{name}")', "@app.route('/r/<path:name>')\ndef x(name):"), { "file-visitor": [6] }],
  ["a name in the middle of a file name", flask('uid = request.args.get("uid")\nwith open(f"cache/user_{uid}.json") as f:\n    return f.read()'), {}],
  ["open checked", flask('name = request.args.get("name")\npath = os.path.realpath(os.path.join(BASE, name))\nif not path.startswith(BASE):\n    abort(403)\nwith open(path) as f:\n    return f.read()'), {}],
  ["a path that may not hold ..", flask('name = request.args.get("name")\nif ".." in name or name.startswith("/"):\n    abort(403)\nwith open(os.path.join(BASE, name)) as f:\n    return f.read()'), {}],
  ["asking whether a file exists is no check", flask('name = request.args.get("name")\npath = os.path.join(BASE, name)\nif not os.path.exists(path):\n    abort(404)\nwith open(path) as f:\n    return f.read()'), { "file-visitor": [10] }],
  ["an upload saved under its own name", flask('f = request.files["file"]\nf.save(os.path.join(app.config["UPLOAD_FOLDER"], f.filename))\nreturn "ok"'), { "upload-path": [7] }],
  ["upload secure", flask('f = request.files["file"]\nif f and allowed_file(f.filename):\n    filename = secure_filename(f.filename)\n    f.save(os.path.join(app.config["UPLOAD_FOLDER"], filename))\nreturn "ok"'), {}],
  ["upload uuid", flask('f = request.files["file"]\nf.save(f"uploads/{uuid.uuid4()}_{f.filename}")\nreturn "ok"'), {}],
  ["an address the server opens", flask('url = request.args.get("url")\nr = requests.get(url, timeout=5)\nreturn r.text'), { "fetch-visitor": [7] }],
  ["asking only for http is no check", flask('url = request.json.get("url")\nif not url or not url.startswith(("http://", "https://")):\n    return jsonify(error="bad"), 400\nr = requests.get(url, timeout=5)\nreturn r.text'), { "fetch-visitor": [9] }],
  ["ssrf host check", flask('url = request.args.get("url")\nif urlparse(url).netloc not in ALLOWED:\n    abort(400)\nr = requests.get(url, timeout=5)\nreturn r.text'), {}],
  ["ssrf parsed check", flask('url = request.args.get("url")\nparsed = urlparse(url)\nif parsed.hostname != "example.com":\n    abort(400)\nr = requests.get(url, timeout=5)\nreturn r.text'), {}],
  ["ssrf validate call", flask('url = request.args.get("url")\nvalidate_public_url(url)\nr = requests.get(url, timeout=5)\nreturn r.text'), {}],
  ["an address with a fixed host", flask('city = request.args.get("city")\nr = requests.get(f"https://api.weather.com/v1/{city}")\nr = requests.get("https://api.weather.com/v1", params={"q": city})\nreturn r.json()'), {}],
  ["an address of a setting", flask('r = requests.get(API_URL + request.args["path"])\nr = requests.get(f"{API_URL}/users/{request.args[\'id\']}")\nreturn r.json()'), {}],
  ["redirect", flask('nxt = request.args.get("next")\nreturn redirect(nxt or url_for("index"))'), { "redirect-visitor": [7] }],
  ["redirect safe", flask('nxt = request.args.get("next")\nif not nxt or urlsplit(nxt).netloc != "":\n    nxt = url_for("index")\nreturn redirect(nxt)'), {}],
  ["redirect is_safe", flask('nxt = request.args.get("next")\nif not is_safe_url(nxt):\n    return abort(400)\nreturn redirect(nxt or url_for("index"))'), {}],
  ["redirect path", flask('return redirect("/users/" + request.args["id"])'), {}],
  ["template shown", { "app.py": `${FL}@app.route('/s')\ndef s():\n    q = request.args.get("q", "")\n    return render_template("search.html", q=q, n=3)\n`, "templates/search.html": "<p>Results for {{ q|safe }}</p>\n<p>{{ q }}</p>\n{{ body|safe }}\n" }, { "html-visitor": ["templates/search.html:1"] }],
  ["template direct", { "app.py": FL, "templates/search.html": "<p>{{ request.args.get('q')|safe }}</p>{{ request.args.q|e|safe }}\n{{ data|tojson|safe }}" }, { "html-visitor": ["templates/search.html:1"] }],
  ["tar", flask('f = request.files["archive"]\nwith tarfile.open(fileobj=f.stream) as tar:\n    tar.extractall("uploads")\nreturn "ok"'), { "unzip-visitor": [8] }],
  ["tar filter", flask('f = request.files["archive"]\nwith tarfile.open(fileobj=f.stream) as tar:\n    tar.extractall("uploads", filter="data")\nzipfile.ZipFile(f).extractall("x")\nreturn "ok"'), {}],
  ["an answer called req is not a request", { "a.py": 'from flask import Flask\nimport requests, os\ndef f():\n    req = requests.get("https://x.com")\n    data = req.json()\n    os.system(data["cmd"])\n' }, {}],
  ["a cloud function", { "handler.py": 'import json, boto3, pymysql\ndef lambda_handler(event, context):\n    name = event["queryStringParameters"]["name"]\n    body = json.loads(event["body"])\n    cur.execute(f"SELECT * FROM t WHERE n = \'{name}\'")\n    cur.execute("SELECT * FROM t WHERE n = \'" + body["x"] + "\'")\n    cur.execute(f"SELECT * FROM t WHERE n = \'{event[\'Records\'][0][\'x\']}\'")\n' }, { "sql-visitor": [5, 6] }],
  ["asking whether it is empty is no check", flask('username = request.form.get("username")\npassword = request.form.get("password")\nif not username or not password:\n    return "missing"\nif len(username) > 40:\n    return "long"\nuser = conn.execute(f"SELECT * FROM users WHERE username=\'{username}\' AND password=\'{password}\'").fetchone()\nreturn "ok"'), { "sql-visitor": [12] }],
  ["a default for an empty value", flask('q = request.args.get("q")\nif not q:\n    q = "all"\ncursor.execute(f"SELECT * FROM t WHERE q = \'{q}\'")\nreturn "ok"'), { "sql-visitor": [9] }],
  ["an app made inside a function", { "app.py": 'from flask import Flask, request\ndef create_app():\n    app = Flask(__name__)\n    @app.route("/x")\n    def x():\n        q = request.args["q"]\n        db.execute("SELECT * FROM t WHERE a = \'%s\'" % q)\n        return "ok"\n    return app\n' }, { "sql-visitor": [7] }],
  ["triple string", flask('q = request.args["q"]\nsql = f"""\nSELECT *\nFROM t\nWHERE a = \'{q}\'\n"""\ncursor.execute(sql)\nreturn "ok"'), { "sql-visitor": [12] }],
  ["triple string bound", flask('q = request.args["q"]\nsql = """\nSELECT *\nFROM t\nWHERE a = %s\n"""\ncursor.execute(sql, (q,))\nreturn "ok"'), {}],
  ["code in a comment", flask('q = request.args["q"]\n# cursor.execute(f"SELECT * FROM t WHERE a = {q}")\nreturn "ok"'), {}],
  ["regex check", flask('name = request.args["name"]\nif not re.match(r"^\\w+$", name):\n    abort(400)\ncur.execute(f"SELECT * FROM t WHERE a = \'{name}\'")\nreturn "ok"'), {}],
  ["fullmatch in helper", { "app.py": `${FL}def clean(n):\n    if not re.fullmatch(r"\\w+", n):\n        raise ValueError\n    return n\n@app.route("/x")\ndef x():\n    n = clean(request.args["n"])\n    cur.execute(f"SELECT * FROM t WHERE a = '{n}'")\n    return "ok"\n` }, {}],
  ["uuid", flask('i = uuid.UUID(request.args["id"])\nj = str(uuid.UUID(request.args["id"]))\ncur.execute(f"SELECT * FROM t WHERE a = \'{i}\'")\ncur.execute(f"SELECT * FROM t WHERE a = \'{j}\'")\nreturn "ok"'), {}],
  ["try int", flask('i = request.args.get("id")\ntry:\n    i = int(i)\nexcept ValueError:\n    abort(400)\ncur.execute(f"SELECT * FROM t WHERE a = {i}")\nreturn "ok"'), {}],
  ["isdigit", flask('i = request.args.get("id")\nif i and i.isdigit():\n    cur.execute(f"SELECT * FROM t WHERE a = {i}")\nreturn "ok"'), {}],
  ["tuple sql percent", flask('u = request.form["u"]\ncur.execute("SELECT * FROM t WHERE a = \'%s\'" % (u,))\nreturn "ok"'), { "sql-visitor": [7] }],
  ["percent dict", flask('cur.execute("SELECT * FROM t WHERE a = \'%(u)s\'" % {"u": request.form["u"]})\nreturn "ok"'), { "sql-visitor": [6] }],
  ["execute tuple params", flask('u = request.form["u"]\ncur.execute("SELECT * FROM t WHERE a = %s" , (u,))\ncur.execute("INSERT INTO t (a, b) VALUES (?, ?)", (request.form["a"], request.form["b"]))\ncur.executemany("INSERT INTO t VALUES (?)", [(x,) for x in request.json["l"]])\nreturn "ok"'), {}],
  ["method view", { "app.py": `${FL}class A(MethodView):\n    def post(self):\n        q = request.get_json()["q"]\n        db.engine.execute("SELECT * FROM t WHERE a = '" + q + "'")\n        return "ok"\n` }, { "sql-visitor": [7] }],
  ["db class", { "app.py": `${FL}from store import Store\nstore = Store()\n@app.route('/x')\ndef x():\n    return jsonify(store.find_by_name(request.args.get('n')))\n`, "store.py": "import sqlite3\nclass Store:\n    def __init__(self):\n        self.conn = sqlite3.connect('x')\n    def find_by_name(self, name):\n        return self.conn.execute(f\"SELECT * FROM t WHERE n = '{name}'\").fetchall()\n" }, { "sql-visitor": ["store.py:6"] }],
  ["db class safe", { "app.py": `${FL}from store import Store\nstore = Store()\n@app.route('/x')\ndef x():\n    return jsonify(store.find_by_name(request.args.get('n')))\n`, "store.py": "import sqlite3\nclass Store:\n    def __init__(self):\n        self.conn = sqlite3.connect('x')\n    def find_by_name(self, name):\n        return self.conn.execute('SELECT * FROM t WHERE n = ?', (name,)).fetchall()\n" }, {}],
  ["aiohttp", { "v.py": "from aiohttp import web\nasync def h(request):\n    data = await request.json()\n    q = request.query.get('q')\n    await conn.execute(f\"SELECT * FROM t WHERE a = '{q}' AND b = '{data['b']}'\")\n    return web.json_response({'q': q})\n" }, { "sql-visitor": [5] }],
  ["session redirect", flask('return redirect(session.pop("next", "/"))'), {}],
  ["referrer", flask('return redirect(request.referrer or "/")'), {}],
  ["redirect slash", flask('n = request.args.get("next", "/")\nif not n.startswith("/") or n.startswith("//"):\n    n = "/"\nreturn redirect(n)'), {}],
  ["redirect in fixed query", flask('return redirect(f"https://auth.x.com/login?next={request.args.get(\'next\')}")'), {}],
  ["requests to config", flask('r = requests.post(f"{OLLAMA_URL}/api/chat", json=request.get_json())\nr = requests.get(os.environ["X"] + request.args["a"])\nreturn r.json()'), {}],
  ["requests host from visitor", flask('h = request.args["host"]\nr = requests.get(f"http://{h}/status")\nreturn r.text'), { "fetch-visitor": [7] }],
  ["a name before a fixed domain", flask('h = request.args["tenant"]\nr = requests.get(f"https://{h}.myshopify.com/x")\nreturn r.text'), {}],
  ["urllib", flask('import urllib.request\nd = urllib.request.urlopen(request.args["u"]).read()\nreturn d'), { "fetch-visitor": [7] }],
  ["open write json", flask('with open("data.json", "w") as f:\n    json.dump(request.json, f)\nreturn "ok"'), {}],
  ["a name after a fixed start", flask('sid = request.cookies.get("sid")\nwith open(f"/tmp/sess_{sid}") as f:\n    pass\nreturn "ok"'), {}],
  ["pathlib", flask('p = Path("notes") / request.args["n"]\nreturn p.read_text()'), { "file-visitor": [7] }],
  ["SQL words in a log line", flask('q = request.args["q"]\nlogger.info(f"select from where {q}")\nprint("SELECT * FROM t WHERE q = %s" % q)\nreturn "ok"'), {}],
  ["orm filter", flask('q = request.args["q"]\nu = User.query.filter_by(name=q).first()\nv = User.query.filter(User.name.like(f"%{q}%")).all()\ndb.session.query(User).get(q)\nredis.get(f"u:{q}")\nreturn jsonify([x.to_dict() for x in v])'), {}],
  ["mongo", flask('u = db.users.find_one({"name": request.json["name"]})\nreturn "ok"'), {}],
  ["a check of another value", flask('a = request.args["a"]\nb = request.args["b"]\nif a not in ALLOWED:\n    abort(400)\ncur.execute(f"SELECT {a} FROM t WHERE b = \'{b}\'")\nreturn "ok"'), { "sql-visitor": [10] }],
  ["starlette docs", { "a.py": 'from starlette.requests import Request\nfrom starlette.responses import HTMLResponse\nasync def h(request: Request):\n    n = request.query_params["n"]\n    return HTMLResponse("<h1>" + n + "</h1>")\n' }, { "html-visitor": [5] }],
  ["html escape", { "a.py": 'from starlette.requests import Request\nfrom starlette.responses import HTMLResponse\nimport html\nasync def h(request: Request):\n    n = html.escape(request.query_params["n"])\n    return HTMLResponse("<h1>" + n + "</h1>")\n' }, {}],
  ["markdown page", flask('t = request.form["t"]\nreturn render_template("a.html", t=Markup(bleach.clean(t)))'), {}],
  ["lambda event nested", { "h.py": "import os\ndef handler(event, context):\n    b = event.get('body')\n    os.system('echo ' + b)\n    key = event['Records'][0]['s3']['object']['key']\n    os.system('echo ' + key)\n" }, { "command-visitor": [4] }],
  ["mail text", flask('msg = f"Hi {request.form[\'name\']}"\nsend_mail(msg)\nflash(msg)\nreturn render_template("a.html", msg=msg)'), {}],
  ["return dict fstring", flask('return {"message": f"Hello {request.args[\'n\']}"}'), {}],
  ["return str", flask('return request.args["n"]'), {}],
  ["pickle in redis", flask('v = redis.get("k:" + request.args["k"])\nx = pickle.loads(v)\nreturn "ok"'), {}],
  ["dict get then sql", flask('t = {"a": "ta", "b": "tb"}.get(request.args["t"])\ncur.execute(f"SELECT * FROM {t}")\nT = {"a": "x"}\ncur.execute(f"SELECT * FROM {T[request.args[\'t\']]}")\nreturn "ok"'), {}],
  ["fetch then use answer", flask('d = requests.get("https://x.com").json()\ncur.execute(f"SELECT * FROM t WHERE a = \'{d[\'a\']}\'")\nreturn "ok"'), {}],
  ["urllib Request", flask('req = urllib.request.Request(request.args["u"], headers={"a": "b"})\nd = urllib.request.urlopen(req).read()\nreturn d'), { "fetch-visitor": [7] }],
  ["requests.request", flask('r = requests.request("GET", request.args["u"])\nreturn r.text'), { "fetch-visitor": [6] }],
];

const FAST: Case[] = [
  ["sql", fast('@app.get("/users")\ndef users(name: str, limit: int = 10):\n    c = sqlite3.connect("x").cursor()\n    c.execute(f"SELECT * FROM users WHERE name = \'{name}\' LIMIT {limit}")\n    return c.fetchall()\n'), { "sql-visitor": [8] }],
  ["int", fast('@app.get("/users/{user_id}")\ndef users(user_id: int, limit: int = 10):\n    c = sqlite3.connect("x").cursor()\n    c.execute(f"SELECT * FROM users WHERE id = {user_id} LIMIT {limit}")\n    return c.fetchall()\n'), {}],
  ["enum", fast('from enum import Enum\nclass Sort(str, Enum):\n    name = "name"\n    price = "price"\n@app.get("/users")\ndef users(sort: Sort = Sort.name):\n    c.execute(f"SELECT * FROM users ORDER BY {sort.value}")\n    return c.fetchall()\n'), {}],
  ["body", fast('class Item(BaseModel):\n    name: str\n    qty: int\n@app.post("/items")\nasync def add(item: Item):\n    await db.execute(f"INSERT INTO items VALUES (\'{item.name}\', {item.qty})")\n    await db.execute(f"UPDATE items SET qty = {item.qty}")\n'), { "sql-visitor": [10] }],
  ["fetch", fast('class Req(BaseModel):\n    url: HttpUrl\n    depth: int = 1\n@app.post("/scrape")\nasync def scrape(req: Req):\n    async with httpx.AsyncClient() as client:\n        r = await client.get(str(req.url))\n    return r.text\n'), { "fetch-visitor": [11] }],
  ["fetch checked", fast('class Req(BaseModel):\n    url: str\n    @field_validator("url")\n    def ok(cls, v):\n        return v\n@app.post("/scrape")\nasync def scrape(req: Req):\n    async with httpx.AsyncClient() as client:\n        r = await client.get(req.url)\n    return r.text\n'), {}],
  ["upload", fast('@app.post("/upload")\nasync def upload(file: UploadFile = File(...)):\n    path = f"uploads/{file.filename}"\n    with open(path, "wb") as f:\n        shutil.copyfileobj(file.file, f)\n    return {"path": path}\n'), { "upload-path": [8] }],
  ["upload path obj", fast('from pathlib import Path\nUPLOAD_DIR = Path("uploads")\n@app.post("/upload")\nasync def upload(file: UploadFile):\n    path = UPLOAD_DIR / file.filename\n    path.write_bytes(await file.read())\n    return {"ok": True}\n'), { "upload-path": [10] }],
  ["upload safe", fast('from pathlib import Path\nUPLOAD_DIR = Path("uploads")\n@app.post("/upload")\nasync def upload(file: UploadFile):\n    ext = os.path.splitext(file.filename)[1]\n    path = UPLOAD_DIR / f"{uuid4()}{ext}"\n    path.write_bytes(await file.read())\n    path = UPLOAD_DIR / Path(file.filename).name\n    path.write_bytes(await file.read())\n    return {"ok": True}\n'), {}],
  ["file", fast('from fastapi.responses import FileResponse\n@app.get("/files/{name}")\ndef one(name: str):\n    return FileResponse(f"files/{name}")\n@app.get("/any/{name:path}")\ndef two(name: str):\n    return FileResponse(f"files/{name}")\n@app.get("/q")\ndef three(name: str):\n    return FileResponse(path=os.path.join("files", name))\n'), { "file-visitor": [11, 14] }],
  ["redirect", fast('from fastapi.responses import RedirectResponse, HTMLResponse\n@app.get("/go")\ndef go(url: str):\n    return RedirectResponse(url)\n@app.get("/hi", response_class=HTMLResponse)\ndef hi(name: str):\n    return HTMLResponse(f"<h1>{name}</h1>")\n'), { "redirect-visitor": [8], "html-visitor": [11] }],
  ["depends", fast('@app.get("/me")\ndef me(user = Depends(get_user), db: Session = Depends(get_db)):\n    db.execute(text(f"SELECT * FROM t WHERE id = {user.id}"))\n'), {}],
  ["admin", fast('@app.get("/run")\ndef run_it(cmd: str, admin = Depends(require_admin)):\n    os.system(cmd)\n'), {}],
  ["query regex", fast('@app.get("/x")\ndef x(sort: str = Query("id", regex="^(id|name)$"), d: Literal["asc", "desc"] = "asc"):\n    c.execute(f"SELECT * FROM t ORDER BY {sort} {d}")\n'), {}],
  ["allowed", fast('@app.get("/x")\ndef x(sort: str = "id"):\n    allowed = {"id", "name"}\n    if sort not in allowed:\n        raise HTTPException(400)\n    c.execute(f"SELECT * FROM t ORDER BY {sort}")\n'), {}],
  ["sort open", fast('@app.get("/x")\nasync def x(sort: str = "id", db: AsyncSession = Depends(get_db)):\n    r = await db.execute(text(f"SELECT * FROM t ORDER BY {sort}"))\n'), { "sql-visitor": [7] }],
  ["optional", fast('@app.get("/x")\nasync def x(q: Optional[str] = None, u: str | None = None):\n    sql = "SELECT * FROM t"\n    if q:\n        sql += f" WHERE a LIKE \'%{q}%\'"\n    if u:\n        sql += f" AND b = \'{u}\'"\n    c.execute(sql)\n'), { "sql-visitor": [12] }],
  ["service", { "main.py": `${FA}from services.items import ItemService\n@app.get("/x")\ndef x(q: str, svc: ItemService = Depends()):\n    return svc.search(q)\n`, "services/items.py": "class ItemService:\n    def search(self, q: str):\n        return self.db.execute(f\"SELECT * FROM items WHERE name = '{q}'\")\n" }, { "sql-visitor": ["services/items.py:3"] }],
  ["router dep admin", fast('router = APIRouter(dependencies=[Depends(require_admin)])\n@router.post("/x")\ndef x(cmd: str):\n    os.system(cmd)\n'), {}],
  ["secret eval", fast('class C(BaseModel):\n    expression: str\n@app.post("/calc")\ndef calc(c: C):\n    return {"r": eval(c.expression)}\n'), { "eval-visitor": [9] }],
  ["eval no builtins", fast('class C(BaseModel):\n    expression: str\n@app.post("/calc")\ndef calc(c: C):\n    return {"r": eval(c.expression, {"__builtins__": {}}, {})}\n'), { "eval-visitor": [9] }],
  ["eval charset", fast('class C(BaseModel):\n    expression: str\n@app.post("/calc")\ndef calc(c: C):\n    if not all(ch in "0123456789+-*/(). " for ch in c.expression):\n        raise HTTPException(400)\n    return {"r": eval(c.expression)}\n'), {}],
  ["path constant + int", fast('@app.get("/i/{n}")\ndef i(n: int):\n    return FileResponse(f"img/{n}.png")\n'), {}],
  ["resolve check", fast('@app.get("/i")\ndef i(name: str):\n    p = (BASE / name).resolve()\n    if not p.is_relative_to(BASE):\n        raise HTTPException(404)\n    return FileResponse(p)\n'), {}],
  ["resolve parents check", fast('@app.get("/i")\ndef i(name: str):\n    p = (BASE / name).resolve()\n    if BASE not in p.parents:\n        raise HTTPException(404)\n    return FileResponse(p)\n'), {}],
  ["a page app that serves any file asked for", fast('@app.get("/{full_path:path}")\ndef spa(full_path: str):\n    p = os.path.join("dist", full_path)\n    if os.path.isfile(p):\n        return FileResponse(p)\n    return FileResponse("dist/index.html")\n'), { "file-visitor": [9] }],
  ["aiohttp session get", fast('import aiohttp\n@app.get("/p")\nasync def p(url: str):\n    async with aiohttp.ClientSession() as session:\n        async with session.get(url) as r:\n            return await r.text()\n'), { "fetch-visitor": [9] }],
];

const DJANGO: Case[] = [
  ["debug", { "shop/settings.py": 'INSTALLED_APPS = []\nSECRET_KEY = "django-insecure-abc#123kd93kd9sk29dkfj39dk"\nDEBUG = True\nALLOWED_HOSTS = ["*"]\n# django\n' }, { "debug-on": [3], "hosts-any": [4], "sign-secret-code": [2] }],
  ["debug env", { "shop/settings.py": 'import os\nINSTALLED_APPS = []\nSECRET_KEY = os.environ["SECRET_KEY"]\nDEBUG = os.environ.get("DEBUG") == "1"\nALLOWED_HOSTS = os.environ["HOSTS"].split(",")\n' }, {}],
  ["debug default", { "shop/settings.py": 'import os\nINSTALLED_APPS = []\nDEBUG = os.environ.get("DEBUG", "True") == "True"\n' }, { "debug-on": [3] }],
  ["dev settings", { "shop/settings/dev.py": 'INSTALLED_APPS = []\nDEBUG = True\nALLOWED_HOSTS = ["*"]\nSECRET_KEY = "dev"\n' }, {}],
  ["raw", { "shop/views.py": 'from django.shortcuts import render, redirect\nfrom django.http import HttpResponse\ndef search(request):\n    q = request.GET.get("q", "")\n    rows = Product.objects.raw(f"SELECT * FROM shop_product WHERE name LIKE \'%{q}%\'")\n    return render(request, "s.html", {"rows": rows, "q": q})\ndef hello(request):\n    return HttpResponse("Hi " + request.GET["name"])\ndef go(request):\n    return redirect(request.GET.get("next", "/"))\n' }, { "sql-visitor": [5], "html-visitor": [8], "redirect-visitor": [10] }],
  ["safe", { "shop/views.py": 'from django.shortcuts import render, redirect\nfrom django.utils.http import url_has_allowed_host_and_scheme\ndef search(request):\n    q = request.GET.get("q", "")\n    rows = Product.objects.raw("SELECT * FROM shop_product WHERE name LIKE %s", [f"%{q}%"])\n    n = Product.objects.filter(name__icontains=q)\n    return render(request, "s.html", {"rows": rows, "q": q})\ndef go(request):\n    nxt = request.GET.get("next", "/")\n    if url_has_allowed_host_and_scheme(nxt, allowed_hosts={request.get_host()}):\n        return redirect(nxt)\n    return redirect("/")\n' }, {}],
  ["csrf", { "shop/views.py": 'from django.views.decorators.csrf import csrf_exempt\nfrom django.contrib.auth.decorators import login_required\n@csrf_exempt\n@login_required\ndef change_email(request):\n    request.user.email = request.POST["email"]\n    request.user.save()\n    return JsonResponse({})\n@csrf_exempt\ndef stripe_webhook(request):\n    event = stripe.Webhook.construct_event(request.body, request.META["HTTP_STRIPE_SIGNATURE"], S)\n    order.save()\n    return JsonResponse({})\n' }, { "csrf-off": [5] }],
  ["a Django view class", { "v.py": "from django.views import View\nclass A(View):\n    def get(self, request):\n        with connection.cursor() as c:\n            c.execute('SELECT * FROM t WHERE a = %s' % request.GET['a'])\n    def get_queryset(self):\n        q = self.request.GET.get('q')\n        return M.objects.extra(where=[f\"name = '{q}'\"])\n" }, { "sql-visitor": [5, 8] }],
  ["Django REST framework", { "v.py": "from rest_framework.views import APIView\nclass A(APIView):\n    def post(self, request):\n        cmd = request.data.get('cmd')\n        os.system(f'convert {cmd}')\n        r = requests.get(request.data['url'])\n        s = S(data=request.data)\n        s.is_valid(raise_exception=True)\n        s.save()\n" }, { "command-visitor": [5], "fetch-visitor": [6] }],
];

const KEYS: Case[] = [
  ["debug open", { "app.py": `${FL}app.run(debug=True)\n` }, { "debug-console": [4] }],
  ["debug main", { "app.py": `${FL}if __name__ == "__main__":\n    app.run(debug=True)\n` }, {}],
  ["debug docker", { "app.py": `${FL}if __name__ == "__main__":\n    app.run(host="0.0.0.0", debug=True)\n`, Dockerfile: 'FROM python:3.12\nCOPY . .\nCMD ["python", "app.py"]\n' }, { "debug-console": ["app.py:5"] }],
  ["secret", { "app.py": `${FL}app.secret_key = "supersecretkey"\n` }, { "sign-secret-known": [4] }],
  ["secret random", { "app.py": `${FL}app.config["SECRET_KEY"] = "c9f1d0a87be24f6e9d3b5a7c1e2f4a6b"\n` }, { "sign-secret-code": [4] }],
  ["secret env", { "app.py": `${FL}app.secret_key = os.environ["SECRET_KEY"]\napp.config["SECRET_KEY"] = os.environ.get("SECRET_KEY")\napp.config["JWT_SECRET_KEY"] = os.urandom(24)\n` }, {}],
  ["secret fallback", { "app.py": `${FL}app.secret_key = os.environ.get("SECRET_KEY", "dev")\n` }, { "secret-fallback": [4] }],
  ["secret or", { "config.py": `import os\nclass Config:\n    # flask\n    SECRET_KEY = os.environ.get("SECRET_KEY") or "you-will-never-guess"\n    SESSION_COOKIE_NAME = "s"\n` }, { "secret-fallback": [4] }],
  ["secret fallback refused", { "config.py": `import os\nfrom flask import Flask\nSECRET_KEY = os.environ.get("SECRET_KEY", "dev-only")\nif SECRET_KEY == "dev-only" and PROD:\n    raise RuntimeError("SECRET_KEY")\n` }, {}],
  ["fastapi docs key", { "auth.py": `from jose import jwt\nSECRET_KEY = "09d25e094faa6ca2556c818166b7a9563b93f7099f6f0f4caa6cf63b88e8d3e7"\nALGORITHM = "HS256"\n` }, { "sign-secret-known": [2] }],
  ["pydantic settings", { "config.py": `from pydantic_settings import BaseSettings\nclass Settings(BaseSettings):\n    jwt_secret: str = "change-me"\n    jwt_algorithm: str = "HS256"\n` }, { "secret-fallback": [3] }],
  ["cors", { "main.py": 'from fastapi import FastAPI\nfrom fastapi.middleware.cors import CORSMiddleware\napp = FastAPI()\napp.add_middleware(\n    CORSMiddleware,\n    allow_origins=["*"],\n    allow_credentials=True,\n    allow_methods=["*"],\n)\n@app.post("/login")\ndef login(response: Response):\n    response.set_cookie("session", "x", httponly=True)\n' }, { "cors-any": [5] }],
  ["cors var", { "main.py": 'from fastapi import FastAPI\nfrom fastapi.middleware.cors import CORSMiddleware\napp = FastAPI()\norigins = ["*"]\napp.add_middleware(\n    CORSMiddleware,\n    allow_origins=origins,\n    allow_credentials=True,\n)\n@app.post("/login")\ndef login(response: Response):\n    response.set_cookie("session", "x", httponly=True)\n' }, { "cors-any": [6] }],
  ["cors no cookies", { "main.py": 'from fastapi import FastAPI\nfrom fastapi.middleware.cors import CORSMiddleware\napp = FastAPI()\napp.add_middleware(CORSMiddleware, allow_origins=["*"], allow_credentials=True)\n' }, {}],
  ["cors listed", { "main.py": 'from fastapi import FastAPI\nfrom fastapi.middleware.cors import CORSMiddleware\napp = FastAPI()\napp.add_middleware(CORSMiddleware, allow_origins=["https://a.com"], allow_credentials=True)\ndef l(response): response.set_cookie("a", "b")\n' }, {}],
  ["flask cors", { "app.py": `${FL}from flask_cors import CORS\nCORS(app, supports_credentials=True)\nCORS(app, origins=["https://a.com"], supports_credentials=True)\nsession["u"] = 1\n` }, { "cors-any": [5] }],
  ["tls", { "a.py": 'import requests\nrequests.get("https://api.x.com", verify=False)\nrequests.get("https://localhost:8443", verify=False)\ns = requests.Session()\ns.verify = False\n' }, { "tls-off": [2, 5] }],
  ["passwords", { "a.py": 'import hashlib\ndef hash_password(password):\n    return hashlib.sha256(password.encode()).hexdigest()\ndef etag(body):\n    return hashlib.md5(body).hexdigest()\ndef old(pw):\n    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 100000)\n' }, { "password-fast-hash": [3] }],
  ["pwned", { "a.py": 'import hashlib\ndef pwned(password):\n    d = hashlib.sha1(password.encode()).hexdigest()\n    return requests.get(f"https://api.pwnedpasswords.com/range/{d[:5]}")\n' }, {}],
  ["random", { "a.py": "import random, string, secrets\ndef generate_otp():\n    return str(random.randint(100000, 999999))\ntoken = ''.join(random.choices(string.ascii_letters + string.digits, k=32))\ncolor = random.choice(COLORS)\nreset_token = secrets.token_urlsafe(32)\nnext_token = random.choice(vocab)\n" }, { "random-token": [3, 4] }],
  ["jwt", { "a.py": 'from fastapi import FastAPI\nimport jwt\ndef user(token):\n    return jwt.decode(token, options={"verify_signature": False})\ndef user2(token):\n    return jwt.decode(token, KEY, algorithms=["HS256"])\n' }, { "jwt-unverified": [4] }],
  ["jwt peek then verify", { "a.py": 'from fastapi import FastAPI\nimport jwt\ndef user(token):\n    kid = jwt.decode(token, options={"verify_signature": False})["kid"]\n    return jwt.decode(token, KEYS[kid], algorithms=["RS256"])\n' }, {}],
  ["cli script", { "tool.py": 'import argparse, os, subprocess\np = argparse.ArgumentParser()\na = p.parse_args()\nos.system("ls " + a.dir)\nsubprocess.run(a.cmd, shell=True)\neval(a.x)\n' }, {}],
  ["sys.argv", { "tool.py": 'import sys, os, hashlib, random\nos.system("ls " + sys.argv[1])\nh = hashlib.md5(password.encode())\ntoken = random.randint(1000, 9999)\n' }, {}],
  ["secret name constants", { "a.py": 'import jwt\nSESSION_KEY = "user_id"\nTOKEN_KEY = "auth_token"\nJWT_SECRET = "JWT_SECRET"\nSECRET_KEY = ""\nSECRET_KEY = None\nAPP_SECRET_KEY = config["x"]\nSECRET_KEY_FILE = "/run/secrets/x"\n' }, {}],
  ["secret from docs", { "a.py": "from flask import Flask\napp = Flask(__name__)\napp.config.from_mapping(SECRET_KEY='dev', DATABASE='x')\n" }, { "sign-secret-known": [3] }],
  ["secret generated fallback", { "a.py": "from flask import Flask\nimport os, secrets\napp = Flask(__name__)\napp.secret_key = os.environ.get('SECRET_KEY') or secrets.token_hex(32)\napp.config['SECRET_KEY'] = os.environ.get('SECRET_KEY', os.urandom(32))\n" }, {}],
  ["secret refused empty", { "a.py": "import os, jwt\nSECRET_KEY = os.getenv('SECRET_KEY', '')\nif not SECRET_KEY:\n    raise RuntimeError('SECRET_KEY missing')\n" }, {}],
  ["secret under debug", { "a.py": "import os\nfrom flask import Flask\nif DEBUG:\n    SECRET_KEY = 'dev'\nelse:\n    SECRET_KEY = os.environ['SECRET_KEY']\n" }, {}],
  ["secret session middleware", { "a.py": "from fastapi import FastAPI\napp.add_middleware(SessionMiddleware, secret_key='some-random-string')\n" }, { "sign-secret-known": [2] }],
  ["stripe key not this rule", { "a.py": "import stripe\nfrom flask import Flask\nstripe.api_key = 'x'\nSTRIPE_SECRET_KEY = 'x'\nAWS_SECRET_ACCESS_KEY = 'x'\n" }, {}],
  ["ml random", { "a.py": "import random\ndef sample_tokens(vocab):\n    token = random.choice(vocab)\n    tokens = random.sample(vocab, 5)\n    next_token = random.choices(range(n), weights=p)[0]\n    return token\n" }, {}],
  ["jitter", { "a.py": "import random, time\ncode = random.randint(1, 6)\ntime.sleep(random.random())\nseed = random.randint(0, 100000)\nuser_id = random.randint(0, 1000)\n" }, {}],
  ["md5 cache key", { "a.py": "import hashlib\ndef key(url, password_hint):\n    return hashlib.md5(url.encode()).hexdigest()\nh = hashlib.sha256(token.encode()).hexdigest()\npassword_reset_hash = hashlib.sha256(password_reset_token.encode()).hexdigest()\n" }, {}],
  ["verify false comment", { "a.py": "import requests\n# requests.get(u, verify=False)\ns = 'verify=False'\nrequests.get(u, verify=VERIFY)\nrequests.get(u, verify=True)\n" }, {}],
  ["verify false debug", { "a.py": "import requests\nif settings.DEBUG:\n    requests.get(u, verify=False)\n" }, {}],
  ["httpx verify", { "a.py": "import httpx\nclient = httpx.Client(verify=False, timeout=3)\n" }, { "tls-off": [2] }],
  ["ssl ctx", { "a.py": "import ssl\nctx = ssl.create_default_context()\nctx.check_hostname = False\nctx.verify_mode = ssl.CERT_NONE\n" }, { "tls-off": [4] }],
  ["notebooks", { "notebooks/a.py": "import requests\nrequests.get('https://a.com', verify=False)\n" }, {}],
  ["tls option", { "a.py": "import ssl\ndef ctx(verify):\n    c = ssl.create_default_context()\n    if not verify:\n        c.verify_mode = ssl.CERT_NONE\n    c.verify_mode = ssl.CERT_NONE if skip else ssl.CERT_REQUIRED\n    if (\n        verify is False\n    ):\n        c.verify_mode = ssl.CERT_NONE\n    return c\n" }, {}],
  ["oauth answer", { "a.py": "from fastapi import FastAPI\nimport jwt, httpx\nasync def callback(code):\n    token_response = (await client.post(TOKEN_URL, data={'code': code})).json()\n    claims = jwt.decode(token_response['id_token'], options={'verify_signature': False})\n    id_token = token_response['id_token']\n    return jwt.decode(id_token, options={'verify_signature': False})\n" }, {}],
  ["own token in a program", { "a.py": "import jwt\ndef tenant(token):\n    return jwt.decode(token, options={'verify_signature': False})['tid']\n" }, {}],
  ["digest login", { "a.py": "import hashlib\ndef answer(user, realm, password):\n    return hashlib.md5(f'{user}:{realm}:{password}'.encode()).hexdigest()\n" }, {}],
  ["secrets mends a letter", { "a.py": "import random, secrets, string\ndef generate_password():\n    p = secrets.token_urlsafe(16)\n    return p.replace('-', random.choice(string.ascii_letters))\n" }, {}],
  ["secret as a word", { "a.py": "from flask import Flask\nsecret = 'a short sentence'\nprint(secret)\n" }, {}],
  ["cnonce", { "a.py": "import random\ncnonce = str(random.randint(0, 10000000))\nbarcode = random.randint(100000, 999999)\n" }, {}],
  ["a token out of the request's own JSON", flask("data = request.get_json()\nuser = jwt.decode(data['token'], options={'verify_signature': False})\nreturn jsonify(user)"), { "jwt-unverified": [7] }],
];

const PHP: Case[] = [
  ["mysqli", php('$id = $_GET["id"];\n$r = mysqli_query($conn, "SELECT * FROM users WHERE id = $id");'), { "sql-visitor": [3] }],
  ["php int", php('$id = (int)$_GET["id"];\n$n = intval($_GET["n"]);\n$r = mysqli_query($conn, "SELECT * FROM users WHERE id = $id AND n = $n");'), {}],
  ["escape", php('$u = mysqli_real_escape_string($conn, $_POST["u"]);\n$r = mysqli_query($conn, "SELECT * FROM users WHERE u = \'$u\'");'), {}],
  ["login", php('$username = $_POST["username"];\n$password = $_POST["password"];\n$sql = "SELECT * FROM users WHERE username = \'" . $username . "\' AND password = \'" . $password . "\'";\n$result = $conn->query($sql);'), { "sql-visitor": [5] }],
  ["prepared", php('$stmt = $pdo->prepare("SELECT * FROM users WHERE id = ?");\n$stmt->execute([$_GET["id"]]);\n$s = $conn->prepare("SELECT * FROM t WHERE a = ?");\n$s->bind_param("s", $_POST["a"]);'), {}],
  ["prepare pasted", php('$stmt = $pdo->prepare("SELECT * FROM users WHERE id = {$_GET[\'id\']}");\n$stmt->execute();'), { "sql-visitor": [2] }],
  ["echo", php('echo "Hello " . $_GET["name"];'), { "html-visitor": [2] }],
  ["echo safe", php('echo "Hello " . htmlspecialchars($_GET["name"]);\necho isset($_GET["x"]) ? "yes" : "no";\necho count($_GET["l"]);\necho json_encode($_GET["name"]);'), {}],
  ["echo ??", php('$name = $_GET["name"] ?? "you";\nif (empty($name)) { die("no"); }\n?><h1>Hi <?= $name ?></h1>'), { "html-visitor": [4] }],
  ["echo ?? safe", php('$name = htmlspecialchars($_GET["name"] ?? "you", ENT_QUOTES);\n?><h1>Hi <?= $name ?></h1><?php echo $_POST["a"] == "b" ? "c" : "d"; ?>'), {}],
  ["echo json header", php('header("Content-Type: application/json");\necho "{\\"a\\":\\"" . $_GET["name"] . "\\"}";'), {}],
  ["trim echo", php('$q = trim($_GET["q"]);\nprint("Results for $q");'), { "html-visitor": [3] }],
  ["system", php('$ip = $_POST["ip"];\n$out = shell_exec("ping -c 4 " . $ip);\nexec("whois $ip", $o);\n$x = `ls $ip`;'), { "command-visitor": [3, 4, 5] }],
  ["system safe", php('$ip = escapeshellarg($_POST["ip"]);\n$out = shell_exec("ping -c 4 " . $ip);\nif (!filter_var($_POST["b"], FILTER_VALIDATE_IP)) die("x");\nsystem("ping " . $_POST["b"]);'), {}],
  ["eval", php('eval("\\$r = " . $_GET["e"] . ";");'), { "eval-visitor": [2] }],
  ["unserialize", php('$d = unserialize(base64_decode($_COOKIE["prefs"]));\n$e = unserialize($_COOKIE["prefs"], ["allowed_classes" => false]);'), { "unserialize-visitor": [2] }],
  ["include", php('$page = $_GET["page"];\ninclude("pages/" . $page . ".php");'), { "include-visitor": [3] }],
  ["include safe", php('$page = $_GET["page"] ?? "home";\n$ok = ["home", "about"];\nif (!in_array($page, $ok)) { $page = "home"; }\ninclude "pages/$page.php";\nswitch ($_GET["p"]) { case "a": include "a.php"; }\ninclude __DIR__ . "/header.php";'), {}],
  ["include basename", php('include("pages/" . basename($_GET["page"]) . ".php");'), {}],
  ["readfile", php('$file = "files/" . $_GET["file"];\nif (file_exists($file)) { readfile($file); }'), { "file-visitor": [3] }],
  ["readfile safe", php('$file = realpath("files/" . $_GET["file"]);\nif (strpos($file, realpath("files")) !== 0) { die(); }\nreadfile($file);\nreadfile("files/" . basename($_GET["f"]));'), {}],
  ["fetch", php('$url = $_GET["url"];\n$html = file_get_contents($url);\n$ch = curl_init($url);\ncurl_setopt($ch, CURLOPT_URL, $_POST["link"]);'), { "fetch-visitor": [3, 4, 5] }],
  ["fetch fixed", php('$html = file_get_contents("https://api.x.com/?q=" . urlencode($_GET["q"]));\n$ch = curl_init("https://api.x.com/" . $_GET["id"]);'), {}],
  ["redirect", php('header("Location: " . $_GET["next"]);\nexit;'), { "redirect-visitor": [2] }],
  ["redirect safe", php('header("Location: /item.php?id=" . $_GET["id"]);\nheader("Location: login.php");\nheader("Location: " . $_SERVER["PHP_SELF"]);'), {}],
  ["upload", php('$target = "uploads/" . basename($_FILES["file"]["name"]);\nmove_uploaded_file($_FILES["file"]["tmp_name"], $target);'), { "upload-visitor": [3] }],
  ["upload type", php('$target = "uploads/" . basename($_FILES["file"]["name"]);\n$type = strtolower(pathinfo($target, PATHINFO_EXTENSION));\nif ($type != "jpg" && $type != "png") { die("no"); }\nmove_uploaded_file($_FILES["file"]["tmp_name"], $target);'), {}],
  ["upload ext in list", php('$ext = pathinfo($_FILES["f"]["name"], PATHINFO_EXTENSION);\n$allowed = ["jpg", "png"];\nif (!in_array($ext, $allowed)) { exit("no"); }\nmove_uploaded_file($_FILES["f"]["tmp_name"], "uploads/" . uniqid() . "." . $ext);'), {}],
  ["hash", php('$p = md5($_POST["password"]);\n$q = password_hash($_POST["password"], PASSWORD_DEFAULT);\n$e = md5($email);'), { "password-fast-hash": [2] }],
  ["token", php('$token = md5(rand());\n$otp = rand(100000, 999999);\n$c = rand(1, 6);\n$t = bin2hex(random_bytes(32));'), { "random-token": [2, 3] }],
  ["curl tls", php('curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);'), { "tls-off": [2] }],
  ["function", { "public/x.php": '<?php\nrequire "db.php";\n$u = find_user($_GET["name"]);\n', "public/db.php": '<?php\nfunction find_user($name) {\n  global $conn;\n  return mysqli_query($conn, "SELECT * FROM users WHERE name = \'$name\'");\n}\n' }, { "sql-visitor": ["public/db.php:4"] }],
  ["raw", ctl('$q = $request->input("q");\n$rows = DB::select("SELECT * FROM items WHERE name LIKE \'%$q%\'");\n$b = Item::whereRaw("name = \'" . $request->name . "\'")->get();\nreturn view("x", ["rows" => $rows]);'), { "sql-visitor": [9, 10] }],
  ["safe", ctl('$q = $request->input("q");\n$rows = DB::select("SELECT * FROM items WHERE name LIKE ?", ["%$q%"]);\n$b = Item::where("name", $request->name)->orderBy("id")->get();\n$c = Item::whereRaw("lower(name) = ?", [$q])->get();\nreturn view("x", ["rows" => $rows, "q" => $q]);'), {}],
  ["validated in", ctl('$request->validate(["sort" => "required|in:id,name", "id" => "integer"]);\n$sort = $request->input("sort");\n$rows = DB::select("SELECT * FROM items WHERE id = {$request->id} ORDER BY $sort");'), {}],
  ["Laravel, redirect", ctl('return redirect($request->input("next"));'), { "redirect-visitor": [8] }],
  ["Laravel, redirect safe", ctl('return redirect()->route("home", ["q" => $request->q]);'), {}],
  ["blade", { ...ctl('$q = $request->input("q");\nreturn view("items.search", compact("q"));'), "resources/views/items/search.blade.php": "<h1>{!! $q !!}</h1>\n<h2>{{ $q }}</h2>\n{!! $body !!}\n" }, { "html-visitor": ["resources/views/items/search.blade.php:1"] }],
  ["blade direct", { "resources/views/a.blade.php": "<input value='{!! request('q') !!}'>\n{!! csrf_field() !!}\n{!! nl2br(e(request('x'))) !!}" }, { "html-visitor": [1] }],
  ["Laravel, upload", ctl('$file = $request->file("doc");\n$file->move(public_path("docs"), $file->getClientOriginalName());'), { "upload-visitor": [9] }],
  ["upload safe", ctl('$request->validate(["doc" => "required|mimes:pdf,png|max:2048"]);\n$file = $request->file("doc");\n$file->move(public_path("docs"), $file->getClientOriginalName());'), {}],
  ["store", ctl('$path = $request->file("doc")->store("docs");'), {}],
  ["config debug", { "config/app.php": "<?php\nreturn [\n  'debug' => (bool) env('APP_DEBUG', true),\n  'key' => env('APP_KEY'),\n];\n" }, { "debug-on": [3] }],
  ["config ok", { "config/app.php": "<?php\nreturn [\n  'debug' => (bool) env('APP_DEBUG', false),\n  'key' => env('APP_KEY'),\n];\n" }, {}],
  ["cors", php('header("Access-Control-Allow-Origin: " . $_SERVER["HTTP_ORIGIN"]);\nheader("Access-Control-Allow-Credentials: true");'), { "cors-any": [2] }],
  ["cors list", php('$ok = ["https://a.com"];\nif (in_array($_SERVER["HTTP_ORIGIN"], $ok)) header("Access-Control-Allow-Origin: " . $_SERVER["HTTP_ORIGIN"]);\nheader("Access-Control-Allow-Credentials: true");'), {}],
  ["jwt key", php('use Firebase\\JWT\\JWT;\n$secret_key = "my_secret_key_123";\n$jwt = JWT::encode($payload, $secret_key, "HS256");'), { "sign-secret-known": [3] }],
  ["wordpress", php('global $wpdb;\n$id = $_GET["id"];\n$r = $wpdb->get_results("SELECT * FROM t WHERE id = $id");\n$s = $wpdb->get_results($wpdb->prepare("SELECT * FROM t WHERE id = %d", $id));'), { "sql-visitor": [4] }],
  ["insert form", php('$name = $_POST["name"];\n$email = $_POST["email"];\n$sql = "INSERT INTO users (name, email) VALUES (\'$name\', \'$email\')";\nif ($conn->query($sql) === TRUE) { echo "ok"; }'), { "sql-visitor": [5] }],
  ["heredoc", php('$q = $_GET["q"];\n$sql = <<<SQL\nSELECT * FROM t\nWHERE a = \'$q\'\nSQL;\n$pdo->query($sql);'), { "sql-visitor": [7] }],
  ["numeric check", php('if (!is_numeric($_GET["id"])) { die("bad"); }\n$r = $pdo->query("SELECT * FROM t WHERE id = " . $_GET["id"]);\n$id = $_GET["b"];\nif (!ctype_digit($id)) exit;\n$pdo->query("SELECT * FROM t WHERE id = $id");'), {}],
  ["filter int", php('$id = filter_input(INPUT_GET, "id", FILTER_VALIDATE_INT);\n$pdo->query("SELECT * FROM t WHERE id = $id");\n$e = filter_var($_POST["e"], FILTER_VALIDATE_EMAIL);\n$pdo->query("SELECT * FROM t WHERE e = \'$e\'");'), {}],
  ["class", { "public/x.php": '<?php\nclass Users {\n  private $db;\n  public function find($name) {\n    return $this->db->query("SELECT * FROM users WHERE name = \'" . $name . "\'");\n  }\n  public function safe($name) {\n    $s = $this->db->prepare("SELECT * FROM users WHERE name = :n");\n    $s->execute(["n" => $name]);\n  }\n}\n$users = new Users();\n$users->find($_GET["name"]);\n$users->safe($_GET["name"]);\n' }, { "sql-visitor": [5] }],
  ["stored text", php('while ($row = $r->fetch_assoc()) { echo "<td>" . $row["name"] . "</td>"; }\necho $title;'), {}],
  ["self", php('?><form action="<?php echo $_SERVER["PHP_SELF"]; ?>"><?php'), { "html-visitor": [2] }],
  ["self safe", php('?><form action="<?php echo htmlspecialchars($_SERVER["PHP_SELF"]); ?>"><?php'), {}],
  ["switch page", php('switch ($_GET["page"]) {\n  case "a": $f = "a.php"; break;\n  default: $f = "home.php";\n}\ninclude $f;'), {}],
  ["page map", php('$pages = ["a" => "a.php"];\n$p = $_GET["p"];\nif (isset($pages[$p])) { include $pages[$p]; }\nif (array_key_exists($p, $pages)) { include "x/$p.php"; }'), {}],
  ["escape loop", php('foreach ($_POST as $k => $v) { $data[$k] = $conn->real_escape_string($v); }\n$conn->query("INSERT INTO t VALUES (\'{$data[\'a\']}\')");'), {}],
  ["foreach raw", php('foreach ($_POST["ids"] as $id) { $conn->query("DELETE FROM t WHERE id = $id"); }'), { "sql-visitor": [2] }],
  ["sprintf", php('$sql = sprintf("SELECT * FROM t WHERE a = \'%s\' AND b = %d", $_GET["a"], $_GET["b"]);\nmysqli_query($c, $sql);\nmysqli_query($c, sprintf("SELECT * FROM t WHERE b = %d", $_GET["b"]));'), { "sql-visitor": [3] }],
  ["sprintf escaped", php('$sql = sprintf("SELECT * FROM t WHERE a = \'%s\'", mysqli_real_escape_string($c, $_GET["a"]));\nmysqli_query($c, $sql);'), {}],
  ["json body", php('$data = json_decode(file_get_contents("php://input"), true);\n$conn->query("SELECT * FROM t WHERE a = \'" . $data["a"] . "\'");\n$conn->query("SELECT * FROM t WHERE a = " . intval($data["a"]));'), { "sql-visitor": [3] }],
  ["session", php('$pdo->query("SELECT * FROM t WHERE id = " . $_SESSION["id"]);\necho $_SESSION["name"];'), {}],
  ["download list", php('$files = scandir("files");\n$f = $_GET["f"];\nif (!in_array($f, $files, true)) { http_response_code(404); exit; }\nreadfile("files/" . $f);'), {}],
  ["image upload", php('$check = getimagesize($_FILES["f"]["tmp_name"]);\nif ($check === false) die("no");\n$ext = strtolower(pathinfo($_FILES["f"]["name"], PATHINFO_EXTENSION));\nif (!preg_match("/^(jpg|png)$/", $ext)) die("no");\nmove_uploaded_file($_FILES["f"]["tmp_name"], "uploads/" . $_FILES["f"]["name"]);'), {}],
  ["upload own name", php('$name = $_FILES["f"]["name"];\n$dir = "uploads/";\nif (!is_dir($dir)) { mkdir($dir); }\nmove_uploaded_file($_FILES["f"]["tmp_name"], $dir . $name);'), { "upload-visitor": [5] }],
  ["upload new name", php('move_uploaded_file($_FILES["f"]["tmp_name"], "uploads/" . bin2hex(random_bytes(8)) . ".jpg");'), {}],
  ["form request", { "app/Http/Controllers/A.php": '<?php\nuse App\\Http\\Requests\\StoreItem;\nclass A extends Controller {\n  public function s(StoreItemRequest $request) {\n    DB::select("SELECT * FROM t ORDER BY " . $request->sort);\n    DB::select("SELECT * FROM t WHERE a = \'" . $request->q . "\'");\n  }\n}\n', "app/Http/Requests/StoreItemRequest.php": '<?php\nclass StoreItemRequest extends FormRequest {\n  public function rules() { return ["sort" => "required|in:id,name", "q" => "required|string"]; }\n}\n' }, { "sql-visitor": ["app/Http/Controllers/A.php:6"] }],
  ["http", ctl('$r = Http::get($request->input("url"));\n$s = Http::get("https://api.x.com", ["q" => $request->q]);\n$t = Http::withToken($t)->get($request->url);'), { "fetch-visitor": [8, 10] }],
  ["service", { "app/Http/Controllers/A.php": '<?php\nuse Illuminate\\Http\\Request;\nclass A extends Controller {\n  public function __construct(private ItemService $items) {}\n  public function s(Request $request) {\n    return $this->items->search($request->input("q"));\n  }\n}\n', "app/Services/ItemService.php": '<?php\nclass ItemService {\n  public function search($q) {\n    return DB::select("SELECT * FROM items WHERE name = \'$q\'");\n  }\n}\n' }, { "sql-visitor": ["app/Services/ItemService.php:4"] }],
  ["proc_open", php('proc_open(["convert", $_GET["f"], "x.png"], $d, $pipes);\nproc_open("convert " . $_GET["f"], $d, $pipes);'), { "command-visitor": [3] }],
];

const RUBY: Case[] = [
  ["where", rb('@items = Item.where("name = \'#{params[:q]}\'")'), { "sql-visitor": [3] }],
  ["where safe", rb('@items = Item.where("name = ?", params[:q])\n@b = Item.where(name: params[:q])\n@c = Item.where("name = :q", q: params[:q])\n@d = Item.find(params[:id])'), {}],
  ["to_i", rb('@items = Item.where("id > #{params[:id].to_i}")\n@x = Item.find_by_sql("SELECT * FROM items WHERE name = \'#{params[:q]}\'")'), { "sql-visitor": [4] }],
  ["system", rb('system("convert #{params[:file]} out.png")\nout = `ls #{params[:dir]}`'), { "command-visitor": [3, 4] }],
  ["system safe", rb('system("convert", params[:file], "out.png")\nsystem("convert #{Shellwords.escape(params[:file])} out.png")'), {}],
  ["redirect", rb('redirect_to params[:next]'), { "redirect-visitor": [3] }],
  ["redirect safe", rb('redirect_to item_path(params[:id])\nredirect_to url_from(params[:next]) || root_path\nredirect_to @item, notice: "ok"'), {}],
  ["redirect 7", { ...rb('redirect_to params[:next]'), "config/application.rb": "module A\n  class Application < Rails::Application\n    config.load_defaults 7.1\n  end\nend\n" }, {}],
  ["marshal", rb('x = Marshal.load(Base64.decode64(cookies[:prefs]))'), { "unserialize-visitor": [3] }],
  ["send_file", rb('send_file Rails.root.join("files", params[:name])'), { "file-visitor": [3] }],
  ["send_file safe", rb('send_file Rails.root.join("files", File.basename(params[:name]))'), {}],
  ["html_safe", rb('render html: "<b>#{params[:q]}</b>".html_safe'), { "html-visitor": [3] }],
  ["erb", { ...rb('@q = params[:q]'), "app/views/items/index.html.erb": "<%= raw @q %>\n<%= @q %>\n<%= raw params[:z] %>\n<%= sanitize(params[:z]).html_safe %>\n<%= @body.html_safe %>" }, { "html-visitor": ["app/views/items/index.html.erb:1", "app/views/items/index.html.erb:3"] }],
  ["open", rb('data = URI.open(params[:url]).read\nr = Net::HTTP.get(URI(params[:url]))'), { "fetch-visitor": [3, 4] }],
  ["csrf", { "app/controllers/a_controller.rb": "class AController < ApplicationController\n  skip_before_action :verify_authenticity_token\n  def update\n    current_user.update(email: params[:email])\n  end\nend\n" }, { "csrf-off": [2] }],
  ["csrf webhook", { "app/controllers/hooks_controller.rb": "class HooksController < ApplicationController\n  skip_before_action :verify_authenticity_token\n  def stripe\n    event = Stripe::Webhook.construct_event(payload, request.env['HTTP_STRIPE_SIGNATURE'], S)\n    current_user.update(x: 1)\n  end\nend\n" }, {}],
  ["jwt", { "app/controllers/a_controller.rb": "class AController < ApplicationController\n  def x\n    render json: params[:x]\n  end\nend\n", "lib/a.rb": "class JsonWebToken\n  SECRET_KEY = 'my_secret'\n  def self.encode(p)\n    JWT.encode(p, SECRET_KEY)\n  end\n  def self.decode(t)\n    JWT.decode(t, nil, false)\n  end\nend\n" }, { "sign-secret-known": ["lib/a.rb:2"], "jwt-unverified": ["lib/a.rb:7"] }],
  ["sinatra", { "app.rb": "require 'sinatra'\nget '/x' do\n  \"<h1>#{params['q']}</h1>\"\nend\nget '/f' do\n  File.read(\"files/\" + params[:name])\nend\n" }, { "file-visitor": [6] }],
  ["connection", rb('id = params[:id]\nActiveRecord::Base.connection.execute("DELETE FROM items WHERE id = #{id}")\nq = ActiveRecord::Base.connection.quote(params[:q])\nActiveRecord::Base.connection.execute("SELECT * FROM t WHERE a = #{q}")'), { "sql-visitor": [4] }],
  ["like", rb('q = params[:q]\n@items = Item.where("name LIKE \'%#{q}%\'").order(:id) if q.present?'), { "sql-visitor": [4] }],
  ["like bound", rb('q = "%#{params[:q]}%"\n@items = Item.where("name LIKE ?", q)\n@b = Item.where("name LIKE :q", q: "%#{params[:q]}%")'), {}],
  ["x", rb('out = %x(ls #{params[:dir]})\nIO.popen(["ls", params[:dir]])\neval(params[:code])\nrender inline: params[:t]'), { "command-visitor": [3], "eval-visitor": [5], "template-visitor": [6] }],
  ["allow list", rb('sort = %w[id name].include?(params[:sort]) ? params[:sort] : "id"\n@items = Item.where("1 = 1 ORDER BY #{sort}")\nreturn head(400) unless ALLOWED.include?(params[:k])\nsystem("run #{params[:k]}")'), {}],
  ["sanitize_sql", rb('@items = Item.where(ActiveRecord::Base.sanitize_sql(["name = ?", params[:q]]))\n@p = Item.new(params.require(:item).permit(:name))\n@p.save'), {}],
  ["private helper", { "app/controllers/a_controller.rb": "class AController < ApplicationController\n  def index\n    @r = search(params[:q])\n  end\n\n  private\n\n  def search(q)\n    Item.where(\"name = '#{q}'\")\n  end\nend\n" }, { "sql-visitor": [9] }],
  ["admin", { "app/controllers/admin/a_controller.rb": "class Admin::AController < ApplicationController\n  before_action :require_admin\n  def index\n    Item.where(\"name = '#{params[:q]}'\")\n  end\nend\n" }, {}],
  ["popen text", rb('IO.popen("ls #{params[:dir]}")\nIO.popen(["sh", "-c", params[:c]])'), { "command-visitor": [3, 4] }],
  ["case", rb('case params[:sort]\nwhen "a", "b" then sort = params[:sort]\nelse sort = "a"\nend\nItem.where("x = 1 ORDER BY #{params[:sort]}")'), {}],
];

const GO: Case[] = [
  ["sprintf", go('id := r.URL.Query().Get("id")\nq := fmt.Sprintf("SELECT * FROM users WHERE id = \'%s\'", id)\nrows, err := db.Query(q)'), { "sql-visitor": [9] }],
  ["params", go('id := r.URL.Query().Get("id")\nrows, err := db.Query("SELECT * FROM users WHERE id = $1", id)\ndb.QueryRowContext(ctx, "SELECT 1 FROM t WHERE a = ?", r.FormValue("a"))'), {}],
  ["atoi", go('id, err := strconv.Atoi(r.URL.Query().Get("id"))\nif err != nil { return }\nrows, err := db.Query(fmt.Sprintf("SELECT * FROM users WHERE id = %d", id))'), {}],
  ["concat ctx", go('name := r.FormValue("name")\nrow := db.QueryRowContext(r.Context(), "SELECT * FROM users WHERE name = \'" + name + "\'")'), { "sql-visitor": [8] }],
  ["command", go('cmd := exec.Command("sh", "-c", "ping " + r.FormValue("host"))\nout, _ := cmd.Output()', '"os/exec"'), { "command-visitor": [8] }],
  ["command safe", go('cmd := exec.Command("ping", "-c", "1", r.FormValue("host"))\nout, _ := cmd.Output()', '"os/exec"'), {}],
  ["servefile", go('name := r.URL.Query().Get("file")\nhttp.ServeFile(w, r, "files/"+name)\ndata, err := os.ReadFile(filepath.Join("files", name))'), { "file-visitor": [8, 9] }],
  ["servefile safe", go('name := filepath.Base(r.URL.Query().Get("file"))\nhttp.ServeFile(w, r, "files/"+name)\np := filepath.Join(dir, r.FormValue("p"))\nif !strings.HasPrefix(p, dir) { return }\nos.ReadFile(p)'), {}],
  ["go get", go('resp, err := http.Get(r.URL.Query().Get("url"))'), { "fetch-visitor": [7] }],
  ["get fixed", go('resp, err := http.Get("https://api.x.com/" + r.URL.Query().Get("id"))\nu, err := url.Parse(r.FormValue("u"))\nif u.Host != "x.com" { return }\nhttp.Get(u.String())'), {}],
  ["redirect", go('http.Redirect(w, r, r.URL.Query().Get("next"), http.StatusFound)'), { "redirect-visitor": [7] }],
  ["redirect safe", go('http.Redirect(w, r, "/item/"+r.FormValue("id"), 302)\nnext := r.FormValue("next")\nif !strings.HasPrefix(next, "/") { next = "/" }\nhttp.Redirect(w, r, next, 302)'), {}],
  ["fprintf", go('name := r.URL.Query().Get("name")\nfmt.Fprintf(w, "<h1>Hello %s</h1>", name)\nfmt.Fprintf(w, "<h1>Hello %s</h1>", html.EscapeString(name))\nfmt.Fprintf(w, "hello %s", name)'), { "html-visitor": [8] }],
  ["tls", go('tr := &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}'), { "tls-off": [7] }],
  ["gin", { "main.go": 'package main\nimport "github.com/gin-gonic/gin"\ntype Req struct {\n\tName string `json:"name"`\n\tAge int `json:"age"`\n}\nfunc add(c *gin.Context) {\n\tvar req Req\n\tif err := c.ShouldBindJSON(&req); err != nil {\n\t\treturn\n\t}\n\tdb.Exec("INSERT INTO t VALUES (\'" + req.Name + "\')")\n\tdb.Exec(fmt.Sprintf("UPDATE t SET age = %d", req.Age))\n\tdb.Raw("SELECT * FROM t WHERE id = " + c.Param("id")).Scan(&x)\n\tdb.Where("name = ?", c.Query("name")).Find(&x)\n}\n' }, { "sql-visitor": [12, 14] }],
  ["rand", { "a.go": 'package a\nimport (\n\t"math/rand"\n)\nfunc GenerateToken() string {\n\tb := make([]byte, 32)\n\tfor i := range b {\n\t\tb[i] = letters[rand.Intn(len(letters))]\n\t}\n\treturn string(b)\n}\nfunc pick() int { return rand.Intn(3) }\n' }, { "random-token": [8] }],
  ["jwt key", { "a.go": 'package a\nimport "github.com/golang-jwt/jwt"\nvar jwtKey = []byte("my_secret_key")\nvar jwtSecret = []byte(os.Getenv("JWT_SECRET"))\n' }, { "sign-secret-known": [3] }],
  ["mux", { "main.go": 'package main\nimport (\n\t"net/http"\n\t"github.com/gorilla/mux"\n)\nfunc h(w http.ResponseWriter, r *http.Request) {\n\tvars := mux.Vars(r)\n\tid := vars["id"]\n\tdb.QueryRow("SELECT * FROM t WHERE id = \'" + id + "\'")\n\tdb.QueryRow("SELECT * FROM t WHERE id = ?", id)\n}\n' }, { "sql-visitor": [9] }],
  ["decode body", go('var req struct { URL string }\nif err := json.NewDecoder(r.Body).Decode(&req); err != nil {\n\thttp.Error(w, "bad", 400)\n\treturn\n}\nresp, err := http.Get(req.URL)'), { "fetch-visitor": [12] }],
  ["order map", go('sort := r.URL.Query().Get("sort")\nif !allowed[sort] {\n\tsort = "id"\n}\ndb.Query("SELECT * FROM t ORDER BY " + sort)'), {}],
  ["order switch", go('sort := r.URL.Query().Get("sort")\nswitch sort {\ncase "id", "name":\ndefault:\n\tsort = "id"\n}\ndb.Query("SELECT * FROM t ORDER BY " + sort)'), {}],
  ["order open", go('sort := r.URL.Query().Get("sort")\nif sort == "" {\n\tsort = "id"\n}\ndb.Query(fmt.Sprintf("SELECT * FROM t ORDER BY %s", sort))'), { "sql-visitor": [11] }],
  ["dots", go('name := r.URL.Query().Get("f")\nif strings.Contains(name, "..") {\n\treturn\n}\nhttp.ServeFile(w, r, "files/"+name)'), {}],
  ["helper", { "main.go": 'package main\nimport "net/http"\nfunc find(name string) {\n\tdb.Query("SELECT * FROM t WHERE a = \'" + name + "\'")\n}\nfunc h(w http.ResponseWriter, r *http.Request) {\n\tfind(r.FormValue("name"))\n}\n' }, { "sql-visitor": [4] }],
  ["store in package", { "api/h.go": 'package api\nimport "net/http"\nfunc (s *Server) h(w http.ResponseWriter, r *http.Request) {\n\ts.store.FindUser(r.FormValue("name"))\n}\n', "store/store.go": 'package store\nfunc (s *Store) FindUser(name string) error {\n\treturn s.db.QueryRow(fmt.Sprintf("SELECT * FROM t WHERE a = \'%s\'", name)).Scan()\n}\n' }, { "sql-visitor": ["store/store.go:3"] }],
  ["upload", go('f, header, err := r.FormFile("file")\ndst, err := os.Create(filepath.Join("uploads", header.Filename))\nio.Copy(dst, f)'), {}],
  ["closure", { "main.go": 'package main\nimport "net/http"\nfunc main() {\n\thttp.HandleFunc("/x", func(w http.ResponseWriter, r *http.Request) {\n\t\tq := r.URL.Query().Get("q")\n\t\tdb.Query("SELECT * FROM t WHERE a = \'" + q + "\'")\n\t})\n}\n' }, { "sql-visitor": [6] }],
  ["echo fiber", { "main.go": 'package main\nimport "github.com/labstack/echo/v4"\nfunc h(c echo.Context) error {\n\tdb.Query("SELECT * FROM t WHERE a = \'" + c.QueryParam("q") + "\'")\n\treturn c.Redirect(302, c.QueryParam("next"))\n}\n' }, { "sql-visitor": [4], "redirect-visitor": [5] }],
  ["hash", { "a.go": 'package a\nfunc HashPassword(password string) string {\n\th := sha256.Sum256([]byte(password))\n\treturn hex.EncodeToString(h[:])\n}\nfunc etag(b []byte) [16]byte { return md5.Sum(b) }\n' }, { "password-fast-hash": [3] }],
  ["switch without a default", go('sort := r.URL.Query().Get("sort")\nswitch sort {\ncase "id":\n\tlog.Println("id")\n}\ndb.Query("SELECT * FROM t ORDER BY " + sort)'), { "sql-visitor": [12] }],
];

const JAVA: Case[] = [
  ["sql", java('@GetMapping("/u")\npublic List<User> u(@RequestParam String name) {\n    return jdbcTemplate.query("SELECT * FROM users WHERE name = \'" + name + "\'", mapper);\n}'), { "sql-visitor": [7] }],
  ["sql safe", java('@GetMapping("/u")\npublic List<User> u(@RequestParam String name, @PathVariable Long id) {\n    jdbcTemplate.query("SELECT * FROM users WHERE id = " + id, mapper);\n    return jdbcTemplate.query("SELECT * FROM users WHERE name = ?", mapper, name);\n}'), {}],
  ["native", java('@GetMapping("/u")\npublic Object u(@RequestParam("q") String q) {\n    String sql = "SELECT * FROM t WHERE a = \'" + q + "\'";\n    return entityManager.createNativeQuery(sql).getResultList();\n}'), { "sql-visitor": [8] }],
  ["servlet", { "A.java": 'import javax.servlet.http.*;\npublic class A extends HttpServlet {\n  protected void doGet(HttpServletRequest request, HttpServletResponse response) throws IOException {\n    String name = request.getParameter("name");\n    Statement st = conn.createStatement();\n    ResultSet rs = st.executeQuery("SELECT * FROM users WHERE name = \'" + name + "\'");\n    response.getWriter().println("<h1>" + name + "</h1>");\n    response.sendRedirect(request.getParameter("next"));\n    File f = new File("/data/" + name);\n    new FileInputStream(f);\n  }\n}\n' }, { "sql-visitor": [6], "html-visitor": [7], "redirect-visitor": [8], "file-visitor": [10] }],
  ["servlet safe", { "A.java": 'import javax.servlet.http.*;\npublic class A extends HttpServlet {\n  protected void doGet(HttpServletRequest request, HttpServletResponse response) throws IOException {\n    String name = request.getParameter("name");\n    PreparedStatement st = conn.prepareStatement("SELECT * FROM users WHERE name = ?");\n    st.setString(1, name);\n    st.executeQuery();\n    response.getWriter().println("<h1>" + HtmlUtils.htmlEscape(name) + "</h1>");\n    response.sendRedirect("/x?name=" + URLEncoder.encode(name, "UTF-8"));\n  }\n}\n' }, {}],
  ["exec", java('@GetMapping("/p")\npublic String p(@RequestParam String host) throws Exception {\n    Process p = Runtime.getRuntime().exec(new String[]{"sh", "-c", "ping " + host});\n    new ProcessBuilder("ping", "-c", "1", host).start();\n    new ProcessBuilder("bash", "-c", "ping " + host).start();\n    return "ok";\n}'), { "command-visitor": [7, 9] }],
  ["deserialise", java('@PostMapping("/o")\npublic void o(@RequestBody byte[] data) throws Exception {\n    ObjectInputStream in = new ObjectInputStream(new ByteArrayInputStream(data));\n    in.readObject();\n}'), { "unserialize-visitor": [7] }],
  ["body", java('@PostMapping("/o")\npublic Object o(@RequestBody Search s) {\n    return em.createQuery("select u from U u where u.name = \'" + s.getName() + "\'").getResultList();\n}\npublic static class Search {\n    private String name;\n    private int page;\n}'), { "sql-visitor": [7] }],
  ["upload", java('@PostMapping("/up")\npublic String up(@RequestParam("file") MultipartFile file) throws Exception {\n    Path path = Paths.get("uploads/" + file.getOriginalFilename());\n    Files.copy(file.getInputStream(), path);\n    return "ok";\n}'), { "upload-path": [8] }],
  ["upload safe", java('@PostMapping("/up")\npublic String up(@RequestParam("file") MultipartFile file) throws Exception {\n    String name = StringUtils.cleanPath(file.getOriginalFilename());\n    if (name.contains("..")) throw new Exception();\n    Files.copy(file.getInputStream(), root.resolve(name));\n    return "ok";\n}'), {}],
  ["redirect", java('@GetMapping("/r")\npublic String r(@RequestParam String url) {\n    return "redirect:" + url;\n}\n@GetMapping("/r2")\npublic String r2(@RequestParam String id) {\n    return "redirect:/items/" + id;\n}'), { "redirect-visitor": [7] }],
  ["fetch", java('@GetMapping("/f")\npublic String f(@RequestParam String url) throws Exception {\n    String a = restTemplate.getForObject(url, String.class);\n    InputStream in = new URL(url).openStream();\n    return restTemplate.getForObject("https://api.x.com/" + url, String.class);\n}'), { "fetch-visitor": [7, 8] }],
  ["thymeleaf", { ...java('@GetMapping("/s")\npublic String s(@RequestParam String q, Model model) {\n    model.addAttribute("q", q);\n    return "search";\n}'), "src/main/resources/templates/search.html": '<p th:utext="${q}"></p>\n<p th:text="${q}"></p>\n<p th:utext="${body}"></p>' }, { "html-visitor": ["src/main/resources/templates/search.html:1"] }],
  ["jwt", { "J.java": 'import io.jsonwebtoken.Jwts;\nclass J {\n  private static final String SECRET_KEY = "404E635266556A586E3272357538782F413F4428472B4B6250645367566B5970";\n  @Value("${jwt.secret:changeme}") String s;\n  @Value("${jwt.secret}") String t;\n}\n' }, { "sign-secret-known": [3], "secret-fallback": [4] }],
  ["spring csrf", { "S.java": 'class S {\n  SecurityFilterChain c(HttpSecurity http) {\n    http.csrf(csrf -> csrf.disable()).formLogin(Customizer.withDefaults());\n  }\n}\n' }, { "csrf-off": [3] }],
  ["spring csrf stateless", { "S.java": 'class S {\n  SecurityFilterChain c(HttpSecurity http) {\n    http.csrf(csrf -> csrf.disable()).sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS));\n  }\n}\n' }, {}],
  ["kotlin sql", kt('@GetMapping("/u")\nfun u(@RequestParam name: String, @RequestParam page: Int): List<U> {\n    jdbc.query("SELECT * FROM t LIMIT $page", mapper)\n    return jdbc.query("SELECT * FROM t WHERE name = \'$name\'", mapper)\n}'), { "sql-visitor": [8] }],
  ["kotlin safe", kt('@GetMapping("/u")\nfun u(@RequestParam name: String): List<U> {\n    return jdbc.query("SELECT * FROM t WHERE name = ?", mapper, name)\n}'), {}],
  ["ktor", { "A.kt": 'import io.ktor.server.application.*\nfun Application.m() {\n  routing {\n    get("/f") {\n      val name = call.request.queryParameters["name"]\n      call.respondFile(File("files/$name"))\n      call.respondRedirect(call.request.queryParameters["next"]!!)\n    }\n  }\n}\n' }, { "file-visitor": [6], "redirect-visitor": [7] }],
  ["format", java('@GetMapping("/u")\npublic Object u(@RequestParam String name, @RequestParam int page) {\n    String sql = String.format("SELECT * FROM t WHERE a = \'%s\' LIMIT %d", name, page);\n    return jdbcTemplate.queryForList(sql);\n}'), { "sql-visitor": [8] }],
  ["builder", java('@GetMapping("/u")\npublic Object u(@RequestParam String name) {\n    StringBuilder sb = new StringBuilder("SELECT * FROM t WHERE 1=1");\n    sb.append(" AND a = \'").append(name).append("\'");\n    return jdbcTemplate.queryForList(sb.toString());\n}'), { "sql-visitor": [9] }],
  ["builder bound", java('@GetMapping("/u")\npublic Object u(@RequestParam String name) {\n    StringBuilder sb = new StringBuilder("SELECT * FROM t WHERE 1=1");\n    if (name != null) { sb.append(" AND a = ?"); args.add(name); }\n    return jdbcTemplate.queryForList(sb.toString(), args.toArray());\n}'), {}],
  ["service", { ...java('private final UserService userService;\n@GetMapping("/u")\npublic Object u(@RequestParam String name) {\n    return userService.findByName(name);\n}'), "src/main/java/a/UserService.java": "package a;\n@Service\npublic class UserService {\n    public Object findByName(String name) {\n        return jdbcTemplate.queryForList(\"SELECT * FROM users WHERE name = '\" + name + \"'\");\n    }\n}\n" }, { "sql-visitor": ["src/main/java/a/UserService.java:5"] }],
  ["file", java('@GetMapping("/f")\npublic Resource f(@RequestParam String name) throws Exception {\n    Path p = Paths.get("files", name);\n    return new ByteArrayResource(Files.readAllBytes(p));\n}'), { "file-visitor": [8] }],
  ["file normalised", java('@GetMapping("/f")\npublic Resource f(@RequestParam String name) throws Exception {\n    Path p = root.resolve(name).normalize();\n    if (!p.startsWith(root)) throw new Exception();\n    return new ByteArrayResource(Files.readAllBytes(p));\n}'), {}],
  ["admin", java('@PreAuthorize("hasRole(\'ADMIN\')")\n@PostMapping("/run")\npublic void run(@RequestParam String cmd) throws Exception {\n    new ProcessBuilder("sh", "-c", cmd).start();\n}'), {}],
  ["enum", java('@GetMapping("/u")\npublic Object u(@RequestParam Sort sort) {\n    return jdbcTemplate.queryForList("SELECT * FROM t ORDER BY " + sort.column);\n}\nenum Sort { ID("id"); String column; }'), {}],
  ["open html", java('@GetMapping("/h")\npublic String h(@RequestParam String name) {\n    return "<h1>Hello " + name + "</h1>";\n}\n@GetMapping("/p")\npublic String p(@RequestParam String name) {\n    return "Hello " + name;\n}'), { "html-visitor": [7] }],
  ["random and hash", { "A.java": "import java.util.Random;\nclass A {\n  String generateOtp() {\n    return String.valueOf(new Random().nextInt(900000) + 100000);\n  }\n  String hash(String password) throws Exception {\n    MessageDigest md = MessageDigest.getInstance(\"MD5\");\n    return hex(md.digest(password.getBytes()));\n  }\n  String etag(byte[] b) throws Exception { return hex(MessageDigest.getInstance(\"MD5\").digest(b)); }\n}\n" }, { "random-token": [4], "password-fast-hash": [7] }],
  ["switch", java('@GetMapping("/u")\npublic Object u(@RequestParam String sort) {\n    switch (sort) {\n        case "id": break;\n        default: throw new IllegalArgumentException();\n    }\n    return jdbcTemplate.queryForList("SELECT * FROM t ORDER BY " + sort);\n}'), {}],
  ["builder over lines", java('@GetMapping("/u")\npublic Object u(@RequestParam String name, @RequestParam String city) {\n    StringBuilder sql = new StringBuilder();\n    sql.append("SELECT * FROM t WHERE a = ?")\n       .append(" AND b = ?");\n    return jdbcTemplate.queryForList(sql.toString(), name, city);\n}'), {}],
];

const CS: Case[] = [
  ["sql", cs('[HttpGet]\npublic IActionResult Get(string name, int id) {\n    var sql = $"SELECT * FROM Users WHERE Name = \'{name}\'";\n    var cmd = new SqlCommand(sql, conn);\n    var c2 = new SqlCommand("SELECT * FROM Users WHERE Id = " + id, conn);\n    return Ok();\n}'), { "sql-visitor": [7] }],
  ["sql safe", cs('[HttpGet]\npublic IActionResult Get(string name) {\n    var cmd = new SqlCommand("SELECT * FROM Users WHERE Name = @n", conn);\n    cmd.Parameters.AddWithValue("@n", name);\n    var u = db.Users.FromSqlInterpolated($"SELECT * FROM Users WHERE Name = {name}");\n    var v = db.Users.FromSqlRaw("SELECT * FROM Users WHERE Name = {0}", name);\n    return Ok(name);\n}'), {}],
  ["raw", cs('[HttpGet]\npublic IActionResult Get(string name) {\n    var v = db.Users.FromSqlRaw($"SELECT * FROM Users WHERE Name = \'{name}\'").ToList();\n    return Redirect(name);\n}'), { "sql-visitor": [6], "redirect-visitor": [7] }],
  ["redirect safe", cs('[HttpGet]\npublic IActionResult Get(string returnUrl) {\n    if (Url.IsLocalUrl(returnUrl)) return Redirect(returnUrl);\n    return LocalRedirect(returnUrl);\n}'), {}],
  ["file", cs('[HttpGet]\npublic IActionResult Get(string file) {\n    var path = Path.Combine("files", file);\n    var b = System.IO.File.ReadAllBytes(path);\n    var c = System.IO.File.ReadAllBytes(Path.Combine("files", Path.GetFileName(file)));\n    return File(b, "application/pdf");\n}'), { "file-visitor": [7] }],
  ["process", cs('[HttpPost]\npublic IActionResult Run(string host) {\n    Process.Start("cmd.exe", "/c ping " + host);\n    Process.Start("ping", host);\n    return Ok();\n}'), { "command-visitor": [6] }],
  ["fetch", cs('[HttpGet]\npublic async Task<IActionResult> Get(string url) {\n    var s = await _httpClient.GetStringAsync(url);\n    var t = await _httpClient.GetStringAsync($"https://api.x.com/{url}");\n    return Ok(s);\n}'), { "fetch-visitor": [6] }],
  ["upload", cs('[HttpPost]\npublic async Task<IActionResult> Up(IFormFile file) {\n    var path = Path.Combine("uploads", file.FileName);\n    using var s = new FileStream(path, FileMode.Create);\n    var p2 = Path.Combine("uploads", Path.GetFileName(file.FileName));\n    using var s2 = new FileStream(p2, FileMode.Create);\n    return Ok();\n}'), { "upload-path": [7] }],
  ["jwt", { "Program.cs": 'var key = new SymmetricSecurityKey(Encoding.UTF8.GetBytes("superSecretKey@345"));\nvar k2 = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(builder.Configuration["Jwt:Key"]));\n' }, { "sign-secret-known": [1] }],
  ["minimal", { "Program.cs": 'using Microsoft.AspNetCore.Builder;\nvar app = builder.Build();\napp.MapGet("/u", (string name, SqlConnection db) => {\n    return db.Query<User>("SELECT * FROM Users WHERE Name = \'" + name + "\'");\n});\n' }, { "sql-visitor": [4] }],
  ["handler", { "A.cs": 'var h = new HttpClientHandler();\nh.ServerCertificateCustomValidationCallback = (a, b, c, d) => true;\n' }, { "tls-off": [2] }],
  ["dto", cs('[HttpPost]\npublic async Task<IActionResult> P([FromBody] FetchDto dto) {\n    var s = await _httpClient.GetStringAsync(dto.Url);\n    return Ok(s);\n}\npublic class FetchDto { public string Url { get; set; } public int Id { get; set; } }'), { "fetch-visitor": [6] }],
  ["dapper", cs('[HttpGet]\npublic IActionResult G([FromQuery] string q, [FromQuery] int page) {\n    var a = _db.Query<Item>($"SELECT * FROM Items WHERE Name LIKE \'%{q}%\'");\n    var b = _db.Query<Item>("SELECT * FROM Items WHERE Name = @q", new { q });\n    var c = _db.Query<Item>($"SELECT * FROM Items ORDER BY Id OFFSET {page} ROWS");\n    return Ok(a);\n}'), { "sql-visitor": [6] }],
  ["commandtext", cs('[HttpGet]\npublic IActionResult G(string q) {\n    var cmd = conn.CreateCommand();\n    cmd.CommandText = "SELECT * FROM Items WHERE Name = \'" + q + "\'";\n    cmd.CommandText = "SELECT * FROM Items WHERE Name = @q";\n    return Ok();\n}'), { "sql-visitor": [7] }],
  ["service", { ...cs('private readonly IUserService _userService;\n[HttpGet]\npublic IActionResult G(string name) {\n    return Ok(_userService.Search(name));\n}'), "Services/UserService.cs": "public class UserService : IUserService {\n    public List<User> Search(string name) {\n        return _db.Users.FromSqlRaw(\"SELECT * FROM Users WHERE Name = '\" + name + \"'\").ToList();\n    }\n}\n" }, { "sql-visitor": ["Services/UserService.cs:3"] }],
  ["full path", cs('[HttpGet]\npublic IActionResult G(string f) {\n    var p = Path.GetFullPath(Path.Combine(_root, f));\n    if (!p.StartsWith(_root)) return NotFound();\n    return PhysicalFile(p, "application/pdf");\n}'), {}],
  ["format", cs('[HttpGet]\npublic IActionResult G(string q) {\n    var sql = string.Format("SELECT * FROM t WHERE a = \'{0}\'", q);\n    using var cmd = new SqlCommand(sql, conn);\n    return Ok();\n}'), { "sql-visitor": [7] }],
  ["admin", cs('[Authorize(Roles = "Admin")]\n[HttpPost]\npublic IActionResult R(string cmd) {\n    Process.Start("cmd.exe", "/c " + cmd);\n    return Ok();\n}'), {}],
  ["html", cs('[HttpGet]\npublic ContentResult G(string n) {\n    return Content("<h1>" + n + "</h1>", "text/html");\n}\n[HttpGet]\npublic ContentResult H(string n) {\n    return Content("<h1>" + HtmlEncoder.Default.Encode(n) + "</h1>", "text/html");\n}'), { "html-visitor": [6] }],
  ["random", { "A.cs": "public class A {\n  public string MakeResetCode() {\n    var r = new Random();\n    return r.Next(100000, 999999).ToString();\n  }\n  public int Dice() { return new Random().Next(1, 6); }\n  public string Hash(string password) {\n    using var sha = SHA256.Create();\n    return Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(password)));\n  }\n}\n" }, { "random-token": [3], "password-fast-hash": [8] }],
  ["builder", cs('[HttpGet]\npublic IActionResult G(string q) {\n    var sb = new StringBuilder("SELECT * FROM t WHERE 1=1");\n    sb.Append(" AND a = \'").Append(q).Append("\'");\n    return Ok(_db.Query<Item>(sb.ToString()));\n}'), { "sql-visitor": [8] }],
  ["service by type", { ...cs('private readonly IUserService _svc;\n[HttpGet]\npublic IActionResult G(string name) {\n    return Ok(_svc.Search(name));\n}'), "Services/UserService.cs": "public class UserService : IUserService {\n    public List<User> Search(string name) {\n        return _db.Users.FromSqlRaw(\"SELECT * FROM Users WHERE Name = '\" + name + \"'\").ToList();\n    }\n}\n" }, { "sql-visitor": ["Services/UserService.cs:3"] }],
];

// What a second reader wrote to break these rules: mostly safe code that looks like a hole, beside the hole it looks like.
const KEY = ["3f9a", "c1d0", "77be", "24e6", "91b5", "a07c"].join("");
const SECOND: Case[] = [
  ["a search engine, a queue and an agent are not a database", flask('q = request.args["q"]\nrows = search_index.query(q)\nqueue.execute("log", q)\nplan = agent.run(f"Select the best offer from the list for: {q}")\nreturn "ok"'), {}],
  ["a cursor under a short name is", flask('q = request.args["q"]\nc = sqlite3.connect("x.db").cursor()\nc.execute(q)\nreturn "ok"'), { "sql-visitor": [8] }],
  ["a cache, a bucket and a store are asked with a key", flask('k = request.args["k"]\na = redis_client.get(k)\nb = cache.get(k)\nc = session.get(k)\nreturn "ok"'), {}],
  ["a client of requests or httpx is asked with an address", { "app.py": `${FL}http = requests.Session()\n@app.route('/x')\ndef x():\n    return http.get(request.args["u"]).text[:9]\n` }, { "fetch-visitor": [7] }],
  ["a validator with an underscore in front", flask('p = request.args["p"]\nif not _is_allowed(p):\n    return "no", 400\nreturn send_file(p)'), {}],
  ["the same file without it", flask('p = request.args["p"]\nreturn send_file(p)'), { "file-visitor": [7] }],
  ["a webhook that repeats the challenge it was sent", flask('return request.args.get("hub.challenge", "")'), {}],
  ["any other word sent back as a page", flask('return "Hello " + request.args.get("name", "")'), { "html-visitor": [6] }],
  ["text sent as text, in what a view returns", flask('q = request.args.get("q", "")\nreturn f"q={q}", 200, {"Content-Type": "text/plain"}'), {}],
  ["the same as a page", flask('q = request.args.get("q", "")\nreturn f"q={q}", 200, {"Content-Type": "text/html"}'), { "html-visitor": [7] }],
  ["names something is kept under", { "app.py": `${FL}SESSION_KEY = "user_session_v2_2026"\nTOKEN_KEY = "auth_token_2026_v2"\n@app.route('/x')\ndef x():\n    return str(session.get(SESSION_KEY))\n` }, {}],
  ["another service's keys", { "app.py": `${FL}TWITTER_ACCESS_TOKEN_SECRET = "${KEY}"\napi = tweepy.Client(access_token_secret=TWITTER_ACCESS_TOKEN_SECRET)\n` }, {}],
  ["the key a sign-in is signed with, under a plain name", { "auth.py": `import jwt\nTOKEN_KEY = "${KEY}"\ndef make(u):\n    return jwt.encode({"sub": u}, TOKEN_KEY, algorithm="HS256")\n` }, { "sign-secret-code": [2] }],
  ["a spare key in the settings file of an app that signs elsewhere", { "app/config.py": 'import os\nclass Config:\n    SECRET_KEY = os.environ.get("SECRET_KEY") or "you-will-never-guess"\n', "app/main.py": "from flask import Flask\napp = Flask(__name__)\napp.config.from_object('app.config.Config')\n" }, { "secret-fallback": ["app/config.py:3"] }],
  ["no spare key there", { "app/config.py": 'import os\nclass Config:\n    SECRET_KEY = os.environ["SECRET_KEY"]\n', "app/main.py": "from flask import Flask\napp = Flask(__name__)\n" }, {}],
  ["a helper called run that starts a shell", { "app.py": `${FL}def run(cmd):\n    os.system(cmd)\n\n@app.route('/x')\ndef x():\n    run("convert " + request.args["size"])\n    return "ok"\n` }, { "command-visitor": [5] }],
  ["run on something else", { "app.py": `${FL}def run(cmd):\n    os.system(cmd)\n\n@app.route('/x')\ndef x():\n    pipeline.run(request.args["size"])\n    return "ok"\n` }, {}],

  ["CodeIgniter", { "application/controllers/Shop.php": "<?php\nclass Shop extends CI_Controller {\n  public function find() {\n    $q = $this->input->get('q');\n    $r = $this->db->query(\"SELECT * FROM items WHERE name = '$q'\");\n  }\n}\n" }, { "sql-visitor": [5] }],
  ["CodeIgniter with the value next to the query", { "application/controllers/Shop.php": "<?php\nclass Shop extends CI_Controller {\n  public function find() {\n    $q = $this->input->get('q');\n    $r = $this->db->query('SELECT * FROM items WHERE name = ?', [$q]);\n  }\n}\n" }, {}],
  ["Yii", { "controllers/ItemController.php": "<?php\nclass ItemController extends Controller {\n  public function actionFind() {\n    $q = Yii::$app->request->get('q');\n    return Yii::$app->db->createCommand(\"SELECT * FROM item WHERE name = '$q'\")->queryAll();\n  }\n}\n" }, { "sql-visitor": [5] }],
  ["Yii with a bound value", { "controllers/ItemController.php": "<?php\nclass ItemController extends Controller {\n  public function actionFind() {\n    $q = Yii::$app->request->get('q');\n    return Yii::$app->db->createCommand('SELECT * FROM item WHERE name = :q', [':q' => $q])->queryAll();\n  }\n}\n" }, {}],
  ["CakePHP's execute", { "src/Controller/ItemsController.php": "<?php\nclass ItemsController extends AppController {\n  public function index() {\n    $tag = $this->request->getQuery('tag');\n    $conn = ConnectionManager::get('default');\n    $rows = $conn->execute(\"SELECT * FROM items WHERE tag = '$tag'\");\n  }\n}\n" }, { "sql-visitor": [6] }],
  ["a prepared statement is given values", php('$stmt = $pdo->prepare("SELECT * FROM t WHERE a = ?");\n$stmt->execute([$_GET["a"]]);\n$p = [$_GET["b"]];\n$stmt->execute($p);'), {}],
  ["Laravel: a list of allowed words checks that field alone", ctl("$request->validate(['sort' => 'in:id,name', 'dir' => 'string']);\n$a = DB::select('select * from t order by ' . $request->sort);\nreturn $a;"), {}],
  ["Laravel: a rule written on the spot, against a list of sites", ctl("$request->validate(['src' => ['required', 'url', function ($attribute, $value, $fail) {\n  if (! in_array(parse_url($value, PHP_URL_HOST), config('app.hosts'), true)) {\n    $fail('Not from there.');\n  }\n}]]);\n$r = Http::get($request->input('src'));\nreturn $r;"), {}],
  ["Laravel: a rule written on the spot that asks nothing of the site", ctl("$request->validate(['src' => ['required', 'url', function ($attribute, $value, $fail) {\n  if (strlen($value) > 200) {\n    $fail('Too long.');\n  }\n}]]);\n$r = Http::get($request->input('src'));\nreturn $r;"), { "fetch-visitor": [13] }],
  ["Laravel: another field's rule on the same line checks that field alone", ctl("$request->validate(['name' => ['required', 'string'], 'page' => ['integer']]);\n$a = DB::select(\"select * from t where name = '\" . $request->input('name') . \"'\");\nreturn $a;"), { "sql-visitor": [9] }],
  ["Laravel: rules that only name another field", ctl("$request->validate(['name' => ['string', 'required_without:email', 'different:date']]);\n$a = DB::select(\"select * from t where name = '\" . $request->input('name') . \"'\");\nreturn $a;"), { "sql-visitor": [9] }],
  ["Laravel: how it starts, and that it is an email address, keep no quote out", ctl("$request->validate(['name' => ['starts_with:doc', 'not_regex:/x/'], 'mail' => 'required|email', 'any' => ['regex:/.+/']]);\n$a = DB::select(\"select * from t where name = '\" . $request->input('name') . \"'\");\n$b = DB::select(\"select * from t where mail = '\" . $request->input('mail') . \"'\");\n$c = DB::select(\"select * from t where mail = '\" . $request->input('any') . \"'\");\nreturn $a;"), { "sql-visitor": [9, 10, 11] }],
  ["Laravel: a pattern from end to end does", ctl("$request->validate(['name' => ['required', 'regex:/^[a-z_]+$/'], 'dir' => ['bail', Rule::in(['asc', 'desc'])]]);\n$a = DB::select('select * from t order by ' . $request->input('name') . ' ' . $request->dir);\nreturn $a;"), {}],
  ["Laravel: a pattern for people's names lets an apostrophe through", ctl("$request->validate(['name' => ['required', \"regex:/^[\\pL\\s'-]+$/u\"]]);\n$a = DB::select(\"select * from t where name = '\" . $request->input('name') . \"'\");\nreturn $a;"), { "sql-visitor": [9] }],
  ["Laravel: the same pattern without it does not", ctl("$request->validate(['name' => ['required', 'regex:/^[\\pL\\s-]+$/u']]);\n$a = DB::select(\"select * from t where name = '\" . $request->input('name') . \"'\");\nreturn $a;"), {}],
  ["Laravel: a pattern with a dot and a slash leaves the way out of a folder", ctl("$request->validate(['file' => ['required', 'regex:/^[\\w.\\/-]+$/']]);\n$a = DB::select('select * from t order by ' . $request->input('file'));\nreturn file_get_contents('/srv/files/' . $request->input('file'));"), { "file-visitor": [10] }],
  ["Laravel: a pattern with a dot leaves the name of any site", ctl("$request->validate(['host' => ['required', 'regex:/^[\\w.-]+$/']]);\n$r = Http::get('https://' . $request->input('host'));\nreturn $r;"), { "fetch-visitor": [9] }],
  ["Laravel: the field beside it", ctl("$request->validate(['sort' => 'in:id,name', 'dir' => 'string']);\n$a = DB::select('select * from t order by id ' . $request->dir);\nreturn $a;"), { "sql-visitor": [9] }],
  ["a page in tools/ that reads a form is a page", { "tools/ping.php": "<?php\n$ip = $_POST['ip'];\necho htmlspecialchars(shell_exec('ping -c 1 ' . $ip));\n" }, { "command-visitor": [3] }],
  ["a tool that reads its own arguments is not", { "tools/ping.php": "<?php\n$ip = $argv[1];\necho shell_exec('ping -c 1 ' . $ip);\n" }, {}],

  ["Ruby: only the first item of a list is the query", rb('@a = Item.where(["name = ?", params[:q]])'), {}],
  ["Ruby: pasted into that first item", rb('@a = Item.where(["name = \'#{params[:q]}\' AND id > ?", 1])'), { "sql-visitor": [3] }],
  ["Ruby: Arel.sql", rb("@a = Item.order(Arel.sql(params[:sort]))"), { "sql-visitor": [3] }],
  ["Ruby: Arel.sql with words of your own", rb('@a = Item.order(Arel.sql(params[:d] == "up" ? "price ASC" : "price DESC"))'), {}],
  ["Ruby: a test that stands after what it guards", rb('redirect_to params[:to] if params[:to].start_with?("/") && !params[:to].start_with?("//")'), {}],
  ["Ruby: a test for nothing but presence", rb("redirect_to params[:to], allow_other_host: true if params[:to].present?"), { "redirect-visitor": [3] }],
  ["Ruby: kept on its own site", rb("redirect_to params[:to] || root_path, allow_other_host: false"), {}],
  ["Ruby: a query in a model, called from a page", { "app/controllers/users_controller.rb": "class UsersController < ApplicationController\n  def index\n    render json: User.named(params[:name])\n  end\nend\n", "app/models/user.rb": "class User < ApplicationRecord\n  def self.named(name)\n    where(\"name = '#{name}'\")\n  end\nend\n" }, { "sql-visitor": ["app/models/user.rb:3"] }],
  ["Ruby: the same with the value beside it", { "app/controllers/users_controller.rb": "class UsersController < ApplicationController\n  def index\n    render json: User.named(params[:name])\n  end\nend\n", "app/models/user.rb": "class User < ApplicationRecord\n  def self.named(name)\n    where(\"name = ?\", name)\n  end\nend\n" }, {}],

  ["Go: pgx takes the context first", go('q := r.FormValue("q")\nrows, _ := pool.Query(r.Context(), "SELECT id FROM t WHERE a = \'"+q+"\'")\n_ = rows', '"github.com/jackc/pgx/v5/pgxpool"'), { "sql-visitor": [9] }],
  ["Go: pgx with the value after the query", go('q := r.FormValue("q")\nrows, _ := pool.Query(r.Context(), "SELECT id FROM t WHERE a = $1", q)\n_ = rows', '"github.com/jackc/pgx/v5/pgxpool"'), {}],
  ["Go: a prepared statement is given values", go('stmt, _ := db.Prepare("SELECT id FROM t WHERE a = $1")\nrow := stmt.QueryRow(r.FormValue("a"))\n_ = row', '"database/sql"'), {}],
  ["Go: one field checked, another used", go('sort := r.FormValue("sort")\nif !allowed[sort] {\n\tsort = "id"\n}\nrows, _ := db.Query("SELECT id FROM t ORDER BY " + sort + " " + r.FormValue("dir"))\n_ = rows', '"database/sql"'), { "sql-visitor": [12] }],

  ["Java: a check of your own that throws", java('@GetMapping("/x")\npublic Object x(@RequestParam String sort) {\n    Assert.isTrue(ALLOWED.contains(sort), "sort");\n    return jdbcTemplate.queryForList("SELECT * FROM t ORDER BY " + sort);\n}'), {}],
  ["Java: a check that it is there says nothing about what it is", java('@GetMapping("/x")\npublic Object x(@RequestParam String sort) {\n    Assert.notNull(sort, "sort");\n    return jdbcTemplate.queryForList("SELECT * FROM t ORDER BY " + sort);\n}'), { "sql-visitor": [8] }],
  ["Java: a cron line is not code", java('@PostMapping("/x")\npublic Object x(@RequestParam String cron) {\n    return cronParser.parseExpression(cron);\n}'), {}],
  ["C#: a switch that names each answer", cs('[HttpGet]\npublic object X(string sort) {\n    var by = sort switch { "price" => "Price", _ => "Id" };\n    return db.Query<Item>("SELECT * FROM Items ORDER BY " + by);\n}'), {}],
  ["C#: a switch that hands back what it was given", cs('[HttpGet]\npublic object X(string sort) {\n    var by = sort switch { "" => "Id", _ => sort };\n    return db.Query<Item>("SELECT * FROM Items ORDER BY " + by);\n}'), { "sql-visitor": [7] }],
];

const TABLES: [string, Case[]][] = [
  ["what a second reader tried", SECOND],
  ["Python: Flask, aiohttp and cloud functions", FLASK],
  ["Python: FastAPI", FAST],
  ["Python: Django", DJANGO],
  ["Python: keys, codes, certificates and settings", KEYS],
  ["PHP, Laravel and WordPress", PHP],
  ["Ruby: Rails and Sinatra", RUBY],
  ["Go: net/http and Gin", GO],
  ["Java and Kotlin: Spring, servlets and Ktor", JAVA],
  ["C#: ASP.NET", CS],
];
const CASES = TABLES.flatMap(([, list]) => list);

/** The key a token is signed with, where it is given to the call: made up here, and long enough to be no guess. */
const LONG = "c9f1d0a87be24f6e9d3b5a7c1e2f4a6b";
const py = (call: string): Files => ({ "a.py": `import os, jwt\ndef make(user, end):\n    return ${call}\n` });
const phpJwt = (call: string): Files => ({ "a.php": `<?php\nuse Firebase\\JWT\\JWT;\n$t = ${call};\n` });
const rbJwt = (call: string): Files => ({ "a.rb": `require "jwt"\ndef make(u)\n  ${call}\nend\n` });
const goJwt = (line: string): Files => ({ "a.go": `package a\nimport "github.com/golang-jwt/jwt/v5"\n${line}\n` });
const javaJwt = (call: string): Files => ({ "A.java": `import io.jsonwebtoken.Jwts;\nclass A { String make(String u) {\n  return ${call};\n} }\n` });
const SIGNING: Case[] = [
  // what a token says about somebody is no key, however it is written
  ["Python, a key from the settings", py('jwt.encode({"sub": str(user.id), "exp": end}, settings.jwt_secret, algorithm="HS256")'), {}],
  ["Python, a key from the environment", py('jwt.encode({"sub": user.id, "typ": "access"}, os.environ["JWT_KEY"], algorithm="HS256")'), {}],
  ["Python, a dictionary in a dictionary, and a call", py('jwt.encode({"sub": 1, "a": {"b": 1, "c": f(2, "d")}, **more, "e": "f, g"}, KEY, algorithm="HS256")'), {}],
  ["Python, over several lines", { "a.py": 'import jwt\ndef make(user):\n    return jwt.encode(\n        {"sub": user.id, "exp": 1},\n        settings.jwt_secret,\n        algorithm="HS256",\n    )\n' }, {}],
  ["Python, Authlib's header stands first", { "a.py": 'from authlib.jose import jwt\ndef make(payload, key):\n    return jwt.encode({"alg": "HS256", "typ": "JWT"}, payload, key)\n' }, {}],
  ["Python, a text the key is put into", py('jwt.encode({"sub": 1, "typ": "access"}, "crates-" + KEY, algorithm="HS256")'), {}],
  ["Python, a key in the call", py(`jwt.encode({"sub": user.id, "exp": end}, "${LONG}", algorithm="HS256")`), { "sign-secret-code": [3] }],
  ["Python, a key in the call, by its name and last", py(`jwt.decode(user, algorithms=["HS256"], key="${LONG}")`), { "sign-secret-code": [3] }],
  ["Python, a key in the call, as bytes", py(`jwt.encode({"sub": 1, "b": 2}, "${LONG}".encode("utf-8"), "HS256")`), { "sign-secret-code": [3] }],
  ["Python, a key in the call, on its own line", { "a.py": `import jwt\ndef make(user):\n    return jwt.encode(\n        {"sub": user.id, "exp": 1},\n        "${LONG}",\n        algorithm="HS256",\n    )\n` }, { "sign-secret-code": [5] }],
  ["Python, Authlib, a key in the call", { "a.py": `from authlib.jose import jwt\ndef make(payload):\n    return jwt.encode({"alg": "HS256", "typ": "JWT"}, payload, "${LONG}")\n` }, { "sign-secret-code": [3] }],
  ["Python, a session's key from the settings", { "a.py": 'from fastapi import FastAPI\napp.add_middleware(SessionMiddleware, max_age=int("20"), secret_key=settings.key, session_cookie="crates_session")\n' }, {}],
  ["Python, a session's key in the call", { "a.py": `from fastapi import FastAPI\napp.add_middleware(SessionMiddleware, max_age=int("20"), secret_key="${LONG}")\n` }, { "sign-secret-code": [2] }],
  ["PHP, an array and a key from the environment", phpJwt("JWT::encode(['sub' => $id, 'typ' => 'access'], $_ENV['JWT_SECRET'], 'HS256')"), {}],
  ["PHP, an old array and a text the key is put into", phpJwt("JWT::encode(array('sub' => $id, 'exp' => time()), 'crates' . KEY, 'HS256')"), {}],
  ["PHP, an array and a key in the call", phpJwt(`JWT::encode(['sub' => $id, 'exp' => time() + 60], '${LONG}', 'HS256')`), { "sign-secret-code": [3] }],
  ["Ruby, a hash and a key from the environment", rbJwt('JWT.encode({ sub: u.id, typ: "access" }, ENV["JWT_SECRET"], "HS256")'), {}],
  ["Ruby, without brackets", rbJwt('JWT.encode payload.merge(typ: "access", a: "b"), Rails.application.secret_key_base, "HS256"'), {}],
  ["Ruby, a hash and a key in the call", rbJwt(`JWT.encode({ sub: u.id, exp: 1 }, "${LONG}", "HS256")`), { "sign-secret-code": [3] }],
  ["Ruby, a key in the call without brackets", rbJwt(`JWT.encode payload, "${LONG}", "HS256"`), { "sign-secret-code": [3] }],
  ["Go, a map and a key from the environment", goJwt('var t, _ = jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"sub": id, "typ": "access"}).SignedString([]byte(os.Getenv("JWT_SECRET")))'), {}],
  ["Go, a struct and a key from the environment", goJwt('var store = sessions.NewStore(Options{Name: "crates", Path: "/"}, []byte(os.Getenv("KEY")))'), {}],
  ["Go, a struct and a key in the call", goJwt(`var store = sessions.NewStore(Options{Name: "crates", Path: "/"}, []byte("${LONG}"))`), { "sign-secret-code": [3] }],
  ["Go, a key in the call after four other texts", goJwt(`var store, _ = redis.NewStore(10, "tcp", "localhost:6379", "", []byte("${LONG}"))`), { "sign-secret-code": [3] }],
  ["Go, sessions kept in files, a key from the environment", goJwt('var store = sessions.NewFilesystemStore("", []byte(os.Getenv("KEY")))'), {}],
  ["Go, sessions kept in files, a key in the call", goJwt(`var store = sessions.NewFilesystemStore("", []byte("${LONG}"))`), { "sign-secret-code": [3] }],
  ["Go, sessions kept in files, and no other word about keys", { "a.go": `package a\nimport "github.com/gorilla/sessions"\nvar store = sessions.NewFilesystemStore("", []byte("${LONG}"))\n` }, { "sign-secret-code": [3] }],
  // a public key only checks a signature, and everybody may read it
  ["PHP, a public key in the call", phpJwt('JWT::decode($t, "-----BEGIN PUBLIC KEY-----\\nMIIBIjANBgkqh\\n-----END PUBLIC KEY-----", [\'RS256\'])'), {}],
  ["PHP, a key in the same place", phpJwt(`JWT::decode($t, "${LONG}", ['HS256'])`), { "sign-secret-code": [3] }],
  ["Python, a public key in the call", py('jwt.decode(user, "-----BEGIN PUBLIC KEY-----\\nMIIBIjANBgkqh\\n-----END PUBLIC KEY-----", algorithms=["RS256"])'), {}],
  ["Python, a certificate in the call", py('jwt.decode(user, "-----BEGIN CERTIFICATE-----\\nMIIBIjANBgkqh\\n-----END CERTIFICATE-----", algorithms=["RS256"])'), {}],
  ["Java, a builder and a key from elsewhere", javaJwt('Jwts.builder().claim("typ", "access").setClaims(Map.of("a", "b")).signWith(SignatureAlgorithm.HS256, secret).compact()'), {}],
  ["Java, a builder and a key in the call", javaJwt(`Jwts.builder().claim("typ", "access").signWith(SignatureAlgorithm.HS256, "${LONG}").compact()`), { "sign-secret-code": [3] }],
  // the third thing the call is given, and not one of the call around it
  ["Ruby, read and shown", rb("show JWT.decode(params[:t], key), cached, false"), {}],
  ["Ruby, read without its signature", rb("show JWT.decode(params[:t], nil, false)"), { "jwt-unverified": [3] }],
  ["Ruby, read without its signature, the key a call", rb('show JWT.decode(params[:t].split(" ").last, key(1, 2), false).first'), { "jwt-unverified": [3] }],
];
it.each(SIGNING)("genclass cyber, the key a token is signed with: %s", (_what, files, want) => {
  expect(seen(files)).toEqual(want);
});

describe.each(TABLES)("genclass cyber, %s", (_, list) => {
  it.each(list)("%s", (_what, files, want) => {
    expect(seen(files)).toEqual(want);
  });
});

describe("genclass cyber, a folder on disk", () => {
  it("reads settings and pages together, and leaves tests and scripts alone", () => {
    const app = "from flask import Flask, request, render_template\nimport requests\napp = Flask(__name__)\n@app.route('/s')\ndef s():\n    return render_template('s.html', q=request.args['q'])\n";
    const hole = "import requests\nrequests.get('https://a.com', verify=False)\n";
    expect(named(lang, { "app.py": app, "templates/s.html": "<p>{{ q|safe }}</p>\n", "tests/test_a.py": hole, "scripts/load.py": hole, "shop/settings.py": "INSTALLED_APPS = []\nDEBUG = True\n" })).toEqual({ "html-visitor": ["templates/s.html:1"], "debug-on": ["shop/settings.py:2"] });
  });
});

describe("genclass cyber, what is said about a hole outside JavaScript", () => {
  const rules = Object.entries(lang.RULES) as [string, { title: string; score: number; cwe: string[]; why: string; fix: string }][];
  it("every rule is shown by a sample", () => {
    const shown = new Set(CASES.flatMap(([, , want]) => Object.keys(want)));
    expect(rules.map(([id]) => id).filter((id) => !shown.has(id))).toEqual([]);
  });
  it.each(rules)("%s: short, plain and complete", (_id, r) => {
    expect(r.title.length).toBeLessThan(80);
    expect(r.score).toBeGreaterThanOrEqual(20);
    expect(r.score).toBeLessThanOrEqual(100);
    expect(r.cwe.length).toBeGreaterThan(0);
    for (const c of r.cwe) expect(c).toMatch(/^CWE-\d+$/);
    for (const t of [r.title, r.why, r.fix]) {
      expect(t.trim()).not.toBe("");
      expect(t).not.toMatch(/\u2014|\u2013|\bAI\b|undefined/);
    }
    for (const t of [r.why, r.fix]) expect(t.split(/[.!?]\s+(?=[A-Z])/).length).toBeLessThanOrEqual(3);
  });
  it("says where the visitor's words come in when that is elsewhere, and the fix in the language of the place", () => {
    const files = { "app.py": `${FL}from db import find_user\n@app.route('/x')\ndef x():\n    n = request.args["name"]\n    return jsonify(find_user(n))\n`, "db.py": "def find_user(name):\n    cur.execute(\"SELECT * FROM users WHERE name = '\" + name + \"'\")\n" };
    const [p] = holes(files).get("sql-visitor") ?? [];
    expect(p).toMatchObject({ file: "db.py", line: 2, from: "app.py:7" });
    expect(p?.fix).toContain("cursor.execute");
    expect(holes(php('mysqli_query($c, "SELECT * FROM t WHERE a = $_GET[a]");')).get("sql-visitor")?.[0]?.fix).toContain("prepare(");
  });
  it("the fix of a place is as short and plain as the rule's own", () => {
    const fixes = new Set(CASES.flatMap(([, files]) => [...holes(files).values()].flat().map((p) => p.fix)).filter((x) => x !== undefined));
    expect(fixes.size).toBeGreaterThan(40);
    for (const t of fixes) {
      expect(t).not.toMatch(/\u2014|\u2013|\bAI\b|undefined/);
      expect(t.split(/[.!?]\s+(?=[A-Z])/).length).toBeLessThanOrEqual(3);
      expect(t).toMatch(/\.$/);
    }
  });
  it("never shows a key it found", () => {
    const key = "c9f1d0a87be24f6e9d3b5a7c1e2f4a6b";
    const all: Files[] = [
      { "app.py": `${FL}app.secret_key = "${key}"\napp.config["SECRET_KEY"] = '${key}'\nx = os.environ.get("SECRET_KEY", "${key}")\ny = os.environ.get("SECRET_KEY") or "${key}"\njwt.encode(p, "${key}")\n` },
      { "a.go": `package a\nimport "github.com/golang-jwt/jwt"\nvar jwtKey = []byte("${key}")\n` },
      { "J.java": `import io.jsonwebtoken.Jwts;\nclass J {\n  static final String SECRET_KEY = "${key}";\n  @Value("\${jwt.secret:${key}}") String s;\n}\n` },
      { "x.php": `<?php\nuse Firebase\\JWT\\JWT;\n$secret_key = "${key}";\n$t = JWT::encode($p, "${key}", "HS256");\n` },
      { "a.rb": `class A\n  SECRET_KEY = '${key}'\n  def x\n    JWT.encode(p, '${key}')\n  end\nend\n` },
      { "P.cs": `var k = new SymmetricSecurityKey(Encoding.UTF8.GetBytes("${key}"));\nvar j = config["Jwt:Key"] ?? "${key}";\n` },
    ];
    for (const files of all) {
      const found = [...holes(files).values()].flat();
      expect(found.length).toBeGreaterThan(0);
      expect(JSON.stringify(found)).not.toContain(key);
    }
  });
});

describe("genclass cyber, code that is broken or written to be slow", () => {
  it("a file cut off anywhere is read without an error", () => {
    for (const [, files] of CASES) {
      for (const part of [0.3, 0.55, 0.8]) {
        const cut = Object.fromEntries(Object.entries(files).map(([p, t]) => [p, t.slice(0, Math.floor(t.length * part))]));
        expect(() => holes(cut)).not.toThrow();
      }
    }
  });
  // each once took from eight seconds to forever
  it.each([
    ["quotes that never end", "app.py", `${FL}@app.route('/x')\ndef x():\n${`'${"a".repeat(18_000)}\n`.repeat(20)}`],
    ["strings opened inside strings", "app/controllers/a_controller.rb", `class A < ApplicationController\ndef x\ny = params[:q] ${'do"<h1>#{'.repeat(1500)}\nend\nend\n`],
    ["one assignment inside another", "app.py", `${FL}@app.route('/x')\ndef x():\n    q = request.args['q']\n    y = q ${"a=[".repeat(5000)}\n${"a=[\n".repeat(1500)}`],
    ["a switch inside a switch", "a.go", `package a\nimport "net/http"\nfunc h(w http.ResponseWriter, r *http.Request) {\nq := r.FormValue("q")\n${"switch q {\ncase 1:\n".repeat(3000)}${"}\n".repeat(3000)}}\n`],
    ["a text built in very many steps", "a.java", `@RestController class A {\n@GetMapping("/x") String x(@RequestParam String q) {\nStringBuilder s = new StringBuilder();\n${`s${'.append(q).append("a")'.repeat(200)};\n`.repeat(40)}return s.toString();\n}\n}\n`],
    ["a value put in itself", "app.py", `${FL}@app.route('/x')\ndef x():\n    y = request.args['q']\n${"    y = y + y\n    z = f(y, y, z, z)\n".repeat(2000)}`],
    ["a raw tag of a page that never ends", "resources/views/a.blade.php", `{!! ${" ".repeat(18_000)}\n`.repeat(20)],
    ["a table of settings on one line", "app.py", `${FL}${`${'SECRET_KEY="a" '.repeat(1200)}\n`.repeat(10)}`],
    ["hundreds of tests on one line", "app/controllers/a_controller.rb", `class A < ApplicationController\ndef x\nq = params[:q]\n${`${"a if q ".repeat(2500)}\n`.repeat(10)}end\nend\n`],
  ])("%s", (_what, file, text) => {
    const from = process.cpuUsage();
    lang.holes(repoIn({ [file]: text }));
    const { user, system } = process.cpuUsage(from);
    expect((user + system) / 1000).toBeLessThan(5000);
  });
  it("an unusual name of a file or a variable is only a name", () => {
    expect(() => holes({ "a+(b.py": `${FL}if __name__ == "__main__":\n    app.run(debug=True)\n`, Dockerfile: 'CMD ["python", "a.py"]\n' })).not.toThrow();
    expect(() => holes({ "a.php": "<?php $a = $_GET['x']; $a$b = $a; $a = 1;\n" })).not.toThrow();
    expect(() => holes(flask("a, *rest = request.args['a'], 1\na, *rest = 1, 2\nreturn rest"))).not.toThrow();
  });
});
