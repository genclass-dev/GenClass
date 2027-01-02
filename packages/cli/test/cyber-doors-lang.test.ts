// The ways in of Python, PHP, Ruby and Go apps: who may come in is what the code does with a stranger, in the order it
// does it. Nearly every behaviour has an open and a protected twin; a check that is claimed and is not there is the
// worst error.
import { describe, expect, it } from "vitest";
import * as doors from "../src/cyber/doors.mjs";
import { isolate } from "./helpers.js";
import { growth, repoOf } from "./cyber-repo.js";

isolate();

type Door = { way: string; method: string | null; auth: string; by: string | null };
const list = (files: Record<string, string>) => doors.doors(repoOf(files)).doors as Door[];
const seen = (files: Record<string, string>) => Object.fromEntries(list(files).map((d) => [`${d.method ?? "ANY"} ${d.way}`, d.auth]));
const reason = (files: Record<string, string>, way: string) => list(files).find((d) => d.way === way)?.by ?? null;
const [OPEN, ASKS, SENT] = ["none seen", "checked", "secret"];

describe("Python: FastAPI and Flask", () => {
  const FAST = `from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.security import HTTPBearer
app = FastAPI()
bearer = HTTPBearer(auto_error=False)
def visitor(request: Request):
    return find(request.cookies.get("sid")) if request.cookies.get("sid") else None
def member(who=Depends(visitor)):
    if who is None:
        raise HTTPException(status_code=401)
    return who
`;
  it("a dependency that only looks is no check, one that raises is", () => {
    expect(seen({ "main.py": `${FAST}
MEMBERS = [Depends(member)]
@app.get("/kites")
def kites(who=Depends(visitor)):
    return who
@app.get("/kites/mine")
def mine(who=Depends(member)):
    return who
@app.post("/kites", dependencies=MEMBERS)
def add():
    return 1
@app.get("/kites/token")
def token(cred=Depends(bearer)):
    return cred is not None
` })).toEqual({ "GET /kites": OPEN, "GET /kites/mine": ASKS, "POST /kites": ASKS, "GET /kites/token": OPEN });
  });

  it("an error that is made and not raised, or caught again, turns nobody away", () => {
    expect(seen({ "main.py": `${FAST}
@app.get("/a")
def a(request: Request):
    if not request.cookies.get("sid"):
        HTTPException(status_code=401)
    return rows()
@app.get("/b")
def b(request: Request):
    try:
        member(visitor(request))
    except Exception:
        return {"guest": True}
    return {"guest": False}
@app.get("/c")
def c(request: Request):
    if request.cookies.get("sid") not in SESSIONS:
        raise HTTPException(status_code=401)
    return rows()
` })).toEqual({ "GET /a": OPEN, "GET /b": OPEN, "GET /c": ASKS });
  });

  it("an app or a router under an address keeps what stands before it, the same router elsewhere does not", () => {
    expect(seen({
      "main.py": `from fastapi import Depends, FastAPI
from guards import member
from rows import router
app = FastAPI()
inside = FastAPI(dependencies=[Depends(member)])
@inside.get("/boxes")
def boxes():
    return []
app.include_router(router, prefix="/staff", dependencies=[Depends(member)])
app.include_router(router)
app.mount("/api", inside)
`,
      "guards.py": `from fastapi import HTTPException, Request
def member(request: Request):
    if "member_id" not in request.session:
        raise HTTPException(status_code=403)
`,
      "rows.py": `from fastapi import APIRouter
router = APIRouter()
@router.get("/rows")
def rows():
    return []
`,
    })).toEqual({ "GET /api/boxes": ASKS, "GET /staff/rows": ASKS, "GET /rows": OPEN });
  });

  it("a middleware lets the addresses through that it leaves out, with all that begin like them", () => {
    expect(seen({ "main.py": `from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
app = FastAPI()
@app.middleware("http")
async def signed(request: Request, call_next):
    if request.url.path.startswith(("/health", "/login")):
        return await call_next(request)
    if request.headers.get("authorization") not in SESSIONS:
        return JSONResponse({"detail": "sign in"}, status_code=401)
    return await call_next(request)
@app.get("/health")
def health():
    return 1
@app.get("/login/history")
def history():
    return 1
@app.get("/team")
def team():
    return 1
` })).toEqual({ "GET /health": OPEN, "GET /login/history": OPEN, "GET /team": ASKS });
  });

  it("Flask: what stands above the route's own line is not in front of it", () => {
    const files = { "app.py": `from flask import Flask
from flask_login import login_required
app = Flask(__name__)
@login_required
@app.get("/wrong")
def wrong():
    return "x"
@app.get("/right")
@login_required
def right():
    return "x"
` };
    expect(seen(files)).toEqual({ "GET /wrong": OPEN, "GET /right": ASKS });
    expect(reason(files, "/wrong")).toMatch(/login_required stands above/);
  });

  it("Flask: a session's own key says who it is, another one does not", () => {
    expect(seen({ "app.py": `from flask import Flask, abort, redirect, request, session
app = Flask(__name__)
@app.get("/wine")
def wine():
    if not session.get("over18"):
        abort(403)
    return "x"
@app.get("/orders")
def orders():
    if "user_id" not in session:
        abort(403)
    return "x"
@app.post("/form")
def form():
    if request.form.get("csrf") != session.get("csrf"):
        abort(403)
    return "x"
@app.get("/enter")
def enter():
    if session.get("user_id"):
        return redirect("/orders")
    return "x"
` })).toEqual({ "GET /wine": OPEN, "GET /orders": ASKS, "POST /form": OPEN, "GET /enter": OPEN });
  });

  it("Flask: before_request by endpoint and by method, blueprints in blueprints, flask-restful on a blueprint", () => {
    expect(seen({ "app.py": `from flask import Blueprint, Flask, abort, request, session
from flask_restful import Api, Resource
app = Flask(__name__)
v3 = Blueprint("v3", __name__)
api = Api(v3)
news = Blueprint("news", __name__, url_prefix="/news")
@v3.before_request
def signed():
    if request.endpoint == "v3.ping":
        return
    if "uid" not in session:
        abort(401)
class Feeds(Resource):
    def get(self):
        return []
api.add_resource(Feeds, "/feeds")
@v3.get("/ping")
def ping():
    return "x"
@news.get("/all")
def every():
    return "x"
app.register_blueprint(v3, url_prefix="/v3")
app.register_blueprint(news)
` })).toEqual({ "GET /v3/feeds": ASKS, "GET /v3/ping": OPEN, "GET /news/all": OPEN });
  });

  it("a check that hangs on a mark of the view gives a reason, and is not claimed", () => {
    const files = { "app.py": `from flask import Blueprint, Flask, abort, current_app, request
bp = Blueprint("api", __name__, url_prefix="/api")
@bp.before_request
def check():
    if getattr(current_app.view_functions.get(request.endpoint), "public", False):
        return
    if not request.headers.get("Authorization"):
        abort(401)
@bp.get("/notes")
def notes():
    return []
app = Flask(__name__)
app.register_blueprint(bp)
` };
    expect(seen(files)).toEqual({ "GET /api/notes": OPEN });
    expect(reason(files, "/api/notes")).toMatch(/could not be read/);
  });

  it("a sign-in that answers 401 to a wrong password is no page behind a sign-in", () => {
    const files = { "main.py": `${FAST}
@app.post("/enter")
def enter(email: str, password: str):
    person = check_password(email, password)
    if not person:
        raise HTTPException(status_code=401)
    return person
@app.post("/leave")
def leave():
    return 1
` };
    expect(seen(files)).toEqual({ "POST /enter": SENT, "POST /leave": OPEN });
    expect(reason(files, "/enter")).toBe("the password or code that is sent");
  });

  const WHO = `from fastapi import Depends, HTTPException, Request
def person(request: Request):
    me = sessions.get(request.cookies.get("sid"))
    if me is None:
        raise HTTPException(401)
    return me
def note(request: Request):
    log.info(request.url.path)
`;
  it("a dependency may be a class, asked for by its type, made with options, or a list by its name in another file", () => {
    expect(seen({
      "who.py": `${WHO}
def needs(role: str, me=Depends(person)):
    if me.role != role:
        raise HTTPException(403)
class Member:
    def __init__(self, request: Request):
        if not sessions.get(request.cookies.get("sid")):
            raise HTTPException(status_code=401)
class Chief(Member):
    pass
class Page:
    def __init__(self, limit: int = 10):
        self.limit = limit
class Gate:
    def __init__(self, refuse: bool):
        self.refuse = refuse
    def __call__(self, request: Request):
        if sessions.get(request.cookies.get("sid")) is None and self.refuse:
            raise HTTPException(401)
INSIDE = [Depends(note), Depends(person)]
NOTES = [Depends(note)]
`,
      "main.py": `from typing import Annotated
from functools import partial
from fastapi import FastAPI, Depends
from who import Member, Chief, Page, Gate, needs, INSIDE, NOTES
app = FastAPI()
shut = Gate(refuse=True)
ajar = Gate(refuse=False)
@app.get("/type")
def a(m: Annotated[Member, Depends()]): return 1
@app.get("/parent")
def b(m: Chief = Depends()): return 1
@app.get("/numbers")
def c(p: Page = Depends()): return 1
@app.get("/partial")
def d(m=Depends(partial(needs, role="chief"))): return 1
@app.get("/shut", dependencies=[Depends(shut)])
def e(): return 1
@app.get("/ajar", dependencies=[Depends(ajar)])
def f(): return 1
@app.get("/list", dependencies=INSIDE)
def g(): return 1
@app.get("/notes", dependencies=NOTES)
def h(): return 1
`,
    })).toEqual({ "GET /type": ASKS, "GET /parent": ASKS, "GET /numbers": OPEN, "GET /partial": ASKS, "GET /shut": ASKS, "GET /ajar": OPEN, "GET /list": ASKS, "GET /notes": OPEN });
  });

  it("routers taken in by a loop: over a list with and without a check, and over what cannot be read", () => {
    const part = (name: string) => `from fastapi import APIRouter\nrouter = APIRouter()\n@router.get("/${name}")\ndef ${name}():\n    return 1\n`;
    const files = {
      "who.py": WHO, "kiln.py": part("kiln"), "glaze.py": part("glaze"), "wheel.py": part("wheel"),
      "main.py": `from fastapi import FastAPI, Depends
import kiln, glaze, wheel
from who import person
app = FastAPI()
for r in [kiln.router]:
    app.include_router(r, dependencies=[Depends(person)])
for r in (glaze,):
    app.include_router(r.router)
for part in found().values():
    app.include_router(part.router, dependencies=[Depends(person)])
`,
    };
    expect(seen(files)).toEqual({ "GET /kiln": ASKS, "GET /glaze": OPEN, "GET /wheel": OPEN });
    expect(reason(files, "/wheel")).toMatch(/loop/);
  });

  it("a check that is not waited for, a token nobody looks at, and a header that says who one is", () => {
    expect(seen({ "main.py": `import jwt, os, secrets
from fastapi import FastAPI, Header, HTTPException, Request, Depends
app = FastAPI()
LOOSE = {"verify_signature": False}
async def must(request: Request):
    if not await sessions.find(request.cookies.get("sid")):
        raise HTTPException(401)
@app.get("/a")
async def a(request: Request):
    must(request)
    return rows()
@app.get("/b")
async def b(request: Request):
    await must(request)
    return rows()
def unsigned(authorization: str = Header("")):
    try:
        return jwt.decode(authorization, options=LOOSE)
    except Exception:
        raise HTTPException(401)
def signed(authorization: str = Header("")):
    try:
        return jwt.decode(authorization, os.environ["KEY"], algorithms=["HS256"])
    except Exception:
        raise HTTPException(401)
def named(x_user: str = Header("")):
    if not x_user:
        raise HTTPException(401)
def keyed(x_desk_key: str = Header("")):
    if not secrets.compare_digest(x_desk_key, os.environ["DESK_KEY"]):
        raise HTTPException(401)
@app.get("/c")
async def c(me=Depends(unsigned)): return rows()
@app.get("/d")
async def d(me=Depends(signed)): return rows()
@app.get("/e")
async def e(me=Depends(named)): return rows()
@app.get("/f")
async def f(me=Depends(keyed)): return rows()
` })).toEqual({ "GET /a": OPEN, "GET /b": ASKS, "GET /c": OPEN, "GET /d": ASKS, "GET /e": OPEN, "GET /f": ASKS });
  });

  it("a token that is handed on: a library that raises asks, and of one nobody knows the reason says that", () => {
    const guard = (body: string) => ({ "main.py": `from fastapi import FastAPI, Header, HTTPException, Depends
from supabase import create_client
from orchard_auth import whoami
app = FastAPI()
sb = create_client(URL, KEY)
def person(authorization: str = Header(None)):
    if not authorization:
        raise HTTPException(401)
    token = authorization.split(" ")[1]
    ${body}
@app.delete("/pears/{pear_id}")
def drop(pear_id: int, me=Depends(person)): remove(pear_id)
` });
    const at = "/pears/:pear_id";
    expect(seen(guard("return sb.auth.get_user(token).user"))).toEqual({ [`DELETE ${at}`]: ASKS });
    expect(seen(guard("return whoami(token)"))).toEqual({ [`DELETE ${at}`]: OPEN });
    expect(reason(guard("return whoami(token)"), at)).toMatch(/could not be read \(whoami\(\) is given what was sent\)/);
  });

  /** Who comes in at one way, for each guard: a stranger sends nothing, and one who makes something up sends that. */
  const guarded = (body: string, more: Record<string, string> = {}, head = "") => {
    const files = { ...more, "main.py": `import base64, json, os
from fastapi import Cookie, FastAPI, Header, HTTPException, Depends
from itsdangerous import URLSafeSerializer
import auth, keys
${head}
app = FastAPI()
signer = URLSafeSerializer(os.environ["SIGNING_KEY"])
USERS = {"a1": "ann"}
SEEN = defaultdict(int)
API_KEY = os.environ["API_KEY"]
def person(token: str = Header(None)):
    if not token:
        raise HTTPException(401)
    ${body.split("\n").join("\n    ")}
@app.delete("/pears/{pear_id}")
def drop(pear_id: int, me=Depends(person)): remove(pear_id)
` };
    return [seen(files)["DELETE /pears/:pear_id"], reason(files, "/pears/:pear_id")] as const;
  };
  const says = (body: string, more = {}, head = "") => guarded(body, more, head)[0];
  const THERE = /only looks whether a cookie or token is there/;

  it("a cookie whose signature is read is checked, one that is only unpacked is not", () => {
    expect(says("return signer.loads(token)")).toBe(ASKS);
    for (const c of ["json.loads(token)", "json.loads(base64.b64decode(token))"]) expect(says(`return ${c}`), c).toBe(OPEN);
    // what a library throws is caught by its own except, and then turns nobody away
    expect(says("try:\n    return signer.loads(token)\nexcept BadSignature:\n    raise HTTPException(401)")).toBe(ASKS);
    expect(says("try:\n    return signer.loads(token)\nexcept BadSignature:\n    return None")).toBe(OPEN);
    expect(says("with suppress(BadSignature):\n    return signer.loads(token)")).toBe(OPEN);
  });

  it("a list of keys raises for one that is not in it, unless it makes a new entry or somebody catches that", () => {
    expect(says("return USERS[token]")).toBe(ASKS);
    expect(says("try:\n    return USERS[token]\nexcept KeyError:\n    raise HTTPException(401)")).toBe(ASKS);
    expect(says("try:\n    return USERS[token]\nexcept KeyError:\n    return None")).toBe(OPEN);
    expect(says("return USERS.get(token)")).toBe(OPEN);
    expect(says("SEEN[token] += 1")).toBe(OPEN);
    expect(says("return SEEN[token]")).toBe(OPEN);
  });

  it("a function of the project's own is followed through its module, and its name alone is no check", () => {
    const auth = (get: string) => ({ "auth.py": `from fastapi import HTTPException
def get_user(token):
    ${get}
class Desk:
    def get_user(self, token):
        ${get.split("\n").join("\n    ")}
` });
    const raises = 'user = find(token)\n    if user is None:\n        raise HTTPException(401)\n    return user';
    expect(says("return auth.get_user(token)", auth(raises))).toBe(ASKS);
    expect(guarded("return auth.get_user(token)", auth('return {"token": token}'))).toEqual([OPEN, expect.stringMatching(THERE)]);
    expect(says("return keys.look(token)", { "keys.py": "KEYS = {'a1': 'ann'}\ndef look(token):\n    return KEYS[token]\n" })).toBe(ASKS);
    expect(says("return keys.look(token)", { "keys.py": "KEYS = {'a1': 'ann'}\ndef look(token):\n    return KEYS.get(token)\n" })).toBe(OPEN);
    // an object made from the project's own class, and one that is kept in another
    const kept = "desk = auth.Desk()\nclass Shop:\n    def __init__(self):\n        self.desk = auth.Desk()\nshop = Shop()";
    for (const c of ["desk.get_user(token)", "shop.desk.get_user(token)"]) {
      expect(says(`return ${c}`, auth(raises), kept), c).toBe(ASKS);
      expect(says(`return ${c}`, auth('return {"token": token}'), kept), c).toBe(OPEN);
    }
  });

  it("the beginning, the end or a piece of a token: against a key only the app knows it is a check, against a word it is none", () => {
    const no = (test: string) => `if ${test}:\n    raise HTTPException(401)`;
    for (const c of ["not token.endswith(API_KEY)", "not token.startswith(API_KEY)", "API_KEY not in token"]) expect(says(no(c)), c).toBe(ASKS);
    for (const c of ['not token.startswith("Bearer ")', 'not token.endswith("=")', '"." not in token', "not token.startswith(TOKEN_PREFIX)"]) expect(says(no(c), {}, 'TOKEN_PREFIX = "pear_"'), c).toBe(OPEN);
  });

  it("a call that is named after signing in and nobody can read is given what was sent, and the reason says so", () => {
    for (const c of ["login_with_token", "log_in", "set_current_user"]) {
      const [auth, by] = guarded(`return ${c}(token)`, {}, `from orchard_auth import ${c}`);
      expect([auth, by], c).toEqual([OPEN, expect.stringContaining(`could not be read (${c}() is given what was sent)`)]);
    }
    // the same names in the project are read
    expect(says("return keys.log_in(token)", { "keys.py": "from fastapi import HTTPException\ndef log_in(token):\n    if token not in ROWS_OF_KEYS:\n        raise HTTPException(401)\nROWS_OF_KEYS = {'a1'}\n" })).toBe(ASKS);
  });

  it("a signature or a key that is compared, and nobody takes notice of it", () => {
    const flask = (then: string) => seen({ "app.py": `import hmac, hashlib, os
from flask import Flask, abort, request
app = Flask(__name__)
@app.post("/webhooks/pears")
def pears():
    ours = hmac.new(os.environ["HOOK_SECRET"].encode(), request.get_data(), hashlib.sha256).hexdigest()
    good = hmac.compare_digest(ours, request.headers.get("X-Signature", ""))
    ${then}
    return "ok"
` });
    expect(flask('if not good:\n        abort(401)\n    save(request.json)')).toEqual({ "POST /webhooks/pears": "signature" });
    expect(flask('if not good:\n        return "bad", 400\n    save(request.json)')).toEqual({ "POST /webhooks/pears": "signature" });
    expect(flask("if good:\n        save(request.json)")).toEqual({ "POST /webhooks/pears": "signature" });
    expect(flask("log(good)\n    save(request.json)")).toEqual({ "POST /webhooks/pears": OPEN });
    const go = (then: string) => seen({ "go.mod": "module example.com/pears\n", "main.go": `package main
import (
"crypto/hmac"
"net/http"
)
func pears(w http.ResponseWriter, r *http.Request) {
	good := hmac.Equal(sum(r), []byte(r.Header.Get("X-Signature")))
	${then}
	save(r)
}
func main() { http.HandleFunc("POST /webhooks/pears", pears); http.ListenAndServe(":1", nil) }
` });
    expect(go('if !good { http.Error(w, "no", 401); return }')).toEqual({ "POST /webhooks/pears": "signature" });
    expect(go("log.Println(good)")).toEqual({ "POST /webhooks/pears": OPEN });
  });

  it("where only a key's being there is asked, the reason says so", () => {
    const files = { "main.py": `from fastapi import FastAPI, Header, HTTPException, Depends
app = FastAPI()
def there(authorization: str = Header("")):
    if not authorization:
        raise HTTPException(401)
@app.get("/a")
def a(me=Depends(there)): return 1
` };
    expect(reason(files, "/a")).toMatch(/only looks whether a cookie or token is there/);
  });

  /** The same for a guard that is sent two headers: whose key it is, and the key. */
  const two = (test: string, first: string, head = "") => {
    const files = { "keys.py": "", "main.py": `import hashlib, hmac, json, os
from fastapi import FastAPI, Header, HTTPException, Depends
${head}
app = FastAPI()
SECRETS = json.loads(os.environ["CLIENT_SECRETS"])
LEVELS = {"admin": 3, "staff": 2}
def person(${first}: str = Header(None), x_api_key: str = Header(None)):
    if ${test}:
        raise HTTPException(401)
    return ${first}
@app.delete("/pears/{pear_id}")
def drop(pear_id: int, me=Depends(person)): remove(pear_id)
` };
    return seen(files)["DELETE /pears/:pear_id"];
  };

  it("the key that is kept for a shop, held against the key that is sent, is a check; a level that is looked up is none", () => {
    for (const name of ["x_shop", "x_client_id", "x_tenant"]) {
      for (const c of [`SECRETS[${name}] != x_api_key`, `x_api_key != SECRETS[${name}]`, `SECRETS.get(${name}) != x_api_key`, `not hmac.compare_digest(SECRETS[${name}], x_api_key)`, `SECRETS[${name}] != hashlib.sha256(x_api_key.encode()).hexdigest()`]) expect(two(c, name), c).toBe(ASKS);
    }
    expect(two("LEVELS[x_role] < 2", "x_role")).toBe(OPEN);
    expect(two("not x_role", "x_role")).toBe(OPEN);
    // the same in a Flask handler, which reads the headers itself
    const flask = (test: string) => seen({ "app.py": `import json, os
from flask import Flask, abort, request
app = Flask(__name__)
SECRETS = json.loads(os.environ["CLIENT_SECRETS"])
@app.delete("/pears/<int:i>")
def drop(i):
    shop = request.headers.get("X-Shop")
    key = request.headers.get("X-Api-Key")
    if not shop or not key:
        abort(401)
    ${test}
    remove(i)
    return "ok"
` });
    expect(flask("if SECRETS[shop] != key:\n        abort(401)")).toEqual({ "DELETE /pears/:i": ASKS });
    expect(flask("note(shop)")).toEqual({ "DELETE /pears/:i": OPEN });
  });

  const no = (test: string, code = 401) => `if ${test}:\n    raise HTTPException(${code})`;
  const NOTES = "import notes";
  const notes = (body: string) => ({ "notes.py": `def note(token):\n    ${body.split("\n").join("\n    ")}\n    return token\n` });

  it("a function that cannot be read to its end is no check, and the reason names it", () => {
    const long = Array.from({ length: 61 }, (_, i) => `if rows(${i}):\n    x = ${i}`).join("\n");
    for (const body of [long, "@login_required\ndef inner():\n    return 1", "x = yield token"]) {
      const [auth, by] = guarded("return notes.note(token)", notes(body), NOTES);
      expect(auth, body).toBe(OPEN);
      expect(by, body).toMatch(/only looks whether|could not be read \(note\(\) is given what was sent\)/);
    }
    expect(guarded("return notes.note(token)", notes(long), NOTES)[1]).toContain("could not be read (note() is given what was sent)");
    // one that asks before it gets long is a check all the same
    expect(says("return notes.note(token)", notes(`if token not in ROWS_OF_KEYS:\n    raise HTTPException(401)\n${long}`), NOTES)).toBe(ASKS);
  });

  it("match, a slice with a step, three dots and a line that goes on are read", () => {
    for (const body of ['match token[:1]:\n    case "a":\n        x = 1\n    case _:\n        x = 2', "x = token[::-1]", "x = ...", "x = ~2", "x = 1 + \\\n    2", "x = -2"]) {
      expect(guarded("return notes.note(token)", notes(body), NOTES), body).toEqual([OPEN, expect.stringMatching(THERE)]);
      expect(says("return notes.note(token)", notes(`${body}\n${no("token not in ROWS_OF_KEYS")}`), NOTES), body).toBe(ASKS);
    }
    // what a case turns away for
    expect(says("match token:\n    case None:\n        raise HTTPException(401)\n    case _:\n        return token")).toBe(OPEN);
    expect(says('match USERS.get(token):\n    case None:\n        raise HTTPException(401)\n    case who:\n        return who')).toBe(ASKS);
  });

  it("a count says how often, and not who; the row itself is a check", () => {
    const SQL = "from sqlalchemy import func, select";
    for (const c of ["db.execute(select(func.count()).where(Hit.token == token)).scalar_one()", "db.exec(select(func.count(Hit.id)).where(Hit.token == token)).one()", "db.scalars(select(func.sum(Hit.n)).where(Hit.token == token)).one()"]) {
      expect(says(`used = ${c}\nif used > 100:\n    raise HTTPException(429)\nreturn token`, {}, SQL), c).toBe(OPEN);
    }
    for (const c of ["db.execute(select(User).where(User.token == token)).scalar_one()", "db.exec(select(User).where(User.token == token)).one()"]) expect(says(`return ${c}`, {}, SQL), c).toBe(ASKS);
    // a count that stands before it takes nothing from the row
    expect(says("n = db.execute(select(func.count()).select_from(User)).scalar_one()\nreturn db.execute(select(User).where(User.token == token)).scalar_one()", {}, SQL)).toBe(ASKS);
  });

  it("a setting is a key when its name says so, and the reason names one that may be none", () => {
    const S = "from settings import settings";
    for (const name of ["settings.APP_NAME", "settings.BEARER", "settings.AUTH_WORD", "settings.issuer", 'os.environ["APP_NAME"]']) {
      for (const test of [`not token.startswith(${name})`, `${name} not in token`]) expect(guarded(no(test), {}, S), test).toEqual([OPEN, expect.stringContaining(`could not be read (what was sent is held against ${name}, which may be no secret)`)]);
    }
    // what stands in quotes beside the name may be a key, and is not shown
    const LONG = "c9f1d0a87be24f6e9d3b5a7c1e2f4a6b";
    for (const [name, shown] of [[`os.environ.get("APP_NAME", "${LONG}")`, 'os.environ.get("APP_NAME", "...")'], [`cfg["${LONG}"]`, 'cfg["..."]'], [`cfg.of("https://ann:${LONG}@pears.example").lead`, 'cfg.of("...").lead']]) {
      const [auth, by] = guarded(no(`${name} not in token`), {}, "from settings import cfg");
      expect([auth, by], name).toEqual([OPEN, expect.stringContaining(`held against ${shown}, which may be no secret`)]);
      expect(by).not.toContain(LONG.slice(0, 6));
    }
    const place = (word: string) => reason({ "main.py": `from fastapi import FastAPI, HTTPException, Depends, Request
from places import opened
app = FastAPI()
def person(request: Request):
    if request.url.path in opened("${word}"):
        return
    raise HTTPException(401)
@app.get("/pears")
def pears(me=Depends(person)): return 1
` }, "/pears");
    expect(place("doors")).toContain('could not be read (request.url.path in opened("[hidden]"))');
    expect(place(LONG)).toMatch(/could not be read/);
    expect(place(LONG)).not.toContain(LONG.slice(0, 6));
    for (const name of ["settings.API_KEY", "settings.desk_secret", "settings.ADMIN_TOKEN", 'os.environ["DESK_KEY"]']) {
      for (const test of [`token != ${name}`, `not token.startswith(${name})`, `${name} not in token`]) expect(says(no(test), {}, S), test).toBe(ASKS);
    }
  });

  it("a role or a region that somebody writes is no key, whatever list it is held against", () => {
    const S = "from settings import settings";
    const role = (test: string) => seen({ "main.py": `from fastapi import FastAPI, Header, HTTPException, Depends
${S}
app = FastAPI()
def person(x_role: str = Header(None)):
    if ${test}:
        raise HTTPException(403)
@app.delete("/pears/{pear_id}")
def drop(pear_id: int, me=Depends(person)): remove(pear_id)
` })["DELETE /pears/:pear_id"];
    for (const test of ["x_role not in settings.ROLES", "x_role != settings.STAFF_ROLE", 'x_role not in ("admin", "staff")']) expect(role(test), test).toBe(OPEN);
    expect(role("x_role != settings.STAFF_SECRET")).toBe(ASKS);
  });

  it("what makes a new entry for everybody is no list of keys, wherever it is kept", () => {
    const desk = (made: string) => `from collections import defaultdict\nclass Desk:\n    def __init__(self):\n        self.kept = ${made}\n    def of(self, token):\n        return self.kept[token]\ndesk = Desk()`;
    expect(says("return desk.of(token)", {}, desk("defaultdict(list)"))).toBe(OPEN);
    expect(says("return desk.of(token)", {}, desk("{}"))).toBe(ASKS);
    expect(says("with app.state.locks[token]:\n    return 1")).toBe(OPEN);
    expect(says("return shops[0].carts[token]")).toBe(OPEN);
    // a field is what the project sets it to, and where that is not found the reason says so
    const start = (made: string) => ({ "start.py": `def start(app):\n    app.state.people = ${made}\n` });
    expect(says("return app.state.people[token]", start('json.loads(os.environ["PEOPLE"])'))).toBe(ASKS);
    expect(says("return app.state.people[token]", start("defaultdict(dict)"))).toBe(OPEN);
    expect(guarded("return app.state.people[token]")).toEqual([OPEN, expect.stringContaining("what was sent is looked up in app.state.people, and what that gives for an unknown one was not seen")]);
  });

  it("a function of a class, by whatever way it is called", () => {
    const D = "from auth import Desk\ndesk = Desk()";
    const cls = (over: string, sent: string, asks: boolean) => ({ "auth.py": `from fastapi import HTTPException\nclass Desk:\n${over}    def check(${sent}):\n        if ${asks ? "token not in ROWS_OF_KEYS" : "not token"}:\n            raise HTTPException(401)\n        return token\n` });
    const forms: [string, string, string][] = [
      ["Desk.check(token)", "    @staticmethod\n", "token"],
      ["Desk.check(token)", "    @staticmethod\n    @timed\n", "token"],
      ["Desk.check(token)", "    @staticmethod\n    # who is it\n", "token"],
      ["desk.check(token)", "    @staticmethod\n", "token"],
      ["Desk.check(token)", "    @classmethod\n", "cls, token"],
      ["Desk.check(token)", "", "token"],
      ["Desk.check(desk, token)", "", "self, token"],
      ["desk.check(token)", "", "self, token"],
    ];
    for (const [call, over, sent] of forms) {
      expect(says(`return ${call}`, cls(over, sent, true), D), `${over}${call}`).toBe(ASKS);
      expect(says(`return ${call}`, cls(over, sent, false), D), `${over}${call}`).toBe(OPEN);
    }
  });

  it("how long a token is says nothing about who sends it", () => {
    for (const test of ["len(token) < 20", "len(token) > 200", "not len(token) > 20", "len(token) != 32"]) expect(guarded(no(test)), test).toEqual([OPEN, expect.stringMatching(THERE)]);
    expect(says(no("len(token) < 20 or token not in USERS"))).toBe(ASKS);
  });

  it("a signature and a list are told by what is imported, not by a name they share", () => {
    expect(guarded("return serial.loads(token)", {}, "import phpserialize as serial\nfrom itsdangerous import BadSignature")).toEqual([OPEN, expect.stringContaining("(loads() is given what was sent)")]);
    expect(says("return serial.loads(token)", {}, "serial = URLSafeSerializer(os.environ['SIGNING_KEY'])")).toBe(ASKS);
    expect(says("return check_rate(token)", {}, "from limits import check_rate")).toBe(OPEN);
  });

  it("Flask: a decorator counts below the hook's line and not above it, and around as_view", () => {
    const part = (name: string, hook: string) => `from flask import Blueprint
from flask_login import login_required
from guards import inside
bp = Blueprint("${name}", __name__)
def nothing():
    pass
${hook}
@bp.route("/${name}")
def ${name}():
    return "x"
`;
    expect(seen({
      "guards.py": `from functools import wraps
from flask import abort, session
def inside(f):
    @wraps(f)
    def run(*args, **kwargs):
        if not session.get("uid"):
            abort(401)
        return f(*args, **kwargs)
    return run
`,
      "below.py": part("below", "@bp.before_request\n@inside\ndef note():\n    pass"),
      "above.py": part("above", "@inside\n@bp.before_request\ndef note():\n    pass"),
      "given.py": part("given", "bp.before_request(login_required(nothing))"),
      "views.py": `from flask.views import MethodView
from guards import inside
class Inside(MethodView):
    decorators = [inside]
class Tile(MethodView):
    def get(self):
        return "x"
class Vault(Inside):
    def get(self):
        return "x"
`,
      "app.py": `from flask import Flask
from flask_login import login_required
import views, below, above, given
app = Flask(__name__)
app.register_blueprint(below.bp)
app.register_blueprint(above.bp)
app.register_blueprint(given.bp)
app.add_url_rule("/wrapped", view_func=login_required(views.Tile.as_view("wrapped")))
app.add_url_rule("/bare", view_func=views.Tile.as_view("bare"))
app.add_url_rule("/parent", view_func=views.Vault.as_view("parent"))
`,
    })).toEqual({ "GET /below": ASKS, "GET /above": OPEN, "GET /given": ASKS, "GET /wrapped": ASKS, "GET /bare": OPEN, "GET /parent": ASKS });
  });

  it("a wall that knows its open addresses by a pattern, a filled-in text or a changed one", () => {
    const wall = (test: string, ways: string[]) => seen({ "app.py": `import re
from flask import Flask, abort, request, session
app = Flask(__name__)
BASE = "press"
FREE = re.compile(r"/press/\\w+")
@app.before_request
def wall():
    way = request.path
    if ${test}:
        return None
    if not session.get("user_id"):
        abort(401)
${ways.map((w, i) => `@app.route("${w}")\ndef p${i}(): return "x"\n`).join("")}` });
    expect(wall('FREE.match(way) or re.fullmatch(r"/open\\.(txt|md)", way)', ["/press/kit", "/open.txt", "/shut.txt", "/a/press/kit"])).toEqual({ "GET /press/kit": OPEN, "GET /open.txt": OPEN, "GET /shut.txt": ASKS, "GET /a/press/kit": ASKS });
    expect(wall('way.startswith((f"/{BASE}/", "/static/")) or way.lower() == "/up" or way.removeprefix("/") in ("cut", "x")', ["/press/kit", "/Up", "/cut", "/team"])).toEqual({ "GET /press/kit": OPEN, "GET /Up": OPEN, "GET /cut": OPEN, "GET /team": ASKS });
  });
});

describe("Python: Django and the REST framework", () => {
  const SETTINGS = { "manage.py": "import os\n", "shop/settings.py": `ROOT_URLCONF = "shop.urls"
MIDDLEWARE = ["django.contrib.auth.middleware.AuthenticationMiddleware"]
` };

  it("a view that reads who is asking is open, one that sends guests away is not", () => {
    expect(seen({
      ...SETTINGS,
      "shop/urls.py": `from django.urls import path
from shop import views
urlpatterns = [path("a/", views.a), path("b/", views.b), path("c/", views.C.as_view()), path("d/", views.D.as_view())]
`,
      "shop/views.py": `from django.contrib.auth.mixins import LoginRequiredMixin
from django.http import JsonResponse
from django.views.generic import ListView
def a(request):
    rows = every()
    if request.user.is_authenticated:
        rows = rows.exclude(author=request.user)
    return JsonResponse({"rows": rows})
def b(request):
    if not request.user.is_authenticated:
        return JsonResponse({"error": "sign in"}, status=401)
    return JsonResponse({})
class C(ListView):
    def get_queryset(self):
        return Row.objects.filter(public=True) if self.request.user.is_anonymous else Row.objects.all()
class D(LoginRequiredMixin, ListView):
    model = Row
`,
    })).toMatchObject({ "ANY /a": OPEN, "ANY /b": ASKS, "ANY /c": OPEN, "ANY /d": ASKS });
  });

  it("a middleware of the project compares the address as Django has it, and may ask in process_view", () => {
    const gate = (body: string) => ({
      "manage.py": "import os\n",
      "shop/settings.py": 'ROOT_URLCONF = "shop.urls"\nMIDDLEWARE = ["shop.gate.Gate"]\n',
      "shop/urls.py": 'from django.urls import path\nfrom shop import views\nurlpatterns = [path("in/", views.a), path("box/", views.a)]\n',
      "shop/views.py": "from django.http import HttpResponse\ndef a(request):\n    return HttpResponse(1)\n",
      "shop/gate.py": `from django.shortcuts import redirect
class Gate:
    def __init__(self, get_response):
        self.get_response = get_response
${body}`,
    });
    expect(seen(gate(`    def __call__(self, request):
        if request.path != "/in/" and not request.user.is_authenticated:
            return redirect("/in/")
        return self.get_response(request)
`))).toMatchObject({ "ANY /in": OPEN, "ANY /box": ASKS });
    expect(seen(gate(`    def __call__(self, request):
        return self.get_response(request)
    def process_view(self, request, view_func, args, kwargs):
        if request.path != "/in/" and not request.user.is_authenticated:
            return redirect("/in/")
`))).toMatchObject({ "ANY /in": OPEN, "ANY /box": ASKS });
  });

  it("the REST framework: reading is open where only writing asks, method by method, with its routers' own ways", () => {
    const got = seen({
      "api/settings.py": "REST_FRAMEWORK = {}\n",
      "api/urls.py": `from django.urls import include, path
from rest_framework.routers import DefaultRouter
from api import views
router = DefaultRouter()
router.register("songs", views.Songs)
urlpatterns = [path("api/", include(router.urls)), path("api/key/", views.Key.as_view())]
`,
      "api/views.py": `from rest_framework import permissions, viewsets
from rest_framework.authentication import TokenAuthentication
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView
class Songs(viewsets.ModelViewSet):
    queryset = Song.objects.all()
    permission_classes = [permissions.IsAuthenticatedOrReadOnly]
    @action(detail=True, methods=["post"], permission_classes=[permissions.AllowAny])
    def hear(self, request, pk=None):
        return Response({})
class Key(APIView):
    authentication_classes = [TokenAuthentication]
    def get(self, request):
        return Response({})
`,
    });
    expect(got).toMatchObject({ "GET /api/songs": OPEN, "POST /api/songs": ASKS, "GET /api/songs/:pk": OPEN, "DELETE /api/songs/:pk": ASKS, "POST /api/songs/:pk/hear": OPEN, "GET /api/key": OPEN, "GET /api": OPEN });
  });

  const site = (views: string, urls: string, settings = "", more: Record<string, string> = {}) => ({
    "site1/settings.py": `ROOT_URLCONF = "site1.urls"\nMIDDLEWARE = []\n${settings}\n`,
    "site1/urls.py": `from django.urls import path\nfrom rows import views\nurlpatterns = [\n${urls.split(" ").map((n) => `    path("${n.toLowerCase()}/", views.${n}${/^[A-Z]/.test(n) ? ".as_view()" : ""}),`).join("\n")}\n]\n`,
    "rows/views.py": views,
    ...more,
  });
  it("method_decorator holds for the function it names, and a view's own dispatch may leave the sign-in out", () => {
    const post = "    def post(self, request):\n        Row.objects.all().delete()\n        return HttpResponse()\n";
    const out = seen(site(`from django.contrib.auth.decorators import login_required
from django.contrib.auth.mixins import LoginRequiredMixin
from django.http import HttpResponse, HttpResponseForbidden
from django.utils.decorators import method_decorator
from django.views import View
from django.views.decorators.cache import never_cache
@method_decorator(login_required, name="get")
class A(View):
    def get(self, request):
        return HttpResponse(Row.objects.count())
${post}
@method_decorator((never_cache, login_required), name="dispatch")
class B(View):
${post}
@method_decorator((never_cache,), name="dispatch")
class C(View):
${post}
class D(LoginRequiredMixin, View):
    def dispatch(self, request, *args, **kwargs):
        return self.post(request)
${post}
class E(LoginRequiredMixin, View):
    def dispatch(self, request, *args, **kwargs):
        request.started = True
        return super().dispatch(request, *args, **kwargs)
${post}
class F(View):
    def dispatch(self, request, *args, **kwargs):
        if not request.user.is_authenticated:
            return HttpResponseForbidden()
        return super().dispatch(request, *args, **kwargs)
${post}`, "A B C D E F"));
    expect(out).toMatchObject({ "GET /a": ASKS, "POST /a": OPEN, "POST /b": ASKS, "POST /c": OPEN, "POST /d": OPEN, "POST /e": ASKS, "POST /f": ASKS });
  });

  it("request.user is there for a guest too, and a setting of the project's own opens or shuts a rule", () => {
    const files = site(`from django.conf import settings
from django.contrib.auth.decorators import user_passes_test
from django.http import HttpResponse, HttpResponseForbidden
def a(request):
    if not request.user:
        return HttpResponseForbidden()
    return HttpResponse(rows())
def b(request):
    if request.user.is_anonymous:
        return HttpResponseForbidden()
    return HttpResponse(rows())
@user_passes_test(lambda u: u.is_staff or settings.FREE_WEEK)
def c(request):
    return HttpResponse(rows())
@user_passes_test(lambda u: u.is_staff or settings.SHUT_DOWN)
def d(request):
    return HttpResponse(rows())
@user_passes_test(lambda u: u.is_staff or settings.MAYBE)
def e(request):
    return HttpResponse(rows())
`, "a b c d e", 'import os\nFREE_WEEK = True\nSHUT_DOWN = False\nMAYBE = os.environ.get("MAYBE")');
    const shut = Object.fromEntries(list(files).map((d) => [d.way, d.auth === ASKS]));
    expect(shut).toEqual({ "/a": false, "/b": true, "/c": false, "/d": true, "/e": false });
    expect(reason(files, "/e")).toBeTruthy();
  });

  it("the REST framework: permissions by a name, by a sum, and below or above api_view", () => {
    const files = site(`from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.views import APIView
from .lists import ANYBODY, INSIDE
from .plans import PLAN
class G(APIView):
    permission_classes = ANYBODY + INSIDE
    def delete(self, request):
        Row.objects.all().delete()
class H(APIView):
    permission_classes = ANYBODY
    def delete(self, request):
        Row.objects.all().delete()
class I(APIView):
    permission_classes = PLAN
    def delete(self, request):
        Row.objects.all().delete()
@api_view(["DELETE"])
@permission_classes([IsAuthenticated])
def j(request):
    Row.objects.all().delete()
@permission_classes([IsAuthenticated])
@api_view(["DELETE"])
def k(request):
    Row.objects.all().delete()
`, "G H I j k", "", {
      "rows/lists.py": "from rest_framework.permissions import AllowAny, IsAuthenticated\nINSIDE = [IsAuthenticated]\nANYBODY = [AllowAny]\n",
      "rows/plans.py": "PLAN = load_plan()\n",
    });
    expect(seen(files)).toEqual({ "DELETE /g": ASKS, "DELETE /h": OPEN, "DELETE /i": OPEN, "DELETE /j": ASKS, "DELETE /k": OPEN });
    expect(reason(files, "/i")).toBeTruthy();
  });
});

describe("Go", () => {
  const go = (routes: string, rest = "", imports = '"net/http"') => ({
    "go.mod": "module example.com/a\n",
    "main.go": `package main
import (
${imports}
)
func page(w http.ResponseWriter, r *http.Request) { w.Write([]byte("x")) }
${rest}
func main() {
${routes}
}
`,
  });

  it("net/http: an answer with no return after it goes on to the page", () => {
    const guard = (stop: string) => `func signed(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if c, err := r.Cookie("sid"); err != nil || find(c.Value) == nil {
			http.Error(w, "sign in", http.StatusUnauthorized)
			${stop}
		}
		next(w, r)
	}
}`;
    expect(seen(go('http.HandleFunc("GET /a", signed(page))', guard("")))).toEqual({ "GET /a": OPEN });
    expect(seen(go('http.HandleFunc("GET /a", signed(page))', guard("return")))).toEqual({ "GET /a": ASKS });
  });

  it("a type with ServeHTTP is followed, and so is the error a handler gives it", () => {
    expect(seen(go(`	http.Handle("GET /mine", handler(mine))
	http.Handle("GET /all", handler(every))
	http.Handle("GET /in", gate{http.HandlerFunc(page)})`, `var ErrNobody = errors.New("nobody")
type handler func(w http.ResponseWriter, r *http.Request) error
func (h handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if err := h(w, r); err != nil {
		if errors.Is(err, ErrNobody) {
			http.Error(w, "sign in", http.StatusUnauthorized)
			return
		}
		http.Error(w, "oops", 500)
	}
}
type gate struct{ next http.Handler }
func (g gate) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie("sid"); err != nil || find(c.Value) == nil {
		http.Error(w, "sign in", 401)
		return
	}
	g.next.ServeHTTP(w, r)
}
func mine(w http.ResponseWriter, r *http.Request) error {
	if c, err := r.Cookie("sid"); err != nil || find(c.Value) == nil {
		return ErrNobody
	}
	return nil
}
func every(w http.ResponseWriter, r *http.Request) error { return nil }`, '"errors"\n"net/http"'))).toEqual({ "GET /mine": ASKS, "GET /all": OPEN, "GET /in": ASKS });
  });

  it("a guest who is answered with a 200 is not turned away, and a switch is read case by case", () => {
    expect(seen(go(`	http.HandleFunc("GET /hello", hello)
	http.HandleFunc("GET /box", box)`, `func known(r *http.Request) bool {
	c, err := r.Cookie("sid")
	return err == nil && find(c.Value) != nil
}
func hello(w http.ResponseWriter, r *http.Request) {
	if !known(r) {
		w.WriteHeader(http.StatusOK)
		return
	}
	w.Write([]byte("hello again"))
}
func box(w http.ResponseWriter, r *http.Request) {
	switch {
	case !known(r):
		w.WriteHeader(http.StatusForbidden)
		return
	}
	w.Write([]byte("box"))
}`))).toEqual({ "GET /hello": OPEN, "GET /box": ASKS });
  });

  it("chi: jwtauth's Verifier only looks, its Authenticator asks, in this group and not beside it", () => {
    expect(seen(go(`	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(jwtauth.Verifier(tokens))
		r.Get("/looked", page)
	})
	r.Group(func(r chi.Router) {
		r.Use(jwtauth.Verifier(tokens), jwtauth.Authenticator(tokens))
		r.Get("/asked", page)
	})
	r.Get("/free", page)`, "", '"net/http"\n"github.com/go-chi/chi/v5"\n"github.com/go-chi/jwtauth/v5"'))).toEqual({ "GET /looked": OPEN, "GET /asked": ASKS, "GET /free": OPEN });
  });

  it("gin: a 403 without Abort lets the next handler run, and a function that is handed the group keeps its guard", () => {
    const gin = (stop: string) => seen({
      "go.mod": "module example.com/a\n",
      "main.go": `package main
import "github.com/gin-gonic/gin"
func signed(c *gin.Context) {
	if _, ok := sessions[c.GetHeader("Authorization")]; !ok {
		c.JSON(403, gin.H{"error": "sign in"})
		${stop}
		return
	}
	c.Next()
}
func register(g *gin.RouterGroup) { g.GET("/in", list) }
func list(c *gin.Context) { c.JSON(200, 1) }
func main() {
	e := gin.New()
	e.GET("/free", list)
	register(e.Group("/v1", signed))
	e.Run()
}
`,
    });
    expect(gin("")).toEqual({ "GET /free": OPEN, "GET /v1/in": OPEN });
    expect(gin("c.Abort()")).toEqual({ "GET /free": OPEN, "GET /v1/in": ASKS });
  });

  it("fiber: Use is for what comes after it, and under its address only", () => {
    expect(seen({
      "go.mod": "module example.com/a\n",
      "main.go": `package main
import "github.com/gofiber/fiber/v2"
func strict(c *fiber.Ctx) error {
	if find(c.Cookies("sid")) == nil {
		return fiber.ErrUnauthorized
	}
	return c.Next()
}
func list(c *fiber.Ctx) error { return c.JSON(1) }
func main() {
	app := fiber.New()
	app.Get("/before", list)
	app.Use("/in", strict)
	app.Get("/in/box", list)
	app.Get("/beside", list)
	app.Use(strict)
	app.Get("/after", list)
	app.Listen(":1")
}
`,
    })).toEqual({ "GET /before": OPEN, "GET /in/box": ASKS, "GET /beside": OPEN, "GET /after": ASKS });
  });

  it("a sign-in that compares the password that is sent", () => {
    const files = go('http.HandleFunc("POST /enter", enter)', `func enter(w http.ResponseWriter, r *http.Request) {
	if bcrypt.CompareHashAndPassword(hash, []byte(r.PostFormValue("password"))) != nil {
		http.Error(w, "wrong", http.StatusUnauthorized)
		return
	}
	page(w, r)
}`, '"net/http"\n"golang.org/x/crypto/bcrypt"');
    expect(seen(files)).toEqual({ "POST /enter": SENT });
  });

  it("a function of the same name in another package is another function, by whatever name it comes in", () => {
    const part = (name: string) => `package ${name}\nimport "github.com/gin-gonic/gin"\nfunc Routes(r gin.IRouter) { r.DELETE("/${name}/:id", wipe) }\nfunc wipe(c *gin.Context) { db.Exec("DELETE FROM ${name}") }\n`;
    expect(seen({
      "go.mod": "module example.com/moor\n",
      "rope/rope.go": `${part("rope")}func Need(c *gin.Context) {
	if _, ok := sessions[c.GetHeader("Authorization")]; !ok {
		c.AbortWithStatus(401)
	}
}
`,
      "sail/sail.go": part("sail"),
      "main.go": `package main
import (
	"example.com/moor/rope"
	canvas "example.com/moor/sail"
	"github.com/gin-gonic/gin"
)
func main() {
	r := gin.New()
	rope.Routes(r.Group("/in", rope.Need))
	canvas.Routes(r.Group("/out"))
	r.Run()
}
`,
    })).toEqual({ "DELETE /in/rope/:id": ASKS, "DELETE /out/sail/:id": OPEN });
  });

  it("what stands behind the handler comes too late in gin and fiber; in echo it is where the guards go", () => {
    const gin = `func need(c *gin.Context) {
	if _, err := users.ByToken(c.GetHeader("Authorization")); err != nil {
		c.AbortWithStatus(401)
		return
	}
}
func wipe(c *gin.Context) { db.Exec("DELETE FROM t") }`;
    expect(seen({ "go.mod": "module x\n", "main.go": `package main
import "github.com/gin-gonic/gin"
${gin}
func main() {
	r := gin.New()
	r.DELETE("/late", wipe, need)
	r.DELETE("/first", need, wipe)
	r.Handle("DELETE", "/late2", wipe, need)
	r.Handle(http.MethodDelete, "/first2", need, wipe)
	r.Run()
}
` })).toEqual({ "DELETE /late": OPEN, "DELETE /first": ASKS, "DELETE /late2": OPEN, "DELETE /first2": ASKS });
    expect(seen({ "go.mod": "module x\n", "main.go": `package main
import "github.com/labstack/echo/v4"
func need(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c echo.Context) error {
		if u := users.Find(c.Request().Header.Get("Authorization")); u == nil {
			return echo.NewHTTPError(401, "sign in")
		}
		return next(c)
	}
}
func wipe(c echo.Context) error { return db.Exec("DELETE FROM t") }
func main() {
	e := echo.New()
	e.DELETE("/k", wipe, need)
	e.DELETE("/l", wipe)
	e.Add("DELETE", "/m", wipe, need)
	e.Start(":1")
}
` })).toEqual({ "DELETE /k": ASKS, "DELETE /l": OPEN, "DELETE /m": ASKS });
  });

  it("fiber: the guard of a group holds under its address for every route, and for no address that only begins like it", () => {
    expect(seen({ "go.mod": "module x\n", "main.go": `package main
import "github.com/gofiber/fiber/v2"
func need(c *fiber.Ctx) error {
	who, err := session.Find(c.Cookies("sid"))
	if err != nil || who == nil {
		return c.Status(401).SendString("sign in")
	}
	return c.Next()
}
func wipe(c *fiber.Ctx) error { return db.Exec("DELETE FROM t") }
func main() {
	app := fiber.New()
	staff := app.Group("/staff", need)
	staff.Delete("/a", wipe)
	app.Delete("/staff/b", wipe)
	app.Delete("/staffing", wipe)
	app.Listen(":1")
}
` })).toEqual({ "DELETE /staff/a": ASKS, "DELETE /staff/b": ASKS, "DELETE /staffing": OPEN });
  });

  it("chi: a function that is handed the router, by its name or as a method of a type", () => {
    expect(seen({ "go.mod": "module x\n", "main.go": `package main
import "github.com/go-chi/chi/v5"
type Kegs struct{}
func (k *Kegs) Mount(r chi.Router) { r.Delete("/kegs", wipe) }
type Caps struct{}
func (k *Caps) Mount(r chi.Router) { r.Delete("/caps", wipe) }
func need(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if sessions[r.Header.Get("Authorization")] == nil {
			http.Error(w, "who are you", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}
func inner(r chi.Router) {
	r.Use(need)
	r.Delete("/crew", wipe)
}
func outer(r chi.Router) { r.Delete("/crew", wipe) }
func wipe(w http.ResponseWriter, r *http.Request) { db.Exec("DELETE FROM t") }
func main() {
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(need)
		kegs := &Kegs{}
		kegs.Mount(r)
	})
	caps := &Caps{}
	caps.Mount(r)
	r.Route("/in", inner)
	r.Route("/out", outer)
	http.ListenAndServe(":1", r)
}
` })).toEqual({ "DELETE /kegs": ASKS, "DELETE /caps": OPEN, "DELETE /in/crew": ASKS, "DELETE /out/crew": OPEN });
  });

  it("the methods a handler tells apart itself, and a mux that is wrapped in one function and not in another", () => {
    const out = seen(go("	go http.ListenAndServe(\":1\", inner())\n	http.ListenAndServe(\":2\", outer())", `func inner() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/tasks", tasks)
	return signed(mux)
}
func outer() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/pub/tasks", tasks)
	return mux
}
func tasks(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		w.Write(all())
	case http.MethodPost:
		db.Exec("INSERT INTO tasks VALUES ($1)", r.FormValue("t"))
	default:
		http.Error(w, "no", http.StatusMethodNotAllowed)
	}
}
func signed(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie("sid")
		if err != nil || sessions[c.Value] == nil {
			http.Error(w, "sign in", 401)
			return
		}
		next.ServeHTTP(w, r)
	})
}`));
    expect(out).toEqual({ "GET /tasks": ASKS, "POST /tasks": ASKS, "GET /pub/tasks": OPEN, "POST /pub/tasks": OPEN });
  });

  it("a role, an address or a token that the visitor writes and nobody looks at is no sign-in", () => {
    const guard = (name: string, test: string) => `func ${name}(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		${test} {
			http.Error(w, "no", 403)
			return
		}
		next(w, r)
	}
}`;
    expect(seen(go(["role", "local", "thrown", "asked", "raw", "keyed"].map((n) => `	http.Handle("DELETE /${n}", ${n}(page))`).join("\n"), [
      guard("role", 'if r.Header.Get("X-Role") != "owner"'),
      guard("local", 'if r.Header.Get("X-Forwarded-For") != "127.0.0.1"'),
      guard("thrown", 'claims := &Claims{}\n		jwt.ParseWithClaims(r.Header.Get("Authorization"), claims, key)\n		if claims.Subject == ""'),
      guard("asked", 'claims := &Claims{}\n		_, err := jwt.ParseWithClaims(r.Header.Get("Authorization"), claims, key)\n		if err != nil'),
      guard("raw", 'tok, _, err := new(jwt.Parser).ParseUnverified(r.Header.Get("Authorization"), jwt.MapClaims{})\n		if err != nil || tok == nil'),
      guard("keyed", 'if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Desk-Key")), []byte(os.Getenv("DESK_KEY"))) != 1'),
    ].join("\n"), '"crypto/subtle"\n"net/http"\n"os"\n"github.com/golang-jwt/jwt/v5"'))).toEqual({ "DELETE /role": OPEN, "DELETE /local": OPEN, "DELETE /thrown": OPEN, "DELETE /asked": ASKS, "DELETE /raw": OPEN, "DELETE /keyed": ASKS });
  });

  it("a list, a piece or an end of a key: against what only the app knows it is a check, against a word it is none", () => {
    const tests: [string, string, string][] = [
      ["listed", "!slices.Contains(keys, sent)", ASKS],
      ["piece", '!strings.Contains(sent, os.Getenv("DESK_KEY"))', ASKS],
      ["end", '!strings.HasSuffix(sent, os.Getenv("DESK_KEY"))', ASKS],
      ["start", '!strings.HasPrefix(sent, os.Getenv("DESK_KEY"))', ASKS],
      ["bearer", '!strings.HasPrefix(sent, "Bearer ")', OPEN],
      ["dot", '!strings.Contains(sent, ".")', OPEN],
      ["tail", '!strings.HasSuffix(sent, "=")', OPEN],
    ];
    expect(seen(go(tests.map(([n]) => `	http.Handle("DELETE /${n}", ${n}(page))`).join("\n"), [
      'var keys = strings.Split(os.Getenv("DESK_KEYS"), ",")',
      ...tests.map(([n, test]) => `func ${n}(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		sent := r.Header.Get("Authorization")
		if ${test} {
			http.Error(w, "no", 401)
			return
		}
		next(w, r)
	}
}`),
    ].join("\n"), '"net/http"\n"os"\n"slices"\n"strings"'))).toEqual(Object.fromEntries(tests.map(([n, , want]) => [`DELETE /${n}`, want])));
  });

  /** One guard for each test of what was sent in a header. */
  const guards = (tests: [string, string, string][], head: string, imports: string, more: Record<string, string> = {}, header = "Authorization") => seen({
    ...go(tests.map(([n]) => `	http.Handle("DELETE /${n}", ${n}(page))`).join("\n"), [head, ...tests.map(([n, test]) => `func ${n}(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		sent := r.Header.Get("${header}")
		if sent == "" {
			http.Error(w, "no", 401)
			return
		}
		${test} {
			http.Error(w, "no", 401)
			return
		}
		next(w, r)
	}
}`)].join("\n"), ['"net/http"', ...imports.split(" ").map((x) => `"${x}"`)].join("\n")),
    ...more,
  });
  const wanted = (tests: [string, string, string][]) => Object.fromEntries(tests.map(([n, , want]) => [`DELETE /${n}`, want]));

  it("a setting that is no secret, by its name, in this package and in another", () => {
    const tests: [string, string, string][] = [
      ["app", 'if !strings.HasPrefix(sent, os.Getenv("APP_NAME"))', OPEN],
      ["name", "if !strings.HasPrefix(sent, cfg.Name)", OPEN],
      ["lead", "if !strings.HasPrefix(sent, cfg.TokenLead)", OPEN],
      ["other", "if !strings.HasPrefix(sent, conf.TokenLead)", OPEN],
      ["key", "if !strings.HasSuffix(sent, cfg.DeskKey)", ASKS],
      ["bytes", 'if subtle.ConstantTimeCompare([]byte(sent), []byte(os.Getenv("DESK_KEY"))) != 1', ASKS],
    ];
    expect(guards(tests, "", "crypto/subtle os strings example.com/a/conf", { "conf/conf.go": 'package conf\nconst TokenLead = "pear_"\n' })).toEqual(wanted(tests));
  });

  it("a role or a region that the visitor writes is no key, a key in a list is one", () => {
    const tests: [string, string, string][] = [
      ["roles", "if !slices.Contains(cfg.Roles, sent)", OPEN],
      ["regions", "if !slices.Contains(regions, sent)", OPEN],
      ["set", "if !roles.Contains(sent)", OPEN],
      ["keys", "if !slices.Contains(keys, sent)", ASKS],
    ];
    expect(guards(tests, 'var regions = strings.Split(os.Getenv("REGIONS"), ",")\nvar keys = strings.Split(os.Getenv("DESK_KEYS"), ",")', "os slices strings", {}, "X-Role")).toEqual(wanted(tests));
  });

  it("a type with a small letter is followed as one with a capital is", () => {
    for (const T of ["desk", "Desk"]) {
      const tests: [string, string, string][] = [
        ["free", "if _, err := d.GetUser(sent); err != nil", OPEN],
        ["shut", "if _, err := d.Check(sent); err != nil", ASKS],
      ];
      expect(guards(tests, `type ${T} struct{}\nfunc (d *${T}) GetUser(t string) (string, error) { return t, nil }\nfunc (d *${T}) Check(t string) (string, error) {\n\tif t != os.Getenv("DESK_KEY") {\n\t\treturn "", errors.New("no")\n\t}\n\treturn t, nil\n}\nvar d = &${T}{}`, "errors os"), T).toEqual(wanted(tests));
    }
  });

  it("select and the bits of a number are read, and what stands behind them still counts", () => {
    const body = (end: string) => `(t string) (string, error) {\n\tselect {\n\tcase x := <-ready:\n\t\tnote(x)\n\tdefault:\n\t}\n\tflags := 7 &^ 2\n\tnote(flags)\n\t${end}\n}`;
    const tests: [string, string, string][] = [
      ["free", "if _, err := look(sent); err != nil", OPEN],
      ["shut", "if _, err := find(sent); err != nil", ASKS],
    ];
    expect(guards(tests, `func look${body("return t, nil")}\nfunc find${body('if t != os.Getenv("DESK_KEY") {\n\t\treturn "", errors.New("no")\n\t}\n\treturn t, nil')}`, "errors os")).toEqual(wanted(tests));
  });

  it("a wall that knows its open addresses by a pattern, a piece of text or a map", () => {
    expect(seen(go('	mux := http.NewServeMux()\n' + ["/press/kit", "/v2/x", "/docs", "/team"].map((w) => `	mux.HandleFunc("GET ${w}", page)`).join("\n") + '\n	http.ListenAndServe(":1", wall(mux))', `var free = regexp.MustCompile(\`^/press/\\w+$\`)
var open = map[string]bool{"/docs": true}
func wall(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if free.MatchString(r.URL.Path) || strings.Contains(r.URL.Path, "/v2/") || open[r.URL.Path] {
			next.ServeHTTP(w, r)
			return
		}
		if c, err := r.Cookie("sid"); err != nil || sessions[c.Value] == nil {
			http.Error(w, "no", 401)
			return
		}
		next.ServeHTTP(w, r)
	})
}`, '"net/http"\n"regexp"\n"strings"'))).toEqual({ "GET /press/kit": OPEN, "GET /v2/x": OPEN, "GET /docs": OPEN, "GET /team": ASKS });
  });

  it("where it is not known which of two types is given the guarded group, neither is said to be guarded", () => {
    const files = (load: string) => ({ "go.mod": "module x\n", "main.go": `package main
import "github.com/labstack/echo/v4"
func need(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c echo.Context) error {
		if u := users.Find(c.Request().Header.Get("Authorization")); u == nil {
			return echo.NewHTTPError(401, "sign in")
		}
		return next(c)
	}
}
type Reeds struct{}
func (m *Reeds) Register(g *echo.Group) { g.DELETE("/reeds", wipe) }
type Bows struct{}
func (m *Bows) Register(g *echo.Group) { g.DELETE("/bows", wipe) }
func wipe(c echo.Context) error { return db.Exec("DELETE FROM t") }
func main() {
	e := echo.New()
	${load}
	one.Register(e.Group(""))
	two.Register(e.Group("", need))
	e.Start(":1")
}
` });
    expect(seen(files("one, two := load()"))).toEqual({ "DELETE /reeds": OPEN, "DELETE /bows": OPEN });
    expect(reason(files("one, two := load()"), "/reeds")).toMatch(/whether it stands before this one/);
    expect(seen(files("one := &Reeds{}\n	two := &Bows{}"))).toEqual({ "DELETE /reeds": OPEN, "DELETE /bows": ASKS });
  });
});

describe("PHP: Laravel", () => {
  const app = (routes: string, body = "", more: Record<string, string> = {}) => ({
    "routes/web.php": `<?php\n${routes}\n`,
    "app/Http/Controllers/BoxController.php": `<?php\nnamespace App\\Http\\Controllers;\nclass BoxController extends Controller {\n${body}\n}\n`,
    ...more,
  });
  const middleware = (name: string, body: string) => ({ [`app/Http/Middleware/${name}.php`]: `<?php\nclass ${name} {\n  public function handle($request, Closure $next) {\n${body}\n    return $next($request);\n  }\n}\n` });

  it("a refusal that needs something else too is not claimed, with what it hangs on", () => {
    const files = app(`Route::get('/a', [BoxController::class, 'a']);
Route::get('/b', [BoxController::class, 'b']);
Route::get('/c', [BoxController::class, 'c']);
Route::get('/d', [BoxController::class, 'd']);`, `  public function a() { $box = Box::first(); if ($box->hidden && ! auth()->check()) { abort(403); } return $box; }
  public function b() { if (! auth()->check()) { abort(403); } return Box::all(); }
  public function c() { if (Auth::check()) { return redirect('/home'); } return view('c'); }
  public function d(Request $request) { $user = $request->user() ?? throw new AuthenticationException(); return $user; }`);
    expect(seen(files)).toEqual({ "GET /a": OPEN, "GET /b": ASKS, "GET /c": OPEN, "GET /d": ASKS });
    expect(reason(files, "/a")).toMatch(/hangs on .*hidden/);
  });

  it("a middleware of the app is read: who it turns away, and for what", () => {
    expect(seen(app(`Route::get('/a', fn () => 1)->middleware(Members::class);
Route::get('/b', fn () => 1)->middleware(Language::class);
Route::get('/c', fn () => 1)->middleware(Blocked::class);
Route::get('/d', fn () => 1)->middleware(Banned::class);
Route::get('/e', fn () => 1)->middleware('guest');`, "", {
      ...middleware("Members", "    if (! $request->session()->has('member_id')) { return redirect('/join'); }"),
      ...middleware("Language", "    if ($user = $request->user()) { app()->setLocale($user->locale); }"),
      ...middleware("Blocked", "    if (in_array($request->ip(), config('app.blocked'))) { abort(403); }"),
      ...middleware("Banned", "    if ($request->user() && $request->user()->banned) { abort(403); }"),
    }))).toEqual({ "GET /a": ASKS, "GET /b": OPEN, "GET /c": OPEN, "GET /d": OPEN, "GET /e": OPEN });
  });

  it("the health route of bootstrap/app.php is listed, and a wrong password is not a sign-in asked for", () => {
    expect(seen(app("Route::post('/enter', [BoxController::class, 'enter']);\nRoute::get('/me', fn () => 1)->middleware('auth');", `  public function enter(Request $request) {
    if (! Auth::attempt($request->only('email', 'password'))) { return back(); }
    return $request->user()->name;
  }`, { "bootstrap/app.php": "<?php\nreturn Application::configure(basePath: dirname(__DIR__))->withRouting(web: __DIR__.'/../routes/web.php', health: '/up')->create();\n" }))).toMatchObject({ "GET /up": OPEN, "POST /enter": OPEN, "GET /me": ASKS });
  });

  it("a middleware is what its class does, whatever it is called, and a redirect that is not given back does nothing", () => {
    expect(seen(app(["admin", "house", "auth.house", "inside", "wide"].map((n, i) => `Route::get('/${"abcde"[i]}', fn () => 1)->middleware('${n}');`).join("\n"), "", {
      ...middleware("Hello", "    if ($request->user()) { view()->share('known', true); }"),
      ...middleware("House", "    if (! $request->user()) { return redirect('/login'); }"),
      ...middleware("Lost", "    if (! $request->user()) { redirect('/login'); }"),
      "bootstrap/app.php": `<?php
return Application::configure(basePath: dirname(__DIR__))
  ->withRouting(web: __DIR__.'/../routes/web.php')
  ->withMiddleware(function (Middleware $middleware) {
    $middleware->alias(['admin' => \\App\\Http\\Middleware\\Hello::class, 'house' => \\App\\Http\\Middleware\\House::class, 'auth.house' => \\App\\Http\\Middleware\\Lost::class]);
    $middleware->group('inside', ['web', 'auth']);
    $middleware->group('wide', [\\App\\Http\\Middleware\\Hello::class]);
  })->create();
`,
    }))).toEqual({ "GET /a": OPEN, "GET /b": ASKS, "GET /c": OPEN, "GET /d": ASKS, "GET /e": OPEN });
  });

  it("two controllers of one name are told apart, and a constructor's middleware by the actions it names", () => {
    const ctrl = (space: string, body: string) => `<?php\nnamespace App\\Http\\Controllers${space};\nclass PageController extends Controller {\n${body}\n}\n`;
    expect(seen(app(`use App\\Http\\Controllers\\En\\PageController;
use App\\Http\\Controllers\\Fr\\PageController as French;
Route::delete('/en', [PageController::class, 'destroy']);
Route::delete('/fr', [French::class, 'destroy']);
Route::delete('/m1', [BoxController::class, 'm1']);
Route::delete('/m2', [BoxController::class, 'm2']);
Route::delete('/m3', [BoxController::class, 'm3']);`, `  use Closed;
  public function m1() { Page::first()->delete(); }
  public function m2() { Page::first()->delete(); }
  public function m3() { Page::first()->delete(); }`, {
      "app/Http/Controllers/En/PageController.php": ctrl("\\En", "  public function __construct() { $this->middleware('auth'); }\n  public function destroy() { Page::first()->delete(); }"),
      "app/Http/Controllers/Fr/PageController.php": ctrl("\\Fr", "  public function destroy() { Page::first()->delete(); }"),
      "app/Http/Controllers/Closed.php": "<?php\nnamespace App\\Http\\Controllers;\ntrait Closed {\n  public function __construct() {\n    $this->middleware('auth', ['only' => ['m1']]);\n    $this->middleware('auth')->except(['m1', 'm2']);\n  }\n}\n",
    }))).toEqual({ "DELETE /en": ASKS, "DELETE /fr": OPEN, "DELETE /m1": ASKS, "DELETE /m2": OPEN, "DELETE /m3": ASKS });
  });

  it("a rule of the project's own takes a guest only where its user may be nobody", () => {
    expect(seen(app("abcdef".split("").map((n) => `Route::post('/${n}', [BoxController::class, '${n}']);`).join("\n"), `  public function a(Box $box) { $this->authorize('delete', $box); $box->delete(); }
  public function b(Box $box) { $this->authorize('hide', $box); $box->delete(); }
  public function c() { Gate::authorize('wipe-boxes'); Box::query()->delete(); }
  public function d() { Gate::authorize('tidy-boxes'); Box::query()->delete(); }
  public function e(OpenRequest $r) { Box::create($r->all()); }
  public function f(ShutRequest $r) { Box::create($r->all()); }`, {
      "app/Providers/AppServiceProvider.php": "<?php\nclass AppServiceProvider extends ServiceProvider {\n  public function boot() {\n    Gate::define('wipe-boxes', function (User $user) { return $user->is_admin; });\n    Gate::define('tidy-boxes', function (?User $user) { return true; });\n  }\n}\n",
      "app/Policies/BoxPolicy.php": "<?php\nclass BoxPolicy {\n  public function delete(User $user, Box $box) { return $user->id === $box->user_id; }\n  public function hide(?User $user, Box $box) { return true; }\n}\n",
      "app/Http/Requests/OpenRequest.php": "<?php\nclass OpenRequest extends FormRequest {\n  public function authorize() { logger($this->user()?->id); return true; }\n}\n",
      "app/Http/Requests/ShutRequest.php": "<?php\nclass ShutRequest extends FormRequest {\n  public function authorize() { return $this->user() !== null; }\n}\n",
    }))).toEqual({ "POST /a": ASKS, "POST /b": OPEN, "POST /c": ASKS, "POST /d": OPEN, "POST /e": OPEN, "POST /f": ASKS });
  });

  it("a header or a cookie that is only asked to be there is no check, one held against a key is", () => {
    const files = app("Route::get('/a', fn () => 1)->middleware(Shown::class);\nRoute::get('/b', fn () => 1)->middleware(Held::class);", "", {
      ...middleware("Shown", "    if (! $request->header('X-Api-Key')) { abort(401); }"),
      ...middleware("Held", "    if (! hash_equals(config('desk.key'), (string) $request->header('X-Api-Key'))) { abort(401); }"),
    });
    expect(seen(files)).toEqual({ "GET /a": OPEN, "GET /b": ASKS });
    expect(reason(files, "/a")).toMatch(/only that a header or a cookie is there is asked/);
  });
});

describe("Ruby: Rails", () => {
  const app = (routes: string, body: string) => ({
    "config/routes.rb": `Rails.application.routes.draw do\n${routes}\nend\n`,
    "app/controllers/boxes_controller.rb": `class BoxesController < ActionController::Base\n${body}\nend\n`,
  });

  it("a before_action counts where it turns a guest away, every time", () => {
    const files = app(["a", "b", "c", "d", "e"].map((n) => `  get "${n}", to: "boxes#${n}"`).join("\n"), `  before_action :need_user, only: :a
  before_action :need_box, only: :b
  before_action :away, only: :c
  before_action :need_or_preview, only: :d
  before_action :good_key, only: :e
  def a; end
  def b; end
  def c; end
  def d; end
  def e; end
  private
  def need_user
    return if session[:user_id]
    redirect_to "/login"
  end
  def need_box
    @box = Box.find_by(slug: params[:slug])
    redirect_to "/a" if @box.nil?
  end
  def away
    redirect_to "/home" if session[:user_id]
  end
  def need_or_preview
    head :forbidden unless session[:user_id] || params[:preview] == "1"
  end
  def good_key
    head :unauthorized unless key_found?
  end
  def key_found?
    request.headers["X-Key"] == ENV["KEY"]
  end`);
    expect(seen(files)).toEqual({ "GET /a": ASKS, "GET /b": OPEN, "GET /c": OPEN, "GET /d": OPEN, "GET /e": ASKS });
    expect(reason(files, "/d")).toMatch(/could not be read/);
  });

  it("an action's own words: a cart is no person, and a rule that was not read is not claimed", () => {
    const files = app('  get "a", to: "boxes#a"\n  get "b", to: "boxes#b"\n  get "c", to: "boxes#c"', `  def a
    redirect_to "/empty" if current_cart.nil?
  end
  def b
    return redirect_to("/login") unless current_user
    render plain: "b"
  end
  def c
    authorize Box
    render plain: "c"
  end
  def current_cart
    Cart.find_by(id: params[:cart])
  end
  def current_user
    User.find_by(id: session[:user_id])
  end`);
    expect(seen(files)).toEqual({ "GET /a": OPEN, "GET /b": ASKS, "GET /c": OPEN });
    expect(reason(files, "/c")).toMatch(/its rules were not read/);
  });

  it("Devise's own ways in are listed, and not where they are left out", () => {
    const files = (skip: string) => ({ ...app(`  devise_for :users${skip}\n  get "a", to: "boxes#a"`, "  def a; end"), "app/models/user.rb": "class User < ApplicationRecord\n  devise :database_authenticatable, :registerable\nend\n" });
    expect(seen(files(""))).toMatchObject({ "GET /users/sign_in": OPEN, "POST /users": OPEN, "DELETE /users": ASKS, "GET /a": OPEN });
    expect(seen(files(", skip: :all"))).toEqual({ "GET /a": OPEN });
  });

  it("in an action a redirect goes on to the next line, an error or a return does not", () => {
    expect(seen(app("abcde".split("").map((n) => `  delete "${n}", to: "boxes#${n}"`).join("\n"), `  class Stranger < StandardError; end
  rescue_from(Stranger) { head :unauthorized }
  def a
    head :unauthorized unless me
    Box.first.destroy!
  end
  def b
    head(:unauthorized) and return unless me
    Box.first.destroy!
  end
  def c
    send_away
    Box.first.destroy!
  end
  def d
    known!
    Box.first.destroy!
  end
  def e
    return head(:not_found) unless basket
    Box.first.destroy!
  end
  private
  def me
    @me ||= Person.find_by(id: session[:person_id])
  end
  def basket
    Basket.find_by(id: session[:basket_id])
  end
  def send_away
    redirect_to "/login" unless me
  end
  def known!
    raise Stranger unless me
  end`))).toEqual({ "DELETE /a": OPEN, "DELETE /b": ASKS, "DELETE /c": OPEN, "DELETE /d": ASKS, "DELETE /e": OPEN });
  });

  it("a filter that leaves early for what the visitor sends lets them in", () => {
    const need = (first: string) => app('  post "a", to: "boxes#a"', `  before_action :need
  def a; Box.create!(name: params[:name]); end
  private
  def need
    ${first}
    redirect_to "/login" unless session[:user_id]
  end`);
    expect(seen(need('return if params[:from] == "widget"'))).toEqual({ "POST /a": OPEN });
    expect(seen(need("@at = Time.now"))).toEqual({ "POST /a": ASKS });
  });

  it("an ability says for each action what a guest may do", () => {
    expect(seen({
      ...app("  resources :boxes, only: [:index, :destroy]", "  load_and_authorize_resource\n  def index; render json: @boxes; end\n  def destroy; @box.destroy!; end"),
      "app/models/ability.rb": "class Ability\n  include CanCan::Ability\n  def initialize(user)\n    can :read, Box\n    return unless user\n    can :manage, Box, user_id: user.id\n  end\nend\n",
    })).toEqual({ "GET /boxes": OPEN, "DELETE /boxes/:id": ASKS });
  });
});

describe("webhooks as each sender's own pages write them", () => {
  type Frame = { req: string; w: (top: string, s: string) => Record<string, string>; h: (name: string) => string; no: (code: number, text?: string) => string; ret: (code: number) => string; headers: string };
  const FRAMES: Record<string, Frame> = {
    flask: { req: "flask\n", w: (top, s) => ({ "app.py": `from flask import Flask, request, abort, jsonify\nimport os\n${top}\napp = Flask(__name__)\n\n@app.route("/webhook", methods=["POST"])\ndef webhook():\n    body = request.get_data()\n${s}\n    db.execute("UPDATE pears SET paid = 1")\n    return "", 200\n` }), h: (n) => `request.headers.get("${n}")`, no: (c, t) => `abort(${c})`, ret: (c) => `return "no", ${c}`, headers: "request.headers" },
    fastapi: { req: "fastapi\n", w: (top, s) => ({ "main.py": `from fastapi import FastAPI, Request, HTTPException, Response\nimport os\n${top}\napp = FastAPI()\n\n@app.post("/webhook")\nasync def webhook(request: Request):\n    body = await request.body()\n${s}\n    db.execute("UPDATE pears SET paid = 1")\n    return {"ok": True}\n` }), h: (n) => `request.headers.get("${n.toLowerCase()}")`, no: (c, t) => `raise HTTPException(status_code=${c}, detail="${t}")`, ret: (c) => `return Response(status_code=${c})`, headers: "request.headers" },
    django: { req: "django\n", w: (top, s) => ({ "pears/urls.py": 'from django.urls import path\nfrom . import views\nurlpatterns = [path("webhook", views.webhook)]\n', "manage.py": "", "pears/settings.py": 'ROOT_URLCONF = "pears.urls"\nMIDDLEWARE = []\n', "pears/views.py": `from django.http import HttpResponse, HttpResponseForbidden\nfrom django.views.decorators.csrf import csrf_exempt\nimport os\n${top}\n\n@csrf_exempt\ndef webhook(request):\n    body = request.body\n${s}\n    Order.objects.filter(id=1).update(paid=True)\n    return HttpResponse(status=200)\n` }), h: (n) => `request.META.get("HTTP_${n.toUpperCase().replace(/-/g, "_")}")`, no: (c) => `return HttpResponse(status=${c})`, ret: (c) => `return HttpResponse(status=${c})`, headers: "request.headers" },
  };
  const HP = "import hmac, hashlib, base64, json";
  // (those named "BAD ...": the signature is only there, written down, thrown away, caught or left out)
  const PYTHON: Record<string, { top: string; s: (f: Frame) => string }> = {
    stripe: { top: "import stripe", s: (f) => `    sig_header = ${f.h("Stripe-Signature")}\n    event = None\n    try:\n        event = stripe.Webhook.construct_event(body, sig_header, os.environ["ENDPOINT_SECRET"])\n    except ValueError as e:\n        ${f.ret(400)}\n    except stripe.error.SignatureVerificationError as e:\n        ${f.ret(400)}` },
    "stripe-raise": { top: "import stripe", s: (f) => `    sig_header = ${f.h("Stripe-Signature")}\n    try:\n        event = stripe.Webhook.construct_event(body, sig_header, os.environ["ENDPOINT_SECRET"])\n    except ValueError as e:\n        raise e\n    except stripe.error.SignatureVerificationError as e:\n        raise e` },
    github: { top: `${HP}\ndef verify_signature(payload_body, secret_token, signature_header):\n    """Verify that the payload was sent from GitHub."""\n    if not signature_header:\n        raise PermissionError("x-hub-signature-256 header is missing!")\n    hash_object = hmac.new(secret_token.encode("utf-8"), msg=payload_body, digestmod=hashlib.sha256)\n    expected_signature = "sha256=" + hash_object.hexdigest()\n    if not hmac.compare_digest(expected_signature, signature_header):\n        raise PermissionError("Request signatures didn't match!")`, s: (f) => `    verify_signature(body, os.environ["SECRET"], ${f.h("X-Hub-Signature-256")})` },
    shopify: { top: `${HP}\ndef verify_webhook(data, hmac_header):\n    digest = hmac.new(CLIENT_SECRET.encode("utf-8"), data, digestmod=hashlib.sha256).digest()\n    computed_hmac = base64.b64encode(digest)\n    return hmac.compare_digest(computed_hmac, hmac_header.encode("utf-8"))`, s: (f) => `    verified = verify_webhook(body, ${f.h("X-Shopify-Hmac-SHA256")})\n    if not verified:\n        ${f.no(401, "no")}` },
    twilio: { top: "from twilio.request_validator import RequestValidator", s: (f) => `    validator = RequestValidator(os.environ.get("TWILIO_AUTH_TOKEN"))\n    request_valid = validator.validate("https://pears.example/webhook", form, ${f.h("X-Twilio-Signature")})\n    if not request_valid:\n        ${f.no(403, "no")}` },
    slack: { top: `from slack_sdk.signature import SignatureVerifier\nsignature_verifier = SignatureVerifier("s")`, s: (f) => `    if not signature_verifier.is_valid_request(body, ${f.headers}):\n        ${f.no(403, "invalid request")}` },
    discord: { top: "from nacl.signing import VerifyKey\nfrom nacl.exceptions import BadSignatureError", s: (f) => `    verify_key = VerifyKey(bytes.fromhex(os.environ["PUBLIC_KEY"]))\n    signature = ${f.h("X-Signature-Ed25519")}\n    timestamp = ${f.h("X-Signature-Timestamp")}\n    try:\n        verify_key.verify(f"{timestamp}{body.decode()}".encode(), bytes.fromhex(signature))\n    except BadSignatureError:\n        ${f.no(401, "invalid request signature")}` },
    svix: { top: "from svix.webhooks import Webhook, WebhookVerificationError", s: (f) => `    try:\n        wh = Webhook(os.environ["SVIX"])\n        msg = wh.verify(body, ${f.headers})\n    except WebhookVerificationError as e:\n        ${f.ret(400)}` },
    paypal: { top: "import requests", s: (f) => `    res = requests.post("https://api-m.paypal.com/v1/notifications/verify-webhook-signature", json={"transmission_sig": ${f.h("Paypal-Transmission-Sig")}, "transmission_id": ${f.h("Paypal-Transmission-Id")}, "webhook_id": os.environ["WEBHOOK_ID"]})\n    if res.json().get("verification_status") != "SUCCESS":\n        ${f.no(400, "no")}` },
    "paypal-sdk": { top: "import paypalrestsdk", s: (f) => `    if not paypalrestsdk.WebhookEvent.verify(${f.h("Paypal-Transmission-Id")}, ${f.h("Paypal-Transmission-Time")}, os.environ["WEBHOOK_ID"], body.decode(), ${f.h("Paypal-Cert-Url")}, ${f.h("Paypal-Transmission-Sig")}, ${f.h("Paypal-Auth-Algo")}):\n        ${f.no(400, "no")}` },
    mailgun: { top: `${HP}\ndef verify(signing_key, token, timestamp, signature):\n    hmac_digest = hmac.new(key=signing_key.encode(), msg=("{}{}".format(timestamp, token)).encode(), digestmod=hashlib.sha256).hexdigest()\n    return hmac.compare_digest(str(signature), str(hmac_digest))`, s: (f) => `    data = json.loads(body)["signature"]\n    if not verify(os.environ["MAILGUN"], data["token"], data["timestamp"], data["signature"]):\n        ${f.no(406, "no")}` },
    paddle: { top: "from paddle_billing.Notifications import Secret, Verifier", s: (f) => `    integrity_check = Verifier().verify(request, Secret(os.environ["PADDLE"]))\n    if not integrity_check:\n        ${f.no(403, "no")}` },
    lemon: { top: HP, s: (f) => `    signature = ${f.h("X-Signature")}\n    digest = hmac.new(os.environ["SECRET"].encode(), body, hashlib.sha256).hexdigest()\n    if not hmac.compare_digest(digest, signature):\n        raise Exception("Invalid signature.")` },
    sendgrid: { top: "from sendgrid.helpers.eventwebhook import EventWebhook, EventWebhookHeader\ndef is_valid_signature(payload, signature, timestamp):\n    event_webhook = EventWebhook()\n    key = event_webhook.convert_public_key_to_ecdsa(os.environ[\"SG\"])\n    return event_webhook.verify_signature(payload, signature, timestamp, key)", s: (f) => `    if not is_valid_signature(body.decode("utf-8"), ${f.headers}[EventWebhookHeader.SIGNATURE], ${f.headers}[EventWebhookHeader.TIMESTAMP]):\n        ${f.no(403, "no")}` },
    "BAD there": { top: HP, s: (f) => `    signature = ${f.h("X-Signature")}\n    if not signature:\n        ${f.no(400, "missing")}` },
    "BAD log": { top: HP, s: (f) => `    signature = ${f.h("X-Signature")}\n    digest = hmac.new(os.environ["SECRET"].encode(), body, hashlib.sha256).hexdigest()\n    if not hmac.compare_digest(digest, signature):\n        print("bad signature")` },
    "BAD ignored": { top: "from twilio.request_validator import RequestValidator", s: (f) => `    validator = RequestValidator(os.environ.get("TWILIO_AUTH_TOKEN"))\n    validator.validate("https://pears.example/webhook", form, ${f.h("X-Twilio-Signature")})` },
    "BAD caught": { top: "import stripe", s: (f) => `    try:\n        event = stripe.Webhook.construct_event(body, ${f.h("Stripe-Signature")}, os.environ["S"])\n    except stripe.error.SignatureVerificationError as e:\n        print(e)` },
    "BAD optional": { top: HP, s: (f) => `    signature = ${f.h("X-Signature")}\n    if signature:\n        digest = hmac.new(os.environ["SECRET"].encode(), body, hashlib.sha256).hexdigest()\n        if not hmac.compare_digest(digest, signature):\n            ${f.no(401, "no")}` },
  };
  const rails = (s: string, more = "", front = "") => ({ Gemfile: 'gem "rails"\n', "config/routes.rb": 'Rails.application.routes.draw do\n  post "/webhook", to: "webhooks#create"\nend\n', "app/controllers/webhooks_controller.rb": `class WebhooksController < ApplicationController\n  skip_before_action :verify_authenticity_token\n${front}\n  def create\n${s}\n    Order.find(params[:id]).update!(paid: true)\n    head :ok\n  end\n${more}\nend\n` });
  const front = (body: string) => rails("", `  private\n\n  def verify_signature\n${body}\n  end`, "  before_action :verify_signature");
  const RAILS: Record<string, Record<string, string>> = {
    stripe: rails(`    payload = request.body.read\n    sig_header = request.env["HTTP_STRIPE_SIGNATURE"]\n    event = nil\n    begin\n      event = Stripe::Webhook.construct_event(payload, sig_header, ENV["ENDPOINT_SECRET"])\n    rescue JSON::ParserError => e\n      render json: { message: e }, status: 400\n      return\n    rescue Stripe::SignatureVerificationError => e\n      render json: { message: e }, status: 400\n      return\n    end`),
    github: front(`    signature = "sha256=" + OpenSSL::HMAC.hexdigest(OpenSSL::Digest.new("sha256"), ENV["SECRET_TOKEN"], request.body.read)\n    head :unauthorized unless Rack::Utils.secure_compare(signature, request.env["HTTP_X_HUB_SIGNATURE_256"])`),
    "github-inline": rails(`    payload_body = request.body.read\n    signature = "sha256=" + OpenSSL::HMAC.hexdigest("sha256", ENV["T"], payload_body)\n    return render plain: "no", status: 403 unless Rack::Utils.secure_compare(signature, request.headers["X-Hub-Signature-256"].to_s)`),
    shopify: rails(`    data = request.body.read\n    verified = verify_webhook(data, request.env["HTTP_X_SHOPIFY_HMAC_SHA256"])\n    return head :unauthorized unless verified`, `  private\n\n  def verify_webhook(data, hmac_header)\n    calculated_hmac = Base64.strict_encode64(OpenSSL::HMAC.digest("sha256", CLIENT_SECRET, data))\n    ActiveSupport::SecurityUtils.secure_compare(calculated_hmac, hmac_header)\n  end`),
    twilio: front(`    validator = Twilio::Security::RequestValidator.new(ENV["TWILIO_AUTH_TOKEN"])\n    head :forbidden unless validator.validate(request.original_url, request.POST, request.headers["X-Twilio-Signature"])`),
    slack: front(`    timestamp = request.headers["X-Slack-Request-Timestamp"]\n    return head :unauthorized if (Time.now.to_i - timestamp.to_i).abs > 300\n    base = "v0:#{timestamp}:#{request.raw_post}"\n    mine = "v0=" + OpenSSL::HMAC.hexdigest("SHA256", ENV["SLACK"], base)\n    head :unauthorized unless ActiveSupport::SecurityUtils.secure_compare(mine, request.headers["X-Slack-Signature"])`),
    "slack-lib": front(`    slack_request = Slack::Events::Request.new(request)\n    slack_request.verify!\n  rescue Slack::Events::Request::InvalidSignature\n    head :unauthorized`),
    discord: front(`    key = Ed25519::VerifyKey.new([ENV["PUBLIC_KEY"]].pack("H*"))\n    key.verify([request.headers["X-Signature-Ed25519"]].pack("H*"), request.headers["X-Signature-Timestamp"] + request.raw_post)\n  rescue Ed25519::VerifyError\n    head :unauthorized`),
    svix: rails(`    begin\n      wh = Svix::Webhook.new(ENV["SVIX"])\n      json = wh.verify(request.body.read, request.headers)\n    rescue\n      return head :bad_request\n    end`),
    paypal: rails(`    ok = PayPal::SDK::REST::WebhookEvent.verify(request.headers["Paypal-Transmission-Id"], request.headers["Paypal-Transmission-Time"], ENV["ID"], request.raw_post, request.headers["Paypal-Cert-Url"], request.headers["Paypal-Transmission-Sig"], request.headers["Paypal-Auth-Algo"])\n    return head :unauthorized unless ok`),
    mailgun: rails(`    return head :not_acceptable unless verify(ENV["MAILGUN"], params[:token], params[:timestamp], params[:signature])`, `  private\n\n  def verify(signing_key, token, timestamp, signature)\n    digest = OpenSSL::Digest::SHA256.new\n    data = [timestamp, token].join\n    signature == OpenSSL::HMAC.hexdigest(digest, signing_key, data)\n  end`),
    lemon: front(`    digest = OpenSSL::HMAC.hexdigest("SHA256", ENV["S"], request.raw_post)\n    raise ActionController::BadRequest unless ActiveSupport::SecurityUtils.secure_compare(digest, request.headers["X-Signature"])`),
    paddle: front(`    ts, h1 = request.headers["Paddle-Signature"].split(";").map { |p| p.split("=").last }\n    mine = OpenSSL::HMAC.hexdigest("SHA256", ENV["PADDLE"], "#{ts}:#{request.raw_post}")\n    head :forbidden unless ActiveSupport::SecurityUtils.secure_compare(mine, h1)`),
    sendgrid: front(`    event_webhook = SendGrid::EventWebhook.new\n    key = event_webhook.convert_public_key_to_ecdsa(ENV["SG"])\n    ok = event_webhook.verify_signature(key, request.body.read, request.env[SendGrid::EventWebhookHeader::SIGNATURE], request.env[SendGrid::EventWebhookHeader::TIMESTAMP])\n    head :forbidden unless ok`),
    "BAD there": front(`    head :bad_request unless request.headers["X-Signature"].present?`),
    "BAD log": front(`    digest = OpenSSL::HMAC.hexdigest("SHA256", ENV["S"], request.raw_post)\n    Rails.logger.warn("bad") unless ActiveSupport::SecurityUtils.secure_compare(digest, request.headers["X-Signature"])`),
    "BAD ignored": front(`    validator = Twilio::Security::RequestValidator.new(ENV["TWILIO_AUTH_TOKEN"])\n    validator.validate(request.original_url, request.POST, request.headers["X-Twilio-Signature"])`),
    "BAD caught": rails(`    begin\n      event = Stripe::Webhook.construct_event(request.body.read, request.env["HTTP_STRIPE_SIGNATURE"], ENV["S"])\n    rescue Stripe::SignatureVerificationError => e\n      Rails.logger.warn(e)\n    end`),
    "BAD optional": front(`    signature = request.headers["X-Signature"]\n    return if signature.blank?\n    digest = OpenSSL::HMAC.hexdigest("SHA256", ENV["S"], request.raw_post)\n    head :unauthorized unless ActiveSupport::SecurityUtils.secure_compare(digest, signature)`),
  };
  const lara = (s: string, mw = "") => ({ "composer.json": '{"require":{"laravel/framework":"^11"}}', "routes/api.php": `<?php\nuse App\\Http\\Controllers\\HookController;\nuse App\\Http\\Middleware\\Verify;\nRoute::post("/webhook", [HookController::class, "handle"])${mw ? "->middleware(Verify::class)" : ""};\n`, "app/Http/Controllers/HookController.php": `<?php\nnamespace App\\Http\\Controllers;\nclass HookController extends Controller {\n    public function handle(Request $request) {\n${s}\n        Order::findOrFail($request->input("id"))->update(["paid" => true]);\n        return response("ok");\n    }\n}\n`, ...(mw ? { "app/Http/Middleware/Verify.php": `<?php\nnamespace App\\Http\\Middleware;\nclass Verify {\n    public function handle(Request $request, Closure $next) {\n${mw}\n    }\n}\n` } : {}) });
  const LARAVEL: Record<string, Record<string, string>> = {
    stripe: lara(`        $payload = @file_get_contents('php://input');\n        $sig_header = $_SERVER['HTTP_STRIPE_SIGNATURE'];\n        try {\n            $event = \\Stripe\\Webhook::constructEvent($payload, $sig_header, config('services.stripe.webhook'));\n        } catch (\\UnexpectedValueException $e) {\n            http_response_code(400);\n            exit();\n        } catch (\\Stripe\\Exception\\SignatureVerificationException $e) {\n            http_response_code(400);\n            exit();\n        }`),
    github: lara("", `        $signature = 'sha256=' . hash_hmac('sha256', $request->getContent(), config('services.github.secret'));\n        if (!hash_equals($signature, $request->header('X-Hub-Signature-256'))) {\n            abort(403);\n        }\n        return $next($request);`),
    shopify: lara(`        $calculated_hmac = base64_encode(hash_hmac('sha256', $request->getContent(), env('SHOPIFY_SECRET'), true));\n        if (!hash_equals($calculated_hmac, $request->header('X-Shopify-Hmac-SHA256'))) {\n            return response('no', 401);\n        }`),
    twilio: lara("", `        $requestValidator = new RequestValidator(env('TWILIO_AUTH_TOKEN'));\n        $isValid = $requestValidator->validate($request->header('X-Twilio-Signature'), $request->fullUrl(), $request->toArray());\n        if ($isValid) {\n            return $next($request);\n        } else {\n            return new Response('You are not Twilio :(', 403);\n        }`),
    slack: lara("", `        $timestamp = $request->header('X-Slack-Request-Timestamp');\n        $mine = 'v0=' . hash_hmac('sha256', "v0:{$timestamp}:" . $request->getContent(), env('SLACK'));\n        if (!hash_equals($mine, $request->header('X-Slack-Signature'))) {\n            return response()->json(['error' => 'no'], 401);\n        }\n        return $next($request);`),
    discord: lara(`        $signature = $request->header('X-Signature-Ed25519');\n        $timestamp = $request->header('X-Signature-Timestamp');\n        $ok = sodium_crypto_sign_verify_detached(hex2bin($signature), $timestamp . $request->getContent(), hex2bin(env('KEY')));\n        if (!$ok) {\n            return response('invalid request signature', 401);\n        }`),
    svix: lara(`        try {\n            $wh = new \\Svix\\Webhook(env('SVIX'));\n            $json = $wh->verify($request->getContent(), $request->headers->all());\n        } catch (WebhookVerificationException $e) {\n            return response('no', 400);\n        }`),
    mailgun: lara("", `        if (!$this->verify($request->input('signature.token'), $request->input('signature.timestamp'), $request->input('signature.signature'))) {\n            abort(403);\n        }\n        return $next($request);\n    }\n    protected function verify($token, $timestamp, $signature) {\n        if (abs(time() - $timestamp) > 15) { return false; }\n        return hash_equals(hash_hmac('sha256', $timestamp . $token, config('services.mailgun.secret')), $signature);`),
    lemon: lara(`        $hash = hash_hmac('sha256', $request->getContent(), env('S'));\n        $signature = $request->header('X-Signature') ?? '';\n        if (!hash_equals($hash, $signature)) {\n            throw new Exception('Invalid signature.');\n        }`),
    paddle: lara("", `        $verifier = new Verifier();\n        if (!$verifier->verify($request, new Secret(env('PADDLE')))) {\n            abort(403);\n        }\n        return $next($request);`),
    sendgrid: lara(`        $eventWebhook = new EventWebhook();\n        $ecPublicKey = $eventWebhook->convertPublicKeyToECDSA(env('SG'));\n        if (!$eventWebhook->verifySignature($ecPublicKey, $request->getContent(), $request->header('X-Twilio-Email-Event-Webhook-Signature'), $request->header('X-Twilio-Email-Event-Webhook-Timestamp'))) {\n            return response('no', 403);\n        }`),
    paypal: lara(`        $res = Http::withToken($this->token())->post('https://api-m.paypal.com/v1/notifications/verify-webhook-signature', ['transmission_sig' => $request->header('PAYPAL-TRANSMISSION-SIG'), 'transmission_id' => $request->header('PAYPAL-TRANSMISSION-ID')]);\n        if ($res->json('verification_status') !== 'SUCCESS') {\n            return response('no', 400);\n        }`),
    "BAD there": lara("", `        if (!$request->hasHeader('X-Signature')) {\n            abort(400);\n        }\n        return $next($request);`),
    "BAD log": lara("", `        $hash = hash_hmac('sha256', $request->getContent(), env('S'));\n        if (!hash_equals($hash, $request->header('X-Signature'))) {\n            Log::warning('bad');\n        }\n        return $next($request);`),
    "BAD ignored": lara(`        $eventWebhook = new EventWebhook();\n        $eventWebhook->verifySignature($key, $request->getContent(), $request->header('X-Twilio-Email-Event-Webhook-Signature'), $request->header('T'));`),
    "BAD optional": lara("", `        $signature = $request->header('X-Signature');\n        if (!$signature) {\n            return $next($request);\n        }\n        if (!hash_equals(hash_hmac('sha256', $request->getContent(), env('S')), $signature)) {\n            abort(401);\n        }\n        return $next($request);`),
  };
  const gin = (s: string, more = "") => ({ "go.mod": "module pears\nrequire github.com/gin-gonic/gin v1.9.0\n", "main.go": `package main\n\nimport "github.com/gin-gonic/gin"\n\n${more}\n\nfunc webhook(c *gin.Context) {\n\tbody, err := io.ReadAll(c.Request.Body)\n\tif err != nil {\n\t\tc.AbortWithStatus(http.StatusBadRequest)\n\t\treturn\n\t}\n${s}\n\tdb.Exec("UPDATE pears SET paid = 1")\n\tc.Status(200)\n}\n\nfunc main() {\n\tr := gin.Default()\n\tr.POST("/webhook", webhook)\n\tr.Run()\n}\n` });
  const GIN: Record<string, Record<string, string>> = {
    stripe: gin(`\tevent, err := webhook.ConstructEvent(body, c.GetHeader("Stripe-Signature"), os.Getenv("STRIPE_WEBHOOK_SECRET"))\n\tif err != nil {\n\t\tc.AbortWithStatus(http.StatusBadRequest)\n\t\treturn\n\t}`),
    github: gin(`\tpayload, err := github.ValidatePayload(c.Request, []byte(os.Getenv("SECRET")))\n\tif err != nil {\n\t\tc.AbortWithStatus(401)\n\t\treturn\n\t}\n\t_ = payload`),
    "github-own": gin(`\tif !verify(body, c.GetHeader("X-Hub-Signature-256")) {\n\t\tc.AbortWithStatusJSON(401, gin.H{"error": "no"})\n\t\treturn\n\t}`, `func verify(body []byte, signature string) bool {\n\tmac := hmac.New(sha256.New, []byte(os.Getenv("SECRET")))\n\tmac.Write(body)\n\texpected := "sha256=" + hex.EncodeToString(mac.Sum(nil))\n\treturn hmac.Equal([]byte(expected), []byte(signature))\n}`),
    shopify: gin(`\tmac := hmac.New(sha256.New, []byte(os.Getenv("SHOPIFY")))\n\tmac.Write(body)\n\texpected := base64.StdEncoding.EncodeToString(mac.Sum(nil))\n\tif expected != c.GetHeader("X-Shopify-Hmac-Sha256") {\n\t\tc.Status(401)\n\t\treturn\n\t}`),
    twilio: gin(`\trequestValidator := client.NewRequestValidator(os.Getenv("TWILIO_AUTH_TOKEN"))\n\tif !requestValidator.Validate("https://pears.example/webhook", params, c.GetHeader("X-Twilio-Signature")) {\n\t\tc.AbortWithStatus(403)\n\t\treturn\n\t}`),
    slack: gin(`\tsv, err := slack.NewSecretsVerifier(c.Request.Header, os.Getenv("SLACK_SIGNING_SECRET"))\n\tif err != nil {\n\t\tc.Status(http.StatusBadRequest)\n\t\treturn\n\t}\n\tif _, err := sv.Write(body); err != nil {\n\t\tc.Status(http.StatusInternalServerError)\n\t\treturn\n\t}\n\tif err := sv.Ensure(); err != nil {\n\t\tc.Status(http.StatusUnauthorized)\n\t\treturn\n\t}`),
    discord: gin(`\tif !discordgo.VerifyInteraction(c.Request, ed25519.PublicKey(key)) {\n\t\tc.AbortWithStatus(401)\n\t\treturn\n\t}`),
    "discord-own": gin(`\tsig, err := hex.DecodeString(c.GetHeader("X-Signature-Ed25519"))\n\tif err != nil {\n\t\tc.AbortWithStatus(401)\n\t\treturn\n\t}\n\tif !ed25519.Verify(pubKey, append([]byte(c.GetHeader("X-Signature-Timestamp")), body...), sig) {\n\t\tc.AbortWithStatus(401)\n\t\treturn\n\t}`),
    svix: gin(`\twh, err := svix.NewWebhook(os.Getenv("SVIX"))\n\tif err != nil {\n\t\tlog.Fatal(err)\n\t}\n\tif err = wh.Verify(body, c.Request.Header); err != nil {\n\t\tc.AbortWithStatus(http.StatusBadRequest)\n\t\treturn\n\t}`),
    mailgun: gin(`\tverified, err := mg.VerifyWebhookSignature(payload.Signature)\n\tif err != nil {\n\t\tc.AbortWithStatus(500)\n\t\treturn\n\t}\n\tif !verified {\n\t\tc.AbortWithStatus(http.StatusNotAcceptable)\n\t\treturn\n\t}`),
    paddle: gin(`\tverifier := paddle.NewWebhookVerifier(os.Getenv("PADDLE"))\n\tok, err := verifier.Verify(c.Request)\n\tif err != nil || !ok {\n\t\tc.AbortWithStatus(403)\n\t\treturn\n\t}`),
    lemon: gin(`\tmac := hmac.New(sha256.New, []byte(os.Getenv("S")))\n\tmac.Write(body)\n\tif !hmac.Equal([]byte(hex.EncodeToString(mac.Sum(nil))), []byte(c.GetHeader("X-Signature"))) {\n\t\tc.AbortWithStatus(401)\n\t\treturn\n\t}`),
    sendgrid: gin(`\tkey, _ := eventwebhook.ConvertPublicKeyBase64ToECDSA(os.Getenv("SG"))\n\tok, err := eventwebhook.VerifySignature(key, body, c.GetHeader(eventwebhook.VerificationHTTPHeader), c.GetHeader(eventwebhook.TimestampHTTPHeader))\n\tif err != nil || !ok {\n\t\tc.AbortWithStatus(403)\n\t\treturn\n\t}`),
    paypal: gin(`\tres, err := client.VerifyWebhookSignature(c, c.Request, os.Getenv("WEBHOOK_ID"))\n\tif err != nil || res.VerificationStatus != "SUCCESS" {\n\t\tc.AbortWithStatus(400)\n\t\treturn\n\t}`),
    "BAD there": gin(`\tsignature := c.GetHeader("X-Signature")\n\tif signature == "" {\n\t\tc.AbortWithStatus(400)\n\t\treturn\n\t}`),
    "BAD log": gin(`\tmac := hmac.New(sha256.New, []byte(os.Getenv("S")))\n\tmac.Write(body)\n\tif !hmac.Equal(mac.Sum(nil), []byte(c.GetHeader("X-Signature"))) {\n\t\tlog.Println("bad signature")\n\t}`),
    "BAD ignored": gin(`\tok, _ := eventwebhook.VerifySignature(key, body, c.GetHeader(eventwebhook.VerificationHTTPHeader), c.GetHeader("T"))\n\tlog.Println(ok)`),
    "BAD optional": gin(`\tsignature := c.GetHeader("X-Signature")\n\tif signature != "" {\n\t\tif !hmac.Equal([]byte(sum(body)), []byte(signature)) {\n\t\t\tc.AbortWithStatus(401)\n\t\t\treturn\n\t\t}\n\t}`),
  };
  const WHY = /^(?:\w+ stands in front, and )?(?:the signature is read, and never checked|the signature is checked, and nobody is turned away when it is wrong|what is sent is compared, and nobody is turned away for it|the signature is checked, but a request without one was not seen to be turned away|it only looks whether a cookie or token is there|whether it lets this request through could not be read \(only that a header or a cookie is there is asked\))$/;
  const at = (files: Record<string, string>) => {
    const found = list(files).filter((d) => d.way.endsWith("/webhook"));
    expect(found).toHaveLength(1);
    return [found[0].auth, found[0].by];
  };
  const none = (files: Record<string, string>, who: string) => {
    const [auth, by] = at(files);
    expect(auth, who).toBe(OPEN);
    expect(by, who).toMatch(WHY);
  };
  /** Each handler as it is, and once more with a refusal that only writes a line (`logs`: null where it has none to change). */
  const all = (hooks: Record<string, Record<string, string>>, logs: (files: Record<string, string>, who: string) => Record<string, string> | null) => {
    for (const [who, files] of Object.entries(hooks)) {
      if (who.startsWith("BAD")) {
        none(files, who);
        continue;
      }
      expect(at(files), who).toEqual(["signature", null]);
      const quiet = logs(files, who);
      if (quiet) none(quiet, who);
    }
  };
  const swap = (files: Record<string, string>, from: RegExp, to: string) => Object.fromEntries(Object.entries(files).map(([p, t]) => [p, t.replace(from, to)]));
  it.each(Object.keys(FRAMES))("Python: %s", (name) => {
    const f = FRAMES[name];
    const files = (x: { top: string; s: (f: Frame) => string }, change: Partial<Frame> = {}) => ({ "requirements.txt": f.req, ...f.w(x.top, x.s({ ...f, ...change })) });
    const log = () => 'print("not from them")';
    all(Object.fromEntries(Object.entries(PYTHON).map(([who, x]) => [who, files(x)])), (_, who) => (/^(?:stripe-raise|github|lemon)$/.test(who) ? null : files(PYTHON[who], { no: log, ret: log })));
  });
  it("Ruby: Rails", () => {
    all(RAILS, (files, who) => (who === "lemon" ? null : swap(files, /(?:return )?(?:render [^\n]*?status: \d+|head :(?!ok)\w+)(?:\n\s*return\b)?/g, 'logger.warn("no")')));
  });
  it("PHP: Laravel", () => {
    all(LARAVEL, (files, who) => (/^(?:lemon|twilio)$/.test(who) ? null : swap(files, /abort\(\d+\);|return (?:response\([^;]*4\d\d\)|new Response\([^;]*\));|http_response_code\(400\);\s*exit\(\);/g, 'Log::warning("no");')));
  });
  it("Go: Gin", () => {
    all(GIN, (files) => swap(files, /c\.(?:AbortWithStatus\w*|Status)\([^\n]*\)\n\t+return/g, 'log.Println("no")'));
  });
});

describe("an id that the visitor sends is no proof of who they are (Python)", () => {
  const no = "    if not user:\n        raise HTTPException(401)\n    return user";
  const fast = (params: string, body: string, top = "") => {
    const files = { "requirements.txt": "fastapi\nsqlmodel\n", "main.py": `import hmac, os\nfrom fastapi import Cookie, Depends, FastAPI, Header, HTTPException\nfrom fastapi.security import HTTPBasic, HTTPBasicCredentials\napp = FastAPI()\nsecurity = HTTPBasic()\n${top}\ndef guard(${params}):\n${body}\n\n@app.delete("/pears/{pear_id}", dependencies=[Depends(guard)])\ndef wipe(pear_id: int):\n    db.execute("DELETE FROM pears WHERE id = 1")\n    return {}\n` };
    return [seen(files)["DELETE /pears/:pear_id"], reason(files, "/pears/:pear_id")];
  };
  const HIS_WORD = [OPEN, "guard stands in front, and it takes the visitor's word for who they are"];
  const DB = "session: Session = Depends(get_session)";
  it.each([
    ["a header", `x_user_id: str = Header(...), ${DB}`, "    user = session.get(User, x_user_id)"],
    ["a query for it", `x_user_id: str = Header(...), ${DB}`, "    user = session.query(User).filter(User.id == x_user_id).first()"],
    ["a cookie", 'user_id: str = Cookie(None)', '    user = redis.get(f"user:{user_id}")'],
  ])("only looked up: %s", (_, params, look) => {
    expect(fast(params, `${look}\n${no}`)).toEqual(HIS_WORD);
  });
  it.each([
    ["a session", 'sid: str = Cookie(None)', '    user = redis.get(f"session:{sid}")'],
    ["a token", `x_token: str = Header(...), ${DB}`, "    user = session.query(User).filter(User.token == x_token).first()"],
    ["the id, and a token that must fit as well", `x_user_id: str = Header(...), x_token: str = Header(...), ${DB}`, "    user = session.query(User).filter(User.id == x_user_id, User.token == x_token).first()"],
  ])("what only they can know stays a check: %s", (_, params, look) => {
    expect(fast(params, `${look}\n${no}`)).toEqual([ASKS, "guard"]);
  });
  it("a look-up by an HMAC is one by what the HMAC is made of: a key is a check, an e-mail or an id is a word", () => {
    const top = 'def digest(value):\n    return hmac.new(os.environ["PEPPER"].encode(), value.encode(), "sha256").hexdigest()';
    const said = (name: string, look: string, code: number) => fast(`${name}: str = Header(...), ${DB}`, `${look}\n${no.replace("401", String(code))}`, top);
    for (const code of [400, 401, 403]) {
      for (const look of [
        "    user = session.query(ApiKey).filter(ApiKey.digest == digest(NAME)).first()",
        "    user = session.query(ApiKey).filter_by(digest=digest(NAME)).first()",
        '    made = hmac.new(os.environ["PEPPER"].encode(), NAME.encode(), "sha256").hexdigest()\n    user = session.exec(select(ApiKey).where(ApiKey.digest == made)).first()',
      ]) {
        expect(said("x_api_key", look.replace("NAME", "x_api_key"), code), `${code}${look}`).toEqual([ASKS, "guard"]);
        for (const name of ["x_user_email", "x_user_id"]) expect(said(name, look.replace("NAME", name), code), `${code}${look}`).toEqual(HIS_WORD);
      }
      // (a digest is always there, and a list of who is kept out lets everybody else in)
      expect(said("x_api_key", "    user = digest(x_api_key)", code)[0]).toBe(OPEN);
      expect(fast(`x_user_email: str = Header(...), ${DB}`, `    if session.query(User).filter(User.banned == digest(x_user_email)).first():\n        raise HTTPException(${code})`, top)[0]).toBe(OPEN);
    }
    const flask = (name: string, code: number) => {
      const files = { "requirements.txt": "flask\n", "app.py": `import hashlib, hmac, os\nfrom functools import wraps\nfrom flask import Flask, abort, request\napp = Flask(__name__)\n\ndef need(f):\n    @wraps(f)\n    def inner(*args, **kwargs):\n        made = hmac.new(os.environ["PEPPER"].encode(), request.headers.get("${name}", "").encode(), hashlib.sha256).hexdigest()\n        if not Row.query.filter_by(digest=made).first():\n            abort(${code})\n        return f(*args, **kwargs)\n    return inner\n\n@app.route("/pears/<int:pear_id>", methods=["DELETE"])\n@need\ndef wipe(pear_id):\n    db.session.execute("DELETE FROM pears")\n    return "ok"\n` };
      return seen(files)["DELETE /pears/:pear_id"];
    };
    for (const code of [400, 401, 403]) expect([flask("X-Api-Key", code), flask("X-User-Email", code)], String(code)).toEqual([ASKS, OPEN]);
  });
  it("FastAPI's own names for 401 and 403 are read like the numbers", () => {
    const key = (said: string, top = "") => fast("x_api_key: str | None = Header(default=None)", `    if x_api_key != ${top ? "API_KEY" : 'os.environ["API_KEY"]'}:\n        ${said}`, top);
    for (const top of ["", 'API_KEY = os.environ["API_KEY"]']) {
      for (const name of ["HTTP_401_UNAUTHORIZED", "HTTP_403_FORBIDDEN"]) {
        for (const said of [`raise HTTPException(status_code=status.${name}, detail="no")`, `raise HTTPException(status.${name})`, `raise HTTPException(status_code=${name})`]) expect(key(said, top), said).toEqual([ASKS, "guard"]);
        expect(key(`print(status.${name})`, top)[0], name).toBe(OPEN);
      }
    }
  });
  it("a table of keys that raises for the wrong one is a check, and not where that is caught", () => {
    const table = 'CLIENTS = {os.environ["ACME_KEY"]: "acme"}';
    const look = (caught: string) => fast("x_api_key: str = Header(...)", `    try:\n        return CLIENTS[x_api_key]\n    except KeyError:\n        ${caught}`, table);
    expect(look("raise HTTPException(401)")).toEqual([ASKS, "guard"]);
    expect(look("return None")[0]).toBe(OPEN);
  });
  it("Django: a permission or a test of the project's own that only looks whether a header is there", () => {
    const files = (views: string) => ({ "manage.py": "", "requirements.txt": "django\ndjangorestframework\n", "shop/urls.py": 'from django.urls import path\nfrom .views import PearView\nurlpatterns = [path("pears/<int:pk>/", PearView.as_view())]\n', "shop/views.py": `from django.conf import settings\nfrom django.contrib.auth.mixins import UserPassesTestMixin\nfrom rest_framework.permissions import BasePermission\nfrom .models import ApiKey, Pear, User\n\n${views}` });
    const rest = (gives: string) => files(`class HasKey(BasePermission):\n    def has_permission(self, request, view):\n        return ${gives}\n\nclass PearView(APIView):\n    permission_classes = [HasKey]\n    def delete(self, request, pk):\n        Pear.objects.filter(pk=pk).delete()\n        return Response(status=204)\n`);
    const mixin = (gives: string) => files(`class PearView(UserPassesTestMixin, View):\n    def test_func(self):\n        return ${gives.replace(/\brequest\b/g, "self.request")}\n    def delete(self, request, pk):\n        Pear.objects.filter(pk=pk).delete()\n        return HttpResponse()\n`);
    for (const make of [rest, mixin]) {
      const at = (gives: string) => [seen(make(gives))["DELETE /pears/:pk"], reason(make(gives), "/pears/:pk")];
      for (const gives of ['request.headers.get("X-API-Key") == settings.API_KEY', 'ApiKey.objects.filter(key=request.headers.get("X-API-Key")).exists()', "request.user.is_staff"]) expect(at(gives)[0], gives).toBe(ASKS);
      for (const gives of ['bool(request.headers.get("X-API-Key"))', '"X-API-Key" in request.headers']) expect(at(gives), gives).toEqual([OPEN, expect.stringMatching(/stands in front, and it only looks whether a cookie or token is there$/)]);
      expect(at('User.objects.filter(id=request.headers.get("X-User-Id")).exists()')).toEqual([OPEN, expect.stringMatching(/it takes the visitor's word for who they are$/)]);
    }
  });
  it("a password that is compared counts where somebody is turned away for it", () => {
    const basic = (then: string) => fast("credentials: HTTPBasicCredentials = Depends(security)", `    good = hmac.compare_digest(credentials.password, os.environ["ADMIN_PASSWORD"])\n    if not good:\n        ${then}`)[0];
    expect(basic("raise HTTPException(401)")).not.toBe(OPEN);
    expect(basic('print("wrong password")')).toBe(OPEN);
  });
});

describe("a signature that is checked in front of the handler", () => {
  const WHY = /a request without one was not seen to be turned away|was not seen to ask every request|nobody is turned away|never checked/;
  const both = (make: (guard: string) => Record<string, string>, good: string[], bad: string[]) => {
    const at = (guard: string) => list(make(guard)).filter((d) => d.way.endsWith("/webhook")).map((d) => [d.auth, d.by])[0];
    for (const guard of good) expect(["signature", ASKS], guard).toContain(at(guard)[0]);
    for (const guard of bad) {
      const [auth, by] = at(guard);
      expect(auth, guard).toBe(OPEN);
      expect(by, guard).toMatch(WHY);
    }
  };
  const PY = '    digest = hmac.new(os.environ["HOOK_SECRET"].encode(), body, hashlib.sha256).hexdigest()';
  const differs = "not hmac.compare_digest(digest, sig)";
  it("Python: a dependency", () => {
    const files = (guard: string) => ({ "requirements.txt": "fastapi\n", "main.py": `import hashlib, hmac, os\nfrom fastapi import Depends, FastAPI, HTTPException, Request\napp = FastAPI()\n\nasync def verify(request: Request):\n    body = await request.body()\n    sig = request.headers.get("x-signature")\n${guard}\n\n@app.post("/webhook", dependencies=[Depends(verify)])\nasync def hook(request: Request):\n    db.execute("UPDATE pears SET paid = 1")\n    return {}\n` });
    const no = "\n        raise HTTPException(401)";
    both(files, [`${PY}\n    if ${differs}:${no}`], [`${PY}\n    if ${differs}:\n        print("bad signature")`, `${PY}\n    return hmac.compare_digest(digest, sig)`, `    if not sig:\n        return\n${PY}\n    if ${differs}:${no}`, `${PY}\n    if sig and ${differs}:${no}`, `    if not sig:${no}`]);
  });
  it("Python: a dependency that hands back what a sender's own package checked, or asks for a digest of the project's own", () => {
    const files = (guard: string) => ({ "requirements.txt": "fastapi\nstripe\nsvix\npynacl\n", "main.py": `import base64, hashlib, hmac, json, os\nimport stripe\nfrom fastapi import Depends, FastAPI, HTTPException, Request\nfrom nacl.exceptions import BadSignatureError\nfrom nacl.signing import VerifyKey\nfrom svix.webhooks import Webhook, WebhookVerificationError\napp = FastAPI()\n\nasync def verify(request: Request):\n    body = await request.body()\n${guard}\n\n@app.post("/webhook")\nasync def hook(event=Depends(verify)):\n    db.execute("UPDATE pears SET paid = 1")\n    return "ok"\n` });
    const no = "raise HTTPException(status_code=400)";
    const stripe = 'stripe.Webhook.construct_event(body, request.headers.get("stripe-signature"), os.environ["HOOK_SECRET"])';
    const svix = 'Webhook(os.environ["HOOK_SECRET"]).verify(body, dict(request.headers))';
    const nacl = 'VerifyKey(bytes.fromhex(os.environ["PUBLIC_KEY"])).verify(body, bytes.fromhex(request.headers["X-Signature-Ed25519"]))';
    const mac = 'hmac.new(os.environ["HOOK_SECRET"].encode(), body, hashlib.sha256)';
    const tried = (check: string, error: string, then: string) => `    try:\n        return ${check}\n    except ${error}:\n        ${then}`;
    both(files, [
      `    return ${stripe}`,
      `    try:\n        return ${stripe}\n    except ValueError:\n        ${no}\n    except stripe.error.SignatureVerificationError:\n        ${no}`,
      tried(svix, "WebhookVerificationError", no),
      tried(nacl, "BadSignatureError", no),
      `    if request.headers.get("X-Hash") != ${mac}.hexdigest():\n        ${no}\n    return json.loads(body)`,
      `    ours = base64.b64encode(${mac}.digest()).decode()\n    if ours != request.headers.get("X-Hash"):\n        ${no}\n    return json.loads(body)`,
    ], []);
    // (whoever is not turned away for a wrong one, or for none, is let through)
    for (const guard of [
      tried(stripe, "Exception", 'print("bad signature")\n        return json.loads(body)'),
      `    try:\n        return ${stripe}\n    except ValueError:\n        ${no}\n    except stripe.error.SignatureVerificationError as e:\n        print(e)`,
      tried(svix, "WebhookVerificationError", "return None"),
      tried(nacl, "BadSignatureError", "pass"),
      `    if request.headers.get("X-Hash") != ${mac}.hexdigest():\n        print("bad signature")\n    return json.loads(body)`,
      `    ours = ${mac}.hexdigest()\n    if not ours:\n        ${no}\n    return json.loads(body)`,
    ]) expect(list(files(guard)).map((d) => d.auth), guard).toEqual([OPEN]);
  });
  it("Python: a dependency whose digest is held against a piece of the header, or stands in a text", () => {
    const files = (guard: string) => ({ "requirements.txt": "fastapi\n", "main.py": `import hashlib, hmac, os\nfrom fastapi import Depends, FastAPI, Header, HTTPException, Request\napp = FastAPI()\n\nasync def verify(request: Request, x_hub_signature_256: str = Header(...), x_key: str = Header(...)):\n    body = await request.body()\n${guard}\n\n@app.post("/webhook", dependencies=[Depends(verify)])\nasync def hook():\n    db.execute("UPDATE pears SET sold = 1")\n    return "ok"\n` });
    const mac = (key: string) => `hmac.new(${key}.encode(), body, hashlib.sha256).hexdigest()`;
    const [ours, theirs] = [mac('os.environ["HOOK_SECRET"]'), mac("x_key")];
    // (a quote of the same kind inside an f-string is Python 3.12, so the key has a name)
    const named = `    secret = os.environ["HOOK_SECRET"]\n`;
    const pairs = (digest: string) => [
      `    if ${digest} != x_hub_signature_256[7:]:`,
      `    if ${digest} != x_hub_signature_256.split("=")[1]:`,
      `    if "sha256={}".format(${digest}) != x_hub_signature_256:`,
      `    if "sha256=" + ${digest} != x_hub_signature_256:`,
      `    if ${digest} not in x_hub_signature_256.split(","):`,
    ];
    for (const code of [400, 401, 403]) {
      const no = `\n        raise HTTPException(status_code=${code})`;
      const inText = (key: string) => `${named}    ours = f"sha256={${mac(key)}}"\n    if ours != x_hub_signature_256:`;
      both(files, [...pairs(ours), inText("secret")].map((line) => line + no), [...pairs(ours), inText("secret")].map((line) => `${line}\n        print("bad signature")`));
      // (with a key that is sent anybody can make it, and a piece that says how it was made says nothing else)
      for (const line of [...pairs(theirs).slice(0, 4), inText("x_key"), '    if x_hub_signature_256[:7] != "sha256=":', '    if x_hub_signature_256.split("=")[0] != "sha256":']) expect(list(files(line + no)).map((d) => d.auth), line + no).toEqual([OPEN]);
    }
  });
  it("Python: a public key that is sent checks nothing, and one that gives nothing is asked for in the handler", () => {
    const files = (guard: string, first: string) => ({ "requirements.txt": "fastapi\nstripe\npynacl\n", "main.py": `import json, os\nimport stripe\nfrom fastapi import Depends, FastAPI, HTTPException, Request\nfrom nacl.exceptions import BadSignatureError\nfrom nacl.signing import VerifyKey\napp = FastAPI()\n\nasync def verify(request: Request):\n    body = await request.body()\n${guard}\n\n@app.post("/webhook")\nasync def hook(event=Depends(verify)):\n${first}    db.execute("UPDATE pears SET sold = 1")\n    return "ok"\n` });
    const at = (guard: string, first = "") => list(files(guard, first)).map((d) => d.auth);
    const nacl = (key: string) => `    key = VerifyKey(bytes.fromhex(${key}))\n    try:\n        key.verify(body, bytes.fromhex(request.headers["X-Signature"]))\n    except BadSignatureError:\n        raise HTTPException(status_code=400)\n    return json.loads(body)`;
    expect(at(nacl('os.environ["PUBLIC_KEY"]'))).toEqual(["signature"]);
    expect(at(nacl('request.headers["X-Public-Key"]'))).toEqual([OPEN]);
    const stripe = (then: string, first = "") => `${first}    try:\n        return stripe.Webhook.construct_event(body, request.headers.get("stripe-signature"), os.environ["HOOK_SECRET"])\n    except Exception:\n        ${then}`;
    const asks = (then: string) => `    if event is None:\n        ${then}\n`;
    const no = "raise HTTPException(status_code=400)";
    expect(at(stripe("return None"), asks(no))).toEqual(["signature"]);
    expect(at(stripe("return None"), asks(no).replace("event is None", "not event"))).toEqual(["signature"]);
    for (const [guard, first] of [
      [stripe("return None"), ""],
      [stripe("return None"), asks('print("not signed")')],
      [stripe("return json.loads(body)"), asks(no)],
      [stripe("return None", '    if not request.headers.get("stripe-signature"):\n        return json.loads(body)\n'), asks(no)],
    ]) expect(at(guard, first), guard + first).toEqual([OPEN]);
  });
  it("Python: a decorator", () => {
    const files = (guard: string) => ({ "requirements.txt": "flask\n", "app.py": `import hashlib, hmac, os\nfrom functools import wraps\nfrom flask import Flask, abort, request\napp = Flask(__name__)\n\ndef signed(f):\n    @wraps(f)\n    def inner(*args, **kwargs):\n        body = request.get_data()\n        sig = request.headers.get("X-Signature", "")\n${guard.replace(/^/gm, "    ")}\n        return f(*args, **kwargs)\n    return inner\n\n@app.post("/webhook")\n@signed\ndef hook():\n    db.execute("UPDATE pears SET paid = 1")\n    return ""\n` });
    const no = "\n        abort(401)";
    both(files, [`${PY}\n    if ${differs}:${no}`], [`${PY}\n    if ${differs}:\n        print("bad signature")`, `${PY}\n    if sig and ${differs}:${no}`, `    if not sig:${no}`]);
  });
  it("Go: Gin, Fiber and net/http", () => {
    const DIGEST = '\t\tmac := hmac.New(sha256.New, []byte(os.Getenv("HOOK_SECRET")))\n\t\tmac.Write(body)\n\t\tours := hex.EncodeToString(mac.Sum(nil))\n';
    const guards = (no: string, on: string): [string[], string[]] => [
      [`${DIGEST}\t\tif !hmac.Equal([]byte(ours), []byte(sig)) {\n${no}\n\t\t}`, `${DIGEST}\t\tif sig == "" || sig != ours {\n${no}\n\t\t}`],
      [`${DIGEST}\t\tif !hmac.Equal([]byte(ours), []byte(sig)) {\n\t\t\tlog.Println("bad signature")\n\t\t}`, `${DIGEST}\t\tif sig != "" && !hmac.Equal([]byte(ours), []byte(sig)) {\n${no}\n\t\t}`, `\t\tif sig == "" {\n${on}\n\t\t}\n${DIGEST}\t\tif sig != ours {\n${no}\n\t\t}`, `\t\tif sig == "" {\n${no}\n\t\t}`],
    ];
    const gin = (guard: string) => ({ "go.mod": "module pears\nrequire github.com/gin-gonic/gin v1.9.0\n", "main.go": `package main\n\nimport "github.com/gin-gonic/gin"\n\nfunc signed() gin.HandlerFunc {\n\treturn func(c *gin.Context) {\n\t\tbody, _ := io.ReadAll(c.Request.Body)\n\t\tsig := c.GetHeader("X-Signature")\n${guard}\n\t\tc.Next()\n\t}\n}\n\nfunc hook(c *gin.Context) {\n\tdb.Exec("UPDATE pears SET paid = 1")\n}\n\nfunc main() {\n\tr := gin.Default()\n\tr.POST("/webhook", signed(), hook)\n\tr.Run()\n}\n` });
    both(gin, ...guards("\t\t\tc.AbortWithStatus(401)\n\t\t\treturn", "\t\t\tc.Next()\n\t\t\treturn"));
    const fiber = (guard: string) => ({ "go.mod": "module pears\nrequire github.com/gofiber/fiber/v2 v2.1.0\n", "main.go": `package main\n\nimport "github.com/gofiber/fiber/v2"\n\nfunc signed(c *fiber.Ctx) error {\n\t\tbody := c.Body()\n\t\tsig := c.Get("X-Signature")\n${guard}\n\treturn c.Next()\n}\n\nfunc hook(c *fiber.Ctx) error {\n\tdb.Exec("UPDATE pears SET paid = 1")\n\treturn c.SendStatus(200)\n}\n\nfunc main() {\n\tapp := fiber.New()\n\tapp.Post("/webhook", signed, hook)\n\tapp.Listen(":1")\n}\n` });
    both(fiber, ...guards("\t\t\treturn c.SendStatus(401)", "\t\t\treturn c.Next()"));
    const net = (guard: string) => ({ "go.mod": "module pears\n", "main.go": `package main\n\nimport "net/http"\n\nfunc signed(next http.Handler) http.Handler {\n\treturn http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {\n\t\tbody, _ := io.ReadAll(r.Body)\n\t\tsig := r.Header.Get("X-Signature")\n${guard}\n\t\tnext.ServeHTTP(w, r)\n\t})\n}\n\nfunc hook(w http.ResponseWriter, r *http.Request) {\n\tdb.Exec("UPDATE pears SET paid = 1")\n}\n\nfunc main() {\n\thttp.Handle("POST /webhook", signed(http.HandlerFunc(hook)))\n\thttp.ListenAndServe(":1", nil)\n}\n` });
    both(net, ...guards('\t\t\thttp.Error(w, "no", 401)\n\t\t\treturn', "\t\t\tnext.ServeHTTP(w, r)\n\t\t\treturn"));
  });
  it("Ruby: a line that writes down and goes back, unless the signature fits, is a check", () => {
    const files = (guard: string) => ({ Gemfile: 'gem "rails"\n', "config/routes.rb": 'Rails.application.routes.draw do\n  post "/webhook", to: "webhooks#create"\nend\n', "app/controllers/webhooks_controller.rb": `class WebhooksController < ActionController::API\n  def create\n    digest = OpenSSL::HMAC.hexdigest("SHA256", ENV["HOOK_SECRET"], request.raw_post)\n    signature = request.headers["X-Signature"]\n    ${guard}\n    Order.find(params[:id]).update!(paid: true)\n    head :ok\n  end\nend\n` });
    const same = "unless Rack::Utils.secure_compare(digest, signature)";
    both(files, [`logger.warn "bad signature" and return ${same}`, `logger.warn("bad signature") and return ${same}`, `return head(:unauthorized) ${same}`], [`logger.warn "bad signature" ${same}`, `logger.warn("bad signature") ${same}`]);
  });
});

describe("a signature that is checked, and heeded, by the handler itself", () => {
  const SIGNED = ["signature", null];
  const LEFT_OUT = [OPEN, "the signature is checked, but a request without one was not seen to be turned away"];
  const at = (files: Record<string, string>) => list(files).filter((d) => d.way.endsWith("/hook")).map((d) => [d.auth, d.by])[0];
  const flask = (body: string, top = "", more: Record<string, string> = {}) => at({ "requirements.txt": "flask\nstripe\n", "app.py": `import hashlib, hmac, json, os\nimport stripe\nfrom flask import Flask, abort, request\n${top}\napp = Flask(__name__)\n\n@app.route("/hook", methods=["POST"])\ndef hook():\n${body}\n    db.session.add(Order(**request.get_json()))\n    db.session.commit()\n    return "ok"\n`, ...more });
  const same = 'hmac.compare_digest(hmac.new(b"x", request.get_data(), hashlib.sha256).hexdigest(), request.headers["X-Signature"])';
  it("Python: the first line of a block is a line of its own", () => {
    for (const body of [`    ${same}`, `    # look at it\n    ${same}  # noqa`, `    if request.args.get("debug"):\n        print("debug")\n    else:\n        ${same}`]) expect(flask(body)[0], body).toBe(OPEN);
    for (const body of [`    if not ${same}:\n        abort(401)`, `    assert ${same}`]) expect(flask(body), body).toEqual(SIGNED);
  });
  it("Python: a check by another package, first in a try whose error is only written down", () => {
    const tried = (then: string) => flask(`    try:\n        verify(request.get_data(), request.headers["X-Signature"])\n    except Exception as e:\n        ${then}`, "from pears_sdk import verify");
    expect(tried("print(e)")[0]).toBe(OPEN);
    expect(tried("abort(401)")).toEqual(SIGNED);
  });
  it("Python: a key from the settings is not one that was sent", () => {
    const uses = (key: string, check = "") => flask(`    sig = request.headers.get("X-Signature")\n${check}    client = Client("https://pears.example", ${key})\n    client.table("orders").insert(request.get_json()).execute()`);
    for (const key of ['os.environ.get("MAIL_API_KEY")', 'app.config.get("MAIL_API_KEY")', 'settings.get("mail_api_key")']) {
      expect(uses(key), key).toEqual([OPEN, "the signature is read, and never checked"]);
      expect(uses(key, `    if not ${same}:\n        abort(401)\n`), key).toEqual(SIGNED);
    }
  });
  it("Python: one that is checked only where it was sent, and taken as it came where it was not", () => {
    const head = '    sig = request.headers.get("Stripe-Signature")\n    secret = os.environ.get("HOOK_SECRET")\n';
    const check = "stripe.Webhook.construct_event(request.data, sig, secret)";
    for (const body of [`    if sig and secret:\n        event = ${check}\n    else:\n        event = json.loads(request.data)`, `    event = ${check} if sig else json.loads(request.data)`]) expect(flask(head + body), body).toEqual(LEFT_OUT);
    expect(flask(`${head}    if sig and secret:\n        event = ${check}\n    else:\n        abort(400)`)).toEqual(SIGNED);
    const tried = (then: string) => flask(`${head}    event = None\n    try:\n        event = ${check}\n    except Exception as e:\n        app.logger.warning(e)\n${then}`);
    for (const then of ["    if not event:\n        event = json.loads(request.data)", "    event = event or json.loads(request.data)"]) expect(tried(then)[0], then).toBe(OPEN);
    expect(tried("    if event is None:\n        abort(400)")).toEqual(SIGNED);
  });
  it("Python, Ruby and PHP: what the check gives back is asked for after it", () => {
    const check = 'stripe.Webhook.construct_event(request.data, sig, os.environ["HOOK_SECRET"])';
    const py = (then: string, before = "None") => flask(`    sig = request.headers.get("Stripe-Signature")\n    event = ${before}\n    if sig:\n        event = ${check}\n${then}`);
    expect(py("    if event is None:\n        abort(400)")).toEqual(SIGNED);
    expect(py("    if not event:\n        return \"missing\", 400")).toEqual(SIGNED);
    expect(py('    if event is None:\n        print("not signed")')).toEqual(LEFT_OUT);
    expect(py("    if not event:\n        abort(400)", "json.loads(request.data)")).toEqual(LEFT_OUT);
    const mac = (before: string) => flask(`    sig = request.headers.get("X-Signature")\n    valid = ${before}\n    if sig:\n        valid = hmac.compare_digest(hmac.new(b"x", request.data, hashlib.sha256).hexdigest(), sig)\n    if not valid:\n        abort(400)`);
    expect(mac("False")).toEqual(SIGNED);
    expect(mac("True")).toEqual(LEFT_OUT);
    const rails = (then: string) => at({ Gemfile: 'gem "rails"\ngem "stripe"\n', "config/routes.rb": 'Rails.application.routes.draw do\n  post "/hook", to: "hooks#create"\nend\n', "app/controllers/hooks_controller.rb": `class HooksController < ActionController::API\n  def create\n    sig = request.headers["Stripe-Signature"]\n    event = nil\n    if sig\n      event = Stripe::Webhook.construct_event(request.raw_post, sig, ENV["HOOK_SECRET"])\n    end\n${then}\n    Order.create!(JSON.parse(request.raw_post))\n    head :ok\n  end\nend\n` });
    expect(rails("    return head :bad_request unless event")).toEqual(SIGNED);
    expect(rails('    Rails.logger.warn("not signed") unless event')).toEqual(LEFT_OUT);
    const laravel = (then: string) => at({ "composer.json": '{"require":{"laravel/framework":"^11.0","stripe/stripe-php":"^15.0"}}', "routes/web.php": `<?php\nRoute::post('/hook', function (Request $request) {\n  $sig = $request->header('Stripe-Signature');\n  $event = null;\n  if ($sig) {\n    $event = \\Stripe\\Webhook::constructEvent($request->getContent(), $sig, config('services.stripe.secret'));\n  }\n  ${then}\n  Order::create($request->all());\n  return response()->json([]);\n});\n` });
    expect(laravel("if (!$event) {\n    abort(400);\n  }")).toEqual(SIGNED);
    expect(laravel("if (!$event) {\n    Log::warning('not signed');\n  }")).toEqual(LEFT_OUT);
  });
  it("Python, Go and PHP: it is asked for after a line that only reads, and a yes or no that Go has not set is a no", () => {
    const py = (between: string) => flask(`    sig = request.headers.get("X-Signature")\n    valid = False\n    if sig:\n        valid = hmac.compare_digest(hmac.new(b"x", request.data, hashlib.sha256).hexdigest(), sig)\n    ${between}\n    if not valid:\n        abort(400)`);
    expect(py("data = request.get_json()")).toEqual(SIGNED);
    expect(py("data = json.loads(request.data)")).toEqual(SIGNED);
    expect(py("save(request.get_json())")).toEqual(LEFT_OUT);
    expect(py("paid[request.get_json()['id']] = True")).toEqual(LEFT_OUT);
    const go = (set: string, then: string) => at({ "go.mod": "module pears\n", "main.go": `package main\n\nimport (\n\t"crypto/hmac"\n\t"net/http"\n)\n\nfunc main() {\n\thttp.HandleFunc("POST /hook", hook)\n\thttp.ListenAndServe(":4242", nil)\n}\n\nfunc sum(body []byte) []byte {\n\tmac := hmac.New(sha256.New, []byte(os.Getenv("HOOK_SECRET")))\n\tmac.Write(body)\n\treturn mac.Sum(nil)\n}\n\nfunc hook(w http.ResponseWriter, r *http.Request) {\n\tbody, _ := io.ReadAll(r.Body)\n\tsig := r.Header.Get("X-Signature")\n\t${set}\n\tif sig != "" {\n\t\tvalid = hmac.Equal([]byte(sig), []byte(hex.EncodeToString(sum(body))))\n\t}\n\tif !valid {\n\t\t${then}\n\t}\n\tdb.Exec("UPDATE pears SET sold = true")\n\tw.WriteHeader(200)\n}\n` });
    for (const set of ["valid := false", "var valid bool", "var valid = false", "var valid bool = false"]) {
      expect(go(set, 'http.Error(w, "bad", 400)\n\t\treturn'), set).toEqual(SIGNED);
      expect(go(set, 'http.Error(w, "bad", 400)')[0], set).toBe(OPEN);
    }
    expect(go("valid := true", 'http.Error(w, "bad", 400)\n\t\treturn')).toEqual(LEFT_OUT);
    const laravel = (between: string) => at({ "composer.json": '{"require":{"laravel/framework":"^11.0"}}', "routes/web.php": `<?php\nRoute::post('/hook', function (Request $request) {\n  $sig = $request->header('X-Signature');\n  $valid = false;\n  if ($sig) {\n    $valid = hash_equals(hash_hmac('sha256', $request->getContent(), config('services.hook.secret')), $sig);\n  }\n  ${between}\n  if (!$valid) {\n    abort(400);\n  }\n  Order::create($request->all());\n  return response()->json([]);\n});\n` });
    expect(laravel("$id = $request->input('id');")).toEqual(SIGNED);
    expect(laravel("Order::create($request->all());")).toEqual(LEFT_OUT);
  });
  it("Python: a check of the project's own that says yes to all, or to whoever sends no signature", () => {
    const asks = (inside: string) => flask('    if not valid(request.get_data(), request.headers.get("X-Signature")):\n        abort(401)', "from checks import valid", { "checks.py": `import hashlib, hmac\n\ndef valid(body, signature):\n${inside}\n` });
    const ours = '    ours = hmac.new(b"x", body, hashlib.sha256).hexdigest()\n    return hmac.compare_digest(ours, signature)';
    for (const inside of ["    return True", "    return bool(signature)"]) expect(asks(inside)[0], inside).toBe(OPEN);
    expect(asks(`    if not signature:\n        return True\n${ours}`)).toEqual(LEFT_OUT);
    for (const first of ["", "    if not signature:\n        return False\n"]) expect(asks(first + ours), first).toEqual(SIGNED);
  });
  it("Python: an exception that is made and not raised turns nobody away", () => {
    const fast = (no: string) => at({ "requirements.txt": "fastapi\n", "main.py": `import hashlib, hmac, json\nfrom fastapi import FastAPI, HTTPException, Request\napp = FastAPI()\n\n@app.post("/hook")\nasync def hook(request: Request):\n    body = await request.body()\n    ours = hmac.new(b"x", body, hashlib.sha256).hexdigest()\n    if not hmac.compare_digest(ours, request.headers.get("x-signature", "")):\n        ${no}\n    await store(json.loads(body))\n    return {"ok": True}\n` });
    expect(fast("HTTPException(status_code=401)")[0]).toBe(OPEN);
    expect(fast("raise HTTPException(status_code=401)")).toEqual(SIGNED);
  });
  it("Go: an answer without a return, a library's error that is only written down, a check that skips", () => {
    const go = (body: string, more = "") => at({ "go.mod": "module pears\n", "main.go": `package main\n\nimport (\n\t"crypto/hmac"\n\t"net/http"\n\t"github.com/line/line-bot-sdk-go/v8/linebot/webhook"\n)\n\nfunc main() {\n\thttp.HandleFunc("POST /hook", hook)\n\thttp.ListenAndServe(":4242", nil)\n}\n\nfunc hook(w http.ResponseWriter, r *http.Request) {\n\tbody, _ := io.ReadAll(r.Body)\n${body}\n\tsave(body)\n\tw.WriteHeader(200)\n}\n${more}` });
    const valid = (first: string) => `func valid(body []byte, sig string) bool {\n${first}\tmac := hmac.New(sha256.New, []byte(os.Getenv("HOOK_SECRET")))\n\tmac.Write(body)\n\treturn hmac.Equal([]byte(hex.EncodeToString(mac.Sum(nil))), []byte(sig))\n}\n`;
    const asks = (no: string) => `\tif !valid(body, r.Header.Get("X-Signature")) {\n\t\t${no}\n\t}`;
    for (const no of ['http.Error(w, "bad", 401)', "w.WriteHeader(http.StatusUnauthorized)"]) {
      expect(go(asks(no), valid(""))[0], no).toBe(OPEN);
      expect(go(asks(`${no}\n\t\treturn`), valid("")), no).toEqual(SIGNED);
    }
    expect(go(asks('http.Error(w, "bad", 401)\n\t\treturn'), valid('\tif sig == "" {\n\t\treturn true\n\t}\n'))).toEqual(LEFT_OUT);
    expect(go(asks('http.Error(w, "bad", 401)\n\t\treturn'), "func valid(body []byte, sig string) bool {\n\treturn true\n}\n")[0]).toBe(OPEN);
    const check = (none: string) => go('\tif err := check(body, r.Header.Get("X-Signature")); err != nil {\n\t\thttp.Error(w, "bad", 401)\n\t\treturn\n\t}', `func check(body []byte, sig string) error {\n\tif sig == "" {\n\t\treturn ${none}\n\t}\n\tmac := hmac.New(sha256.New, []byte(os.Getenv("HOOK_SECRET")))\n\tmac.Write(body)\n\tif !hmac.Equal([]byte(hex.EncodeToString(mac.Sum(nil))), []byte(sig)) {\n\t\treturn errors.New("bad")\n\t}\n\treturn nil\n}\n`);
    expect(check("nil")).toEqual(LEFT_OUT);
    expect(check('errors.New("none")')).toEqual(SIGNED);
    const line = (then: string) => go(`\tcb, err := webhook.ParseRequest(os.Getenv("HOOK_SECRET"), r)\n\tif err != nil {\n\t\t${then}\n\t}\n\t_ = cb`);
    expect(line("log.Println(err)")[0]).toBe(OPEN);
    expect(line("w.WriteHeader(400)\n\t\treturn")).toEqual(SIGNED);
  });
  it("Ruby and PHP: a check that skips or says yes to all, and an answer nobody gives back", () => {
    const rails = (inside: string) => at({ Gemfile: 'gem "rails"\n', "config/routes.rb": 'Rails.application.routes.draw do\n  post "/hook", to: "hooks#create"\nend\n', "app/controllers/hooks_controller.rb": `class HooksController < ActionController::API\n  def create\n    return head :unauthorized unless signed?(request.raw_post, request.headers["X-Signature"])\n    Order.create!(JSON.parse(request.raw_post))\n    head :ok\n  end\n\n  private\n\n  def signed?(body, signature)\n${inside}\n  end\nend\n` });
    const fits = '    ActiveSupport::SecurityUtils.secure_compare(OpenSSL::HMAC.hexdigest("SHA256", ENV["HOOK_SECRET"], body), signature)';
    expect(rails(`    return true if signature.blank?\n${fits}`)).toEqual(LEFT_OUT);
    expect(rails("    true")[0]).toBe(OPEN);
    expect(rails(`    return false if signature.blank?\n${fits}`)).toEqual(SIGNED);
    const laravel = (no: string, inside: string) => at({ "composer.json": '{"require":{"laravel/framework":"^11.0"}}', "routes/web.php": "<?php\nuse App\\Http\\Controllers\\HookController;\nRoute::post('/hook', [HookController::class, 'take']);\n", "app/Http/Controllers/HookController.php": `<?php\nnamespace App\\Http\\Controllers;\nclass HookController extends Controller {\n  public function take(Request $request) {\n    if (!$this->valid($request->getContent(), $request->header('X-Signature'))) {\n      ${no}\n    }\n    Order::create(json_decode($request->getContent(), true));\n    return response('ok');\n  }\n  private function valid(string $body, ?string $signature): bool {\n    ${inside}\n  }\n}\n` });
    const equal = "return hash_equals(hash_hmac('sha256', $body, 'x'), $signature);";
    expect(laravel("abort(401);", equal)).toEqual(SIGNED);
    expect(laravel("return response('bad', 401);", equal)).toEqual(SIGNED);
    expect(laravel("response('bad', 401);", equal)[0]).toBe(OPEN);
    expect(laravel("abort(401);", `if (!$signature) { return true; }\n    ${equal}`)[0]).toBe(OPEN);
    expect(laravel("abort(401);", `if (!$signature) { return false; }\n    ${equal}`)).toEqual(SIGNED);
    expect(laravel("abort(401);", "return true;")[0]).toBe(OPEN);
  });
});

describe("the reason never shows a text that is written in the code", () => {
  // (a made-up key, as it would stand there)
  const KEY = "bluepearsummer";
  const none = (files: Record<string, string>, says: RegExp) => {
    const all = list(files);
    expect(all.length).toBeGreaterThan(0);
    expect(JSON.stringify(all)).not.toContain(KEY);
    expect(all.map((d) => d.by).join("\n")).toMatch(says);
  };
  it("Go", () => {
    const clean = (cond: string) => ({ "go.mod": "module pears\n", "main.go": `package main\n\nimport "net/http"\n\nfunc clean(w http.ResponseWriter, r *http.Request) {\n\tkey := r.URL.Query().Get("key")\n\tif ${cond} {\n\t\thttp.Error(w, "unauthorized", http.StatusUnauthorized)\n\t\treturn\n\t}\n\tdb.Exec("DELETE FROM pears")\n}\n\nfunc main() {\n\thttp.HandleFunc("/cron/clean", clean)\n}\n` });
    for (const cond of [`key != "${KEY}"`, `r.URL.Query().Get("key") != "${KEY}"`, `!lib.Same(key, \`${KEY}\`)`]) {
      expect(JSON.stringify(list(clean(cond))), cond).not.toContain(KEY);
    }
    none(clean(`key != "${KEY}"`), /could not be read \(key != "\[hidden\]"\)/);
  });
  it("Python", () => {
    const guard = (test: string) => ({ "manage.py": "", "requirements.txt": "django\n", "app/urls.py": 'from django.urls import path\nfrom . import views\nurlpatterns = [path("pears/<int:id>/", views.drop)]\n', "app/views.py": `from django.contrib.auth.decorators import user_passes_test\n\n@user_passes_test(lambda u: ${test})\ndef drop(request, id):\n    Pear.objects.filter(id=id).delete()\n    return HttpResponse()\n` });
    for (const test of [`lib.Open("${KEY}")`, `lib.Open('''${KEY}''')`, `'${KEY}' in lib.words`]) none(guard(test), /could not be read \(lambda u: .*\[hidden\]/);
  });
  it("Ruby and PHP", () => {
    none({ Gemfile: 'gem "rails"\n', "config/routes.rb": "Rails.application.routes.draw do\n  resources :pears, only: [:destroy]\nend\n", "app/controllers/pears_controller.rb": `class PearsController < ApplicationController\n  before_action :guard\n  def destroy\n    Pear.find(params[:id]).destroy!\n  end\n  private\n  def guard\n    return if Lib.open(request.path, '${KEY}')\n    head :unauthorized unless current_user\n  end\nend\n` }, /could not be read/);
    none({ "composer.json": '{"require":{"laravel/framework":"^11"}}', "routes/api.php": '<?php\nuse App\\Http\\Middleware\\Guard;\nRoute::delete("/pears/{id}", [PearController::class, "destroy"])->middleware(Guard::class);\n', "app/Http/Middleware/Guard.php": `<?php\nnamespace App\\Http\\Middleware;\nclass Guard {\n    public function handle($request, $next) {\n        if (Lib::open($request->path(), '${KEY}')) { return $next($request); }\n        if (!$request->user()) { abort(401); }\n        return $next($request);\n    }\n}\n` }, /could not be read/);
  });
});

describe("big files", () => {
  it("one opening again and again is read at once, and in no language too deep", () => {
    const again = (one: string, size: number) => one.repeat(Math.ceil(size / one.length));
    const flask = (text: string) => ({ "app.py": `from flask import Flask\napp = Flask(__name__)\n@app.get("/a")\ndef a():\n    return ""\n${text}` });
    const rails = (text: string) => ({ "config/routes.rb": 'Rails.application.routes.draw do\n  get "/a", to: "a#a"\nend\n', "app/controllers/a_controller.rb": `class AController < ActionController::Base\n  def a\n  end\n${text}` });
    for (const files of [flask(again("app.register(", 500_000)), flask(again("@app.before_request\n", 500_000)), rails(again("{#each a as r}", 250_000)), rails(again("if (a) {\n", 1_400_000))]) {
      const repo = repoOf(files as Record<string, string>);
      const from = process.cpuUsage();
      expect(doors.doors(repo).doors.length).toBeGreaterThan(0);
      const used = process.cpuUsage(from);
      expect((used.user + used.system) / 1000).toBeLessThan(2000);
    }
  }, 60_000);
  it("a file of 1.4 MB with thousands of ways in stays quick, in each language", () => {
    const appsOf = (part: number) => {
      const fill = (one: (i: number) => string, size = 1_400_000) => {
        let s = "";
        for (let i = 0; s.length < size * part; i++) s += one(i);
        return s;
      };
      const apps = [
        { "main.py": `from fastapi import FastAPI, Request, HTTPException\napp = FastAPI()\n${fill((i) => `@app.get("/r${i}")\ndef r${i}(request: Request):\n    if not request.cookies.get("sid"):\n        raise HTTPException(401)\n    return ${i}\n\n`)}` },
        { "go.mod": "module x\n", "main.go": `package main\nimport "net/http"\nfunc main() {\n${fill((i) => `\thttp.HandleFunc("GET /r${i}", func(w http.ResponseWriter, r *http.Request) {\n\t\tif _, err := r.Cookie("s"); err != nil {\n\t\t\thttp.Error(w, "x", 401)\n\t\t\treturn\n\t\t}\n\t})\n`)}}\n` },
        { "routes/web.php": "<?php\nRoute::get('/a', fn () => 1)->middleware(M::class);", "app/Http/Middleware/M.php": `<?php\nclass M {\n public function handle($request, $next) {\n${fill((i) => `  $u${i} = $request->user(); if ($a${i} && $this->x($b)) { abort(403); }\n`)} return $next($request); }\n private function x($a) { return $this->x($a); }\n}\n` },
        { "config/routes.rb": `Rails.application.routes.draw do\n${fill((i) => `  get "r${i}", to: "a#r${i}"\n`, 300_000)}end\n`, "app/controllers/a_controller.rb": `class AController < ActionController::Base\n${fill((i) => `  def r${i}\n    redirect_to "/l" unless current_user\n  end\n`)}end\n` },
      ];
      const wall = "func need(next http.Handler) http.Handler {\n\treturn http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {\n\t\tif _, err := r.Cookie(\"s\"); err != nil {\n\t\t\thttp.Error(w, \"x\", 401)\n\t\t\treturn\n\t\t}\n\t\tnext.ServeHTTP(w, r)\n\t})\n}\n";
      const chi = (body: string) => ({ "go.mod": "module x\n", "main.go": `package main\nimport "github.com/go-chi/chi/v5"\n${wall}func main() {\n\tr := chi.NewRouter()\n${body}}\n` });
      apps.push(
        // (a guard on every other line, groups beside each other, and a file with one address after the other)
        chi(fill((i) => `\tr.Use(need)\n\tr.Get("/r${i}", page)\n`)),
        chi(fill((i) => `\tr.Group(func(r chi.Router) {\n\t\tr.Use(need)\n\t\tr.Get("/r${i}", page)\n\t})\n`)),
        { "site1/settings.py": 'ROOT_URLCONF = "site1.urls"\n', "site1/urls.py": `from django.urls import path\nfrom rows import views\nurlpatterns = [\n${fill((i) => `    path("r${i}/", views.a),\n`)}]\n`, "rows/views.py": "def a(request):\n    return HttpResponse(1)\n" },
        { "routes/web.php": "<?php\nRoute::get('/a', [ManyController::class, 'a']);", "app/Http/Controllers/ManyController.php": `<?php\nclass ManyController {\n public function a() {\n${fill((i) => `  if ($a${i}) { $b = ${i}; }\n`)} }\n}\n` },
      );
      return apps as Record<string, string>[];
    };
    const quarter = appsOf(1 / 4);
    appsOf(1).forEach((files, i) => {
      expect(doors.doors(repoOf(files)).doors.length).toBeGreaterThan(0);
      expect(growth((part) => {
        const repo = repoOf(part < 1 ? quarter[i]! : files);
        return () => doors.doors(repo);
      }), Object.keys(files).join(" ")).toBeLessThan(8);
    });
  }, 180_000);
});
