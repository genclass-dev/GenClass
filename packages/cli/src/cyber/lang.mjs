// The holes a backend in Python, PHP, Ruby, Go, Java, Kotlin or C# can have, and the pages it draws (Jinja, Django, Blade,
// ERB, Twig, Thymeleaf): the visitor's input followed to the call that must not get it, and the settings that leave a
// door open. web.mjs is the same for JavaScript; a hole of the same kind has the same name here. base.mjs holds the
// rules for these rules.
//
// How it reads: each file once, character by character, into its text without comments and where its strings are
// (openText); its functions (scopesOf); then, in the order they are written, what each name is set to. A value is a row of pieces:
// { s } fixed text, { t } the visitor's own words, { u } anything else. "SELECT ... '" + name + "'" is s, t, s.
//
// Invariants:
// - It leans to saying nothing. What an unknown function gives back is not the visitor's; a number, a type or a list
//   that allows only some values cleans it; and any test of the value before the call (an allow-list, a pattern, a
//   function of the project's own) keeps the rule quiet, in the function itself or in the one that called it.
// - The visitor is a request, a route's parameter or a form of a web framework. Command lines, notebooks, migrations
//   and scripts are the developer's own, and an admin's own page is not a visitor's.
// - Bounded: a file is taken apart only when a word a rule needs is in it, each place in it is looked at once, and a
//   value is followed into the project's own functions four calls deep at most.

import { collector, place, TOOLING } from "./base.mjs";
import { RULES as LOGIC } from "./logic.mjs";
import { lineOf } from "./read.mjs";
import { RULES as WEB } from "./web.mjs";

const same = (rule, fix, o = {}) => ({ ...rule, ...o, fix });

/** @type {Record<string, import("./base.mjs").Rule>} */
export const RULES = {
  "sql-visitor": same(WEB["sql-visitor"], "Pass the value next to the query, never inside its text: .bind(value) or $1 in JavaScript, execute(sql, (value,)) in Python, prepare() and execute([$value]) in PHP, ? in Ruby, Go and Java, a SqlParameter in C#."),
  "sql-pasted": same(WEB["sql-pasted"], "Pass the value as a parameter: write ?, $1 or %s in the query, and give the value next to it."),
  "command-visitor": same(WEB["command-visitor"], "Start the program with a list of arguments and no shell: execFile in Node, subprocess.run([...]) in Python, exec.Command in Go, system(\"program\", value) in Ruby, escapeshellarg($value) in PHP. Check the value against a list of what is allowed."),
  "eval-visitor": same(WEB["eval-visitor"], "Read the value instead of running it: JSON.parse, json.loads, ast.literal_eval or json_decode. For a choice, look the word up in a list of your own functions.", { why: "This call runs whatever text it is given as code on your server." }),
  "unserialize-visitor": same(LOGIC["unserialize-visitor"], "Take JSON from visitors: JSON.parse, json.loads, json_decode. For YAML use yaml.safe_load in Python, and yaml.load with its default schema in js-yaml 4 or later.", { why: "This way of reading data also brings objects and functions back to life, so whoever sends it can run their own code on your server." }),
  "template-visitor": same(LOGIC["template-visitor"], "Keep the template in your own files and pass the visitor's words in as data: render_template(\"page.html\", name=name)."),
  "include-visitor": {
    title: "A visitor can choose which PHP file your site runs", score: 88, cwe: ["CWE-98", "CWE-22"],
    why: "include runs the file it is given. The visitor's own words pick that file, so they can reach any file on the server, or run code they uploaded or left in a log.",
    fix: "Keep a list of pages and look the word up in it: $pages = [\"home\" => \"home.php\"], then include $pages[$_GET[\"page\"]] ?? \"home.php\".",
  },
  "file-visitor": same(WEB["file-visitor"], "Look the name up in a list of allowed files, or resolve the path and check it is still inside the folder (send_from_directory in Flask, is_relative_to in Python, basename or realpath in PHP)."),
  "fetch-visitor": WEB["fetch-visitor"],
  "redirect-visitor": WEB["redirect-visitor"],
  "html-visitor": same(WEB["html-visitor"], "Show it as text: a template that escapes, htmlspecialchars($value) in PHP, html.escape(value) in Python, template.HTMLEscapeString in Go. In JavaScript, clean it with DOMPurify first."),
  "upload-visitor": {
    title: "A visitor can upload a program and run it on your server", score: 86, cwe: ["CWE-434"],
    why: "The uploaded file keeps the ending the visitor gave it. A file that ends in .php, saved where your site can open it, runs as soon as somebody visits its address.",
    fix: "Allow only the endings you need (in_array on pathinfo's extension), give the file a name of your own, and save it outside the public folder.",
  },
  "upload-path": {
    title: "An uploaded file can overwrite your own files", score: 72, cwe: ["CWE-22", "CWE-434"],
    why: "The file is saved under the name the visitor sent. A name with ../ in it leaves the upload folder and replaces a file of your app.",
    fix: "Make the name yourself (a random id and a checked ending), or clean it first: secure_filename in Flask, Path(name).name in Python, Path.GetFileName in C#, StringUtils.getFilename in Spring.",
  },
  "unzip-visitor": {
    title: "An uploaded archive can write files anywhere on your server", score: 66, cwe: ["CWE-22"],
    why: "The names inside an archive are chosen by whoever made it. One with ../ in it is written outside the folder you unpack to.",
    fix: "In Python use extractall(folder, filter=\"data\"). Elsewhere, check that each file's full path still starts with the folder before writing it.",
  },
  "debug-console": {
    title: "Debug mode is on, with a console that runs code", score: 66, cwe: ["CWE-489", "CWE-94"],
    why: "When a page breaks, Flask shows your code and a console behind a short PIN. Whoever gets past the PIN runs commands on your server.",
    fix: "Take debug=True out and start the app with gunicorn or waitress. On your own computer use flask run --debug.",
  },
  "debug-on": {
    title: "Error pages show visitors the inside of your app", score: 48, cwe: ["CWE-489", "CWE-209"],
    why: "Debug mode is on unless a setting turns it off. Any error then shows a stranger your code, your file paths and part of your settings.",
    fix: "Make off the default and turn it on by hand on your own computer: DEBUG = os.environ.get(\"DEBUG\") == \"1\" in Django, env('APP_DEBUG', false) in Laravel.",
  },
  "hosts-any": {
    title: "Your site answers to any name it is called by", score: 25, cwe: ["CWE-20"],
    why: "With ALLOWED_HOSTS = [\"*\"] a request can claim to be for another site, and links your app builds from that name (a password reset, say) then point there.",
    fix: "Write your own domains in ALLOWED_HOSTS.",
  },
  "sign-secret-known": {
    title: "The key that signs your sign-ins is a word anyone can guess", score: 84, cwe: ["CWE-798", "CWE-1391"],
    why: "The key is a common word or one printed in a public guide. Attackers try those first, and with the key they can make a sign-in for any user, an admin too.",
    fix: "Make a long random key (openssl rand -hex 32), keep it in an environment variable, and stop the app when it is missing.",
  },
  "sign-secret-code": LOGIC["sign-secret-code"],
  "secret-fallback": same(LOGIC["secret-fallback"], "Take the spare out and stop the app when the setting is missing: os.environ[\"SECRET_KEY\"] in Python, ENV.fetch(\"SECRET_KEY\") in Ruby, a throw when process.env.NAME is empty in Node."),
  "csrf-off": {
    title: "Another website can press buttons as your signed-in user", score: 42, cwe: ["CWE-352"],
    why: "This route changes data for whoever is signed in, and the check that the request came from your own page is turned off. Browsers stop many requests that a page elsewhere sends in their name, but not all.",
    fix: "Turn the check back on for this route (take csrf_exempt out, or put verify_authenticity_token back) and send the token with the form.",
  },
  "cors-any": same(WEB["cors-any"], "Write down the sites that may ask, for example allow_origins=[\"https://your-site.com\"], and never use * together with credentials."),
  "tls-off": same(WEB["tls-off"], "Turn the check back on (take out verify=False, InsecureSkipVerify or CURLOPT_SSL_VERIFYPEER false). If the server has its own certificate authority, give that file instead."),
  "password-fast-hash": same(LOGIC["password-fast-hash"], "Use bcrypt, scrypt or argon2: bcrypt.hashpw in Python, password_hash in PHP, has_secure_password in Rails, bcrypt.hash in Node. Move each account over the next time it signs in."),
  "random-token": same(WEB["random-token"], "Use the generator made for secrets: crypto.randomUUID() in JavaScript, secrets.token_urlsafe() in Python, random_bytes() in PHP, SecureRandom in Ruby and Java, crypto/rand in Go, RandomNumberGenerator in C#.", { title: "A secret code is made with numbers that can be guessed", why: "The everyday random function (Math.random, rand, the random module) can be predicted, so a code or a token made with it can be guessed." }),
  "jwt-unverified": same(WEB["jwt-unverified"], "Verify it with your key and name the algorithm you expect: jwt.decode(token, key, algorithms=[\"HS256\"]) in Python, jwt.verify in Node, jwt.Parse in Go."),
};

/** The fix in the language of the place, where one sentence for all is too long. */
const FIXES = {
  "sql-visitor": {
    py: "Pass the value next to the query: cursor.execute(\"SELECT ... WHERE id = %s\", (value,)), with ? in sqlite3 and :name in SQLAlchemy's text().",
    php: "Use a prepared statement: $stmt = $pdo->prepare(\"SELECT ... WHERE id = ?\"), then $stmt->execute([$value]). In Laravel, pass the values as the second argument.",
    rb: "Let Rails fill the value in: where(\"name = ?\", params[:name]) or where(name: params[:name]).",
    go: "Pass the value after the query: db.Query(\"SELECT ... WHERE id = $1\", value) (? in MySQL and SQLite).",
    java: "Use a PreparedStatement or named parameters: \"... WHERE id = ?\" and pass the value next to it. In JPA, use :name and setParameter.",
    kt: "Use a PreparedStatement or named parameters: \"... WHERE id = ?\" and pass the value next to it.",
    cs: "Use a parameter: \"... WHERE Id = @id\" with new { id } in Dapper or a SqlParameter. In Entity Framework use FromSql($\"...\"), which does it for you.",
  },
  "command-visitor": {
    py: "Pass a list and no shell: subprocess.run([\"ping\", \"-c\", \"1\", host]). Check the value against a list of what is allowed first.",
    php: "Wrap the value in escapeshellarg($value), or better, use a PHP function in place of the command. Check it against a list of what is allowed.",
    rb: "Give system each argument on its own: system(\"convert\", path). Then no shell reads the value.",
    go: "Call the program itself with its arguments, exec.Command(\"ping\", \"-c\", \"1\", host), not sh -c.",
    java: "Give ProcessBuilder the program and each argument on its own, without sh -c, and check the value against a list of what is allowed.",
    kt: "Give ProcessBuilder the program and each argument on its own, without sh -c, and check the value against a list of what is allowed.",
    cs: "Start the program itself and add each value to ProcessStartInfo.ArgumentList, not through cmd or bash.",
  },
  "eval-visitor": { py: "Read the value instead of running it: json.loads or ast.literal_eval. For a choice, look the word up in a dict of your own functions.", php: "Read the value with json_decode instead of running it. For a choice, look the word up in an array of your own functions.", rb: "Look the word up in a hash of your own methods instead of passing it to eval or send." },
  "unserialize-visitor": { py: "Take JSON from visitors (json.loads). For YAML use yaml.safe_load.", php: "Take JSON from visitors: json_decode($value, true).", rb: "Take JSON from visitors (JSON.parse). For YAML use YAML.safe_load.", java: "Take JSON from visitors and read it into a class of your own with Jackson or Gson.", cs: "Take JSON from visitors: JsonSerializer.Deserialize<T>. BinaryFormatter cannot be made safe." },
  "html-visitor": { py: "Use a template that escapes (render_template with {{ name }}), or html.escape(name) before it goes into the text.", php: "Print it through htmlspecialchars($value). In Blade use {{ $value }}, not {!! $value !!}.", rb: "Print it with <%= value %> and take raw or html_safe out, or use sanitize(value).", go: "Use html/template with {{.Name}}, or template.HTMLEscapeString(name).", java: "Return a template that escapes (th:text in Thymeleaf), or HtmlUtils.htmlEscape(name).", cs: "Print it with @value and take Html.Raw out, or HtmlEncoder.Default.Encode(value)." },
  "file-visitor": { py: "Use send_from_directory in Flask. Elsewhere, resolve the path and check path.is_relative_to(folder) before opening it.", php: "Look the name up in a list of allowed files, or open only basename($name) inside your folder.", rb: "Look the name up in a list of allowed files, or open only File.basename(name) inside your folder.", go: "Check filepath.IsLocal(name) first, or open it through os.OpenRoot(folder).", java: "Resolve and normalize the path, then check it still startsWith the folder before opening it.", cs: "Use Path.GetFileName(name), or check that Path.GetFullPath still starts with the folder." },
  "secret-fallback": { py: "Take the spare out: os.environ[\"SECRET_KEY\"] stops the app when the setting is missing, which is what you want.", php: "Take the spare out: read the setting and stop the app when it is empty.", rb: "Take the spare out: ENV.fetch(\"SECRET_KEY\") stops the app when the setting is missing.", java: "Take what stands after the colon out: @Value(\"${jwt.secret}\") stops the app when the setting is missing.", kt: "Take what stands after the colon out, so the app stops when the setting is missing.", cs: "Throw when the setting is missing: ?? throw new InvalidOperationException(\"Jwt:Key is missing\")." },
  "csrf-off": { py: "Take @csrf_exempt out and put {% csrf_token %} in the form, or send the token in the X-CSRFToken header.", rb: "Take the skip out. form_with adds the token by itself, and a fetch sends it in the X-CSRF-Token header.", php: "Take the * out of the exceptions and put @csrf in each form.", java: "Take csrf().disable() out. Forms made with Thymeleaf's th:action then carry the token by themselves.", kt: "Take the csrf disable out. Forms made with Thymeleaf's th:action then carry the token by themselves." },
  "jwt-unverified": { py: "Verify it with your key and name the algorithm you expect: jwt.decode(token, key, algorithms=[\"HS256\"]).", php: "Verify it with your key: JWT::decode($token, new Key($key, \"HS256\")).", rb: "Verify it with your key: JWT.decode(token, key, true, algorithm: \"HS256\").", go: "Use jwt.Parse with your key, and name the algorithm you expect with jwt.WithValidMethods.", java: "Read it with a parser that has your key: Jwts.parser().verifyWith(key).build().parseSignedClaims(token).", kt: "Read it with a parser that has your key: Jwts.parser().verifyWith(key).build().parseSignedClaims(token).", cs: "Use ValidateToken with your signing key, or AddJwtBearer, which does it for each request." },
  "debug-on": { py: "Make off the default and turn it on by hand on your own computer: DEBUG = os.environ.get(\"DEBUG\") == \"1\".", php: "Make off the default: 'debug' => env('APP_DEBUG', false)." },
  "tls-off": { py: "Take verify=False (or CERT_NONE) out. If the server has its own certificate authority, pass that file: verify=\"ca.pem\".", php: "Take the line out, or set CURLOPT_SSL_VERIFYPEER to true. For your own certificate authority, set CURLOPT_CAINFO.", rb: "Use OpenSSL::SSL::VERIFY_PEER. For your own certificate authority, set ca_file.", go: "Take InsecureSkipVerify out. For your own certificate authority, put it in RootCAs.", java: "Take the trust-everything class out. For your own certificate authority, put it in a trust store.", kt: "Take the trust-everything class out. For your own certificate authority, put it in a trust store.", cs: "Take the callback out. For your own certificate authority, add it to the machine's trusted ones." },
  "upload-path": { py: "Make the name yourself: f\"{uuid4()}{ending}\", with the ending checked. Or clean it first with secure_filename (Flask) or Path(name).name.", java: "Make the name yourself with UUID.randomUUID(), or clean it first: StringUtils.getFilename(name) in Spring, Paths.get(name).getFileName() elsewhere.", kt: "Make the name yourself with UUID.randomUUID(), or clean it first: StringUtils.getFilename(name) in Spring, File(name).name elsewhere.", cs: "Make the name yourself with Path.GetRandomFileName(), or clean it first with Path.GetFileName(name)." },
  "cors-any": { py: "Write down the sites that may ask: allow_origins=[\"https://your-site.com\"] in FastAPI, origins=[...] in Flask-CORS, CORS_ALLOWED_ORIGINS in Django.", php: "Send the header only when the asking site is in a list of your own, checked with in_array.", go: "Compare the asking site with a list of your own before you allow it.", java: "Write down the sites that may ask: allowedOrigins(\"https://your-site.com\").", kt: "Write down the sites that may ask: allowedOrigins(\"https://your-site.com\").", cs: "Write down the sites that may ask: WithOrigins(\"https://your-site.com\")." },
  "random-token": { py: "Use secrets.token_urlsafe(32), or secrets.randbelow(900000) + 100000 for a six-digit code.", php: "Use bin2hex(random_bytes(32)), or random_int(100000, 999999) for a six-digit code.", rb: "Use SecureRandom.urlsafe_base64, or SecureRandom.random_number for digits.", go: "Use crypto/rand in place of math/rand.", java: "Use SecureRandom in place of Random.", kt: "Use SecureRandom in place of Random.", cs: "Use RandomNumberGenerator.GetInt32 or GetHexString in place of Random." },
  "password-fast-hash": { py: "Use bcrypt.hashpw(password, bcrypt.gensalt()) or argon2, and move each account over the next time it signs in.", php: "Use password_hash($password, PASSWORD_DEFAULT) and password_verify, and move each account over the next time it signs in.", rb: "Use has_secure_password (bcrypt), and move each account over the next time it signs in.", go: "Use bcrypt.GenerateFromPassword, and move each account over the next time it signs in.", java: "Use BCryptPasswordEncoder, and move each account over the next time it signs in.", cs: "Use PasswordHasher<TUser>, and move each account over the next time it signs in." },
};

// -------------------------------------------------------------------------------------------------- reading a file

const langOf = (p) => (/\.blade\.php$/i.test(p) ? null : { py: "py", php: "php", phtml: "php", rb: "rb", go: "go", java: "java", kt: "kt", cs: "cs" }[p.split(".").at(-1).toLowerCase()] ?? null);
const SHUT = { "(": ")", "[": "]", "{": "}" };
const spaces = (t) => t.replace(/[^\n]/g, " ");

/** `text` with each of `cuts` ([from, to, instead]) blanked or replaced: as long as it was, line by line. */
function cutOut(text, cuts) {
  let out = "";
  let at = 0;
  for (const [a, b, instead] of cuts) {
    if (a < at) continue;
    out += text.slice(at, a) + (instead ?? spaces(text.slice(a, b)));
    at = b;
  }
  return out + text.slice(at);
}

/**
 * A source file, taken apart: { text, code, bare, strings, close, echoes }. `code`: comments blanked; `bare`: comments
 * and the insides of strings blanked, what a string has pasted into it (f"{x}", "#{x}", "$x") left where it is;
 * `strings`: Map(start -> { end, parts: ({ s } | { from, to })[], tick }); `close`: the bracket that goes with each
 * bracket; `echoes`: where PHP's <?= is.
 */
function openText(text, lang) {
  const strings = new Map();
  const gone = [];
  const inside = [];
  const echoes = [];
  const pending = [];
  const n = text.length;
  const hash = lang === "py" || lang === "rb" || lang === "php";
  const drop = (a, b) => b > a && gone.push([a, b]);
  const word = (c) => c !== undefined && /\w/.test(c);
  // each quote is read once: strings in strings that never end would be read again at every depth
  const tried = new Map();
  let inner = 0;

  /** The expression pasted into a string at `i` (after its bracket): its end, with the strings in it read too. */
  const pasted = (i, stop, max) => {
    let d = 0;
    let to = -1;
    for (let k = i; k < max; k++) {
      const c = text[k];
      if (c === '"' || c === "'") {
        const end = string(k, "");
        if (end > k) {
          k = end - 1;
          continue;
        }
      }
      if (c === "(" || c === "[" || c === "{") d++;
      else if (d === 0 && c === stop) return { to: to < 0 ? k : to, end: k + 1 };
      else if (c === ")" || c === "]" || c === "}") d--;
      // f"{price:.2f}", f"{x!r}": what is after it is how it is written
      else if (d === 0 && to < 0 && (lang === "py" || lang === "cs") && (c === ":" || (c === "!" && text[k + 1] !== "="))) to = k;
    }
    return null;
  };

  /** Reads the insides of a string from `i` until `done(k)` says how long its end is: its parts and where it ends. */
  const body = (i, done, how) => {
    const parts = [];
    let from = i;
    let k = i;
    const put = (to) => to > from && (parts.push({ s: text.slice(from, to) }), inside.push([from, to]));
    for (; k < n; k++) {
      const c = text[k];
      const end = done(k);
      if (end) {
        put(k);
        return { parts, to: k, end: k + end };
      }
      if (how.line && c === "\n") return null;
      if (c === "\\" && !how.plain) {
        k++;
        continue;
      }
      if (!how.paste) continue;
      let hit = null;
      if (how.paste === "{") {
        if (c === "{" && text[k + 1] === "{") {
          k++;
          continue;
        }
        if (c === "{") hit = [k + 1, "}"];
      } else if (how.paste === "#" && c === "#" && text[k + 1] === "{") hit = [k + 2, "}"];
      else if (how.paste === "$" && c === "$" && text[k + 1] === "{") hit = [k + 2, "}"];
      else if (how.paste === "$" && lang === "php" && c === "{" && text[k + 1] === "$") hit = [k + 1, "}"];
      else if (how.paste === "$" && c === "$" && /[A-Za-z_]/.test(text[k + 1] ?? "")) {
        // "$name", "$row[id]", "$user->name"
        const m = (lang === "php" ? /\$\w+(?:\[[^\]\n"']{0,60}\]|->\w+)?/y : /\$\w+/y);
        m.lastIndex = k;
        const len = m.exec(text)[0].length;
        put(k);
        parts.push({ from: lang === "php" ? k : k + 1, to: k + len });
        if (lang !== "php") inside.push([k, k + 1]);
        k += len - 1;
        from = k + 1;
        continue;
      }
      if (hit) {
        const p = pasted(hit[0], hit[1], Math.min(n, hit[0] + 2000));
        if (!p) continue;
        put(k);
        parts.push({ from: hit[0], to: p.to });
        inside.push([k, hit[0]], [p.to, p.end]);
        k = p.end - 1;
        from = p.end;
      }
    }
    return null;
  };

  /** The string that starts at `i`: where it ends, or `i` when this quote opens none. */
  const string = (i, before) => {
    const key = `${i}${before}`;
    if (tried.has(key)) return tried.get(key);
    if (inner > 6) return i;
    inner++;
    const end = opened(i, before);
    inner--;
    tried.set(key, end);
    return end;
  };
  const opened = (i, before) => {
    const q = text[i];
    let start = i - before.length;
    let at = i + 1;
    let how = { line: true, plain: false, paste: null };
    let done = (k) => (text[k] === q ? 1 : 0);
    const three = text.startsWith(q + q + q, i);
    if (lang === "py") {
      how = { line: !three, plain: false, paste: /f/i.test(before) ? "{" : null };
      if (three) (at = i + 3), (done = (k) => (text.startsWith(q + q + q, k) ? 3 : 0));
    } else if (lang === "cs" || lang === "java" || lang === "kt") {
      const paste = lang === "kt" && q === '"' ? "$" : /\$/.test(before) ? "{" : null;
      if (q === '"' && three && lang !== "cs") (at = i + 3), (done = (k) => (text.startsWith('"""', k) ? 3 : 0)), (how = { line: false, plain: lang === "kt", paste });
      else if (q === '"' && three && text[i + 3] !== ";" && text[i + 3] !== ")") (at = i + 3), (done = (k) => (text.startsWith('"""', k) ? 3 : 0)), (how = { line: false, plain: true, paste });
      else if (/@/.test(before)) {
        how = { line: false, plain: true, paste };
        let skip = -1;
        done = (k) => (k === skip ? 0 : text[k] !== q ? 0 : text[k + 1] === q ? ((skip = k + 1), 0) : 1);
      } else how = { line: true, plain: false, paste };
    } else if (lang === "go" && q === "`") how = { line: false, plain: true, paste: null };
    else if (lang === "php") how = { line: false, plain: false, paste: q === "'" ? null : "$" };
    else if (lang === "rb") how = { line: false, plain: false, paste: q === "'" ? null : "#" };
    const r = body(at, done, how);
    if (!r) return i;
    strings.set(start, { end: r.end, parts: r.parts, tick: q === "`" && lang !== "go" });
    return r.end;
  };

  /** Ruby's %w[], %q(), %(...) and %x(). */
  const percent = (i) => {
    const m = /%([qQwWixI]?)([([{|!<])/y;
    m.lastIndex = i;
    const x = m.exec(text);
    if (!x || (!x[1] && word(text[i - 1])) || /[\w)\]]\s*$/.test(text.slice(Math.max(0, i - 3), i))) return i;
    const [open, shut] = [x[2], { "(": ")", "[": "]", "{": "}", "<": ">" }[x[2]] ?? x[2]];
    let d = 0;
    const r = body(i + x[0].length, (k) => (text[k] === shut ? (d ? (d--, 0) : 1) : text[k] === open ? (d++, 0) : 0), { line: false, plain: false, paste: /[qwi]/.test(x[1]) ? null : "#" });
    if (!r) return i;
    strings.set(i, { end: r.end, parts: r.parts, tick: x[1] === "x" });
    return r.end;
  };

  let i = 0;
  if (lang === "php") {
    const open = text.indexOf("<?");
    drop(0, open < 0 ? n : open);
    i = open < 0 ? n : open;
  }
  for (; i < n; i++) {
    const ch = text[i];
    if (lang === "php" && ch === "<" && text[i + 1] === "?") {
      const m = /<\?(?:php\b|=)?/y;
      m.lastIndex = i;
      const tag = m.exec(text)[0];
      if (tag === "<?=") echoes.push(i + 3);
      drop(i, i + tag.length);
      i += tag.length - 1;
      continue;
    }
    if (lang === "php" && ch === "?" && text[i + 1] === ">") {
      // the page's own HTML, until PHP starts again; what was open ends here
      const next = text.indexOf("<?", i + 2);
      gone.push([i, i + 1, ";"]);
      drop(i + 1, next < 0 ? n : next);
      i = (next < 0 ? n : next) - 1;
      continue;
    }
    if (ch === "#" && hash) {
      if ((lang === "php" && text[i + 1] === "[") || (lang === "rb" && i > 0 && !/[\s;)\]}]/.test(text[i - 1]))) continue;
      let end = text.indexOf("\n", i);
      if (end < 0) end = n;
      if (lang === "php") {
        const out = text.indexOf("?>", i);
        if (out >= 0 && out < end) end = out;
      }
      drop(i, end);
      i = end - 1;
      continue;
    }
    if (ch === "/" && lang !== "py" && lang !== "rb") {
      if (text[i + 1] === "/") {
        let end = text.indexOf("\n", i);
        if (end < 0) end = n;
        if (lang === "php") {
          const out = text.indexOf("?>", i);
          if (out >= 0 && out < end) end = out;
        }
        drop(i, end);
        i = end - 1;
        continue;
      }
      if (text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2);
        drop(i, end < 0 ? n : end + 2);
        i = (end < 0 ? n : end + 2) - 1;
        continue;
      }
    }
    if (lang === "rb") {
      if (ch === "=" && text.startsWith("=begin", i) && (i === 0 || text[i - 1] === "\n")) {
        const end = text.indexOf("\n=end", i);
        drop(i, end < 0 ? n : end + 5);
        i = (end < 0 ? n : end + 5) - 1;
        continue;
      }
      if (ch === "/" && /(?:^|[(,=~!|&{;\n]|\b(?:if|unless|when|and|or|return|match\??))\s*$/.test(text.slice(Math.max(0, i - 10), i))) {
        let k = i + 1;
        while (k < n && text[k] !== "/" && text[k] !== "\n") k += text[k] === "\\" ? 2 : 1;
        if (text[k] === "/") {
          inside.push([i + 1, k]);
          i = k;
          continue;
        }
      }
      if (ch === "%") {
        const end = percent(i);
        if (end > i) {
          i = end - 1;
          continue;
        }
      }
    }
    if (ch === "<" && ((lang === "php" && text.startsWith("<<<", i)) || (lang === "rb" && text.startsWith("<<", i)))) {
      const m = lang === "php" ? /<<<[ \t]*(["']?)(\w+)\1/y : /<<[~-]?(["'`]?)([A-Z_]\w*)\1/y;
      m.lastIndex = i;
      const x = m.exec(text);
      if (x && (lang === "php" || !/[\w)\]]\s*$/.test(text.slice(Math.max(0, i - 2), i)))) {
        pending.push({ at: i, end: i + x[0].length, name: x[2], paste: x[1] === "'" ? null : lang === "php" ? "$" : "#" });
        i += x[0].length - 1;
        continue;
      }
    }
    if (ch === "\n" && pending.length) {
      for (const p of pending.splice(0)) {
        const stop = new RegExp(`^[ \\t]*${p.name}\\b`, "gm");
        stop.lastIndex = i + 1;
        const m = stop.exec(text);
        if (!m) continue;
        const r = body(i + 1, (k) => (k >= m.index ? 1 : 0), { line: false, plain: false, paste: p.paste });
        strings.set(p.at, { end: p.end, parts: r?.parts ?? [], tick: false });
        inside.push([m.index, m.index + m[0].length]);
        i = m.index + m[0].length - 1;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || (ch === "`" && lang !== "py" && lang !== "java" && lang !== "kt" && lang !== "cs")) {
      let before = "";
      if (lang === "py" || lang === "cs") {
        const m = (lang === "py" ? /(?<![\w])[rbuf]{1,2}$/i : /[$@]{1,3}$/).exec(text.slice(Math.max(0, i - 3), i));
        if (m) before = m[0];
      }
      const end = string(i, before);
      if (end > i) i = end - 1;
    }
  }
  gone.sort((a, b) => a[0] - b[0]);
  const code = cutOut(text, gone);
  const bare = cutOut(text, [...gone, ...inside].sort((a, b) => a[0] - b[0]));
  const close = new Int32Array(n);
  const open = [];
  for (let k = 0; k < n; k++) {
    const c = bare.charCodeAt(k);
    if (c === 40 || c === 91 || c === 123) open.push(k);
    else if (c === 41 || c === 93 || c === 125) {
      const want = String.fromCharCode(c);
      for (let d = open.length - 1; d >= 0 && d > open.length - 4; d--) {
        if (SHUT[bare[open[d]]] !== want) continue;
        close[open[d]] = k;
        close[k] = open[d];
        open.length = d;
        break;
      }
    }
  }
  return { text, code, bare, strings, close, echoes, lang };
}

/** A name as it is, inside a pattern: a file or a variable may have a $ or a + in it. */
const plainly = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const OPEN = /[([{]/;
/** Where the expression that starts at `i` ends. `stop`: another character that ends it (Go's "{" after an if). */
function endOf(f, i, stop = "", max = 8000) {
  const { bare, close, strings, lang } = f;
  const to = Math.min(bare.length, i + max);
  if (f.work < 0) return i;
  for (let k = i; k < to; k++) {
    f.work--;
    const s = strings.get(k);
    if (s) {
      k = Math.max(k, s.end - 1);
      continue;
    }
    const ch = bare[k];
    if (stop && ch === stop) return k;
    if (OPEN.test(ch)) {
      if (!close[k]) return to;
      k = close[k];
    } else if (ch === ")" || ch === "]" || ch === "}" || ch === "," || ch === ";") return k;
    else if (ch === "\n" && lang !== "java" && lang !== "cs" && lang !== "php") {
      const before = bare.slice(Math.max(i, k - 40), k).trimEnd();
      if (!before && k - i < 40) continue;
      if (/\\$/.test(before)) continue;
      if (lang === "py") return k;
      if (/(?:[+\-*/&|,.(=<?:]|\b(?:and|or))$/.test(before) || /^\s*(?:\.[A-Za-z]|\?\.|&\.|\|\||&&|\?:)/.test(bare.slice(k, k + 120))) continue;
      return k;
    }
  }
  return to;
}

/** The pieces between the bracket at `open` and its end, at each comma: [from, to][]. */
function listAt(f, open) {
  const out = [];
  const end = f.close[open];
  if (!end) return out;
  let from = open + 1;
  const angle = f.lang === "java" || f.lang === "cs" || f.lang === "kt";
  for (let k = from; k <= end; k++) {
    const s = f.strings.get(k);
    if (s) {
      k = Math.max(k, s.end - 1);
      continue;
    }
    const ch = f.bare[k];
    if (OPEN.test(ch) && f.close[k]) k = f.close[k];
    else if (angle && ch === "<") {
      const m = /<[\w\s,.?[\]<>]{1,120}?>(?=\s*[\w(>])/y;
      m.lastIndex = k;
      const g = m.exec(f.bare);
      if (g) k += g[0].length - 1;
    } else if (k === end || ch === ",") {
      if (f.bare.slice(from, k).trim()) out.push([from, k]);
      from = k + 1;
    }
  }
  return out;
}

/** What the call whose name ends at `i` is given: in brackets, or in Ruby without them (`JWT.encode payload, KEY`). */
function givenAt(f, i) {
  while (f.bare[i] === " ") i++;
  if (f.bare[i] === "(") return listAt(f, i);
  const out = [];
  for (let go = 0; f.lang === "rb" && go < 12; go++) {
    const end = endOf(f, i);
    if (end <= i) break;
    if (f.code.slice(i, end).trim()) out.push([i, end]);
    if (f.bare[end] !== ",") break;
    i = end + 1;
  }
  return out;
}

// (the line asked for last is mostly the line asked for next)
const lastLine = { bare: "", a: 0, b: -1, ind: 0 };
const indentAt = (bare, i) => {
  if (lastLine.bare === bare && i > lastLine.a && i <= lastLine.b) return lastLine.ind;
  const a = bare.lastIndexOf("\n", i - 1) + 1;
  let k = a;
  while (bare[k] === " " || bare[k] === "\t") k++;
  const b = bare.indexOf("\n", Math.max(a, i));
  Object.assign(lastLine, { bare, a, b: b < 0 ? bare.length : b, ind: k - a });
  return k - a;
};

/** Where the block of Python that starts on the line after `i` ends: the first line no deeper than `ind`. */
function pyEnd(f, i, ind) {
  const { bare, strings } = f;
  let k = bare.indexOf("\n", i);
  // a text over many lines does not end a block, wherever its lines start
  if (!f.long) f.long = [...strings].filter(([a, s]) => s.end - a > 40 && f.text.slice(a, s.end).includes("\n")).sort((a, b) => a[0] - b[0]);
  let j = 0;
  while (k >= 0) {
    const at = k + 1;
    k = bare.indexOf("\n", at);
    while (j < f.long.length && f.long[j][1].end <= at) j++;
    if (j < f.long.length && f.long[j][0] < at) continue;
    const line = bare.slice(at, k < 0 ? undefined : k);
    if (line.trim() && line.length - line.trimStart().length <= ind) return at;
  }
  return bare.length;
}

/** One parameter: its name, its type, what it is by default, and all of it. */
function param(lang, raw) {
  const t = raw.trim();
  let m;
  if (lang === "py") m = /^(\*{0,2}\w+)\s*(?::\s*([\s\S]*?))?\s*(?:=(?!=)\s*([\s\S]*))?$/.exec(t);
  else if (lang === "kt") {
    m = /(?:^|\s)(\w+)\s*:\s*([^=]+?)\s*(?:=\s*([\s\S]*))?$/.exec(t.replace(/^(?:@\w+(?:\([^)]*\))?\s*)+/, ""));
  } else if (lang === "go") m = /^(\w+)\s*([\s\S]*)$/.exec(t);
  else if (lang === "rb") m = /^[*&]{0,2}(\w+)()(?:\s*(?:=|:)\s*([\s\S]*))?$/.exec(t);
  else if (lang === "php") {
    m = /^(?:#\[[^\]]*\]\s*)?((?:(?:public|private|protected|readonly)\s+)*)([\w\\?|]*)\s*&?(?:\.\.\.)?(\$\w+)\s*(?:=\s*([\s\S]*))?$/.exec(t);
    return m ? { name: m[3], type: m[2], def: m[4] ?? "", raw: t } : null;
  } else {
    m = /([\w.<>[\],? ]+?)\s+@?(\w+)\s*(?:=\s*([\s\S]*))?$/.exec(t.replace(/^(?:(?:@\w+(?:\([^)]*\))?|\[[^\]]*\]|final|this|ref|out|params)\s*)+/, ""));
    return m ? { name: m[2], type: m[1].trim(), def: m[3] ?? "", raw: t } : null;
  }
  return m ? { name: m[1], type: (m[2] ?? "").trim(), def: m[3] ?? "", raw: t } : null;
}

const paramsAt = (f, open) => {
  const list = listAt(f, open).map(([a, b]) => param(f.lang, f.code.slice(a, b))).filter(Boolean);
  // Go: "a, b string"
  if (f.lang === "go") for (let i = list.length - 2; i >= 0; i--) list[i].type ||= list[i + 1].type;
  return list;
};

/** What stands in front of a function: its decorators, annotations and words, back to the statement before it. */
function headOf(f, i) {
  let k = i - 1;
  for (const min = Math.max(0, i - 1500); k > min; k--) {
    const ch = f.bare[k];
    if ((ch === ")" || ch === "]") && f.close[k] && f.close[k] < k) k = f.close[k];
    else if (ch === ";" || ch === "{" || ch === "}") break;
  }
  return f.code.slice(k + 1, i).trim();
}

const NOT_A_FUNCTION = /^(?:if|for|foreach|while|switch|catch|using|lock|synchronized|when|return|new|else|elseif|match|do|try|fixed|with|use|fn|function|func|fun)$/;

/** The functions of a file, the outer ones first: { name, head, params, from, to, cls, up }; the file itself is the first. */
function scopesOf(f) {
  const { bare, code, close, lang } = f;
  const list = [];
  const add = (name, head, params, from, to, o = {}) => to > from && list.push({ name, head, params, from, to, ...o });
  if (lang === "py") {
    for (const m of bare.matchAll(/^([ \t]*)(?:async[ \t]+)?def[ \t]+(\w+)[ \t]*(?=[([])/gm)) {
      let open = m.index + m[0].length;
      if (bare[open] === "[") open = bare.indexOf("(", close[open] || open);
      const shut = close[open];
      if (!shut) continue;
      const colon = bare.indexOf(":", shut + 1);
      // the decorators: lines right above, at the same depth
      let start = m.index;
      for (let go = 0; go < 12; go++) {
        let a = bare.lastIndexOf("\n", start - 2) + 1;
        if (start === 0) break;
        const line = bare.slice(a, start);
        const last = a + line.trimEnd().length - 1;
        if (/[)]/.test(bare[last] ?? "") && close[last] && close[last] < a) a = bare.lastIndexOf("\n", close[last]) + 1;
        if (!new RegExp(`^${m[1]}@`).test(bare.slice(a, a + m[1].length + 1))) break;
        start = a;
      }
      const from = bare[shut + 1] === ":" ? shut + 2 : colon + 1;
      add(m[2], code.slice(start, m.index), paramsAt(f, open), from, pyEnd(f, from, m[1].length), { at: m.index });
    }
  } else if (lang === "rb") {
    for (const m of bare.matchAll(/^([ \t]*)(?:def[ \t]+(?:self\.)?([\w?!]+)[ \t]*(\(?)|(get|post|put|patch|delete)[ \t]+["'][^\n]*\bdo\b[^\n]*$)/gm)) {
      const line = bare.indexOf("\n", m.index);
      const stop = new RegExp(`^${m[1]}end\\b`, "gm");
      stop.lastIndex = m.index + m[0].length;
      const end = stop.exec(bare);
      const params = m[3] ? paramsAt(f, m.index + m[0].length - 1) : [];
      add(m[2] ?? m[4], m[4] ? code.slice(m.index, line < 0 ? undefined : line) : "", params, line < 0 ? bare.length : line, end ? end.index : bare.length, { at: m.index });
    }
  } else if (lang === "go") {
    for (const m of bare.matchAll(/\bfunc\b[ \t]*(?:\([^()\n]*\)[ \t]*)?(\w*)[ \t]*(?:\[[^\]\n]*\][ \t]*)?\(/g)) {
      const open = m.index + m[0].length - 1;
      const shut = close[open];
      if (!shut) continue;
      let k = shut + 1;
      while (k < bare.length && bare[k] !== "{" && bare[k] !== "\n" && bare[k] !== ",") k = bare[k] === "(" && close[k] ? close[k] + 1 : k + 1;
      if (bare[k] === "{" && close[k]) add(m[1], "", paramsAt(f, open), k + 1, close[k], { at: m.index });
    }
  } else if (lang === "php") {
    for (const m of bare.matchAll(/\b(?:function\b[ \t]*&?[ \t]*(\w*)|fn)\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      const shut = close[open];
      if (!shut) continue;
      const w = /\s*(?:use\s*\([^()]*\)\s*)?(?::\s*[\w\\?|]+\s*)?(\{|=>)/y;
      w.lastIndex = shut + 1;
      const x = w.exec(bare);
      if (!x) continue;
      const from = shut + 1 + x[0].length;
      add(m[1] ?? "", headOf(f, m.index), paramsAt(f, open), from, x[1] === "{" ? close[from - 1] : endOf(f, from), { at: m.index });
    }
  } else {
    for (const m of bare.matchAll(/\b(\w+)\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      const shut = close[open];
      if (!shut || NOT_A_FUNCTION.test(m[1])) continue;
      const w = lang === "kt" ? /\s*(?::\s*[\w<>?.,* ]+?)?\s*(\{|=(?!=))/y : /\s*(?:throws\s+[\w., ]+)?\s*(\{|=>)/y;
      w.lastIndex = shut + 1;
      const x = w.exec(bare);
      const before = bare.slice(Math.max(0, m.index - 80), m.index);
      if (!x || !(lang === "kt" ? /\bfun\s+(?:<[^<>]*>\s*)?(?:\w+\.)?$/ : /[\w>\])?]\s+$/).test(before) || /\b(?:new|return|else|await|throw|in|is|as)\s+$/.test(before)) continue;
      const from = shut + 1 + x[0].length;
      add(m[1], headOf(f, m.index), paramsAt(f, open), from, x[1] === "{" ? close[from - 1] : endOf(f, from), { at: m.index });
    }
    // app.MapGet("/search", async (string q) => { ... })
    if (lang === "cs") {
      for (const m of bare.matchAll(/\.Map(?:Get|Post|Put|Delete|Patch|Methods)\s*\(/g)) {
        for (const [a, b] of listAt(f, m.index + m[0].length - 1).slice(1)) {
          const l = /^\s*(?:static\s+)?(?:async\s+)?(?:\[[^\]]*\]\s*)*(?=\()/.exec(bare.slice(a, b));
          const open = l ? a + l[0].length : -1;
          const arrow = open < 0 ? -1 : bare.indexOf("=>", close[open]);
          if (arrow > 0 && arrow < b) add("", `[MinimalApi] ${code.slice(m.index, a)}`, paramsAt(f, open), arrow + 2, b, { at: a });
        }
      }
    }
  }
  list.sort((a, b) => a.from - b.from || b.to - a.to);
  const top = { name: "", head: "", params: [], from: 0, to: bare.length, at: 0, top: true, up: null };
  const open = [top];
  for (const s of list) {
    while (open.at(-1).to <= s.from) open.pop();
    s.up = open.at(-1);
    s.cls = f.spans.filter((c) => c.from <= s.at && s.at < c.to).at(-1) ?? null;
    open.push(s);
  }
  return [top, ...list];
}

/** The classes of a file: { name, head, from, to }. */
function classSpans(f) {
  const out = [];
  for (const x of f.bare.matchAll(/(?<![\w.$:@-])class[ \t]+(\w+)([^\n{]*)/g)) {
    // nothing but words and annotations before it on its line
    const at = f.bare.lastIndexOf("\n", x.index) + 1;
    const front = f.bare.slice(at, x.index);
    if (front.length > 400 || !/^[\w@()"., \t]*$/.test(front)) continue;
    const m = [front + x[0], /^[ \t]*/.exec(front)[0], x[1]];
    let to = f.bare.length;
    if (f.lang === "py") to = pyEnd(f, at, m[1].length);
    else if (f.lang === "rb") {
      const stop = new RegExp(`^${m[1]}end\\b`, "gm");
      stop.lastIndex = at + m[0].length;
      to = stop.exec(f.bare)?.index ?? to;
    } else {
      const open = f.bare.indexOf("{", at + m[0].length);
      if (open < 0 || !f.close[open]) continue;
      to = f.close[open];
    }
    out.push({ name: m[2], head: f.lang === "py" || f.lang === "rb" ? m[0] : `${headOf(f, at + m[1].length)} ${f.code.slice(at, f.code.indexOf("{", at))}`, from: at, to });
  }
  return out;
}

// ------------------------------------------------------------------------------------- what a value is made of

/**
 * One piece of a value. `t`: where the visitor's words are from, as a name ("request.args.next"), with `how` they came
 * (query, path, body, header, cookie, file, any), `seg` when they are one part of an address (no slash can be in it),
 * `obj` when it holds several values, `name` for an uploaded file's own name, `type` for a class of the project.
 * @typedef {{ s?: string, u?: true, id?: string, t?: string, how?: string, seg?: boolean, obj?: boolean, name?: boolean, url?: boolean, type?: string, at?: number, from?: string }} Piece
 */

const U = [{ u: true }];
/** Between two items of a list. */
const SEP = { s: "\u0001" };
const words = (t) => new Set(t.split(/\s+/).filter(Boolean));

/** Functions that give back what they were given. */
const SAME = words(`str unquote unquote_plus parse.unquote json.loads orjson.loads ujson.loads bytes b64decode base64.b64decode base64.urlsafe_b64decode bytes.fromhex
  list tuple sorted set reversed io.BytesIO BytesIO io.StringIO StringIO text sa.text sqlalchemy.text sql.text httpx.URL yarl.URL URL request.Request shlex.split typing.cast
  trim ltrim rtrim strtolower strtoupper mb_strtolower mb_strtoupper ucfirst ucwords lcfirst stripslashes urldecode rawurldecode base64_decode json_decode strval substr mb_substr html_entity_decode explode implode join end reset array_values array_filter array_unique
  URI URI.parse CGI.unescape Base64.decode64 Base64.urlsafe_decode64 JSON.parse String StringIO.new Array Arel.sql Shellwords.split URI.decode_www_form_component
  string strings.TrimSpace strings.ToLower strings.ToUpper strings.Trim strings.TrimPrefix strings.TrimSuffix strings.TrimLeft strings.TrimRight strings.Split strings.Fields strings.Join strings.NewReader bytes.NewReader bytes.NewBuffer bytes.NewBufferString io.ReadAll ioutil.ReadAll url.QueryUnescape url.PathUnescape json.NewDecoder
  String.valueOf URLDecoder.decode URI.create ByteArrayInputStream InputStreamReader BufferedReader BufferedInputStream StringBuilder StringBuffer IOUtils.toString IOUtils.toByteArray Optional.ofNullable Optional.of Objects.requireNonNull Objects.toString Arrays.asList List.of
  WebUtility.UrlDecode HttpUtility.UrlDecode Uri.UnescapeDataString Convert.FromBase64String Uri MemoryStream StreamReader JsonSerializer.Deserialize JsonConvert.DeserializeObject string.Concat String.Concat string.Join String.Join Convert.ToString
  pathlib.PurePath java.net.URL java.net.URI`);
/** Functions that put parts of a path together. */
const JOIN = words("os.path.join path.join Path pathlib.Path PurePath os.path.abspath os.path.normpath os.path.realpath os.path.expanduser File.join File.expand_path Pathname filepath.Join path.Join File Paths.get Path.of java.io.File Path.Combine Path.Join Path.GetFullPath FileInfo filepath.Abs");
/** The last one wins when it is a whole address. */
const LAST = words("urljoin parse.urljoin URI.join UriComponentsBuilder.fromHttpUrl");
const FORMAT = words("sprintf vsprintf fmt.Sprintf fmt.Sprint String.format string.Format String.Format format");
/** Methods that give back what they are called on. */
const KEEP = words(`strip lstrip rstrip lower upper title capitalize casefold encode decode split rsplit splitlines partition rpartition read getvalue values items keys copy to_dict to_list removeprefix removesuffix absolute expanduser as_posix as_uri resolve form json text body
  to_s to_str downcase upcase chomp squish presence dup freeze first last join permit require expect to_unsafe_h to_h to_unsafe_hash compact html_safe
  trim trimEnd trimStart orEmpty toLowerCase toUpperCase toString lowercase uppercase getBytes substring intern normalize toAbsolutePath toPath orElse orElseThrow get asText textValue readLine readAllBytes readText lines stream collect getInputStream getReader getContent getValue
  ToString Trim TrimStart TrimEnd ToLower ToUpper ToLowerInvariant ToUpperInvariant ReadToEnd ReadToEndAsync ReadAsStringAsync FirstOrDefault First Single Last OpenReadStream Substring Split GetString Value
  String Bytes Encode Query Get getContents all toArray json_decode validated safe`);
/** Methods that take one value out by its name. */
const KEYED = words("get getlist pop setdefault fetch dig getOrDefault input query post string str route file header cookie Get Query Param Params FormValue getParameter get_all getAll GetValueOrDefault at path");
/** Methods and names whose answer is a number or a yes. */
const COUNT = /^(?:length|len|size|count|Length|Count|content_type|ContentType|mimetype|error|tmp_name|getSize|getClientMimeType|getMimeType|content_length)$/;

const CLEAN_TYPE = /^(?:Optional\[|Annotated\[|List\[|list\[|Set\[|Sequence\[|\?|List<|IEnumerable<|java\.util\.List<|\[\]|\*)*(?:u?int(?:8|16|32|64)?|integer|float(?:32|64)?|double|decimal|bool(?:ean)?|byte(?!\s*\[)|char(?!\s*\[)|short|long|Int(?:eger)?|Long|Short|Byte|Double|Float|Decimal|BigDecimal|BigInteger|Boolean|uuid\.UUID|UUID|Guid|DateTime(?:Offset)?|DateOnly|date(?:time)?(?:\.date(?:time)?)?|LocalDate(?:Time)?|Instant|time(?:\.Time)?|timedelta|EmailStr|Literal\[.*|(?:Non)?(?:Positive|Negative)\w+|con(?:int|float|str)\b.*|IPvAnyAddress|IPv[46]Address|ObjectId|PydanticObjectId|CancellationToken|Pageable|Locale)\b/;
const TEXT_TYPE = /^(?:Optional\[|Annotated\[|\?)*(?:str|String|string|Any|any|dict|Dict|Mapping|Map|HashMap|list|List|tuple|Set|set|bytes|object|dynamic|mixed|array|\[\]string|JsonNode|JsonElement|Object|Sequence|Iterable|MultiValueMap|interface\{\})\b/;

const keysOf = (p) => p.filter((x) => x.t).map((x) => x.t);
const tainted = (p) => p.some((x) => x.t);
const litOf = (p) => p.map((x) => x.s ?? (x.t ? " \u0002 " : " ? ")).join("").replaceAll("\u0001", " ");

const IDENT = { php: /[$\\]?[A-Za-z_][\w\\]*/y, rb: /@{0,2}[A-Za-z_]\w*(?:[?!](?![=:]))?/y };
const WORD = /@?[A-Za-z_]\w*/y;
const wordAt = (f, i) => {
  const re = IDENT[f.lang] ?? WORD;
  re.lastIndex = i;
  return re.exec(f.bare)?.[0] ?? "";
};
const skip = (f, i, to) => {
  while (i < to && /\s/.test(f.bare[i])) i++;
  return i;
};
/** The text of a constant string at [a, b), or null. */
const literal = (f, a, b) => {
  const k = skip(f, a, b);
  const s = f.strings.get(k);
  if (s && !f.bare.slice(s.end, b).trim()) return s.parts.every((x) => x.s !== undefined) ? s.parts.map((x) => x.s).join("") : null;
  const sym = /^\s*:(\w+)\s*$/.exec(f.code.slice(a, b));
  return sym ? sym[1] : null;
};

/** The value of the expression between two places, as pieces. `S`: the scope it is read in. */
function value(S, from, to, deep = 0) {
  const { f } = S;
  const { bare, close, strings, lang } = f;
  if (deep > 14) return U;
  let a = skip(f, from, to);
  let b = to;
  while (b > a && /\s/.test(bare[b - 1])) b--;
  if (a >= b) return [];
  if ((f.work -= b - a) < 0) return U;
  // the marks at the top of the expression, in order
  const ops = [];
  for (let k = a; k < b; k++) {
    const s = strings.get(k);
    if (s) {
      k = Math.max(k, s.end - 1);
      continue;
    }
    const ch = bare[k];
    if (OPEN.test(ch)) {
      if (close[k]) k = close[k];
      continue;
    }
    if (/[A-Za-z_@$\\]/.test(ch)) {
      const w = wordAt(f, k) || ch;
      if (/^(?:or|and|if|else|unless|not|in|is|for|as|instanceof|lambda|elvis|then)$/.test(w) && bare[k - 1] !== "." && !(lang === "rb" && bare[k - 1] === ":") && !(lang === "go" && w !== "in")) ops.push([w, k, k + w.length]);
      k += w.length - 1;
      continue;
    }
    if (/[\d\s,;]/.test(ch)) continue;
    if (ch === "<" && (lang === "java" || lang === "cs" || lang === "kt")) {
      const m = /<[\w\s,.?[\]<>]{0,120}?>(?=\s*[(.){\[\w:]|\s*$)/y;
      m.lastIndex = k;
      const g = m.exec(bare);
      if (g) {
        k += g[0].length - 1;
        continue;
      }
    }
    const m = /===|!==|<=>|\?->|\?\.|&\.|\?\?|\?:|->|::|=>|==|!=|<=|>=|&&|\|\||<<|>>|=~|!~|!!|\.\.|[-+.%?:<>!/*|&=~^]/y;
    m.lastIndex = k;
    const o = m.exec(bare)?.[0];
    if (!o) continue;
    if (lang === "rb" && o === ":" && /\w/.test(bare[k + 1] ?? "") && !/[\w"')\]?]/.test(bare[k - 1] ?? " ")) continue;
    if (lang === "rb" && o === "?" && /\w/.test(bare[k - 1] ?? "")) continue;
    if (!(o === "." && lang !== "php") && !/^(?:\?->|\?\.|&\.|->|::|!!)$/.test(o)) ops.push([o, k, k + o.length]);
    k += o.length - 1;
  }
  const at = (...list) => ops.find((o) => list.includes(o[0]));
  // C#: "sort switch { "price" => "Price", _ => "Id" }" is one of its answers
  if (lang === "cs") {
    const w = /\bswitch\s*\{/.exec(bare.slice(a, Math.min(b, a + 200)));
    const open = w ? a + w.index + w[0].length - 1 : -1;
    if (open >= 0 && close[open]) {
      const arms = listAt(f, open).map(([x, y]) => [bare.indexOf("=>", x), y]).filter(([x, y]) => x >= 0 && x < y).map(([x, y]) => value(S, x + 2, y, deep + 1));
      return arms.find(tainted) ?? U;
    }
  }
  // Python: what a comprehension gives for each item; "x if ok else y"
  if (lang === "py") {
    if (at("lambda")) return U;
    const loop = at("for");
    if (loop) {
      const inAt = ops.find((o) => o[0] === "in" && o[1] > loop[1]);
      if (!inAt) return U;
      const next = ops.find((o) => ["for", "if"].includes(o[0]) && o[1] > inAt[1]);
      const each = value(S, inAt[2], next ? next[1] : b, deep + 1);
      const inner = { ...S, env: new Map(), up: S, checked: new Set(S.checked) };
      if (tainted(each)) for (const x of bare.slice(loop[2], inAt[1]).match(/[A-Za-z_]\w*/g) ?? []) inner.env.set(x, { p: each.filter((q) => q.t).slice(0, 1) });
      if (next?.[0] === "if") for (const k of tests(inner, next[2], b)) inner.checked.add(k);
      const p = value(inner, a, loop[1], deep + 1);
      return p.some((x) => x.t && isChecked(inner, x.t)) ? U : p;
    }
    const cond = at("if");
    const other = cond && ops.find((o) => o[0] === "else" && o[1] > cond[1]);
    if (other) return either(S, [[a, cond[1]], [other[2], b]], [cond[2], other[1]], deep);
  } else if (lang === "rb") {
    const cut = at("if", "unless");
    if (cut) return cut[1] === a ? U : value(S, a, cut[1], deep + 1);
  } else if (lang === "kt" && ops[0]?.[0] === "if" && ops[0][1] === a) {
    const open = skip(f, ops[0][2], b);
    const other = at("else");
    if (bare[open] === "(" && close[open] && other) return either(S, [[close[open] + 1, other[1]], [other[2], b]], [open + 1, close[open]], deep);
    return U;
  }
  const q = at("?");
  if (q && lang !== "py" && lang !== "go") {
    let n = 0;
    const c = ops.find((o) => o[1] > q[1] && (o[0] === "?" ? (n++, false) : o[0] === ":" && n-- === 0));
    if (c) return either(S, [[q[2], c[1]], [c[2], b]], [a, q[1]], deep);
  }
  const alt = ops.filter((o) => ["or", "||", "??", "?:"].includes(o[0]));
  if (alt.length) return either(S, [...alt.map((o, i) => [i ? alt[i - 1][2] : a, o[1]]), [alt.at(-1)[2], b]], null, deep);
  if (at("and", "&&")) {
    const last = ops.filter((o) => o[0] === "and" || o[0] === "&&").at(-1);
    return lang === "py" || lang === "rb" ? value(S, last[2], b, deep + 1) : U;
  }
  if (at("==", "!=", "===", "!==", "<", ">", "<=", ">=", "<=>", "=~", "!~", "not", "in", "is", "instanceof") || (ops[0]?.[0] === "!" && ops[0][1] === a)) return U;
  const as = at("as");
  if (as) return value(S, a, as[1], deep + 1);
  // name=value and "key" => value as an argument
  const eq = at("=", "=>");
  if (eq) return value(S, eq[2], b, deep + 1);
  const mod = lang === "py" || lang === "rb" ? at("%") : null;
  if (mod && strings.has(a)) return filled(S, value(S, a, mod[1], deep + 1), argsOf(S, mod[2], b), deep);
  const plus = ops.filter((o) => (o[0] === "+" || o[0] === "<<" || (o[0] === "." && lang === "php") || (o[0] === "/" && lang === "py")) && o[1] > a);
  if (plus.length) {
    const out = [];
    let start = a;
    for (const o of [...plus, ["", b, b]]) {
      out.push(...value(S, start, o[1], deep + 1));
      if (o[0] === "/") out.push({ s: "/" });
      start = o[2];
    }
    return out.slice(0, 80);
  }
  if (ops.some((o) => ["*", "-", "/", "%", "|", "&", "^", ">>"].includes(o[0]) && o[1] > a)) return U;
  const r = operand(S, a, b, deep);
  return r.end < b && bare.slice(r.end, b).trim() && !strings.has(a) ? (tainted(r.p) ? r.p : U) : r.p;
}

/** One of several values: the visitor's when one of them is, unless `test` allows only some values. */
function either(S, list, test, deep) {
  const all = list.map(([a, b]) => value(S, a, b, deep + 1));
  const p = all.find(tainted) ?? all.find((x) => x.some((y) => y.u)) ?? all[0];
  if (test && tainted(p)) {
    const keys = tests(S, test[0], test[1]);
    if (p.some((x) => x.t && [...keys].some((k) => under(x.t, k)))) return U;
  }
  return p;
}

const argsOf = (S, a, b) => {
  const k = skip(S.f, a, b);
  const ch = S.f.bare[k];
  return (ch === "(" || ch === "[" || ch === "{") && !S.f.bare.slice(S.f.close[k] + 1, b).trim() ? listAt(S.f, k) : [[a, b]];
};

/** A text with places to fill in ("%s", "{}", "%v", "{0}"), filled in with `args`. */
function filled(S, text, args, deep) {
  if (tainted(text) || text.some((x) => x.u)) return [...text, ...args.flatMap(([a, b]) => value(S, a, b, deep + 1))];
  const t = text.map((x) => x.s).join("");
  const out = [];
  let at = 0;
  let n = 0;
  const named = (name) => args.find(([a, b]) => new RegExp(`^\\s*(?:"|')?${name}(?:"|')?\\s*[=:]`).test(S.f.code.slice(a, b)));
  for (const m of t.matchAll(/%(?:\((\w+)\)|(\d+)\$)?[-+ #0]*\d*(?:\.\d+)?([a-zA-Z])|\{(\w*)(?:[!:,][^{}]*)?\}/g)) {
    out.push({ s: t.slice(at, m.index) });
    at = m.index + m[0].length;
    const key = m[1] ?? m[4];
    let arg = m[2] ? args[m[2] - 1] : !key ? args[n++] : /^\d+$/.test(key) ? args[+key] : named(key);
    // "%(name)s" % {"name": x}: past the name
    if (arg && m[1]) arg = [arg[0] + (/^\s*["']\w+["']\s*:/.exec(S.f.code.slice(...arg))?.[0].length ?? 0), arg[1]];
    // %d is a number, whatever was given
    out.push(...(m[3] === "d" || !arg ? U : value(S, arg[0], arg[1], deep + 1)));
  }
  out.push({ s: t.slice(at) });
  return out;
}

const under = (key, checked) => key === checked || key.startsWith(`${checked}.`);
const isChecked = (S, key) => {
  for (const k of S.checked) if (under(key, k)) return true;
  return false;
};
const lookup = (S, name) => {
  for (let s = S; s; s = s.up) {
    const v = s.env.get(name);
    if (v) return s.top && s !== S && S.f.lang === "php" && !S.top && tainted(v.p) ? null : v;
  }
  return null;
};

/** What a rule on this field of the request (rulesIn) leaves of it: only its kind checked, or only "." and "/" let through. */
const leftBy = (S, key) => {
  const rule = S.rules?.get(key);
  return !rule ? {} : rule === "kind" ? { kind: true } : { only: rule };
};

/** `one` value taken out of a request by its name. */
function keyed(S, x, key) {
  if (key === null || key === undefined) return [{ ...x, obj: x.obj }];
  const next = { ...x, t: `${x.t}.${key}`, obj: false };
  if (x.type) {
    const field = fieldOf(S, x.type, key);
    if (!field || field.clean) return U;
    next.type = field.type;
    next.obj = !!field.type;
    next.url = field.url;
  }
  if (S.rules?.get(key) === "all") return U;
  Object.assign(next, leftBy(S, key));
  if (x.how === "lambda") {
    const how = { queryStringParameters: "query", multiValueQueryStringParameters: "query", rawQueryString: "query", pathParameters: "path", body: "body", headers: "header" }[key];
    return how ? [{ ...next, how, seg: how === "path", obj: true }] : U;
  }
  return [next];
}

/** The operand that starts at `i`, with what follows it (".get(...)", "[0]"): { p, end, touch, last, lastArgs, root }. */
function operand(S, i, to, deep = 0) {
  const { f } = S;
  const { bare, close, strings, lang } = f;
  let k = skip(f, i, to);
  const st = { p: U, end: to, touch: [], last: null, lastArgs: null, root: null };
  for (let go = 0; go < 6; go++) {
    const m = (lang === "rb" ? /(?:not|new)\b\s*|[&*~+-]+\s*/y : /(?:await|new|yield|return|clone|throw|not|suspend)\b\s*|[&*@~+-](?![\w]*["'])\s*|\.\.\.\s*/y);
    m.lastIndex = k;
    const x = m.exec(bare);
    if (!x || !x[0] || strings.has(k)) break;
    k += x[0].length;
  }
  if (k >= to) return { ...st, p: [] };
  const s = strings.get(k);
  if (s) {
    const read = (y) => y.parts.flatMap((x) => (x.s !== undefined ? [{ s: x.s }] : value(S, x.from, x.to, deep + 1)));
    st.p = read(s);
    k = s.end;
    // "one" "two" is one text in Python
    for (let next = skip(f, k, to); lang === "py" && next < to && strings.has(next); next = skip(f, k, to)) {
      const y = strings.get(next);
      st.p.push(...read(y));
      k = y.end;
    }
    if (!st.p.length) st.p = [{ s: "" }];
  } else if (OPEN.test(bare[k])) {
    const shut = close[k];
    if (!shut || shut > to) return st;
    const inner = bare.slice(k + 1, shut).trim();
    if (bare[k] === "(" && (lang === "php" || lang === "java" || lang === "cs") && /^\??[A-Za-z_][\w.<>[\]?]*$/.test(inner) && /^\s*(?:[\w$("']|@)/.test(bare.slice(shut + 1, to))) {
      // a cast: (int)$id is a number, (String) x is x
      const r = operand(S, shut + 1, to, deep + 1);
      return CLEAN_TYPE.test(inner) || /^(?:array|object)$/.test(inner) ? { ...r, p: U } : r;
    }
    if (lang === "go" && bare[k] === "[") {
      const m = /\[\]\s*(byte|rune|string|any|interface\{\})\s*([({])/y;
      m.lastIndex = k;
      const g = m.exec(bare);
      if (!g) return st;
      const open = k + g[0].length - 1;
      st.p = items(S, open, deep);
      k = close[open] + 1;
    } else {
      const map = bare[k] === "{" ? lang !== "rb" || /=>|\w:\s/.test(inner) : bare[k] === "[" && /=>/.test(inner);
      // a set or a dict: which value is taken out of it later is not followed
      if (map) st.p = U;
      else if (bare[k] === "(" && listAt(f, k).length < 2) st.p = value(S, k + 1, shut, deep + 1);
      else st.p = items(S, k, deep);
      k = shut + 1;
    }
  } else if (/\d/.test(bare[k])) {
    const m = /[\w.]+/y;
    m.lastIndex = k;
    st.p = [{ s: m.exec(bare)[0] }];
    return { ...st, end: m.lastIndex };
  } else {
    let w = wordAt(f, k);
    if (!w) return st;
    const src = source(S, k, to, w);
    if (src) {
      st.p = src.p;
      st.root = w;
      k = src.end;
    } else {
      let next = k + w.length;
      // self.name, this.name, $this->name are names of their own
      if (/^(?:self|this|\$this|cls)$/.test(w)) {
        const m = /\s*(?:\??\.|->|::)\s*(\w+)(?!\w*\s*\()/y;
        m.lastIndex = next;
        const x = m.exec(bare);
        if (x) (w = `${w}.${x[1]}`), (next = m.lastIndex);
      }
      const known = lookup(S, w);
      if (known) {
        st.p = known.p;
        st.root = w;
        k = next;
      } else {
        // a function by its whole name: os.path.join(, fmt.Sprintf(, Path.Combine(
        let full = w;
        for (;;) {
          const m = /\s*(?:\.|->|::)\s*([A-Za-z_]\w*)/y;
          m.lastIndex = next;
          const x = m.exec(bare);
          if (!x || m.lastIndex > to || (lang === "php" && /^\s*\./.test(x[0]))) break;
          const g = /<[\w<>,?. [\]]{1,80}>(?=\s*\()/y;
          g.lastIndex = m.lastIndex;
          full += `.${x[1]}`;
          next = m.lastIndex;
          if (/^\s*\(/.test(bare.slice(next, next + 4)) || g.exec(bare)) break;
        }
        const g = /<[\w<>,?. [\]]{1,80}>(?=\s*\()/y;
        g.lastIndex = next;
        if (lang !== "py" && lang !== "php" && lang !== "rb") next += g.exec(bare)?.[0].length ?? 0;
        const open = skip(f, next, to);
        if (bare[open] === "(" && close[open] && close[open] < to + 1) {
          st.p = called(S, full, open, deep);
          st.root = full;
          if (!tainted(st.p)) (st.last = full), (st.lastArgs = [open, close[open]]);
          k = close[open] + 1;
        } else if ((lang === "java" || lang === "cs") && /^\[\s*\]\s*\{/.test(bare.slice(next, next + 12))) {
          // new String[] {"sh", "-c", x}
          const list = bare.indexOf("{", next);
          st.p = items(S, list, deep);
          k = close[list] + 1;
        } else {
          // a name nobody set here: a setting, an import, a parameter
          st.p = /^(?:None|null|nil|NULL|undefined|true|false|True|False)$/.test(full) ? [{ s: "" }] : [{ u: true, id: full.split(".").at(-1) }];
          st.root = full;
          k = next;
        }
      }
    }
  }
  return after(S, st, k, to, deep);
}

const items = (S, open, deep) => listAt(S.f, open).flatMap(([a, b], i) => (i ? [SEP, ...value(S, a, b, deep + 1)] : value(S, a, b, deep + 1)));

/** What a function whose name is known gives back; anything else is not the visitor's. */
function called(S, full, open, deep) {
  const { f } = S;
  const name = full.replaceAll("\\", "");
  const two = name.split(".").slice(-2).join(".");
  const is = (set) => set.has(name) || (name !== two && set.has(two));
  const args = listAt(f, open);
  const at = (i) => (args[i] ? value(S, args[i][0], args[i][1], deep + 1) : []);
  if (is(JOIN)) {
    const list = args.map((_, i) => at(i));
    // File.expand_path(name, folder)
    if (/expand_path$/.test(name)) list.reverse();
    return list.flatMap((p, i) => (i ? [{ s: "/" }, ...p] : p));
  }
  if (is(LAST)) {
    const p = at(args.length - 1);
    return tainted(p) ? p : U;
  }
  if (is(FORMAT)) return args.length ? filled(S, at(0), args.slice(1), deep) : U;
  if (is(SAME)) {
    if (/^(?:implode|join|strings\.Join|string\.Join|String\.Join|explode)$/.test(name)) return /^(?:implode|join|explode|string\.Join|String\.Join)$/.test(name) ? at(1) : at(0);
    return args.flatMap((_, i) => (i ? [SEP, ...at(i)] : at(i)));
  }
  // Rails.root.join("files", params[:name])
  if (f.lang === "rb" && /(?:root|path|dir|public)\w*\.join$/i.test(name)) return [{ u: true, id: "root" }, ...args.flatMap((_, i) => [{ s: "/" }, ...at(i)])];
  if (f.lang === "php") {
    // the ending of a file's name is still the visitor's, and so is an address that was only checked to be one
    if (name === "pathinfo" || name === "basename") return at(0).map((x) => (x.t ? { ...x, base: true } : x));
    if (name === "filter_var" && /FILTER_VALIDATE_URL|FILTER_SANITIZE_URL|FILTER_DEFAULT/.test(f.code.slice(open, f.close[open]))) return at(0).map((x) => (x.t ? { ...x, url: true } : x));
    if (name === "file_get_contents" && /^\s*["']php:\/\/input["']/.test(f.code.slice(open + 1, open + 40))) return [{ t: "php://input", how: "body", obj: true, at: open }];
  }
  return U;
}

/** What follows an operand: attributes, methods, indexes. */
function after(S, st, k, to, deep) {
  const { f } = S;
  const { bare, close, lang } = f;
  for (;;) {
    let j = k;
    while (j < to && /\s/.test(bare[j])) j++;
    if (j >= to) break;
    if (j > k && !(bare[j] === "." || bare.startsWith("->", j) || bare.startsWith("?.", j) || bare.startsWith("&.", j) || bare.startsWith("?->", j))) break;
    const m = lang === "php" ? /(?:\?->|->|::)\s*(\$?\w+)/y : lang === "rb" ? /(?:&\.|\.|::)\s*([A-Za-z_]\w*[?!]?)/y : /(?:\?\.|!!\.|!\.|\.|::)\s*([A-Za-z_]\w*)/y;
    m.lastIndex = j;
    const x = m.exec(bare);
    if (x) {
      const name = x[1];
      let next = m.lastIndex;
      const g = /<[\w<>,?. [\]]{1,80}>(?=\s*\()/y;
      g.lastIndex = next;
      if (lang === "java" || lang === "cs" || lang === "kt") next += g.exec(bare)?.[0].length ?? 0;
      const open = next < to && bare[next] === "(" ? next : -1;
      if (open >= 0 && close[open]) {
        method(S, st, name, open, deep);
        k = close[open] + 1;
      } else {
        attribute(S, st, name);
        k = m.lastIndex;
      }
    } else if (bare[j] === "[" || bare.startsWith("?[", j)) {
      const open = bare[j] === "[" ? j : j + 1;
      const shut = close[open];
      if (!shut) break;
      index(S, st, open + 1, shut);
      k = shut + 1;
    } else if (bare[j] === "(" && j === k && close[j]) {
      if (!st.p[0]?.call) st.p = tainted(st.p) && st.p.length === 1 ? st.p : U;
      k = close[j] + 1;
    } else if (bare[j] === "!" && /^!+\s*(?:[.;,)\]]|$)/.test(bare.slice(j, Math.min(to, j + 6)))) k = j + (bare[j + 1] === "!" ? 2 : 1);
    else break;
  }
  st.end = k;
  return st;
}

const lose = (st, name, args = null) => {
  st.touch.push(...keysOf(st.p));
  st.last = name;
  st.lastArgs = args;
  st.p = U;
};

function attribute(S, st, name) {
  const { lang } = S.f;
  if (!tainted(st.p)) {
    if (st.p.length === 1 && st.p[0].u) st.p = [{ u: true, id: name }];
    st.last = name;
    return;
  }
  const one = st.p.length === 1 ? st.p[0] : null;
  if (COUNT.test(name)) return lose(st, name);
  if (one?.how === "file" && !one.name) {
    st.p = [{ ...one, obj: false, name: /^(?:filename|FileName|Filename|name|getOriginalFilename|original_filename)$/.test(name) }];
    return;
  }
  if (lang === "rb") return KEEP.has(name) ? undefined : lose(st, name);
  if (one?.obj) st.p = keyed(S, one, name);
  else if (one && !KEEP.has(name) && !/^(?:value|text|Value|data|url|href)$/.test(name)) lose(st, name);
}

function index(S, st, a, b) {
  if (!tainted(st.p)) {
    const key = literal(S.f, a, b);
    if (st.p.length === 1 && st.p[0].u) st.p = [{ u: true, id: key ?? "" }];
    return;
  }
  const one = st.p.length === 1 ? st.p[0] : null;
  if (!one) return;
  const t = S.f.code.slice(a, b).trim();
  const key = literal(S.f, a, b) ?? (/^[A-Za-z_]\w*$/.test(t) && S.f.lang === "php" ? t : null);
  if (one.how === "file" && S.f.lang === "php" && one.key) {
    // $_FILES["photo"]["name"]: PHP has already taken the folders off it
    st.p = key === "name" ? [{ ...one, name: true, obj: false }] : U;
    return;
  }
  if (one.how === "server") {
    const how = /^HTTP_/.test(key ?? "") ? "header" : /^(?:QUERY_STRING|REQUEST_URI)$/.test(key ?? "") ? "address" : /^(?:PHP_SELF|PATH_INFO)$/.test(key ?? "") ? "self" : null;
    st.p = how ? [{ ...one, t: `${one.t}.${key}`, how, obj: false }] : U;
    return;
  }
  st.p = key === null ? [{ ...one }] : keyed(S, one, key);
  if (one.how === "file" && key !== null) st.p = st.p.map((x) => (x.t ? { ...x, key: true, obj: true } : x));
}

const NUMBER_ARG = /\b(?:type|cast)\s*[=:]\s*(?:int|float|bool|uuid\.UUID|UUID|Integer|Float)\b/;
const CUTS = /['"\\/.<>;`|&]/;
function method(S, st, name, open, deep) {
  const { f } = S;
  const args = listAt(f, open);
  const at = (i) => (args[i] ? value(S, args[i][0], args[i][1], deep + 1) : []);
  const range = [open, f.close[open]];
  if (!tainted(st.p)) {
    if (name === "format" || name === "formatted") st.p = st.p.every((x) => x.s !== undefined) ? filled(S, st.p, args, deep) : U;
    else if (name === "join" && f.lang === "py") st.p = at(0);
    else if (/^(?:join|joinpath|resolve|Combine|resolveSibling)$/.test(name) && (f.lang !== "rb" || /root|path|dir|public/i.test(`${st.p[0]?.id ?? ""} ${st.last ?? ""}`))) st.p = [...st.p, ...args.flatMap((_, i) => [{ s: "/" }, ...at(i)])];
    else if (/^(?:append|Append|AppendFormat|concat|Concat|plus)$/.test(name)) st.p = [...st.p, ...args.flatMap((_, i) => at(i))].slice(0, 80);
    else if (/^(?:decode|DecodeString|GetBytes|GetString|readTree|readValue|fromJson|parse|parseText)$/.test(name)) {
      const p = args.flatMap((_, i) => at(i));
      st.p = tainted(p) ? p.filter((x) => x.t).slice(0, 1) : U;
    } else if (KEEP.has(name) && st.p.some((x) => x.s !== undefined)) return;
    else st.p = [{ u: true, id: name }];
    st.last = name;
    st.lastArgs = range;
    return;
  }
  const one = st.p.length === 1 ? st.p[0] : null;
  const text = f.code.slice(open + 1, range[1]);
  if (COUNT.test(name)) return lose(st, name, range);
  if (one?.how === "file" && /^(?:getOriginalFilename|getSubmittedFileName|getClientOriginalName|getClientOriginalExtension)$/.test(name)) return void (st.p = [{ ...one, name: true, obj: false }]);
  if (one?.how === "file" && /^(?:hashName|store|extension|guessExtension|save|move|storeAs|transferTo)$/.test(name)) return lose(st, name, range);
  if (NUMBER_ARG.test(text)) return lose(st, name, range);
  if (one && KEYED.has(name) && (one.obj || one.type)) {
    st.p = keyed(S, one, args[0] ? literal(f, args[0][0], args[0][1]) : null);
    return;
  }
  if (name === "format") return void (st.p = filled(S, st.p, args, deep));
  if (/^(?:resolve|joinpath|join)$/.test(name) && args.length && f.lang !== "rb") return void (st.p = [...st.p, ...args.flatMap((_, i) => [{ s: "/" }, ...at(i)])]);
  if (/^(?:append|concat|plus)$/.test(name)) return void (st.p = [...st.p, ...args.flatMap((_, i) => at(i))].slice(0, 80));
  // taking quotes, dots or slashes out is somebody's own way of cleaning it
  if (/^(?:replace|replaceAll|Replace|replaceFirst|gsub|sub|tr|delete|translate)$/.test(name)) return CUTS.test(text.replace(/^\s*["'/]|["'/]\s*(?:,|$)/g, "")) || !/^\s*["']/.test(text) ? lose(st, name, range) : undefined;
  if (one?.obj && (f.lang === "java" || f.lang === "kt") && /^(?:get|is)[A-Z]/.test(name) && !args.length) return void (st.p = keyed(S, one, name.replace(/^(?:get|is)/, "").replace(/^./, (c) => c.toLowerCase())));
  if (one?.obj && f.lang === "java" && one.type && !args.length) return void (st.p = keyed(S, one, name));
  if (KEEP.has(name) || (one?.obj && KEYED.has(name))) return;
  lose(st, name, range);
}

// ------------------------------------------------------------------------------------- what a visitor sent

const PY_WEB = /^[ \t]*(?:from|import)\s+(?:flask|quart|django|rest_framework|ninja|fastapi|starlette|aiohttp|bottle|sanic|tornado|falcon|pyramid|litestar|robyn|azure\.functions|flask_\w+)\b/m;
const PY_ROUTE = /@\s*[\w.]+\.(route|get|post|put|patch|delete|websocket|api_route)\s*\(/;
const JAVA_FROM = /@(RequestParam|PathVariable|RequestBody|RequestHeader|CookieValue|ModelAttribute|RequestPart|QueryParam|PathParam|FormParam|HeaderParam|QueryValue|Body|Part|FormDataParam)\b/;
const HOW = { args: "query", GET: "query", query_params: "query", query: "query", QUERY: "query", values: "query", form: "body", POST: "body", PUT: "body", json: "body", get_json: "body", data: "body", get_data: "body", body: "body", post: "body", text: "body", stream: "body", forms: "body", files: "file", FILES: "file", cookies: "cookie", COOKIES: "cookie", headers: "header", META: "header", path_params: "path", match_info: "path", view_args: "path", rel_url: "query" };
const seg = (how) => how === "path";

/** What stands at `k` when it is the request, or a value of it: { p, end }, or null. */
function source(S, k, to, w) {
  const { f } = S;
  const { bare, code, close, lang } = f;
  const next = k + w.length;
  const piece = (t, how, end, o = {}) => ({ p: [{ t, how, seg: seg(how), obj: true, at: k, ...o }], end });
  const read = (re, at = next) => {
    re.lastIndex = at;
    return re.exec(bare);
  };
  const first = (open) => {
    const a = listAt(f, open)[0];
    return a ? literal(f, a[0], a[1]) : null;
  };
  if (lang === "py") {
    if (!f.web) return null;
    let at = next;
    if (w === "self") {
      const m = read(/\.request\b/y);
      const g = m ? null : read(/\.(get_argument|get_query_argument|get_body_argument|get_arguments|get_cookie)\s*(?=\()/y);
      if (g) {
        const open = g.index + g[0].length;
        return close[open] ? { p: [{ t: `argument.${first(open)}`, how: /body/.test(g[1]) ? "body" : /cookie/.test(g[1]) ? "cookie" : "query", at: k }], end: close[open] + 1 } : null;
      }
      if (!m) return null;
      at = m.index + m[0].length;
    } else if (w === "flask") {
      const m = read(/\.request\b/y);
      if (!m) return null;
      at = m.index + m[0].length;
    } else if (!/^(?:request|req|info\.context)$/.test(w) || lookup(S, w)) return null;
    const m = read(/\s*\.\s*(args|form|values|json|get_json|data|get_data|files|cookies|headers|GET|POST|PUT|FILES|COOKIES|META|body|query_params|path_params|query|forms|match_info|rel_url|view_args|post|text|stream)\b/y, at);
    return m ? piece(`request.${m[1]}`, HOW[m[1]], m.index + m[0].length) : null;
  }
  if (lang === "php") {
    const m = /^\$_(GET|POST|REQUEST|COOKIE|FILES|SERVER)$/.exec(w);
    if (m) return piece(w, { GET: "query", POST: "body", REQUEST: "query", COOKIE: "cookie", FILES: "file", SERVER: "server" }[m[1]], next);
    if (w === "filter_input") {
      const open = skip(f, next, to);
      if (bare[open] !== "(" || !close[open]) return null;
      const args = listAt(f, open).map(([a, b]) => code.slice(a, b).trim());
      const how = { INPUT_GET: "query", INPUT_POST: "body", INPUT_COOKIE: "cookie", INPUT_SERVER: "header" }[args[0]];
      const ok = how && (!args[2] || /FILTER_(?:DEFAULT|UNSAFE_RAW|VALIDATE_URL|SANITIZE_URL)/.test(args[2]));
      return ok ? { p: [{ t: `input.${args[1]?.replace(/["']/g, "")}`, how, at: k, url: /URL/.test(args[2] ?? "") }], end: close[open] + 1 } : null;
    }
    let at = -1;
    if (w === "request") {
      const open = skip(f, next, to);
      if (bare[open] !== "(" || !close[open]) return null;
      at = close[open] + 1;
      if (bare.slice(open + 1, close[open]).trim()) return { p: [{ t: `request.${first(open)}`, how: "query", at: k }], end: at };
    } else if (S.requests.has(w)) at = next;
    else if (w === "$this") {
      const m2 = f.web && read(/->request\b(?!\s*\()/y);
      if (m2) at = m2.index + m2[0].length;
      // CodeIgniter: $this->input->get("q"), and get("q", TRUE), which takes the scripts out
      const ci = m2 ? null : read(/->input->(get|post|get_post|post_get|cookie)\s*(?=\()/y);
      const open = ci ? ci.index + ci[0].length : -1;
      if (ci && close[open]) {
        const args = listAt(f, open);
        const how = { post: "body", cookie: "cookie" }[ci[1]] ?? "query";
        return { p: [{ t: `input.${first(open) ?? "*"}`, how, obj: !args.length, escaped: !!args[1] && /true/i.test(code.slice(...args[1])), at: k }], end: close[open] + 1 };
      }
    } else if (w === "Yii") {
      const m2 = read(/::\$app->request\b/y);
      if (m2) at = m2.index + m2[0].length;
    } else if (w === "Request" || w === "Input") {
      const m2 = read(/::(?:input|get|query|post)\s*(?=\()/y);
      const open = m2 ? m2.index + m2[0].length : -1;
      return m2 && close[open] ? { p: [{ t: `request.${first(open)}`, how: "query", at: k }], end: close[open] + 1 } : null;
    }
    if (at < 0) return null;
    const x = read(/\s*->\s*(\w+)\s*(\(?)/y, at);
    if (!x) return null;
    const open = x.index + x[0].length - 1;
    if (x[2]) {
      if (!close[open]) return null;
      const end = close[open] + 1;
      const how = { input: "query", get: "query", query: "query", post: "body", json: "body", all: "query", only: "query", except: "query", route: "path", file: "file", header: "header", cookie: "cookie", string: "query", str: "query", getContent: "body", getQueryParams: "query", getParsedBody: "body", validated: "query", safe: "query", validate: "query", getUploadedFiles: "file", getGet: "query", getPost: "body", getPostGet: "query", getGetPost: "query", getVar: "query", getJSON: "body", getCookie: "cookie", getQuery: "query", getData: "body" }[x[1]];
      if (!how) return { p: U, end };
      const key = /^(?:all|only|except|validate|validated|safe|getContent)$/.test(x[1]) ? null : first(open);
      if (key && S.rules?.get(key) === "all") return { p: U, end };
      const one = { ...leftBy(S, key), t: key ? `request.${key}` : "request", how, seg: seg(how), obj: !key || how === "file", at: k };
      return { p: [one], end };
    }
    if (/^(?:query|request|headers|cookies|files|attributes|server|session)$/.test(x[1])) {
      const how = { query: "query", request: "body", headers: "header", cookies: "cookie", files: "file" }[x[1]];
      return how ? piece("request", how, x.index + x[0].trimEnd().length) : null;
    }
    return S.rules?.get(x[1]) === "all" ? { p: U, end: x.index + x[0].length } : { p: [{ ...leftBy(S, x[1]), t: `request.${x[1]}`, how: "query", at: k }], end: x.index + x[0].trimEnd().length };
  }
  if (lang === "rb") {
    if (!f.web) return null;
    if (w === "params" || w === "cookies") return lookup(S, w) || S.scope.params.some((p) => p.name === w) ? null : piece(w, w === "params" ? "query" : "cookie", next);
    if (w === "request") {
      const m = read(/\.(query_parameters|request_parameters|raw_post|body|GET|POST|params|headers|env|user_agent)\b/y);
      return m ? piece(`request.${m[1]}`, /^(?:headers|env|user_agent)$/.test(m[1]) ? "header" : /^(?:GET|query_parameters|params)$/.test(m[1]) ? "query" : "body", m.index + m[0].length) : null;
    }
    return null;
  }
  if (lang === "go") {
    const kind = S.requests.get(w);
    const named = (v) => {
      const open = v.index + v[0].length;
      const how = { FormValue: "query", PostFormValue: "body", PathValue: "path" }[v[1]];
      return close[open] ? { p: [{ t: `r.${first(open) ?? "*"}`, how, seg: seg(how), obj: false, at: k }], end: close[open] + 1 } : null;
    };
    if (kind === "http") {
      const v = read(/\.(FormValue|PostFormValue|PathValue)\s*(?=\()/y);
      if (v) return named(v);
      const m = read(/\.(URL\.Query\(\)|URL\.RawQuery|Form\b|PostForm\b|MultipartForm\b|Header\b|Body\b)/y);
      if (!m) return null;
      const how = { U: "query", H: "header", B: "body", M: "file" }[m[1][0]] ?? (/^Post/.test(m[1]) ? "body" : "query");
      return piece(`r.${m[1].replace(/\W.*/, "")}`, how, m.index + m[0].length);
    }
    if (kind === "ctx") {
      const m = read(/\.(Query|DefaultQuery|GetQuery|QueryArray|QueryParam|QueryParams|Queries|Param|Params|PostForm|DefaultPostForm|GetPostForm|FormValue|GetHeader|Get|Cookie|Cookies|GetRawData|Body|BodyRaw|FormFile|MultipartForm)\s*(?=\()/y);
      if (m) {
        const open = m.index + m[0].length;
        if (!close[open]) return null;
        const how = /^Params?$/.test(m[1]) ? "path" : /Cookie/.test(m[1]) ? "cookie" : /^Get(?:Header)?$/.test(m[1]) ? "header" : /File|Multipart/.test(m[1]) ? "file" : /Quer/.test(m[1]) ? "query" : "body";
        const key = first(open);
        // gin's Get is a value the app itself put there
        if (m[1] === "Get" && !says(f, /fiber/)) return { p: U, end: close[open] + 1 };
        return { p: [{ t: `c.${m[1]}.${key ?? "*"}`, how, seg: seg(how) && !/^\*/.test(key ?? ""), obj: key === null || how === "file", at: k }], end: close[open] + 1 };
      }
      const v = read(/\.Request(?:\(\))?\.(FormValue|PostFormValue|PathValue)\s*(?=\()/y);
      if (v) return named(v);
      const r = read(/\.Request(?:\(\))?\.(URL\.Query\(\)|Header|Body|Form|PostForm)/y);
      return r ? piece(`r.${r[1].replace(/\W.*/, "")}`, /^Head/.test(r[1]) ? "header" : /^(?:Body|Post)/.test(r[1]) ? "body" : "query", r.index + r[0].length) : null;
    }
    if (w === "mux" || w === "chi") {
      const m = read(/\.(?:Vars|URLParam)\s*(?=\()/y);
      const open = m ? m.index + m[0].length : -1;
      if (!m || !close[open]) return null;
      const args = listAt(f, open);
      return { p: [{ t: `path${args[1] ? `.${literal(f, ...args[1])}` : ""}`, how: "path", seg: true, obj: !args[1], at: k }], end: close[open] + 1 };
    }
    return null;
  }
  if (lang === "cs") {
    let at = -1;
    if (w === "Request" && !lookup(S, w)) at = next;
    else if (w === "HttpContext" || S.requests.get(w) === "http") {
      const m = read(/\.Request\b/y);
      at = m ? m.index + m[0].length : S.requests.get(w) === "http" ? next : -1;
    }
    if (at < 0) return null;
    const m = read(/\s*\.\s*(Query|Form|Headers|Cookies|Body|QueryString|RouteValues|Params|Files|ReadFormAsync|InputStream)\b(?:\s*\(\s*\))?/y, at);
    if (m) return piece(`Request.${m[1]}`, { Query: "query", QueryString: "query", Params: "query", Form: "body", ReadFormAsync: "body", Body: "body", InputStream: "body", Headers: "header", Cookies: "cookie", RouteValues: "path", Files: "file" }[m[1]], m.index + m[0].length);
    return w === "Request" && bare[at] === "[" ? piece("Request", "query", at) : null;
  }
  // Java and Kotlin
  if (/^(?:request|req|httpRequest|servletRequest|httpServletRequest)$/.test(w) && (S.requests.has(w) || says(f, /HttpServletRequest|ServerHttpRequest/))) {
    const m = read(/\s*\.\s*(getParameterValues|getParameterMap|getParameter|getHeader|getQueryString|getCookies|getInputStream|getReader|getPart|getPathInfo|parameterMap|queryString|inputStream|reader|cookies)\b\s*(\(?)/y);
    if (!m) return null;
    const open = m.index + m[0].length - 1;
    const end = m[2] ? close[open] + 1 : m.index + m[0].trimEnd().length;
    const how = /Header/.test(m[1]) ? "header" : /ookies/.test(m[1]) ? "cookie" : /nputStream|eader/.test(m[1]) ? "body" : m[1] === "getPart" ? "file" : "query";
    const key = m[2] ? first(open) : null;
    return { p: [{ t: `request.${key ?? m[1]}`, how, obj: key === null || how === "file", at: k }], end };
  }
  if (lang === "kt" && w === "call" && says(f, /ktor/)) {
    const m = read(/\.(parameters|request\.queryParameters|request\.headers|request\.cookies|receiveText|receiveParameters|receiveMultipart|receive)\b(?:<[\w<>,.? ]{1,60}>)?(?:\s*\(\s*\))?/y);
    return m ? piece(`call.${m[1]}`, /^par/.test(m[1]) ? "path" : /query/.test(m[1]) ? "query" : /head/.test(m[1]) ? "header" : /cook/.test(m[1]) ? "cookie" : "body", m.index + m[0].length) : null;
  }
  return null;
}

/** What a function's own parameters hold when a framework calls it with the visitor's words: Map(name -> pieces). */
function given(R, f, s) {
  const out = new Map();
  const put = (p, t) => out.set(p.name, [{ obj: false, at: s.at, t: p.name, ...t, seg: t.seg ?? seg(t.how) }]);
  const cls = s.cls;
  if (f.lang === "py") {
    if (s.params.length >= 2 && /handler/i.test(s.name) && s.params[0].name === "event" && s.params[1].name === "context") put(s.params[0], { t: "event", how: "lambda", obj: true });
    const route = PY_ROUTE.exec(s.head);
    if (!route) return out;
    const path = /["']([^"']*)["']/.exec(s.head.slice(route.index))?.[1] ?? "";
    const flask = new Map([...path.matchAll(/<(?:(\w+)(?:\([^)]*\))?:)?(\w+)>/g)].map((m) => [m[2], m[1] ?? "string"]));
    const curly = new Map([...path.matchAll(/\{(\w+)(?::(\w+))?\}/g)].map((m) => [m[1], m[2] ?? ""]));
    // FastAPI hands every parameter of a route to the visitor, but for what Depends makes
    const fast = !flask.size && (curly.size || says(f, /\bfastapi\b|\bAPIRouter\b/));
    for (const p of s.params) {
      const { name, type } = p;
      const def = ` ${p.def}`;
      if (flask.has(name)) {
        const kind = flask.get(name);
        if (kind === "string" || kind === "path") put(p, { how: "path", seg: kind !== "path" });
        continue;
      }
      if (!fast || /^\*/.test(name) || /\b(?:Depends|Security)\b/.test(def + type)) continue;
      const plain = type.replace(/\s*\|\s*None\b|\bNone\s*\|\s*/g, "").replace(/^(?:Optional|Annotated)\[\s*([\s\S]*?)\s*(?:,[\s\S]*)?\]$/, "$1").replace(/^["']|["']$/g, "").trim();
      if (/\b(?:pattern|regex)\s*=|\bLiteral\b/.test(def + type)) continue;
      const how = curly.has(name) ? "path" : /\bUploadFile\b|\bFile\s*\(/.test(type + def) ? "file" : /\bHeader\s*\(/.test(type + def) ? "header" : /\bCookie\s*\(/.test(type + def) ? "cookie" : /\b(?:Form|Body)\s*\(/.test(type + def) ? "body" : "query";
      if (how === "file") put(p, { how, obj: /UploadFile/.test(type) });
      else if (CLEAN_TYPE.test(plain)) continue;
      else if (/^(?:pydantic\.)?(?:Any|Http|AnyHttp)Url$/.test(plain)) put(p, { how, url: true });
      else if (!plain || TEXT_TYPE.test(plain)) put(p, { how, seg: how === "path" && curly.get(name) !== "path", obj: /^(?:dict|Dict|Mapping|Any|list|List)/.test(plain) });
      else {
        const type2 = plain.replace(/^(?:list|List|Sequence)\[\s*|\]$/g, "").split(".").at(-1);
        const k = classesOf(R, "py").get(type2);
        if (k && !k.fixed) put(p, { how: "body", obj: true, type: type2 });
      }
    }
    return out;
  }
  if (f.lang === "php") {
    const route = /Route::\w+\s*\(|->(?:get|post|put|patch|delete|any)\s*\(/.test(s.head);
    if (!route && !(cls && /Controller\b/.test(cls.head) && /\bpublic\b/.test(s.head) && !/\bstatic\b/.test(s.head) && !/^__/.test(s.name))) return out;
    for (const p of s.params) if (!p.type || /^\??string$/.test(p.type)) put(p, { how: "path" });
    return out;
  }
  if (f.lang === "java" || f.lang === "kt") {
    for (const p of s.params) {
      const m = JAVA_FROM.exec(p.raw);
      const file = /^(?:Multipart|Commons)\w*File\b|^(?:List<)?MultipartFile|^FilePart\b/.test(p.type);
      if (!m && !file) continue;
      const how = file ? "file" : { PathVariable: "path", PathParam: "path", RequestBody: "body", Body: "body", ModelAttribute: "body", FormParam: "body", RequestPart: "body", FormDataParam: "body", Part: "body", RequestHeader: "header", HeaderParam: "header", CookieValue: "cookie" }[m[1]] ?? "query";
      const plain = p.type.replace(/^Optional<(.*)>$/, "$1").replace(/\?$/, "").trim();
      if (!file && (CLEAN_TYPE.test(plain) || /@Pattern\b/.test(p.raw))) continue;
      const k = TEXT_TYPE.test(plain) || file ? null : classesOf(R, f.lang).get(plain.split(".").at(-1));
      if (!file && !k && !TEXT_TYPE.test(plain) && !/^(?:byte\[\]|ByteArray|InputStream|Resource)$/.test(plain)) continue;
      if (k?.fixed) continue;
      put(p, { how, obj: file || !/^String\b/.test(plain), type: k ? plain.split(".").at(-1) : undefined });
    }
    return out;
  }
  if (f.lang === "cs") {
    const small = /\[MinimalApi\]/.test(s.head);
    const action = cls && /(?:Controller|ControllerBase|ApiController|PageModel)\b|\[ApiController\]/.test(cls.head) && /\bpublic\b/.test(s.head) && !/\[NonAction\]/.test(s.head);
    if (!small && !action) return out;
    const path = [...`${cls?.head ?? ""} ${s.head}`.matchAll(/\{(\w+)(:?)[^}]*\}/g)].map((m) => m[1].toLowerCase());
    for (const p of s.params) {
      if (/\[From(?:Services|KeyedServices)\]/.test(p.raw)) continue;
      const plain = p.type.replace(/\?$/, "").trim();
      const how = /^IFormFile|^List<IFormFile>|^IFormFileCollection/.test(plain) ? "file" : path.includes(p.name.toLowerCase()) ? "path" : /\[FromHeader/.test(p.raw) ? "header" : /\[From(?:Body|Form)/.test(p.raw) ? "body" : "query";
      if (how === "file") put(p, { how, obj: true });
      else if (/^(?:string|String)$/.test(plain)) put(p, { how });
      else {
        const k = classesOf(R, "cs").get(plain);
        if (k && !k.fixed && !k.service) put(p, { how: "body", obj: true, type: plain });
      }
    }
  }
  return out;
}

/** The classes of a project in one language, for what type a field is: Map(name -> { fields, bases, fixed, service }). */
function classesOf(R, lang) {
  if (R.classes.has(lang)) return R.classes.get(lang);
  const all = new Map();
  R.classes.set(lang, all);
  const field = (o, name, type, checked) => {
    const t = type.replace(/\s*\|\s*None\b|\bNone\s*\|\s*/g, "").trim();
    o.fields.set(name, { type: t.replace(/^(?:Optional|List|list|Sequence)\[\s*|\]$|\?$|^(?:List|Set)<|>$/g, "").split(".").at(-1).trim(), clean: checked || CLEAN_TYPE.test(t), url: /Url$/.test(t) });
  };
  for (const [p, text] of R.files) {
    if (langOf(p) !== lang || !/\bclass\b|\brecord\b|\benum\b|\bstruct\b/.test(text)) continue;
    if (lang === "py") {
      for (const m of text.matchAll(/^class[ \t]+(\w+)[ \t]*(?:\(([^)\n]*)\))?[ \t]*:/gm)) {
        const o = { fields: new Map(), bases: (m[2] ?? "").split(",").map((x) => x.trim().split(".").at(-1)), fixed: /\bEnum\b|IntEnum|StrEnum/.test(m[2] ?? "") };
        const start = m.index + m[0].length;
        const end = /\n(?=[^\s#])/g;
        end.lastIndex = start;
        const body = text.slice(start, end.exec(text)?.index ?? undefined);
        const checked = new Set([...body.matchAll(/@(?:field_)?validator\s*\(([^)]*)\)/g)].flatMap((x) => [...x[1].matchAll(/["'](\w+)["']/g)].map((y) => y[1])));
        for (const x of body.matchAll(/^[ \t]+(\w+)[ \t]*:[ \t]*([^=\n#]+?)[ \t]*(?:=[ \t]*([^\n]*))?$/gm)) field(o, x[1], x[2], checked.has(x[1]) || /\b(?:pattern|regex)\s*=|\bLiteral\b/.test(x[2] + (x[3] ?? "")));
        if (!all.has(m[1])) all.set(m[1], o);
      }
    } else {
      for (const m of text.matchAll(/\b(class|record|enum(?:[ \t]+class)?|struct)[ \t]+(\w+)([^\n{;]*)/g)) {
        const o = { fields: new Map(), bases: [...m[3].matchAll(/(?:extends|:|,)\s*(\w+)/g)].map((x) => x[1]), fixed: /^enum/.test(m[1]), service: /(?:Service|Repository|Context|Client|Manager|Factory|Logger)$/.test(m[2]) };
        const at = m.index + m[0].length;
        // record Search(String name, int page), data class Search(val name: String)
        const open = m[3].indexOf("(");
        if (open >= 0) for (const x of text.slice(m.index + m[0].length - m[3].length + open, at + 1200).split(/\)\s*(?:[{:;]|implements|$)/, 1)[0].split(",")) {
          const y = lang === "kt" ? /(\w+)\s*:\s*([\w<>.?]+)/.exec(x) : /([\w<>.?[\]]+)\s+(\w+)\s*$/.exec(x);
          if (y) field(o, lang === "kt" ? y[1] : y[2], lang === "kt" ? y[2] : y[1], /@Pattern|\[RegularExpression/.test(x));
        }
        const body = text.slice(at, at + 6000).split(/\n(?=(?:public |internal |data |open |@\w+\s*\n)?(?:class|record|interface|enum)\b)/, 1)[0];
        for (const x of body.matchAll(lang === "kt" ? /\b(?:val|var)\s+(\w+)\s*:\s*([\w<>.?]+)/g : /(?:private|public|protected|internal)\s+(?:final\s+|required\s+|virtual\s+)*([\w<>.?[\]]+)\s+(\w+)\s*(?=[;={])/g)) {
          const [name, type] = lang === "kt" ? [x[1], x[2]] : [x[2], x[1]];
          if (!o.fields.has(name)) field(o, name, type, /@Pattern\([^\n]*\)\s*$|\[RegularExpression[^\n]*\]\s*$/.test(body.slice(Math.max(0, x.index - 160), x.index)));
        }
        if (!all.has(m[2])) all.set(m[2], o);
      }
    }
  }
  R.back();
  return all;
}

function fieldOf(S, type, key) {
  const all = classesOf(S.R, S.f.lang);
  const want = key.toLowerCase();
  for (let t = type, go = 0; t && go < 4; go++) {
    const k = all.get(t);
    if (!k) return go ? null : { type: undefined, clean: false };
    for (const [name, x] of k.fields) if (name.toLowerCase() === want) return all.has(x.type) ? (all.get(x.type).fixed ? { clean: true } : x) : { ...x, type: undefined };
    t = k.bases.find((b) => all.has(b));
  }
  return null;
}

/** Laravel's rules that leave room for nothing but what they name, whatever the value is used for. */
const NAMED_ONLY = /^(?:in|integer|numeric|decimal|int|digits|digits_between|exists|alpha|alpha_num|alpha_dash|uuid|ulid|date|date_format|boolean|bool|mimes|mimetypes|extensions|image|ip|ipv4|ipv6|mac_address|hex_color|timezone)$/;
/** Rules that say what kind of text it is, in which a quote or a space still gets through: enough for an address or a page, not for a query, a command or a file's name. */
const KIND_ONLY = /^(?:email|active_url|starts_with|not_regex)$/;
/**
 * What a pattern from end to end (/^[\w-]+$/) still lets through, or null when it says too little: no beginning or no
 * end, a "." or a "not these" that takes anything. "all" when nothing in it can break out of where the text is put,
 * "kind" when a quote, a bracket or the like can (/^[\pL\s'-]+$/, people's names), else the "." and "/" it allows,
 * which are enough to name another folder or another site.
 */
function patternLeaves(r) {
  if (!/^(.)\^[\s\S]*\$\1[a-zA-Z]*$/.test(r) || /(?<!\\)\.[*+{]|\[\^|\\S|\\W|\\D/.test(r)) return null;
  const sets = [...r.matchAll(/\[((?:\\[\s\S]|[^\]\\])*)\]/g)].map((m) => m[1]).join("");
  if (/[<>]/.test(r.replace(/\(\?<?[=!:]/g, ""))) return null;
  if (/["'`;]/.test(r) || /[()$|&]|\\\\/.test(sets)) return "kind";
  return `${sets.includes(".") ? "." : ""}${sets.includes("/") ? "/" : ""}` || "all";
}

/** Laravel's validate([...]): Map(field -> "all" | "kind" | what patternLeaves gives), by what its rules leave room for. Fields that are only `required` or a `string` are not in it. */
function rulesIn(text) {
  const out = new Map();
  for (const m of text.matchAll(/["']([\w.*]+)["']\s*=>\s*(?=[["'])/g)) {
    const from = m.index + m[0].length;
    // the field's own list, to its own closing bracket, or its one text
    let raw = "";
    if (text[from] === "[") {
      let deep = 0;
      let k = from;
      for (; k < Math.min(text.length, from + 2000); k++) {
        const ch = text[k];
        if (ch === '"' || ch === "'") {
          while (k + 1 < text.length && text[++k] !== ch) if (text[k] === "\\") k++;
        } else if (ch === "[") deep++;
        else if (ch === "]" && --deep === 0) break;
      }
      raw = text.slice(from, k + 1);
    } else raw = /^(["'])(?:[^\\\n]|\\.)*?\1/.exec(text.slice(from, from + 600))?.[0] ?? "";
    const list = raw.startsWith("[");
    const rules = [...raw.matchAll(/(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g)].flatMap((x) => (/^(?:not_)?regex:/.test(x[2]) ? [x[2]] : x[2].split("|")));
    const names = rules.map((r) => ({ name: r.split(":")[0].trim(), rest: r.slice(r.indexOf(":") + 1) }));
    // (what stands outside of the texts: Rule::in([...]), new AllowedHost)
    const code = list ? raw.replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, '""') : "";
    const patterns = names.filter((r) => r.name === "regex").map((r) => patternLeaves(r.rest)).filter(Boolean);
    if (patterns.includes("all") || names.some((r) => NAMED_ONLY.test(r.name)) || /Rule::(?:in|exists|enum)|\bEnum\b|\bnew\s+\w*(?:Allowed|Safe|Host|Public)\w*/.test(code)) out.set(m[1], "all");
    else if (out.has(m[1])) continue;
    else if (patterns.length) out.set(m[1], patterns.find((x) => x !== "kind") ?? "kind");
    else if (names.some((r) => KIND_ONLY.test(r.name))) out.set(m[1], "kind");
  }
  // a rule written on the spot that turns away what is not in a list: function ($attribute, $value, $fail) { if (!in_array(...)) $fail(...) }
  for (const m of text.matchAll(/["']([\w.*]+)["']\s*=>\s*\[[^\][;]{0,300}\b(?:function|fn)\s*\([^()]{0,160}\$fail\b[^()]{0,40}\)([\s\S]{0,500}?)\$fail\s*\(/g)) if (/!\s*in_array\s*\(/.test(m[2])) out.set(m[1], "all");
  return out;
}

// ------------------------------------------------------------------------------------- whether somebody checked it

/** Functions that say nothing about a value when it is given to them in an `if`. */
const SAYS_NOTHING = /^(?:len|str|bool|type|gettype|isinstance|isset|empty|is_null|is_string|is_array|strlen|mb_strlen|count|sizeof|trim|strip|strtolower|strtoupper|lower|print\w*|echo|log\w*|info|debug|warn\w*|error|exists?|isfile|isdir|is_file|is_dir|file_exists|is_readable|is_uploaded_file|if|elif|elseif|unless|while|return|any|all|not|and|or|nonNull|isNull|IsNullOr\w+|has(?:Text|Length|File)|filled|has|\w*[qQ]uery\w*|mysqli?_\w+|pg_\w+|\w*[eE]xec\w*|prepare\w*|fetch\w*|num_rows|find\w*|first\w*|get\w*|Get\w*|where|filter|select\w*|create\w*|insert\w*|update\w*|delete\w*|save\w*|open\w*|Open\w*|fopen|read\w*|Read\w*|write\w*|send\w*|mail|move_uploaded_file|curl_\w+|json_\w+|File|Path|URL|URI|urlparse|parse|parse_url|system|include|require|session|Session|Stat|Decode|Bind\w*|ShouldBind\w*|BodyParser|Unmarshal|add|append|push|put|set|join|format|sprintf|Sprintf|request|input|password_verify)$/;
const ASKS = /valid|check|match|safe|allow|verif|permit|legal|getimagesize|finfo|mime|contains|in_array|search|whitelist|sanit|test|relative_to|starts_?with|^is_?[a-zA-Z]|^has[A-Z]/i;
const EMPTY = /^(?:strip|lower|upper|trim|isEmpty|isBlank|isNotBlank|isNotEmpty|isNullOrEmpty|isNullOrBlank|IsNullOrEmpty|empty\??|blank\?|present\?|nil\?|any\?|exists\??|exist\?|is_file|is_dir|isFile|exists|Exists|get|has|toString|ToString|HasFile|isValid|getError|isPresent|scheme|Scheme|getScheme|getProtocol|HasValue|Length|length|size|count|equals|Equals|equalsIgnoreCase)$/;
const JUST_HTTP = /^[\s([]*(?:r?(?:["'`/]|\^)*\(?https?\??:?(?:\\?\/){0,2}\)?["'`/]*\s*[,|)]?\s*)+/;

/** The names of what is tested between two places, where the test says which values are let through. */
function tests(S, a, b) {
  const { f } = S;
  const { bare, strings } = f;
  const out = new Set();
  const open = [];
  for (let k = a; k < b; k++) {
    const s = strings.get(k);
    if (s) {
      k = Math.max(k, s.end - 1);
      continue;
    }
    const ch = bare[k];
    if (OPEN.test(ch)) {
      open.push([k, ch === "{" ? "" : /([A-Za-z_]\w*[?!]?)\s*$/.exec(bare.slice(Math.max(a, k - 60), k))?.[1] ?? "", ch]);
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      open.pop();
      continue;
    }
    if (!/[A-Za-z_@$]/.test(ch) || /[\w.$]/.test(bare[k - 1] ?? "") || (bare[k - 1] === ">" && bare[k - 2] === "-") || (bare[k - 1] === ":" && bare[k - 2] === ":")) continue;
    const w = wordAt(f, k);
    if (!w) continue;
    const r = operand(S, k, b);
    const about = S.about.get(r.root ?? w);
    const keys = [...keysOf(r.p), ...r.touch, ...(about?.keys ?? [])];
    if (!keys.length) {
      k += w.length - 1;
      continue;
    }
    if (strong(S, r, k, b, open, about)) for (const x of keys) out.add(x);
    k = Math.max(k, r.end - 1);
  }
  return out;
}

function strong(S, r, k, b, open, about) {
  const { f } = S;
  const { bare, code, close } = f;
  // `.startswith("http")` only says it is an address
  const http = (from, to) => JUST_HTTP.exec(code.slice(from, to))?.[0].trim().length >= code.slice(from, to).trim().length - 1 && /https?/.test(code.slice(from, to));
  if (r.last && r.touch.length && !EMPTY.test(r.last)) return !(r.lastArgs && http(r.lastArgs[0], r.lastArgs[1]));
  if (/^(?:equals|Equals|equalsIgnoreCase)$/.test(r.last ?? "") && r.lastArgs) return /["'][^"']+["']/.test(code.slice(r.lastArgs[0], r.lastArgs[1]));
  if (about && ASKS.test(about.fn ?? "")) return true;
  const compared = (at) => {
    const rest = bare.slice(at, Math.min(b, at + 400));
    if (/^\s*(?:not\s+in|in|!in)\b/.test(rest)) return true;
    if (/^\s*(?:=~|!~)/.test(rest)) return true;
    const m = /^\s*(?:===?|!==?|<>|\beq\b|\bne\b)\s*/.exec(rest);
    if (!m) return false;
    const t = code.slice(at + m[0].length, b);
    return /^(["'`])(?!\1)/.test(t) || /^[A-Z][A-Z0-9_.]{2,}\b/.test(t);
  };
  if (/\.(?:scheme|Scheme|getScheme\(\))\s*$/.test(bare.slice(k, r.end))) return false;
  if (compared(r.end)) return true;
  const before = bare.slice(Math.max(0, k - 60), k);
  if (/(?:===?|!==?)\s*$/.test(before)) {
    const t = code.slice(Math.max(0, k - 60), k).replace(/\s*(?:===?|!==?)\s*$/, "");
    if (/(["'])[^"']+\1$/.test(t)) return true;
  }
  if (/\bin\s*$/.test(before)) {
    // "url" in data asks whether it is there; ".." in name, c in name, "shop.com" in url ask what it says
    const m = /(["'])([^"']*)\1\s*(?:not\s+)?in\s*$/.exec(code.slice(Math.max(0, k - 60), k));
    return m ? !/^\w+$|^https?:|^:\/\/$/.test(m[2]) : true;
  }
  for (let i = open.length - 1; i >= 0; i--) {
    const [at, name, ch] = open[i];
    if (!name) continue;
    if (ch === "[") return !/^(?:_GET|_POST|_REQUEST|args|form)$/.test(name);
    if (!SAYS_NOTHING.test(name)) {
      if (name === "filter_var" && /FILTER_VALIDATE_URL|FILTER_SANITIZE/.test(code.slice(at, close[at]))) return false;
      return !http(at + 1, bare.indexOf(",", at) > 0 ? bare.indexOf(",", at) : at + 1);
    }
    const shut = close[at] + 1;
    const more = /^(?:\s*(?:\??\.|->)\s*\w+(?:\(\s*\))?)*/.exec(bare.slice(shut, shut + 200))[0];
    if (compared(shut + more.length) && !/scheme/i.test(more)) return true;
  }
  return false;
}

// ------------------------------------------------------------------------------------- the calls that must not get it

const SQL = /\b(?:select\b[\s\S]{0,3000}?\bfrom\b|insert\s+(?:or\s+\w+\s+|ignore\s+)?into\b|replace\s+into\b|update\s+\S{1,80}\s+set\b|delete\s+from\b|where\s+\S|order\s+by\b|group\s+by\b|(?:create|drop|alter)\s+(?:table|database|user|role|index|schema)\b|union\s+(?:all\s+)?select\b|truncate\s+table\b|call\s+\w|exec\s+\w)/i;
const SHELL = /^(?:.*[\\/])?(?:sh|bash|zsh|dash|cmd|powershell|pwsh)(?:\.exe)?$/i;
const NONE = /(?:^|[^.\w>:$\\])$/;
/** Names of calls that only a database has. "execute", "query" and "run" are also what an agent, a bus or a search is asked. */
const SQL_ONLY = /^(?:executemany|executescript|exec_driver_sql|read_sql\w*|RawSQL|mysqli?_\w+|pg_\w+|sqlsrv_\w+|multi_query|real_query|unprepared|find_by_sql|count_by_sql|select_(?:all|rows|value)|exec_(?:query|update)|QueryRowx?|Queryx|MustExec|NamedExec|NamedQuery|executeQuery|executeUpdate|prepareStatement|prepareCall|createNativeQuery|createSQLQuery|nativeQuery|\w+Command|SqlDataAdapter|Query(?:First|Single|Multiple)\w*|ExecuteScalar\w*)$/;
const DB_WORDS = words("cursor cur curs conn connection con db database objects engine pdo mysqli mysql mariadb pg postgres postgresql sqlite sqlite3 sql tx trx txn transaction wpdb dbh stmt statement jdbc jdbi em entitymanager querier gorm sqlx pgx dapper duckdb clickhouse");
/** An agent, a bus, a search, a cache: a word of a name that is not a database's, whatever else is in it. */
const NOT_DB = words("agent agents llm chain bus mediator elastic elasticsearch search redis cache memcache graphql workflow queue tool index retriever vector mongo mongodb");
const DB_MADE = /\bcursor\s*\(|\bconnect\w*\s*\(|\b(?:PDO|mysqli|SQLite3|wpdb)\b|\bsqlx?\.|\bgorm\.|\bpgx|create_(?:async_)?engine|sessionmaker|SessionLocal|\bAsyncSession\b|\bSession\b|get_?(?:db|conn|connection|session|cursor|database)\w*\s*\(|[cC]onnection\b|[sS]tatement\b|EntityManager|Jdbc|Jdbi|DbContext|\bDatabase\b|\bDB::|\bSequel\b|ActiveRecord|openSession|getCurrentSession/i;
/** A text that is a query and nothing else: "SELECT a, b FROM", not "Select the best answer from the list". */
const STATEMENT = /^\s*\(?\s*(?:select\s+(?:distinct\s+|all\s+|top\s+\d+\s+)*(?:\*|case\b|[^\s,]{1,200}(?:\s*,|\s+(?:from|as)\b))|insert\s+(?:or\s+\w+\s+|ignore\s+)?into\b|replace\s+into\b|update\s+\S{1,80}\s+set\b|delete\s+from\b|with\s+(?:recursive\s+)?\w+\s+as\s*\(|(?:create|drop|alter)\s+(?:or\s+replace\s+)?(?:table|database|user|role|index|schema|view)\b|truncate\s+table\b)/i;
const HTTP_WORDS = words("http https httpx requests aiohttp guzzle faraday resty urllib urllib3");
const NOT_HTTP = words("redis cache memcache s3 storage store blob bucket kv db dynamo mongo secret secrets vault consul etcd config queue test search safe elastic");
const HTTP_MADE = /\bhttpx\.(?:Async)?Client|\b(?:Async|Http|HTTP)Client\b|\bClientSession\b|\brequests\.[sS]ession|\bhttp\.(?:Client|DefaultClient)\b|HttpClient|CreateClient\s*\(|GuzzleHttp|\bresty\.|PoolManager/;

/** What an HTTP client goes by; isHttp says whether it is one. */
const CLIENT = /(?:client|session|sess|http|\b_?[a-z]{1,2})\w*(?:\([^()]*\))?\.$/i;

// name of the call -> [what may stand before it, rule, how it is judged, which argument, a word the file must have]
const PY = {
  execute: [[/\.$/, "sql-visitor", "sql"]], executemany: [[/\.$/, "sql-visitor", "sql"]], executescript: [[/\.$/, "sql-visitor", "sql"]], exec_driver_sql: [[/\.$/, "sql-visitor", "sql"]],
  raw: [[/\.$/, "sql-visitor", "sql"]], RawSQL: [[/$/, "sql-visitor", "part"]], extra: [[/\.$/, "sql-visitor", "part", "all", /django/]],
  read_sql: [[/\.$/, "sql-visitor", "sql"]], read_sql_query: [[/\.$/, "sql-visitor", "sql"]], fetch: [[/\.$/, "sql-visitor", "sql"]], fetchrow: [[/\.$/, "sql-visitor", "sql"]], fetchval: [[/\.$/, "sql-visitor", "sql"]], fetch_all: [[/\.$/, "sql-visitor", "sql"]], fetch_one: [[/\.$/, "sql-visitor", "sql"]],
  system: [[/\bos\.$/, "command-visitor", "any"]], popen: [[/\bos\.$/, "command-visitor", "any"]], getoutput: [[/$/, "command-visitor", "any"]], getstatusoutput: [[/$/, "command-visitor", "any"]], create_subprocess_shell: [[/$/, "command-visitor", "any"]], exec_command: [[/\.$/, "command-visitor", "any"]],
  run: [[/\b(?:subprocess|sp)\.$/, "command-visitor", "start"], [NONE, "command-visitor", "start", 0, /from\s+subprocess\s+import/]], call: [[/\b(?:subprocess|sp)\.$/, "command-visitor", "start"]], Popen: [[/$/, "command-visitor", "start"]], check_output: [[/$/, "command-visitor", "start"]], check_call: [[/$/, "command-visitor", "start"]],
  eval: [[NONE, "eval-visitor", "any"], [/\b(?:pd|pandas)\.$/, "eval-visitor", "any"]], exec: [[NONE, "eval-visitor", "any"]],
  loads: [[/\b(?:c?pickle|_pickle|dill|cloudpickle|marshal|jsonpickle)\.$/, "unserialize-visitor", "any"]], load: [[/\b(?:c?pickle|_pickle|dill|cloudpickle|marshal|joblib)\.$/, "unserialize-visitor", "any"], [/\byaml\.$/, "unserialize-visitor", "yaml"]], unsafe_load: [[/\byaml\.$/, "unserialize-visitor", "any"]], read_pickle: [[/\.$/, "unserialize-visitor", "any"]],
  render_template_string: [[/$/, "template-visitor", "any"]], from_string: [[/(?:env\w*|environment|jinja\w*|templates?|engines?|[)\]])\.$/i, "template-visitor", "any", 0, /jinja|Environment|\bengines\b/]], Template: [[/$/, "template-visitor", "any", 0, /\bjinja2\b|\bmako\b/]],
  mark_safe: [[/$/, "html-visitor", "html"]], Markup: [[/$/, "html-visitor", "html"]], HTMLResponse: [[NONE, "html-visitor", "html", "content"]], HttpResponse: [[NONE, "html-visitor", "page", "content"]], make_response: [[NONE, "html-visitor", "page"]], Response: [[NONE, "html-visitor", "typed", "content"]],
  open: [[NONE, "file-visitor", "path"], [/\b(?:aiofiles|io|codecs|gzip|os)\.$/, "file-visitor", "path"]], send_file: [[NONE, "file-visitor", "path"]], FileResponse: [[NONE, "file-visitor", "path", "path"]],
  remove: [[/\bos\.$/, "file-visitor", "path"]], unlink: [[/\bos\.$/, "file-visitor", "path"], [/$/, "file-visitor", "self"]], rmtree: [[/\bshutil\.$/, "file-visitor", "path"]], listdir: [[/\bos\.$/, "file-visitor", "path"]],
  read_text: [[/$/, "file-visitor", "self"]], read_bytes: [[/$/, "file-visitor", "self"]], write_text: [[/$/, "file-visitor", "self"]], write_bytes: [[/$/, "file-visitor", "self"]],
  save: [[/\.$/, "upload-path", "save"]],
  get: [[/\b(?:requests|httpx)\.$/, "fetch-visitor", "url"], [CLIENT, "fetch-visitor", "client"]], post: [[/\b(?:requests|httpx)\.$/, "fetch-visitor", "url"], [CLIENT, "fetch-visitor", "client"]], head: [[/\b(?:requests|httpx)\.$/, "fetch-visitor", "url"]], put: [[/\b(?:requests|httpx)\.$/, "fetch-visitor", "url"]], delete: [[/\b(?:requests|httpx)\.$/, "fetch-visitor", "url"]], request: [[/\b(?:requests|httpx)\.$/, "fetch-visitor", "url", 1]], stream: [[/\b(?:httpx|client)\.$/, "fetch-visitor", "url", 1]],
  urlopen: [[/$/, "fetch-visitor", "url"]], urlretrieve: [[/$/, "fetch-visitor", "url"]], goto: [[/\bpage\.$/, "fetch-visitor", "url"]],
  redirect: [[NONE, "redirect-visitor", "go"], [/\bflask\.$/, "redirect-visitor", "go"]], RedirectResponse: [[/$/, "redirect-visitor", "go", "url"]], HttpResponseRedirect: [[/$/, "redirect-visitor", "go"]],
  extractall: [[/\.$/, "unzip-visitor", "unzip"]], unpack_archive: [[/$/, "unzip-visitor", "any"]],
  render_template: [[/$/, "", "view"]], render: [[NONE, "", "view", 1]], TemplateResponse: [[/$/, "", "view", 0]],
};
const all = (list, spec) => Object.fromEntries(list.split(" ").map((x) => [x, [spec]]));
const PHP = {
  mysqli_query: [[NONE, "sql-visitor", "sql", 1]], mysql_query: [[NONE, "sql-visitor", "sql"]], mysqli_multi_query: [[NONE, "sql-visitor", "sql", 1]], mysqli_prepare: [[NONE, "sql-visitor", "sql", 1]], pg_query: [[NONE, "sql-visitor", "sql", "last"]], sqlsrv_query: [[NONE, "sql-visitor", "sql", 1]],
  ...all("query exec execute prepare createCommand multi_query real_query get_results get_row get_var get_col unprepared statement run", [/(?:->|DB::)$/, "sql-visitor", "sql"]),
  select: [[/DB::$|->$/, "sql-visitor", "sql"]], insert: [[/DB::$/, "sql-visitor", "sql"]], update: [[/DB::$/, "sql-visitor", "sql"]], delete: [[/DB::$/, "sql-visitor", "sql"]],
  ...all("whereRaw orWhereRaw orderByRaw selectRaw havingRaw groupByRaw fromRaw", [/(?:->|::)$/, "sql-visitor", "part"]), raw: [[/DB::$/, "sql-visitor", "part"]],
  exec: [[NONE, "command-visitor", "any"], [/(?:->)$/, "sql-visitor", "sql"]], ...all("shell_exec system passthru popen", [NONE, "command-visitor", "any"]), proc_open: [[NONE, "command-visitor", "listed"]], pcntl_exec: [[NONE, "command-visitor", "whole"]],
  eval: [[NONE, "eval-visitor", "any"]], assert: [[NONE, "eval-visitor", "any"]], create_function: [[NONE, "eval-visitor", "any", "all"]], call_user_func: [[NONE, "eval-visitor", "whole"]], call_user_func_array: [[NONE, "eval-visitor", "whole"]],
  unserialize: [[NONE, "unserialize-visitor", "php"]], maybe_unserialize: [[NONE, "unserialize-visitor", "any"]],
  file_get_contents: [[NONE, "file-visitor", "open"]], readfile: [[NONE, "file-visitor", "open"]], fopen: [[NONE, "file-visitor", "open"]], file: [[NONE, "file-visitor", "open"]], simplexml_load_file: [[NONE, "file-visitor", "open"]], getimagesize: [[NONE, "fetch-visitor", "url"]], copy: [[NONE, "file-visitor", "open"]],
  ...all("file_put_contents unlink highlight_file show_source rmdir rename", [NONE, "file-visitor", "path"]), download: [[/response\(\)->$/, "file-visitor", "path"]],
  curl_init: [[NONE, "fetch-visitor", "url"]], curl_setopt: [[NONE, "fetch-visitor", "curl", 2]], wp_remote_get: [[NONE, "fetch-visitor", "url"]], wp_remote_post: [[NONE, "fetch-visitor", "url"]], get_headers: [[NONE, "fetch-visitor", "url"]], get: [[/\bHttp::(?:\w+\([^()]*\)->)*$/i, "fetch-visitor", "url"], [/(?:client|http|guzzle)\w*->$/i, "fetch-visitor", "client"]], request: [[/(?:client|http|guzzle)\w*->$/i, "fetch-visitor", "client", 1]],
  header: [[NONE, "redirect-visitor", "location"]], redirect: [[NONE, "redirect-visitor", "go"]], away: [[/->$/, "redirect-visitor", "go"]], to: [[/redirect\(\)->$|Redirect::$/, "redirect-visitor", "go"]], wp_redirect: [[NONE, "redirect-visitor", "go"]],
  printf: [[NONE, "html-visitor", "html", "format"]], print_r: [[NONE, "html-visitor", "html"]], var_dump: [[NONE, "html-visitor", "html"]],
  move_uploaded_file: [[NONE, "upload-visitor", "program", 1]], move: [[/->$/, "upload-visitor", "moved", 1]],
  view: [[NONE, "", "view", 0]], make: [[/View::$/, "", "view", 0]],
};
const RB = {
  ...all("execute select_all select_rows select_value exec_query exec_update count_by_sql", [/\.$/, "sql-visitor", "sql"]), sql: [[/\bArel\.$/, "sql-visitor", "part"]],
  ...all("not from exists? lock delete_all update_all", [/\.$/, "sql-visitor", "ruby"]), ...Object.fromEntries(["where", "having", "joins"].map((x) => [x, [[/\.$/, "sql-visitor", "ruby"], [NONE, "sql-visitor", "ruby", 0, /ApplicationRecord|ActiveRecord/]]])), "find_by_sql": [[/$/, "sql-visitor", "sql"]],
  system: [[NONE, "command-visitor", "any"], [/Kernel\.$/, "command-visitor", "any"]], exec: [[NONE, "command-visitor", "any"]], spawn: [[/$/, "command-visitor", "any"]], popen: [[/IO\.$/, "command-visitor", "listed"]], ...all("capture2 capture2e capture3 popen3", [/Open3\.$/, "command-visitor", "any"]),
  eval: [[NONE, "eval-visitor", "any"]], instance_eval: [[/$/, "eval-visitor", "any"]], class_eval: [[/$/, "eval-visitor", "any"]], send: [[/\.$/, "eval-visitor", "whole"]], public_send: [[/\.$/, "eval-visitor", "whole"]],
  load: [[/Marshal\.$/, "unserialize-visitor", "any"], [/YAML\.$|Psych\.$/, "unserialize-visitor", "oldyaml"]], unsafe_load: [[/\.$/, "unserialize-visitor", "any"]],
  ...all("read readlines binread foreach delete write", [/\b(?:File|IO)\.$/, "file-visitor", "path"]), open: [[/\bFile\.$/, "file-visitor", "path"], [/\bURI\.$/, "fetch-visitor", "url"], [NONE, "command-visitor", "whole"]], new: [[/\bFile\.$/, "file-visitor", "path"]], send_file: [[NONE, "file-visitor", "path"]],
  get: [[/\b(?:HTTParty|Faraday|RestClient|Excon|HTTP|Typhoeus)\.$|Net::HTTP\.$/, "fetch-visitor", "url"]], get_response: [[/Net::HTTP\.$/, "fetch-visitor", "url"]], post: [[/\b(?:HTTParty|Faraday|RestClient|Excon|HTTP|Typhoeus)\.$/, "fetch-visitor", "url"]],
  raw: [[NONE, "html-visitor", "html"]], redirect_to: [[NONE, "redirect-visitor", "rails"]], redirect: [[NONE, "redirect-visitor", "go"]], render: [[NONE, "template-visitor", "inline"]],
};
const GO = {
  ...all("Query QueryRow Exec Raw Queryx QueryRowx MustExec NamedExec NamedQuery Prepare", [/\.$/, "sql-visitor", "sql"]), ...all("QueryContext QueryRowContext ExecContext PrepareContext Select", [/\.$/, "sql-visitor", "sql", 1]), ...all("SelectContext GetContext", [/\.$/, "sql-visitor", "sql", 2]), ...all("Where Order", [/\.$/, "sql-visitor", "part"]),
  Command: [[/\bexec\.$/, "command-visitor", "start", "all"]], CommandContext: [[/\bexec\.$/, "command-visitor", "start", "rest"]],
  ...all("Open ReadFile Create Remove RemoveAll OpenFile WriteFile", [/\b(?:os|ioutil)\.$/, "file-visitor", "path"]), ServeFile: [[/\bhttp\.$/, "file-visitor", "path", 2]], File: [[/\bc\.$/, "file-visitor", "path"]], FileAttachment: [[/\bc\.$/, "file-visitor", "path"]], SendFile: [[/\bc\.$/, "file-visitor", "path"]],
  Get: [[/\bhttp\.$/, "fetch-visitor", "url"], [CLIENT, "fetch-visitor", "client"]], Post: [[/\bhttp\.$/, "fetch-visitor", "url"]], Head: [[/\bhttp\.$/, "fetch-visitor", "url"]], NewRequest: [[/\bhttp\.$/, "fetch-visitor", "url", 1]], NewRequestWithContext: [[/\bhttp\.$/, "fetch-visitor", "url", 2]],
  HTML: [[/\btemplate\.$/, "html-visitor", "html"]], Fprintf: [[/\bfmt\.$/, "html-visitor", "tags", "print"]], Fprint: [[/\bfmt\.$/, "html-visitor", "tags", 1]], Fprintln: [[/\bfmt\.$/, "html-visitor", "tags", 1]], WriteString: [[/\bio\.$/, "html-visitor", "tags", 1]], Write: [[/\b(?:w|rw|writer|c\.Writer)\.$/, "html-visitor", "tags"]],
  Redirect: [[/\bhttp\.$/, "redirect-visitor", "go", 2], [/\bc\.$/, "redirect-visitor", "go", "last"]],
};
const JAVA = {
  ...all("executeQuery executeUpdate execute prepareStatement prepareCall addBatch createNativeQuery createQuery createSQLQuery nativeQuery", [/\.$/, "sql-visitor", "sql"]), ...all("query queryForObject queryForList queryForMap queryForRowSet update batchUpdate", [/(?:[tT]emplate|jdbc\w*|jdbi|handle|db)\.$/, "sql-visitor", "sql"]),
  exec: [[/\.$/, "command-visitor", "java", 0, /Runtime/]], ProcessBuilder: [[/$/, "command-visitor", "start", "all"]], command: [[/\.$/, "command-visitor", "start", "all", /ProcessBuilder/]],
  eval: [[/\.$/, "eval-visitor", "any", 0, /ScriptEngine/]], parseExpression: [[/\.$/, "eval-visitor", "any", 0, /Spel|springframework\.expression|ExpressionParser/]], evaluate: [[/\.$/, "eval-visitor", "any", 0, /GroovyShell/]],
  ObjectInputStream: [[/\bnew\s+$|[^\w.]$/, "unserialize-visitor", "any"]], XMLDecoder: [[/$/, "unserialize-visitor", "any"]],
  ...all("FileInputStream FileReader FileSystemResource FileOutputStream FileWriter RandomAccessFile", [/$/, "file-visitor", "path"]), ...all("readAllBytes readString newInputStream newBufferedReader lines delete deleteIfExists writeString newOutputStream", [/\bFiles\.$/, "file-visitor", "path"]), copy: [[/\bFiles\.$/, "upload-path", "save", "all"]], transferTo: [[/\.$/, "upload-path", "save"]],
  openStream: [[/\.$/, "fetch-visitor", "selfurl"]], openConnection: [[/\.$/, "fetch-visitor", "selfurl"]], ...all("getForObject getForEntity postForObject postForEntity exchange", [/\.$/, "fetch-visitor", "url"]), connect: [[/\bJsoup\.$/, "fetch-visitor", "url"]], uri: [[/\.$/, "fetch-visitor", "url", 0, /WebClient|HttpRequest|RestClient/]], HttpGet: [[/$/, "fetch-visitor", "url"]], url: [[/Request\.Builder\(\)\s*\.$/, "fetch-visitor", "url"]], readText: [[/\.$/, "fetch-visitor", "selfurl"]],
  sendRedirect: [[/\.$/, "redirect-visitor", "go"]], RedirectView: [[/$/, "redirect-visitor", "go"]], respondRedirect: [[/\.$/, "redirect-visitor", "go"]],
  ...all("println print printf format", [/(?:getWriter\(\)|\bout|\bwriter|\bpw)\s*\.$/, "html-visitor", "tags"]), respondText: [[/\.$/, "html-visitor", "tags"]], respondFile: [[/\.$/, "file-visitor", "path"]],
  write: [[/\bFiles\.$/, "file-visitor", "path"], [/(?:getWriter\(\)|\bout|\bwriter|\bpw)\s*\.$/, "html-visitor", "tags"]],
  addAttribute: [[/\.$/, "", "model"]], addObject: [[/\.$/, "", "model"]],
};
const CS = {
  ...all("SqlCommand NpgsqlCommand MySqlCommand SqliteCommand OracleCommand OleDbCommand SqlDataAdapter", [/$/, "sql-visitor", "sql"]), ...all("FromSqlRaw ExecuteSqlRaw ExecuteSqlRawAsync SqlQueryRaw SqlQuery ExecuteSqlCommand", [/\.$/, "sql-visitor", "part"]),
  ...all("Query QueryAsync QueryFirst QueryFirstAsync QueryFirstOrDefault QueryFirstOrDefaultAsync QuerySingle QuerySingleAsync QuerySingleOrDefault QuerySingleOrDefaultAsync Execute ExecuteAsync ExecuteScalar ExecuteScalarAsync QueryMultiple QueryMultipleAsync", [/\.$/, "sql-visitor", "sql"]),
  Start: [[/\bProcess\.$/, "command-visitor", "start", "all"]], ProcessStartInfo: [[/$/, "command-visitor", "start", "all"]],
  Deserialize: [[/ormatter\(\)\.$|\b\w*[fF]ormatter\.$/, "unserialize-visitor", "any", 0, /BinaryFormatter|LosFormatter|SoapFormatter|NetDataContractSerializer/]], EvaluateAsync: [[/CSharpScript\.$/, "eval-visitor", "any"]],
  ...all("ReadAllText ReadAllBytes ReadAllLines ReadAllTextAsync ReadAllBytesAsync OpenRead OpenText Open Delete WriteAllText WriteAllBytes ReadLines", [/\bFile\.$/, "file-visitor", "path"]), Create: [[/\bFile\.$/, "file-visitor", "path"], [/WebRequest\.$/, "fetch-visitor", "url"]], FileStream: [[/$/, "file-visitor", "path"]], PhysicalFile: [[NONE, "file-visitor", "path"]],
  ...all("GetAsync GetStringAsync GetByteArrayAsync GetStreamAsync PostAsync", [CLIENT, "fetch-visitor", "client"]), ...all("DownloadString DownloadStringTaskAsync DownloadData", [/\.$/, "fetch-visitor", "url", 0, /\bWebClient\b/]),
  Raw: [[/\bHtml\.$/, "html-visitor", "html"]], HtmlString: [[/$/, "html-visitor", "html"]], Content: [[NONE, "html-visitor", "typed"], [/\bResults\.$/, "html-visitor", "typed"]], Write: [[/\bResponse\.$/, "html-visitor", "html"]], WriteAsync: [[/\bResponse\.$/, "html-visitor", "tags"]],
  Redirect: [[NONE, "redirect-visitor", "go"], [/\b(?:Response|Results)\.$/, "redirect-visitor", "go"]],
};
const TABLE = { py: PY, php: PHP, rb: RB, go: GO, java: JAVA, kt: { ...JAVA, File: [[/$/, "", "none"]] }, cs: CS };
for (const lang of Object.keys(TABLE)) TABLE[lang] = new Map(Object.entries(TABLE[lang]));

const FOLDER = /dir|folder|path|root|base|upload|dest|storage|public|static|media/i;
/** Whether the piece at `i` starts a part of a path: "../" after "report_" goes nowhere, after "uploads/" it does. */
function opensPath(p, i) {
  let k = i - 1;
  while (k >= 0 && p[k].s === "") k--;
  if (k < 0) return true;
  return p[k].s !== undefined ? /[\\/]$/.test(p[k].s) : !!p[k].u && FOLDER.test(p[k].id ?? "");
}
/** The fixed text before the piece at `i`, or null when something else is there. */
const before = (p, i) => (p.slice(0, i).every((x) => x.s !== undefined) ? p.slice(0, i).map((x) => x.s).join("") : null);
const live = (S, p) => p.map((x, i) => [x, i]).filter(([x]) => x.t && !isChecked(S, x.t));

/** The visitor's piece that makes this value a hole in this way, or null. */
function judge(S, how, p) {
  const l = live(S, p);
  if (!l.length) return null;
  // (a value whose kind alone was checked, an email address, still breaks out of a query, not out of a page)
  const mild = /^(?:html|url|go)$/.test(how);
  // (words, "." and "/" alone, which a pattern allowed: harmless in a query or a page, enough for a way out of a folder,
  // for the name of a site, or for "//another.site")
  const bound = (x) => x.only !== undefined && !(/^(?:path|save)$/.test(how) ? x.only === "./" : how === "url" ? x.only.includes(".") : how === "go" && x.only.includes("/"));
  const pick = (ok) => l.find(([x, i]) => !(mild && x.kind) && !bound(x) && ok(x, i))?.[0] ?? null;
  switch (how) {
    case "sql": return p.length === 1 ? pick((x) => !x.obj && x.how !== "file") : SQL.test(litOf(p)) ? pick((x) => !x.url) : null;
    case "part": return pick((x) => !x.url && (!x.obj || p.length > 1));
    case "any": return pick((x) => !x.name || p.length > 1);
    case "whole": return pick((x, i) => before(p, i)?.trim() === "" && !x.obj);
    // (a webhook's sender is given its own challenge back: Meta, Dropbox and Strava ask for that)
    case "html": return pick((x) => /^(?:query|path|body|self|lambda)$/.test(x.how) && (!x.obj || p.length > 1) && !x.escaped && !/challenge$/i.test(x.t));
    case "path": return pick((x, i) => !x.seg && !x.base && !x.obj && !(x.how === "file" && !x.name) && opensPath(p, i));
    case "save": return pick((x, i) => x.name && !x.base && opensPath(p, i));
    case "url": return pick((x, i) => /^(?:query|path|body|lambda)$/.test(x.how) && !x.obj && /^(?:https?:\/\/)?$/.test(before(p, i)?.trim() ?? "-") && !/^\./.test(p[i + 1]?.s ?? ""));
    case "go": return pick((x, i) => x.how === "query" && !x.obj && before(p, i) === "");
    default: return null;
  }
}

// ------------------------------------------------------------------------------------- a file, in the order it runs

const WEB_FILE = {
  py: (t) => PY_WEB.test(t) || (PY_ROUTE.test(t) && /["'](?:\/|\w)/.test(t)) || /def\s+\w*handler\w*\s*\(\s*event\s*,\s*context/.test(t),
  php: (t) => /\$_(?:GET|POST|REQUEST|COOKIE|FILES|SERVER)\b|php:\/\/input|filter_input\s*\(|\bRequest\b|\w+Request\s+\$\w|\brequest\s*\(|\$this->input->|(?:\$this|\$app)->request->/.test(t),
  rb: (t, p) => /\bparams\b|\brequest\.|\bcookies\[/.test(t) && (/(?:^|\/)(?:controllers|views|routes|api)\//.test(p) || /ApplicationController|ActionController|Sinatra|sinatra|Grape::API|Roda|Hanami::Action/.test(t)),
  go: (t) => /net\/http|gin-gonic|labstack\/echo|gofiber|go-chi|gorilla\/mux/.test(t),
  java: (t) => JAVA_FROM.test(t) || /HttpServletRequest|MultipartFile|ServerHttpRequest/.test(t),
  kt: (t) => JAVA_FROM.test(t) || /HttpServletRequest|MultipartFile|ktor/.test(t),
  cs: (t) => /AspNetCore|System\.Web|Controller\b|\.Map(?:Get|Post|Put|Delete|Patch)\s*\(|\bRequest\.(?:Query|Form)/.test(t),
};
const CHECK_CALL = /^_*(?:(?:validate|check|verify|ensure|assert|guard|sanitize|enforce|restrict|reject|prevent|block|deny|must|abort_if|abort_unless|throw_if|throw_unless|int|float|UUID|ip_address|parseInt|is_relative_to|relative_to)(?![a-z])|require(?=_|[A-Z]))/i;
/** Assert.isTrue(ALLOWED.contains(sort)), Guard.Against.InvalidInput(x, ...): a check by what it hangs on. */
const CHECKER = /\b(?:Assert(?:ions)?|Validate|Preconditions|Guard(?:\.Against)?|Ensure|Precondition)\.$/;
/** Only whether there is something: nothing about what it says. */
const THERE = /null|none|empty|blank|present|hasText|hasLength/i;
const ADD_CALL = /^(?:append|extend|add|push|Append|AppendLine|AppendFormat|Add|insert)$/;
const ADMIN = /(?<![a-z])(?:is_?admin|require_?admin|admin_?(?:required|only|user|guard|auth)|only_?admin|is_?staff|is_?superuser|superuser|staff_member_required|get_current_(?:admin|superuser)|current_admin|(?:verify|check|authenticate|ensure|authorize|get)_?admin)(?![a-z])/i;
const ADMIN_TEXT = /has(?:Any)?(?:Role|Authority)\(\s*["'][^)]*ADMIN|Roles\s*=\s*"[^"]*Admin|current_user_can\s*\(|\$_SESSION\s*\[\s*["'][^"']*admin|role["'\])]*\s*(?:===?|!==?)\s*["'](?:super_?admin|admin|owner|staff)["']|middleware\(\s*\[?[^)\n]*admin|RequireRole\(\s*"admin|before_action\s+:\w*admin|dependencies\s*=\s*\[[^\]]*admin/i;

/** A file of the project, read once: what openText gives, and its functions. */
function sourceOf(R, file) {
  if (R.open.has(file)) return R.open.get(file);
  const lang = langOf(file);
  const text = R.files.get(file) ?? "";
  const f = openText(text, lang);
  f.file = file;
  // how many characters may be looked at again: some thirty times each is plenty for code a person wrote
  f.work = 1_500_000 + text.length * 30;
  f.web = WEB_FILE[lang](text, file);
  f.spans = lang === "go" ? [] : classSpans(f);
  f.scopes = scopesOf(f);
  for (const s of f.scopes) (s.events = null), (s.children = []);
  for (const s of f.scopes) s.up?.children.push(s);
  R.open.set(file, f);
  return f;
}

/** Whether the whole file says this anywhere: asked many times, read once. */
function says(f, re) {
  f.said ??= new Map();
  const k = re.source;
  if (!f.said.has(k)) f.said.set(k, re.test(f.text));
  return f.said.get(k);
}

/** What happens in each function of a file, in order: put there the first time a value is followed into it. */
function ready(R, f) {
  if (f.scopes[0].events) return;
  for (const s of f.scopes) s.events = [];
  for (const e of eventsOf(R, f).sort((a, b) => a.at - b.at)) {
    const w = e.where ?? e.at;
    let lo = 0;
    let hi = f.scopes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (f.scopes[mid].from <= w) lo = mid;
      else hi = mid - 1;
    }
    let s = f.scopes[lo];
    while (s.up && w >= s.to) s = s.up;
    s.events.push(e);
  }
}

const SETS = {
  py: /^[ \t]*(\(?[A-Za-z_][\w.]*(?:\[[^\]\n]{0,80}\])?(?:[ \t]*,[ \t]*\*?[A-Za-z_]\w*){0,8}\)?)[ \t]*(?::[^=\n]{1,80})?(\+?=)(?!=)/gm,
  php: /(\$\w+(?:->\w+)*(?:\[[^\]\n]{0,80}\])?)\s*(\.=|\?\?=|=(?![=>]))/g,
  rb: /^[ \t]*(@{0,2}[a-z_]\w*)[ \t]*(\|\|=|\+=|<<|=(?![=~>]))/gm,
  go: /(?:^|[;{]|\b(?:if|switch|for|var|const)[ \t])[ \t]*([A-Za-z_]\w*(?:\.\w+){0,3}(?:[ \t]*,[ \t]*[A-Za-z_]\w*){0,4})(?:[ \t]+[\w.*[\]]{1,40})?[ \t]*(:=|\+=|=(?!=))/gm,
  java: /(?<![\w$.!<>=+*/%&|^-])([A-Za-z_]\w*)\s*(\+=|=(?![=>]))/g,
};
SETS.kt = SETS.cs = SETS.java;
const LOOPS = {
  py: [/^[ \t]*(?:async[ \t]+)?for[ \t]+([\w, ()]{1,80}?)[ \t]+in[ \t]+/gm],
  php: [/\bforeach\s*\(\s*/g],
  rb: [],
  go: [],
  java: [/\bfor\s*\(\s*(?:final\s+)?[\w<>[\],.? ]{1,60}?\s(\w+)\s*:\s*/g],
  cs: [/\bforeach\s*\(\s*[\w<>[\],.? ]{1,60}?\s(\w+)\s+in\s+/g],
  kt: [/\bfor\s*\(\s*(\w+)\s+in\s+/g],
};

/** What happens in a file that a rule or a value cares about: [{ k, at, ... }]. */
function eventsOf(R, f) {
  const { bare, close, lang, strings } = f;
  const out = [];
  for (const m of bare.matchAll(SETS[lang])) {
    const from = m.index + m[0].length;
    const stop = lang === "go" && /^(?:if|switch|for)\b/.test(m[0].trim()) ? "{" : "";
    let to = endOf(f, from, stop);
    // "a, b = x, y": all of the right side
    const many = /,/.test(m[1]);
    while (many && bare[to] === "," && to - from < 2000) to = endOf(f, to + 1, stop);
    const start = m.index + m[0].indexOf(m[1]);
    out.push({ k: "set", at: to, where: start, name: m[1].replace(/\s+/g, ""), op: m[2], from, to });
  }
  if (lang === "py") for (const m of bare.matchAll(/\b([A-Za-z_]\w*)\s*:=\s*/g)) out.push({ k: "set", at: endOf(f, m.index + m[0].length), where: m.index, name: m[1], op: "=", from: m.index + m[0].length, to: endOf(f, m.index + m[0].length) });
  // "with tarfile.open(x) as tar:"
  if (lang === "py") for (const m of bare.matchAll(/^[ \t]*(?:async[ \t]+)?with\b[ \t]*/gm)) {
    const start = m.index + m[0].length;
    const stop = endOf(f, start, ":");
    const x = /\s+as\s+([A-Za-z_]\w*)\s*$/.exec(bare.slice(start, stop));
    if (x && !/,/.test(bare.slice(start, start + x.index).replace(/\([^()]*\)/g, ""))) out.push({ k: "set", at: stop, where: m.index, name: x[1], op: "=", from: start, to: start + x.index });
  }
  if (lang === "cs") for (const m of bare.matchAll(/\b(CommandText|Arguments)\s*\+?=(?!=)\s*/g)) out.push({ k: "prop", at: m.index, name: m[1], from: m.index + m[0].length, to: endOf(f, m.index + m[0].length) });
  for (const re of LOOPS[lang]) {
    for (const m of bare.matchAll(re)) {
      const from = m.index + m[0].length;
      if (lang === "php") {
        const open = m.index + m[0].indexOf("(");
        const as = bare.slice(open, close[open] || open).search(/\bas\b/);
        if (as > 0) out.push({ k: "loop", at: close[open], where: m.index, names: bare.slice(open + as + 2, close[open]).match(/\$\w+/g) ?? [], from, to: open + as });
      } else out.push({ k: "loop", at: from, where: m.index, names: m[1].match(/\w+/g) ?? [], from, to: lang === "py" ? endOf(f, from, ":") : endOf(f, from) });
    }
  }
  if (lang === "rb") for (const m of bare.matchAll(/([\w.@[\]:"'()]{1,120})\.(?:each|map|each_with_index|select)\s*(?:do|\{)\s*\|([^|\n]{1,60})\|/g)) out.push({ k: "loop", at: m.index + m[0].length, where: m.index, names: m[2].match(/\w+/g) ?? [], from: m.index, to: m.index + m[1].length });
  // what is tested
  const ifs = lang === "py" ? /^[ \t]*(?:elif|if|while|assert)\b/gm : lang === "rb" ? /\b(?:if|elsif|unless|while)\b/g : /\b(?:if|elseif|while|switch|when|match|require|check)\s*(?=\()|\b(?:if|switch)\b/g;
  let lineEnd = -1;
  let many = 0;
  for (const m of bare.matchAll(ifs)) {
    // nobody writes forty tests on one line, or one of two thousand characters
    if (m.index > lineEnd) {
      lineEnd = bare.indexOf("\n", m.index);
      if (lineEnd < 0) lineEnd = bare.length;
      many = 0;
    }
    if (++many > 40) continue;
    let from = m.index + m[0].length;
    let to;
    if (lang === "py") to = endOf(f, from, ":");
    else if (lang === "rb") to = endOf(f, from);
    else {
      const open = skip(f, from, bare.length);
      if (bare[open] === "(" && close[open] && lang !== "go") (from = open + 1), (to = close[open]);
      else if (lang === "go") to = endOf(f, from, "{");
      else continue;
      // Go: "if err := check(x); err != nil"
      if (lang === "go" && bare[to] === ";") (from = to + 1), (to = endOf(f, from, "{"));
    }
    // Ruby: "redirect_to x if x.start_with?("/")" tests x first, though it stands last
    const line = lang === "rb" ? bare.lastIndexOf("\n", m.index - 1) + 1 : 0;
    const last = lang === "rb" && /[^\s=(,|&{;]\s*$/.test(bare.slice(line, m.index)) && !/\b(?:then|do|else|return)\s*$/.test(bare.slice(line, m.index));
    out.push({ k: "if", at: last ? line : to, where: m.index, from, to: Math.min(to, from + 2000) });
  }
  // "switch sort { case "id": ... default: sort = "id" }" lets through only what it names
  const picks = lang === "py" ? /^[ \t]*match[ \t]+(?=[^\n=]*:[ \t]*$)/gm : lang === "rb" ? /\bcase[ \t]+(?=\S)/g : lang === "kt" ? /\bwhen\s*(?=\()/g : /\bswitch\b\s*/g;
  for (const m of bare.matchAll(picks)) {
    const from = m.index + m[0].length;
    const to = lang === "py" ? endOf(f, from, ":") : lang === "rb" ? endOf(f, from) : bare[from] === "(" && close[from] ? close[from] + 1 : lang === "go" ? endOf(f, from, "{") : 0;
    if (!to) continue;
    const open = skip(f, to, bare.length);
    const stop = lang === "py" ? pyEnd(f, to + 1, indentAt(bare, m.index)) : lang === "rb" ? to + 4000 : bare[open] === "{" ? close[open] || to : to;
    const inside = bare.slice(to, Math.min(stop, to + 20_000));
    if (lang === "py" ? /^[ \t]*case[ \t]+_[ \t]*:/m.test(inside) : lang === "rb" ? /^[ \t]*else\b/m.test(inside.split(/^[ \t]*end\b/m, 1)[0]) : lang === "kt" ? /\belse\s*->/.test(inside) : /\bdefault\s*(?::|=>)/.test(inside)) out.push({ k: "pick", at: to, where: m.index, from, to });
  }
  // the calls
  const table = TABLE[lang];
  const defs = defsOf(R, lang);
  for (const m of bare.matchAll(/(?<!\w)([A-Za-z_]\w*)[ \t]*(?:<[\w<>,?. [\]]{1,60}>)?\(/g)) {
    const name = m[1];
    const open = m.index + m[0].length - 1;
    if (!close[open]) continue;
    const spec = table.get(name);
    let own = defs.has(name);
    const asked = (CHECK_CALL.test(name) && !THERE.test(name)) || (name === "require" && bare[m.index - 1] === "." && /^(?:java|kt|cs)$/.test(lang)) || (/^is|^InvalidInput|^argument|^state/i.test(name) && CHECKER.test(bare.slice(Math.max(0, m.index - 40), m.index)));
    if (!spec && !own && !asked && !ADD_CALL.test(name) && lang !== "go") continue;
    let recv = bare.slice(Math.max(0, m.index - 90), m.index);
    const nl = recv.lastIndexOf("\n");
    if (nl >= 0 && !/^\s*(?:\??\.|->|&\.)/.test(recv.slice(nl + 1))) recv = recv.slice(nl + 1);
    recv = recv.replace(/\s+(?=\.|->)/g, "");
    if (spec) for (const s of spec) if (s[0].test(recv) && (!s[4] || says(f, s[4])) && !/\b(?:def|function|func|fun)\s+(?:\([^()]*\)\s*)?$/.test(recv)) out.push({ k: "sink", at: m.index, open, spec: s, name });
    const start = /(?:^|[\n;{}])\s*(?:await\s+)?([\w$.:>()-]*)$/.exec(bare.slice(Math.max(0, m.index - 80), m.index));
    if (start && ADD_CALL.test(name)) out.push({ k: "add", at: close[open], where: m.index, name: /([\w$@]+(?:(?:\.|->)\w+)?)(?:\.|->)$/.exec(start[1])?.[1], open });
    if (start && asked) out.push({ k: "check", at: close[open], where: m.index, from: open + 1, to: close[open], open });
    if (lang === "go" && /^(?:ShouldBind\w*|Bind\w*|MustBind\w*|BodyParser|QueryParser|Decode|Unmarshal)$/.test(name)) out.push({ k: "bind", at: close[open], where: m.index, name, open });
    // "run" and "get" are also what everything else is asked: a function of this file's own only when nothing stands before it
    if (own && COMMON.test(name)) own = NONE.test(recv) || /(?:\bself|\bcls|\bthis|\bstatic)(?:\.|->|::)$/.test(recv);
    if (own) out.push({ k: "call", at: m.index, name, open, recv });
  }
  if (lang === "php") {
    const say = (from, name) => {
      let to = endOf(f, from);
      while (bare[to] === "," && name === "echo") to = endOf(f, to + 1);
      return to;
    };
    for (const m of bare.matchAll(/(?<![\w$>:\\])(echo|print|include_once|include|require_once|require|die|exit)\b\s*/g)) {
      const from = m.index + m[0].length;
      out.push({ k: "say", at: m.index, name: m[1], from, to: say(from, m[1]) });
    }
    for (const i of f.echoes) out.push({ k: "say", at: i, name: "echo", from: i, to: say(i, "echo") });
  }
  if (lang === "rb") {
    for (const m of bare.matchAll(/(^|[^\w.:@])(system|exec|eval|spawn|redirect_to|send_file|raw|redirect|render)[ \t]+(?=["'`\w@:#%])/gm)) {
      const at = m.index + m[1].length;
      const from = m.index + m[0].length;
      for (const s of table.get(m[2]) ?? []) if (s[0].test("") || s[0] === NONE) out.push({ k: "sink", at, from, spec: s, name: m[2] });
    }
    for (const m of bare.matchAll(/\.(where|find_by_sql|execute|having|joins|from|not)[ \t]+(?=["'`])/g)) out.push({ k: "sink", at: m.index, from: m.index + m[0].length, spec: table.get(m[1])[0], name: m[1] });
    for (const m of bare.matchAll(/\.html_safe\b/g)) out.push({ k: "safe", at: m.index });
  }
  if (lang === "php" || lang === "rb") for (const [at, s] of strings) if (s.tick) out.push({ k: "tick", at, s });
  if (lang === "py" || lang === "java" || lang === "kt" || lang === "cs") for (const m of bare.matchAll(/(?<![\w.])return\b[ \t(]*/g)) out.push({ k: "return", at: m.index, from: m.index + 6 });
  return out;
}

const DEFS = {
  py: /^[ \t]*(?:async[ \t]+)?def[ \t]+(\w+)/gm,
  php: /\bfunction[ \t]+&?(\w+)\s*\(/g,
  rb: /^[ \t]*def[ \t]+(?:self\.)?(\w+)/gm,
  go: /^func\s+(?:\([^)\n]*\)\s*)?(\w+)/gm,
  java: /[\w>\]][ \t]+(\w+)\s*\([^;{}()]{0,400}(?:\([^()]*\)[^;{}()]{0,200}){0,4}\)\s*(?:throws[\w\s,.]{1,200})?\{/g,
  kt: /\bfun\s+(?:<[^<>\n]*>\s*)?(\w+)\s*\(/g,
};
DEFS.cs = DEFS.java;
const COMMON = /^(?:get|set|post|put|delete|patch|run)$/;
/** Whether a file is a tool of the developer's. A PHP page in tools/ that reads a form is open to visitors like any other. */
const isTool = (p, text) => TOOLING.test(p) && !(/(?:^|\/)(?:tools?|scripts?)\/[^/]+\.php$/i.test(p) && !TOOLING.test(p.replace(/(?:tools?|scripts?)\/(?=[^/]+$)/i, "")) && /\$_(?:GET|POST|REQUEST|FILES)\b/.test(text));
/** Where each function of a project is written, in one language: Map(name -> files). */
function defsOf(R, lang) {
  if (R.defs.has(lang)) return R.defs.get(lang);
  const all = new Map();
  for (const [p, text] of R.files) {
    if (langOf(p) !== lang || text.length > 1_500_000 || isTool(p, text)) continue;
    for (const m of text.matchAll(DEFS[lang])) {
      if (/^(?:__\w+__|if|for|while|switch|catch|main|init|setUp|test\w*)$/.test(m[1])) continue;
      const list = all.get(m[1]);
      if (!list) all.set(m[1], [p]);
      else if (list.at(-1) !== p) list.push(p);
    }
  }
  R.defs.set(lang, all);
  R.back();
  return all;
}

const flat = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
const baseOf = (p) => p.slice(p.lastIndexOf("/") + 1).replace(/\.\w+$/, "");
/** The project's own function a call goes to, when that is plain from what stands before it: { f, scope }, or null. */
function target(R, f, scope, name, recv) {
  const files = defsOf(R, f.lang).get(name);
  if (!files || files.length > 12) return null;
  const who = /([\w$]+)\s*(?:\([^()]*\)\s*)?(?:\??\.|->|::)$/.exec(recv)?.[1];
  const find = (file, ok) => {
    const g = sourceOf(R, file);
    const s = g.scopes.filter((x) => !x.top && x.name === name && ok(x));
    return s.length === 1 ? { f: g, scope: s[0] } : null;
  };
  if (!who) {
    if (files.includes(f.file)) return find(f.file, (x) => !x.cls || f.lang !== "py");
    if (f.lang === "py") {
      const m = [...f.code.matchAll(/^[ \t]*from[ \t]+([\w.]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n]*)/gm)].find((x) => new RegExp(`\\b${name}\\b`).test(x[2]));
      const mod = m?.[1].replace(/^\.+/, "").replaceAll(".", "/");
      const file = mod === undefined ? null : files.filter((p) => p.endsWith(`${mod}.py`) || p.endsWith(`${mod}/__init__.py`));
      return file?.length === 1 ? find(file[0], (x) => !x.cls) : null;
    }
    if (f.lang === "go") {
      const dir = f.file.slice(0, f.file.lastIndexOf("/") + 1);
      const near = files.filter((p) => p.slice(0, p.lastIndexOf("/") + 1) === dir);
      return near.length === 1 ? find(near[0], () => true) : null;
    }
    return files.length === 1 && f.lang === "php" ? find(files[0], (x) => !x.cls) : null;
  }
  if (/^(?:self|cls|this|\$this|static)$/.test(who)) return files.includes(f.file) ? find(f.file, (x) => x.cls?.name === scope.cls?.name) : null;
  // userService.find(x) is UserService's, db.get_user(x) is db.py's
  // svc: ItemService, svc = ItemService(): the class it is said to be, or the name it goes by
  let type = "";
  for (let s = scope; s && !type; s = s.up) type = s.params.find((p) => p.name.replace(/^\$/, "") === who)?.type ?? "";
  type ||= new RegExp(`(?<![\\w$])\\$?${who.replace(/\$/g, "")}\\s*(?::\\s*([A-Z]\\w*)|(?::\\s*\\w+\\s*)?=\\s*(?:new\\s+)?([A-Z]\\w*)\\()`).exec(f.code)?.slice(1).find(Boolean) ?? "";
  // "private ItemService $items", "private readonly IItemService _items;"
  if (!type && /^(?:php|java|cs)$/.test(f.lang)) type = new RegExp(`\\b([A-Z]\\w*)(?:<[\\w<>, ]{1,60}>)?[ \\t]+\\$?${plainly(who.replace(/\$/g, ""))}[ \\t]*[;=,)]`).exec(f.code)?.[1] ?? "";
  if (f.lang === "cs") type = type.replace(/^I(?=[A-Z][a-z])/, "");
  const w = flat(/([A-Z]\w*)\W*$/.exec(type)?.[1] ?? who);
  if (w.length < 2) return null;
  const hits = files.map((p) => find(p, (x) => (x.cls ? flat(x.cls.name) === w || (w.length > 3 && flat(x.cls.name).endsWith(w)) || flat(x.cls.name).replace(/impl$/, "") === w || flat(baseOf(p)) === w : flat(baseOf(p)) === w || flat(p.split("/").at(-2) ?? "") === w))).filter(Boolean);
  return hits.length === 1 ? hits[0] : null;
}

/** Whether an admin was asked for before `at`: what an admin may do is not a visitor's way in. */
function forAdmin(S, at) {
  const { f, scope } = S;
  if (scope.admin === undefined) {
    const ways = `${scope.head} ${scope.cls?.head ?? ""} ${scope.params.map((p) => p.raw).join(" ")}`;
    f.admin ??= /dependencies\s*=\s*\[[^\]\n]*admin|before_action\s+:\w*admin|^\s*(?:Route|\$router)[^\n]*middleware[^\n]*admin/im.test(f.code);
    if (f.admin || ADMIN.test(ways) || ADMIN_TEXT.test(ways)) scope.admin = 0;
    else {
      const a = f.bare.slice(scope.from, scope.to).search(ADMIN);
      const b = f.code.slice(scope.from, scope.to).search(ADMIN_TEXT);
      scope.admin = Math.min(a < 0 ? Infinity : scope.from + a, b < 0 ? Infinity : scope.from + b);
    }
  }
  return scope.admin < at || (S.up ? forAdmin(S.up, S.scope.at ?? at) : false);
}

function say(S, id, x, at) {
  const { R, f } = S;
  if (forAdmin(S, at)) return;
  const from = x.from ?? (x.at === undefined ? null : `${f.file}:${lineOf(f.text, x.at)}`);
  const fix = FIXES[id]?.[f.lang];
  const p = place(f.file, f.text, at, { lang: f.lang, ...(fix ? { fix } : {}) });
  if (from && from !== `${p.file}:${p.line}`) p.from = from;
  R.add(id, p);
}

/** The parts of a command, told apart where a list has its commas. */
const partsOf = (p) => {
  const out = [[]];
  for (const x of p) x === SEP ? out.push([]) : out.at(-1).push(x);
  return out;
};
const textOf = (p) => (p?.length && p.every((x) => x.s !== undefined) ? p.map((x) => x.s).join("").trim() : null);

function sink(S, e) {
  const { f } = S;
  const { code, close, lang } = f;
  const [, id, how, which = 0] = e.spec;
  const args = e.open === undefined ? unbracketed(f, e.from) : listAt(f, e.open);
  const whole = e.open === undefined ? code.slice(e.from, args.at(-1)[1]) : code.slice(e.open + 1, close[e.open]);
  const named = (name) => args.find(([a, b]) => new RegExp(`^\\s*${name}\\s*[=:](?!=)`).test(code.slice(a, b)));
  const plain = lang === "py" ? args.filter(([a, b]) => !/^\s*\w+\s*=(?!=)/.test(code.slice(a, b))) : args;
  const val = (r) => (r ? value(S, r[0], r[1]) : []);
  // where(["name = ?", x]), find_by_sql(["SELECT ...", x]): the first is the query, the rest goes next to it
  const query = (r) => {
    const k = r && lang === "rb" ? skip(f, r[0], r[1]) : -1;
    return k >= 0 && f.bare[k] === "[" && close[k] ? listAt(f, k)[0] : r;
  };
  const list = () => args.flatMap((r, i) => (i ? [SEP, ...val(r)] : val(r)));
  const arg = typeof which === "number" ? plain[which] : which === "last" ? args.at(-1) : which === "all" || which === "rest" || which === "format" || which === "print" ? null : named(which) ?? plain[0];
  const go = (mode, p, rule = id) => {
    const x = judge(S, mode, p);
    if (x) say(S, rule, x, e.at);
    return !!x;
  };
  const opened = (p) => {
    if (go("path", p.map((x) => (x.name ? { ...x, how: "hidden", t: undefined, u: true } : x)))) return;
    // an upload written under the name it came with (PHP and Go take the folders off themselves, and Django does)
    if (/^(?:py|java|kt|cs)$/.test(lang) && !(lang === "py" && says(f, /django/) && !says(f, /flask|fastapi/))) go("save", p, "upload-path");
  };
  switch (how) {
    case "none": return;
    case "sql":
    case "part": {
      let r = arg;
      // Go: db.Query(ctx, sql), as pgx has it
      if (lang === "go" && which === 0 && /^\s*(?:ctx|c|[\w.]*[cC]ontext(?:\.\w+)?(?:\(\s*\))?)\s*$/.test(code.slice(...(arg ?? [0, 0]))) && args[1]) r = args[1];
      const p = which === "all" ? list().filter((x) => x !== SEP) : val(query(r ?? named("sql|query|statement")));
      // on something that is not known to be a database, the text itself has to be a query; a query that was prepared
      // is given values here, not text
      if (how === "sql" && !STATEMENT.test(litOf(p)) && (tainted(p) || p.some((x) => x.u)) && ((!SQL_ONLY.test(e.name) && !isDb(S, e)) || isPrepared(S, e))) return;
      // shop.Order(id) is a function of somebody's, db.Order(sort) is gorm's
      if (lang === "go" && how === "part" && !says(f, /gorm|squirrel|goqu|xorm|\bbun\b|go-pg/) && !isDb(S, e)) return;
      if (!go(how, p) && how === "sql") pastedIn(S, p, e.at);
      return;
    }
    case "ruby": {
      // where("name = '#{x}'"), not where(name: x) nor where("name = ?", x)
      const p = val(query(args[0]));
      if (p.length > 1 && p.some((x) => x.s) && !/^\s*\w+:|^\s*:?\w+\s*=>/.test(whole)) go("part", p);
      return;
    }
    // popen("ls #{x}") goes through a shell, popen(["ls", x]) does not
    case "listed":
    case "start": {
      if (how === "listed" && !/^\s*(?:\[|array\s*\()/.test(code.slice(...(arg ?? [0, 0])))) return void go("any", val(arg));
      if (/\bshell\s*=\s*True/.test(whole)) return void go("any", val(arg ?? named("args|cmd")).filter((x) => x !== SEP));
      const p = which === "all" || which === "rest" ? partsOf(list().slice(0)) : partsOf(val(arg));
      if (which === "rest") p.shift();
      // the visitor names the program, or their words go to a shell
      if (live(S, p[0]).some(([x, i]) => before(p[0], i)?.trim() === "" && !x.obj && !x.name)) return void go("any", p[0]);
      const name = textOf(p[0]);
      const line = lang === "cs" ? /^\s*[/-]c\b/i.test(litOf(p[1] ?? [])) : /^(?:-\w*c|\/c|-command|-e)$/i.test(textOf(p[1]) ?? "");
      if (name && (SHELL.test(name) || (/^(?:python\d?|node|ruby|perl|php)$/.test(name) && line)) && line) go("any", (lang === "cs" ? p.slice(1) : p.slice(2)).flat());
      return;
    }
    case "java": {
      // Runtime.exec cuts the text at its spaces and starts no shell: only a program or a shell of the visitor's is one
      const p = val(args[0]);
      const parts = partsOf(p);
      if (parts.length > 1 ? SHELL.test(textOf(parts[0]) ?? "") : /^\s*(?:\S*[\\/])?(?:sh|bash|cmd|cmd\.exe|powershell|curl|wget|python\d?|perl|ssh|tar|git|find)\s/i.test(litOf(p))) go("any", p.filter((x) => x !== SEP));
      else go("whole", parts[0]);
      return;
    }
    case "yaml": return /Safe|BaseLoader/.test(whole) || !/Loader/.test(whole) ? undefined : void go("any", val(arg));
    case "oldyaml": return /safe|permitted/.test(whole) || !S.R.oldRuby ? undefined : void go("any", val(arg));
    case "php": return /allowed_classes/.test(whole) ? undefined : void go("any", val(arg));
    case "typed": return /text\/html/.test(whole) ? void go("html", val(arg)) : undefined;
    case "page": {
      // Flask and Django send text as a page unless told otherwise
      if (/content_type\s*=\s*["'](?!text\/html)|mimetype\s*=\s*["'](?!text\/html)/.test(whole)) return;
      const p = val(arg);
      return void (p.length > 1 || (p.length === 1 && !p[0].obj) ? go("html", p) : 0);
    }
    case "tags": {
      const p = which === "print" ? filled(S, val(args[1]), args.slice(2), 0) : val(arg).filter((x) => x !== SEP);
      const q = lang === "java" && /^(?:printf|format)$/.test(e.name) ? filled(S, val(args[0]), args.slice(1), 0) : p;
      return /<\/?[a-z!]/i.test(litOf(q)) && !/application\/json|text\/plain/.test(code.slice(S.scope.from, e.at)) ? void go("html", q) : undefined;
    }
    case "html": return void go("html", which === "format" ? filled(S, val(args[0]), args.slice(1), 0) : val(arg));
    case "self": {
      // Path(x).read_text(), (FOLDER / name).unlink()
      const a = chainStart(f, e.at);
      const dot = /\s*(?:\??\.|->)\s*$/.exec(f.bare.slice(a, e.at));
      return dot ? opened(value(S, a, a + dot.index)) : undefined;
    }
    case "selfurl": {
      const a = chainStart(f, e.at);
      const dot = /\s*(?:\??\.|->)\s*$/.exec(f.bare.slice(a, e.at));
      const t = f.bare.slice(a, e.at);
      return dot && (/\bURL\b/.test(t) || S.about.get(t.slice(0, dot.index).trim())?.url) ? void go("url", value(S, a, a + dot.index)) : undefined;
    }
    case "open": {
      // file_get_contents opens a file or an address: which one, the name says
      const p = val(arg);
      const x = live(S, p)[0]?.[0];
      if (!x) return;
      if (x.url || /(?:url|uri|link|href|src|feed|site|webhook|endpoint|image|img)$/i.test(x.t) || /^https?:/.test(litOf(p))) return void go("url", p, "fetch-visitor");
      return void go("path", p);
    }
    case "client": {
      const x = judge(S, "url", val(arg));
      return x && isHttp(S, e, x) ? say(S, id, x, e.at) : undefined;
    }
    case "curl": return /CURLOPT_URL\b/.test(code.slice(...(args[1] ?? [0, 0]))) ? void go("url", val(arg)) : undefined;
    case "location": {
      const p = val(arg);
      const m = /^\s*location\s*:\s*/i.exec(p[0]?.s ?? "");
      return m ? void go("go", [{ s: p[0].s.slice(m[0].length) }, ...p.slice(1)]) : undefined;
    }
    case "rails": {
      if (/only_path:\s*true|url_from|allow_other_host:\s*false/.test(whole)) return;
      return S.R.keepsHome && !/allow_other_host:\s*true/.test(whole) ? undefined : void go("go", val(args[0]));
    }
    case "inline": {
      const r = /^\s*inline:\s*/.exec(whole);
      const h = /\bhtml:\s*/.exec(whole);
      const at = e.open === undefined ? e.from : e.open + 1;
      if (r) go("any", value(S, at + r[0].length, args[0][1]));
      else if (h && /\.html_safe/.test(whole)) go("html", value(S, at + h.index + h[0].length, args[0][1]), "html-visitor");
      return;
    }
    case "save": {
      if (says(f, /django/) && lang === "py" && !says(f, /flask|fastapi/)) return;
      for (const r of which === "all" ? args : [arg]) if (r && go("save", val(r))) return;
      return;
    }
    case "path": return opened(val(arg));
    case "program": {
      const p = val(arg);
      const x = live(S, p).find(([y]) => y.name)?.[0];
      const next = x ? p.slice(p.indexOf(x) + 1) : [];
      if (x && !next.some((y) => /\.\w+$/.test(y.s ?? ""))) say(S, id, x, e.at);
      return;
    }
    case "moved": {
      const p = val(arg);
      const x = live(S, p).find(([y]) => y.name)?.[0];
      return x && /public_path|storage_path\(\s*["']app\/public|public/.test(whole + litOf(value(S, args[0][0], args[0][1]))) ? say(S, id, x, e.at) : undefined;
    }
    case "unzip": {
      if (/filter\s*=/.test(whole)) return;
      const a = chainStart(f, e.at);
      const t = f.bare.slice(a, e.at);
      const about = S.about.get(/^\s*(\w+)\s*\./.exec(t)?.[1] ?? "");
      const tar = /\btarfile\b/.test(t) || about?.fn === "tarfile.open" || about?.fn === "open" || about?.fn === "tarfile.TarFile";
      const x = tar ? (about?.pieces ?? [])[0] ?? live(S, touched(S, a, e.at))[0]?.[0] : null;
      return x && !isChecked(S, x.t) ? say(S, id, x, e.at) : undefined;
    }
    case "view": return views(S, e, args);
    case "model": {
      const key = args[0] ? literal(f, ...args[0]) : null;
      const x = args[1] ? judge(S, "html", val(args[1])) : null;
      if (key && x) S.R.shown.push({ view: "", name: key, at: `${f.file}:${lineOf(f.text, e.at)}` });
      return;
    }
    default: go(how, val(arg));
  }
}

/** What a call is given without brackets, as Ruby writes it: redirect_to path, allow_other_host: false. */
function unbracketed(f, from) {
  const out = [[from, endOf(f, from)]];
  while (f.bare[out.at(-1)[1]] === "," && out.length < 12) out.push([out.at(-1)[1] + 1, endOf(f, out.at(-1)[1] + 1)]);
  return out;
}

/** Where the chain a method is called on starts: "Path(x)" of "Path(x).read_text(". */
function chainStart(f, at) {
  let k = at - 1;
  const min = at - 3000;
  for (;;) {
    while (k >= 0 && k > min && /[\w.$?@!]/.test(f.bare[k])) k--;
    if (k < 0) return 0;
    if (k <= min) return at;
    if ((f.bare[k] === ")" || f.bare[k] === "]") && f.close[k] && f.close[k] < k) k = f.close[k] - 1;
    else if (f.bare[k] === ">" && f.bare[k - 1] === "-") k -= 2;
    else if (/\s/.test(f.bare[k]) && (/^\s*(?:\.|->)/.test(f.bare.slice(k, k + 80)) || /\bnew\s*$/.test(f.bare.slice(Math.max(0, k - 5), k + 1)))) k--;
    else return k + 1;
  }
}

/** The visitor's pieces anywhere between two places, whatever is done with them. */
function touched(S, a, b) {
  const { f } = S;
  const out = [];
  if ((f.work -= b - a) < 0) return out;
  for (let k = a; k < b && out.length < 24; k++) {
    const s = f.strings.get(k);
    if (s) {
      for (const x of s.parts) if (x.from !== undefined) out.push(...touched(S, x.from, x.to));
      k = Math.max(k, s.end - 1);
      continue;
    }
    if (!/[A-Za-z_@$]/.test(f.bare[k]) || /[\w.$]/.test(f.bare[k - 1] ?? "")) continue;
    const w = wordAt(f, k);
    if (!w) continue;
    const r = operand(S, k, b);
    const t = r.p.filter((x) => x.t);
    if (t.length) {
      out.push(...t);
      k = Math.max(k, r.end - 1);
    } else {
      const about = S.about.get(w);
      if (about) out.push(...about.pieces);
      else if (r.touch.length) out.push(...r.touch.map((x) => ({ t: x, how: "any" })));
      k += w.length - 1;
    }
  }
  return out;
}

const PASTED = /(?:=|\blike|<>|,|\()\s*'%?(?:["'{$%]|\$\{|#\{)/i;
/** A value put between quotes inside a query, in a function that is given it: from where cannot be read here. */
function pastedIn(S, p, at) {
  const { f, scope, R } = S;
  if (!R.web.has(f.lang) || scope.top || !SQL.test(litOf(p)) || /\b(?:read_csv|read_parquet|COPY|ATTACH|PRAGMA|VACUUM|interval|date|timestamp)\b/i.test(litOf(p))) return;
  if (says(f, /sys\.argv|argparse|\bclick\b|\btyper\b|Migration|duckdb|sqlglot/)) return;
  for (let i = 1; i < p.length - 1; i++) {
    const x = p[i];
    if (!x.u || !x.id || !/(?:=|\blike|<>|,|\()\s*'%?$/i.test(p[i - 1].s ?? "") || !/^%?'/.test(p[i + 1].s ?? "")) continue;
    const name = scope.params.find((q) => q.name.replace(/^\$/, "") === x.id.replace(/^\$/, ""));
    if (!name || CLEAN_TYPE.test(name.type) || /date|time|day|month|year|start|end|since|until|table|schema|column|path|uuid|hash|status|type|kind|currency|lang/i.test(x.id)) continue;
    // somebody asks about it first
    if (new RegExp(`\\b(?:if|assert|unless)\\b[^\\n]*\\b${plainly(x.id.replace(/^\$/, ""))}\\b[^\\n]*(?:\\bin\\b|match|valid|allow|isal|isdigit|safe)`, "i").test(f.bare.slice(scope.from, at))) continue;
    say(S, "sql-pasted", {}, at);
    return;
  }
}

/** What a page is drawn with: the visitor's words a template is given, by the name they have there. */
function views(S, e, args) {
  const { f, R } = S;
  const at = `${f.file}:${lineOf(f.text, e.at)}`;
  let view = null;
  const put = (name, a, b) => {
    const x = judge(S, "html", value(S, a, b));
    if (x && !x.obj) R.shown.push({ view, name, at });
  };
  const dict = (a, b) => {
    const k = skip(f, a, b);
    if (/[{[]/.test(f.bare[k])) {
      for (const [c, d] of listAt(f, k)) {
        const m = /^\s*(["'])(\w+)\1\s*(?::|=>)/.exec(f.code.slice(c, d));
        if (m) put(m[2], c + m[0].length, d);
      }
      return;
    }
    const w = wordAt(f, k);
    const kept = S.dicts.get(w);
    if (kept) return dict(kept[0], kept[1]);
    if (w === "compact") for (const m of f.code.slice(a, b).matchAll(/["'](\w+)["']/g)) named(m[1]);
  };
  const named = (name) => {
    const v = lookup(S, `$${name}`);
    const x = v ? judge(S, "html", v.p) : null;
    if (x && !x.obj) R.shown.push({ view, name, at });
  };
  for (const [a, b] of args) {
    const text = literal(f, a, b);
    if (text !== null && view === null) {
      view = text;
      continue;
    }
    if (view === null) continue;
    const m = f.lang === "py" ? /^\s*(\w+)\s*=(?!=)/.exec(f.code.slice(a, b)) : null;
    if (m && m[1] !== "context") put(m[1], a + m[0].length, b);
    else dict(a + (m ? m[0].length : 0), b);
  }
}

/** One thing that happens in a function, with what it does to the names in it. */
function step(S, e) {
  const { f, R } = S;
  const { bare, code, lang } = f;
  const set = (name, p, a, b, fn) => {
    const old = S.env.get(name);
    const ind = indentAt(bare, e.where ?? e.at);
    if (!tainted(p) && old && tainted(old.p)) {
      const self = new RegExp(`(?<![\\w$])${plainly(name)}(?![\\w])`).test(bare.slice(a, b));
      const plain = p.every((x) => x.s !== undefined);
      // "if not q: q = 'all'" and "else: q = ''" leave the visitor's own words in q the rest of the time
      if (plain && !self && (ind > old.ind || /\b(?:else|except|catch|rescue)\b/.test(bare.slice(old.at, e.at)))) return;
    }
    S.env.set(name, { p: p.slice(0, 80), ind, at: e.at });
    if (tainted(p)) return void S.about.delete(name);
    const seen = touched(S, a, b);
    if (seen.length) S.about.set(name, { keys: [...new Set(seen.map((x) => x.t))], pieces: seen.slice(0, 24), fn, url: /\bURL\b/.test(bare.slice(a, b)) });
    else S.about.delete(name);
  };
  const fnOf = (a, b) => /^\s*(?:await\s+|new\s+)?!?([\w.$:>-]+?)\s*(?:<[^<>()]*>)?\s*\(/.exec(bare.slice(a, b))?.[1].split(/->|::/).at(-1) ?? "";
  switch (e.k) {
    case "set": {
      const { from, to } = e;
      const op = e.op;
      if (op === "=" || op === ":=") {
        const k = skip(f, from, to);
        if (/[{[]/.test(bare[k] ?? "")) S.dicts.set(e.name, [k, to]);
      }
      const names = e.name.replace(/[()]/g, "").split(",").filter(Boolean);
      if (lang === "go" && /^\s*range\b/.test(bare.slice(from, to))) {
        const p = value(S, from + bare.slice(from, to).indexOf("range") + 5, to);
        const one = p.filter((x) => x.t && !isChecked(S, x.t)).slice(0, 1).map((x) => ({ ...x, obj: false }));
        if (one.length) set(names[1] ?? names[0], one, from, to, "");
        return;
      }
      if (/\[/.test(e.name)) {
        const base = /^[\w$@.]+/.exec(e.name.replace(/->/g, "."))?.[0];
        const p = value(S, from, to);
        if (/\[\s*\]$/.test(e.name)) return base && add(S, base, p, e);
        // data["page"] = int(data["page"])
        const open = bare.indexOf("[", e.where);
        const key = literal(f, open + 1, f.close[open] || open + 1);
        const old = lookup(S, base);
        if (key !== null && old && !tainted(p)) for (const x of old.p) if (x.t) S.checked.add(`${x.t}.${key}`);
        return;
      }
      if (names.length > 1) {
        const parts = [];
        for (let a = from; a < to; ) {
          const b = endOf(f, a);
          parts.push([a, b]);
          a = b + 1;
        }
        if (parts.length === names.length) return names.forEach((x, i) => set(x, value(S, ...parts[i]), ...parts[i], fnOf(...parts[i])));
        const p = value(S, from, to);
        // Go: "name, err := f()", "v, ok := allowed[x]"; Python: "a, b = x.split()"
        if (lang === "go") {
          set(names[0], p, from, to, fnOf(from, to));
          const seen = touched(S, from, to);
          if (!tainted(p) && seen.length && names[1] !== "_") S.about.set(names[1], { keys: seen.map((x) => x.t), pieces: seen, fn: names[1] === "ok" ? "is_ok" : fnOf(from, to) });
        } else for (const x of names) set(x.replace(/^\*/, ""), p, from, to, fnOf(from, to));
        return;
      }
      const p = value(S, from, to);
      if (op === "=" || op === ":=" || op === "") set(names[0], p, from, to, fnOf(from, to));
      else if (op === "||=" || op === "??=") {
        const old = lookup(S, names[0]);
        if (!old || !tainted(old.p)) set(names[0], p, from, to, fnOf(from, to));
      } else add(S, names[0], p, e);
      return;
    }
    case "add": {
      if (!e.name) return;
      // sb.append(" WHERE a = '").append(name).append("'")
      const p = [];
      for (let open = e.open, go = 0; open && go < 40; go++) {
        const [a] = listAt(f, open).slice(-1);
        if (a) p.push(...(go ? [] : [SEP]), ...value(S, a[0], a[1]));
        const next = /^\s*\.\s*(?:append|Append(?:Line)?)\s*\(/.exec(bare.slice(f.close[open] + 1, f.close[open] + 200));
        open = next ? f.close[open] + next[0].length : 0;
      }
      if (p.length) add(S, e.name.replace("->", "."), p, e);
      return;
    }
    case "loop": {
      const p = value(S, e.from, e.to).filter((x) => x.t && !isChecked(S, x.t));
      const x = p[0] ?? touched(S, e.from, e.to).find((y) => !isChecked(S, y.t) && /\.items\(|\.keys\(|enumerate\(|zip\(/.test(bare.slice(e.from, e.to)));
      if (x && x.how !== undefined && !x.type) for (const name of e.names) S.env.set(name, { p: [{ ...x, obj: x.how === "file", t: x.t }], ind: indentAt(bare, e.where), at: e.at });
      else for (const name of e.names) S.env.set(name, { p: [{ u: true, id: name }], ind: indentAt(bare, e.where), at: e.at });
      return;
    }
    case "if":
    case "check": {
      if (e.k === "check") {
        // $request->validate(["q" => "required"]) looks at the fields it names, by the rules it gives: rulesFor
        if (lang === "php" && /->\s*validate\s*$/.test(bare.slice(Math.max(0, e.open - 30), e.open)) && /^\s*(?:\[|array\b|\$rules\b)/.test(bare.slice(e.from, e.to))) return;
        for (const x of touched(S, e.from, e.to)) S.checked.add(x.t);
        const a = chainStart(f, e.open);
        for (const x of touched(S, a, e.open)) S.checked.add(x.t);
      } else for (const k of tests(S, e.from, e.to)) S.checked.add(k);
      return;
    }
    case "pick": {
      for (const x of [...value(S, e.from, e.to).filter((y) => y.t), ...touched(S, e.from, e.to)]) S.checked.add(x.t);
      return;
    }
    case "bind": {
      // Go: c.ShouldBindJSON(&form), json.NewDecoder(r.Body).Decode(&form), json.Unmarshal(body, &form)
      const m = /&(\w+)/.exec(bare.slice(e.open, f.close[e.open]));
      if (!m) return;
      const a = chainStart(f, e.open);
      const t = bare.slice(a, e.open);
      const ctx = /^(\w+)\./.exec(t)?.[1];
      const from = /Bind|Parser/.test(e.name) ? S.requests.get(ctx) === "ctx" : e.name === "Unmarshal" ? listAt(f, e.open)[0] && tainted(value(S, ...listAt(f, e.open)[0])) : tainted(value(S, a, a + t.lastIndexOf("."))) || touched(S, a, e.open).length > 0;
      if (!from) return;
      const type = new RegExp(`\\b(?:var\\s+${m[1]}\\s+|${m[1]}\\s*:?=\\s*(?:&|new\\()?)([\\w.]+)`).exec(bare.slice(S.scope.from, e.at))?.[1]?.split(".").at(-1);
      S.env.set(m[1], { p: [{ t: `body.${m[1]}`, how: "body", obj: true, at: e.open, type: type && classesOf(R, "go").has(type) ? type : undefined }], ind: 0, at: e.at });
      return;
    }
    case "call": {
      if (R.depth > 4) return;
      const list = listAt(f, e.open);
      if (!list.length) return;
      const vals = list.map(([a, b]) => value(S, a, b));
      if (!vals.some((p) => live(S, p).length)) return;
      const to = target(R, f, S.scope, e.name, e.recv);
      if (!to || to.scope === S.scope) return;
      const params = to.scope.params.filter((p, i) => !(i === 0 && lang === "py" && /^(?:self|cls)$/.test(p.name)));
      const got = new Map();
      vals.forEach((p, i) => {
        const l = live(S, p);
        if (!l.length || forAdmin(S, e.at)) return;
        const name = /^\s*(\w+)\s*[=:](?![=:])/.exec(code.slice(...list[i]))?.[1];
        const q = (name && params.find((x) => x.name.replace(/^\$/, "") === name)) ?? params[i];
        if (!q || CLEAN_TYPE.test(q.type)) return;
        const at = `${f.file}:${lineOf(f.text, l[0][0].at ?? e.at)}`;
        got.set(q.name, p.map((x) => (x.t ? (isChecked(S, x.t) ? U[0] : { ...x, from: x.from ?? at, at: undefined }) : x)));
      });
      if (got.size) R.queue.push({ ...to, got, depth: R.depth + 1 });
      return;
    }
    case "sink": return sink(S, e);
    case "prop": {
      const p = value(S, e.from, e.to);
      const x = e.name === "CommandText" ? judge(S, "sql", p) : /^\s*[/-]c\b/i.test(litOf(p)) ? judge(S, "any", p) : null;
      if (x) say(S, e.name === "CommandText" ? "sql-visitor" : "command-visitor", x, e.at);
      return;
    }
    case "tick": {
      const x = judge(S, "any", e.s.parts.flatMap((y) => (y.s !== undefined ? [{ s: y.s }] : value(S, y.from, y.to))));
      if (x) say(S, "command-visitor", x, e.at);
      return;
    }
    case "safe": {
      const x = judge(S, "html", value(S, chainStart(f, e.at), e.at));
      if (x) say(S, "html-visitor", x, e.at);
      return;
    }
    case "say": {
      if (/^(?:include|require)/.test(e.name)) {
        const p = value(S, e.from, e.to);
        const x = judge(S, "path", p);
        if (x) say(S, "include-visitor", x, e.at);
        return;
      }
      // after "Content-Type: application/json" it is not a page
      f.plain ??= /content-type\s*:\s*(?:application\/(?!xhtml)|text\/(?!html)|image\/)/i.exec(code)?.index ?? Infinity;
      if (f.plain < e.at) return;
      for (let a = e.from; a < e.to; ) {
        const b = endOf(f, a);
        const x = judge(S, "html", value(S, a, b));
        if (x) return say(S, "html-visitor", x, e.at);
        a = b + 1;
      }
      return;
    }
    case "return": return answer(S, e);
  }
}

/** What a route gives back: Flask sends text as a page, Spring sends "redirect:..." somewhere else. */
function answer(S, e) {
  const { f, scope } = S;
  const { lang } = f;
  const from = skip(f, e.from, e.from + 400);
  if (lang === "py") {
    if (!says(f, /\bflask\b/i) || !/@[\w.]+\.(?:route|get|post|put|delete|patch)\s*\(/.test(scope.head)) return;
    const list = f.bare[from] === "(" && f.close[from] ? listAt(f, from) : unbracketed(f, from);
    // return text, 200, {"Content-Type": "text/plain"}
    if (/content-?type["']\s*[:,]\s*["'](?!text\/html)/i.test(f.code.slice(from, list.at(-1)?.[1] ?? from))) return;
    let p = value(S, from, endOf(f, from));
    if (f.bare[from] === "(" && f.close[from]) p = value(S, ...(listAt(f, from)[0] ?? [from, from]));
    // a text made around it: a dict or a list is sent as JSON
    const x = p.length > 1 && !p.includes(SEP) ? judge(S, "html", p) : null;
    if (x) say(S, "html-visitor", x, e.at);
    return;
  }
  if (!/@(?:\w*Mapping|ResponseBody)\b/.test(scope.head) || lang === "cs") return;
  const p = value(S, from, endOf(f, from));
  const m = /^(?:redirect|forward):/.exec(p[0]?.s ?? "");
  const x = m ? judge(S, "go", [{ s: p[0].s.slice(m[0].length) }, ...p.slice(1)]) : /<\/?[a-z]/i.test(litOf(p)) ? judge(S, "html", p) : null;
  if (x) say(S, m ? "redirect-visitor" : "html-visitor", x, e.at);
}

/** "$sql .= ...", "conditions.append(...)": what was there, and what is put after it. */
function add(S, name, p, e) {
  const key = name.replace("->", ".");
  const old = lookup(S, key) ?? lookup(S, name);
  // an object of somebody else's is not a text or a list this function builds
  if (!old && p[0] === SEP) return;
  const q = [...(old?.p ?? []), ...p];
  S.env.set(old && !S.env.has(key) && S.env.has(name) ? name : key, { p: q.length > 80 ? [...q.filter((x) => x.t).slice(0, 8), ...q.slice(-70)] : q, ind: old?.ind ?? 0, at: e.at });
}

/** The words a name is made of: "_dbClient" is db, client. */
const wordsOf = (name) => name.replace(/([a-z0-9])(?=[A-Z])/g, "$1_").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Whether a file says that `name` is one of `re`: it is set to it, opened "as" it, or declared with that type. */
function made(f, name, re) {
  const { code } = f;
  for (let i = code.indexOf(name), go = 0; i >= 0 && go < 60; i = code.indexOf(name, i + name.length), go++) {
    if (/\w/.test(code[i - 1] ?? "") || /\w/.test(code[i + name.length] ?? "")) continue;
    const after = code.slice(i + name.length, i + name.length + 240).split("\n", 1)[0];
    const front = code.slice(Math.max(code.lastIndexOf("\n", i - 1) + 1, i - 240), i);
    const said = /^\s*(?::[^=\n]{0,80})?(?::=|=(?![=>]))\s*(.*)$/.exec(after)?.[1] ?? /^\s*:\s*([\w.[\]| *<>?]{2,80})/.exec(after)?.[1] ?? (f.lang === "go" ? /^\s+(\*?\w[\w.]{1,60})/.exec(after)?.[1] : null);
    if (said && re.test(said)) return true;
    if (/\bas\s+$/.test(front) && re.test(front)) return true;
    const type = f.lang === "py" || f.lang === "rb" || f.lang === "go" ? null : /([\w\\.<>]{2,60}\??)\s+\$?$/.exec(front)?.[1];
    if (type && re.test(type)) return true;
  }
  return false;
}

/** The names a call hangs on, without what is in their brackets: "self._db.connect(x)." is self, _db, connect. */
function chainOf(f, at) {
  let t = f.bare.slice(chainStart(f, at), at);
  if (t.length > 600) t = t.slice(-600);
  for (let go = 0; go < 4 && /\([^()]*\)/.test(t); go++) t = t.replace(/\([^()]*\)|\[[^[\]]*\]/g, "");
  return t.match(/[A-Za-z_]\w*/g) ?? [];
}

/** Whether what a call hangs on is a database: by its name, or by what the file sets it to. */
function isDb(S, e) {
  const chain = chainOf(S.f, e.at);
  const own = chain.flatMap(wordsOf);
  if (own.some((w) => NOT_DB.has(w))) return false;
  if (own.some((w) => DB_WORDS.has(w))) return true;
  const name = chain.at(-1);
  return !!name && !/^(?:self|this|cls)$/.test(name) && made(S.f, name, DB_MADE);
}

/** Whether what a call hangs on is a query that was prepared: stmt.QueryRow(id), $stmt->execute([$id]). */
function isPrepared(S, e) {
  if (!/^(?:go|rb|php)$/.test(S.f.lang)) return false;
  const name = chainOf(S.f, e.at).at(-1);
  return S.f.lang === "php" ? e.name === "execute" : !!name && (wordsOf(name).some((w) => /^(?:stmt|statement|prepared|prep)$/.test(w)) || made(S.f, name, /\bprepare\w*\s*\(/i));
}

/** Whether what a call hangs on asks other sites, or is only called "client" and is given something called a url. */
function isHttp(S, e, x) {
  const chain = chainOf(S.f, e.at);
  const own = chain.flatMap(wordsOf);
  if (own.some((w) => NOT_HTTP.has(w))) return false;
  if (own.some((w) => HTTP_WORDS.has(w)) || chain.includes("CreateClient")) return true;
  const name = chain.at(-1);
  if (!name) return false;
  return made(S.f, name, HTTP_MADE) || (/^_?client$/i.test(name) && /(?:url|uri|link|href|webhook|endpoint|image|img|src|feed)$/i.test(x.t));
}

/** Which names in a function are the request. */
function requestsIn(f, s, up) {
  const out = new Map(up?.requests);
  for (const p of s.params) {
    if (f.lang === "php" && (/(?:^|\\|\?)\w*Request(?:Interface)?$/.test(p.type) || (p.name === "$request" && !p.type && f.web))) out.set(p.name, p.type);
    else if (f.lang === "go") {
      if (/^\*?http\.Request$/.test(p.type)) out.set(p.name, "http");
      else if (/(?:gin|echo|fiber)\.(?:Context|Ctx)$/.test(p.type)) out.set(p.name, "ctx");
    } else if (f.lang === "cs" && /^Http(?:Context|Request)$/.test(p.type)) out.set(p.name, "http");
    else if (/HttpServletRequest|ServerHttpRequest|WebRequest/.test(p.type)) out.set(p.name, "http");
  }
  return out;
}

/** Laravel's rules for a request: in the function, or in the class of the request it asks for. */
function rulesFor(R, f, s) {
  if (f.lang !== "php") return null;
  const text = f.code.slice(s.from, s.to);
  const out = /->validate\s*\(|Validator::make|validateWithBag/.test(text) ? rulesIn(text) : new Map();
  for (const p of s.params) {
    const type = /(\w+Request)$/.exec(p.type)?.[1];
    if (!type || type === "Request" || type === "ServerRequest") continue;
    for (const [q, t] of R.files) if (q.endsWith(`${type}.php`)) for (const [k, v] of rulesIn(t)) if (out.get(k) !== "all") out.set(k, v);
  }
  return out.size ? out : null;
}

/** Reads one function: its own parameters, what the caller gave it, then line by line. */
function run(R, f, s, up, got = null, inner = true) {
  if (s.to - s.from > 400_000 && !s.top) return null;
  ready(R, f);
  const S = { R, f, scope: s, env: new Map(), about: new Map(up?.about), checked: new Set(up?.checked), dicts: new Map(up?.dicts), up, top: s.top, requests: requestsIn(f, s, up), rules: rulesFor(R, f, s) ?? up?.rules ?? null };
  for (const [name, p] of given(R, f, s)) S.env.set(name, { p, ind: 0, at: s.from });
  for (const [name, p] of got ?? []) S.env.set(name, { p, ind: 0, at: s.from });
  for (const e of s.events) step(S, e);
  if (f.lang === "rb" && /_controller\.rb$/.test(f.file) && s.name) {
    // Rails draws app/views/<controller>/<action> with the controller's own @names
    const view = `${f.file.replace(/^.*?controllers\//, "").replace(/_controller\.rb$/, "")}/${s.name}`;
    for (const [name, v] of S.env) if (name.startsWith("@") && judge(S, "html", v.p) && !v.p[0].obj) R.shown.push({ view, name, at: `${f.file}:${lineOf(f.text, v.at)}` });
  }
  if (inner) for (const c of s.children) run(R, f, c, S);
  return S;
}

// ------------------------------------------------------------------------------------- pages that ask for raw text

const PAGE = /\.(?:html?|j2|twig|erb|blade\.php)$/i;
const plainName = (p) => p.toLowerCase().replace(/\.blade\.php$|(?:\.html)?\.(?:erb|j2|twig)$|\.html?$/, "").replace(/\./g, "/");

/** What stands in each tag of a page, such as {{ here }}: { at, inner }. One that goes on for longer than a line or two is none. */
function* tags(text, open, shut) {
  let end = -1;
  for (let i = text.indexOf(open); i >= 0; i = text.indexOf(open, i + open.length)) {
    if (end < i + open.length) end = text.indexOf(shut, i + open.length);
    if (end < 0) return;
    if (end - i < 600) yield { at: i, inner: text.slice(i + open.length, end).trim() };
  }
}

/** Raw text in a page that is the visitor's: read from the request there, or handed to the page by the code. */
function pages(R) {
  for (const [file, text] of R.files) {
    if (!PAGE.test(file) || TOOLING.test(file) || text.length > 600_000 || !/\|\s*(?:safe|raw)\b|\{!!|autoescape|<%==|\braw\b|html_safe|th:utext/.test(text)) continue;
    R.now = file;
    R.back();
    const name = plainName(file);
    const has = R.shown.filter((x) => x.view === "" || name === plainName(x.view) || name.endsWith(`/${plainName(x.view)}`));
    const put = (at, from) => R.add("html-visitor", place(file, text, at, from ? { from } : {}));
    const judgeIt = (at, expr, direct) => {
      if (direct.test(expr)) return put(at);
      const id = /^\s*(?:raw[ (]+)?[$@]?(\w+)(?:\.html_safe)?\s*\)?\s*(?:\?\?[^?]*)?$/.exec(expr)?.[1];
      const given = id ? has.find((x) => x.name.replace(/^[$@]/, "") === id) : null;
      if (given) put(at, given.at);
    };
    if (/\.erb$/i.test(file)) {
      for (const { at, inner } of tags(text, "<%=", "%>")) {
        const expr = inner.replace(/^=/, "").replace(/-$/, "").trim();
        if ((inner[0] === "=" || /^raw\b|\.html_safe$/.test(expr)) && !/sanitize|escape|\bh[ (]|strip_tags|\.to_[if]\b|json/.test(expr)) judgeIt(at, expr, /(?:^|#\{|[\s(])params\s*[[.]/);
      }
      continue;
    }
    if (/\.blade\.php$/i.test(file)) {
      for (const { at, inner } of tags(text, "{!!", "!!}")) if (!/\be\(|strip_tags|clean|purif|htmlspecialchars|json_encode/i.test(inner)) judgeIt(at, inner, /^(?:request\(\s*["']|request\(\)->(?:input|get|query|\w+$)|\$_(?:GET|POST|REQUEST)\b|\$request->)/);
      continue;
    }
    const direct = /\brequest\.(?:args|GET|POST|form|values|query_params)\b|\bapp\.request\.(?:query\.)?get\b/;
    // what stands before "safe" may have cleaned it: tojson, escape, bleach, a filter of the project's own
    for (const { at, inner } of tags(text, "{{", "}}")) {
      const [expr, ...by] = inner.replace(/^-|-$/g, "").split("|").map((x) => x.trim());
      if (/^(?:safe|raw)$/.test(by.at(-1) ?? "") && !/[{}]/.test(inner) && by.every((x) => /^(?:safe|raw|lower|upper|trim|title|capitalize|default(?:\s*[:(].*)?|truncate\w*(?:\s*[:(].*)?)$/.test(x))) judgeIt(at, expr, direct);
    }
    for (const m of text.matchAll(/\{%-?\s*autoescape\s+(?:false|off)\s*-?%\}([\s\S]{0,20000}?)\{%-?\s*endautoescape/g)) {
      const at = m.index + m[0].indexOf(m[1]);
      for (const x of tags(m[1], "{{", "}}")) if (!/[{}|]/.test(x.inner)) judgeIt(at + x.at, x.inner.replace(/^-|-$/g, "").trim(), direct);
    }
    for (const m of text.matchAll(/th:utext\s*=\s*"\$\{([^}"]{1,200})\}"/g)) judgeIt(m.index, m[1], /^param\./);
  }
}

// ------------------------------------------------------------------------------------- settings that leave a door open

const DEV_FILE = /(?:^|[/_.-])(?:local|dev|develop(?:ment)?|test(?:ing|s)?|ci|example|sample|demo)(?:[/_.-]|$)/i;
const CLI = /\bargparse\b|\bsys\.argv\b|\bclick\.(?:command|group)\b|\btyper\.|\boptparse\b|\bOptionParser\b/;
const SECRET_NAME = /^(?:(?:app|application|flask|django|session|sessions|cookie|jwt|auth|token|access|refresh|signing|hmac|rails|my)_?)*(?:secret(?:_?key(?:_?base)?)?|sign(?:ing|ature)?_?key|jwt_?key|session_?key|token_?key)$/i;
const CODE_NAME = /(?:^|_)(?:token|secret|otp|otpcode|password|passwd|passcode|pin_?code|api_?key|session_?(?:id|token|key)|csrf|nonce|(?:reset|verification|verify|invite|invitation|auth|access|login|confirm(?:ation)?|activation|recovery|security|magic|two_?factor|mfa|sms)_?(?:code|link|pin))$/;
/** resetToken and ResetToken as reset_token. */
const snake = (name) => name.replace(/([a-z0-9])(?=[A-Z])/g, "$1_").toLowerCase();
const CODE_MAKER = /^(?:_*)(?:generate|create|make|gen|new|get|build|random|issue)\w*?(?:token|otp|password|passcode|secret|api_?key|code|session_?id)$/i;
/** Words a key is made of when nobody made one: enough of them end to end is a guess, not a key. */
const GUESSED = words("a an and app auth be bits bytes change changed changeme chars characters default demo dev development do dont django easy env example express fallback fastapi first flask for from guess hard here i id in insecure is it jwt key keys laravel long longer me min my mysecret mysuper need node not of only or pass password please prod production project random rails real replace safe sample secret secrets secure security server session set should sign signing some something somesecret string strong super supersecret temp temporary test testing the thing this to token top update use used value very we with word you your xxx abc abcd foo bar baz admin root qwerty least at then than hs256 256 512 32 64 128 123 1234 12345 123456 12345678 123456789 2023 2024 2025 2026 api web site local localhost backend store shop user users login key1");
/** Keys printed in public guides: FastAPI's, Flask's, and two Spring guides'. */
const PRINTED = new Set(["09d25e094faa6ca2556c818166b7a9563b93f7099f6f0f4caa6cf63b88e8d3e7", "192b9bdd22ab9ed4d12e236c78afcb9a393ec15f71bbf5dc987d54727823bcbf", '_5#y2L"F4Q8z\\n\\xec]/', "404E635266556A586E3272357538782F413F4428472B4B6250645367566B5970"]);
export function guessable(key) {
  if (PRINTED.has(key)) return true;
  const all = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  const t = all.replace(/^\d{1,4}(?=[a-z])|(?<=[a-z])\d{1,4}$/g, "");
  if (!t || t.length > 80) return false;
  // whether the words, end to end, make the whole of it
  const ok = [true];
  for (let i = 1; i <= t.length; i++) for (let n = 1; n <= Math.min(14, i) && !ok[i]; n++) if (ok[i - n] && (GUESSED.has(t.slice(i - n, i)) || (n === 1 && t[i - 1] === t[i - 2]))) ok[i] = true;
  return !!ok[t.length];
}

const scopeAt = (f, i) => {
  let best = f.scopes[0];
  for (const s of f.scopes) if (s.from <= i && i < s.to) best = s;
  return best;
};
const lineBefore = (text, i) => text.slice(Math.max(i - 400, text.lastIndexOf("\n", i - 1) + 1), i);
const lineAt = (text, i) => {
  const b = text.indexOf("\n", i);
  return lineBefore(text, i) + text.slice(i, Math.min(i + 600, b < 0 ? text.length : b));
};
/** The line this one is inside of: "if DEBUG:" for what is under it. */
function above(f, i) {
  const ind = indentAt(f.bare, i);
  let a = f.bare.lastIndexOf("\n", i - 1);
  for (let go = 0; go < 200 && a > 0; go++) {
    const b = f.bare.lastIndexOf("\n", a - 1);
    const line = f.code.slice(b + 1, a);
    const deep = line.length - line.trimStart().length;
    if (line.trim() && deep < ind) {
      // "):" ends a condition written over several lines: where that began
      const open = f.close[b + 1 + deep];
      return /^[)\]]/.test(line.trim()) && open ? lineAt(f.code, open).trim() : line.trim();
    }
    a = b;
  }
  return "";
}

const WORTH = /verify|SSL|ssl|TLS|InsecureSkip|Trust|Certificate|CORS|cors|Access-Control|DEBUG|debug|ALLOWED_HOSTS|csrf|Csrf|authenticity_token|md5|sha1|sha256|sha512|MD5|SHA|[sS]ecret|SECRET|jwt|JWT|Jwts|jose|rand|Random|uniqid|shuffle|\.sample|[kK]ey\b|KEY|NewStore|CookieStore|FilesystemStore/;

function settings(R, file) {
  const text = R.files.get(file);
  if (!WORTH.test(text) || /(?:^|\/)(?:migrations?|alembic|notebooks?)\//i.test(file)) return;
  const f = sourceOf(R, file);
  const { lang, code, bare, close } = f;
  // a program somebody starts by hand answers to them only
  if (CLI.test(text) && !f.web) return;
  const told = new Set();
  const put = (id, i, o = {}) => {
    // (a line is shown once for each rule, and a long one is not cleaned again for every match on it)
    const once = `${id} ${text.lastIndexOf("\n", i - 1)}`;
    if (told.has(once)) return;
    told.add(once);
    const fix = FIXES[id]?.[lang];
    const p = place(file, text, i, { lang, ...(fix ? { fix } : {}), ...o });
    if (/^(?:sign-secret|secret-)/.test(id)) p.text = p.text.replace(/(["'`])(?:(?!\1).)+\1(?![\w\]:])/g, (x, q, at, line) => (/(?:get|getenv|env|config|fetch|ENV\[|environ\[|Configuration\[)\(?\s*$/.test(line.slice(0, at)) ? x : `${q}[redacted]${q}`));
    R.add(id, p);
  };
  const each = (re, fn) => {
    let end = -1;
    let many = 0;
    for (const m of code.matchAll(re)) {
      const at = m.index + m[0].search(/\S/);
      // forty of one kind on a single line are a table of data
      if (at > end) {
        end = code.indexOf("\n", at);
        if (end < 0) end = code.length;
        many = 0;
      }
      if (++many > 40) continue;
      // in a string of its own, it is a text about code
      if (/\w/.test(code[at]) && bare[at] === " ") continue;
      fn(m, at);
    }
  };
  const argsText = (i) => {
    const open = bare.indexOf("(", i);
    return open < 0 || !close[open] ? "" : code.slice(open + 1, close[open]);
  };
  const local = (i) => /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0)\b/.test(lineAt(code, i)) || /\b(?:debug|dev|local|test)/i.test(above(f, i));

  tls(f, each, put, local);
  if (!DEV_FILE.test(file)) signing(R, f, each, put);
  cors(R, f, each, put, argsText);
  passwords(f, each, put, argsText);
  codes(f, each, put);
  // with no web app about, a token read here is the program's own
  if (R.web.has(lang)) tokens(f, each, put, argsText);
  if (lang === "py") {
    debugPython(R, f, each, put, argsText);
    for (const s of f.scopes) {
      if (!/@csrf_exempt\b/.test(s.head)) continue;
      const body = code.slice(s.from, s.to);
      // no sign-in in it, a signature or a token of its own: another site gains nothing
      if (/@login_required|@permission_required/.test(s.head) || /request\.user\b(?!\s*=)|request\.session\b/.test(body)) if (/\.(?:save|create|delete|update|bulk_create|execute|set_password)\s*\(/.test(body) && !/signature|hmac|webhook|authorization|bearer|api_?key|token|require_GET/i.test(s.head + body)) put("csrf-off", s.at);
    }
  }
  if (lang === "rb") {
    each(/^[ \t]*skip_before_action\s+:verify_authenticity_token\b[^\n]*|^[ \t]*protect_from_forgery\s+with:\s*:null_session\b[^\n]*/gm, (m, at) => {
      if (/null_session|only:|if:/.test(m[0]) || /webhook|callback|signature|hmac|authenticate_with_http|Authorization|api_?key|token(?!:)|ActionController::API/i.test(code.replace(/verify_authenticity_token/g, "")) || /(?:^|\/)(?:api|webhooks?)\//.test(file)) return;
      if (/current_user|authenticate_user!|session\[/.test(code) && /\.(?:save|create|update|destroy|delete)\b/.test(code)) put("csrf-off", at);
    });
  }
  if (lang === "java" || lang === "kt") each(/\.csrf\s*\(\s*(?:\w+\s*->\s*\w+\s*\.\s*disable\s*\(\s*\)|\w+::disable)\s*\)|\.csrf\s*\(\s*\)\s*\.\s*disable\s*\(|\bcsrf\s*\{\s*(?:it\.)?disable\s*\(/g, (m, at) => {
    // with a token in a header there is nothing to forge: only a sign-in kept in a cookie is
    if (/formLogin/.test(code) && !/STATELESS|oauth2ResourceServer|httpBasic/.test(code)) put("csrf-off", at);
  });
  if (lang === "php") {
    if (/(?:^|\/)config\/app\.php$/.test(file)) each(/["']debug["']\s*=>\s*(?:\(bool\)\s*)?(?:env\(\s*["']APP_DEBUG["']\s*,\s*true\s*\)|true)/gi, (m, at) => put("debug-on", at));
    if (/VerifyCsrfToken|(?:^|\/)bootstrap\/app\.php$/.test(file)) each(/\$except\s*=\s*\[\s*["']\*["']|validateCsrfTokens\(\s*except:\s*\[\s*["']\*["']/g, (m, at) => put("csrf-off", at));
  }
}

function tls(f, each, put, local) {
  const { lang, code, bare } = f;
  const off = (at) => local(at) || /no_?verif|unverified|insecure/i.test(scopeAt(f, at).name) || put("tls-off", at);
  // "if not verify: ctx.verify_mode = CERT_NONE" does what its caller chose, and an object's first value is not its last
  const chosen = (at) => /^(?:if|elif|else|elsif|unless|when)\b/.test(above(f, at)) || /^\s*(?:self|@\w+)\b|CERT_NONE\s+if\b/.test(lineAt(code, at));
  if (lang === "py") {
    each(/\bverify\s*=\s*False\b/g, (m, at) => {
      // whose word it is: requests.get(..., verify=False), not jwt.decode(..., verify=False)
      let d = 0;
      let k = at;
      for (; k > at - 1500 && k > 0; k--) {
        if (bare[k] === ")" || bare[k] === "]" || bare[k] === "}") d++;
        else if ((bare[k] === "(" || bare[k] === "[" || bare[k] === "{") && d-- === 0) break;
      }
      const name = /([\w.]+)\s*$/.exec(bare.slice(Math.max(0, k - 80), k))?.[1] ?? "";
      if (/(?:^|\.)(?:get|post|put|patch|delete|head|request|options|stream|Client|AsyncClient|Session|session|send)$/.test(name) && /requests|httpx|urllib3|session|client/i.test(name + (/\bimport\s+(?:requests|httpx)\b/.test(code) ? "requests" : "")) && !/localhost|127\.0\.0\.1/.test(code.slice(k, at))) off(at);
    });
    each(/\.verify\s*=\s*False\b|ssl\._create_default_https_context\s*=\s*ssl\._create_unverified_context|\bverify_mode\s*=\s*ssl\.CERT_NONE|\bcert_reqs\s*=\s*["']?(?:ssl\.)?CERT_NONE|TCPConnector\s*\([^()\n]*(?:verify_ssl|ssl)\s*=\s*False/g, (m, at) => chosen(at) || off(at));
  } else if (lang === "php") each(/CURLOPT_SSL_VERIFYPEER\s*(?:,|=>)\s*(?:false|0)\b|["']verify["']\s*=>\s*false\b|->withoutVerifying\s*\(|["'](?:verify_peer|sslverify)["']\s*=>\s*false\b/gi, (m, at) => off(at));
  else if (lang === "rb") each(/\b(?:ssl_)?verify(?:_mode)?\s*(?:=(?!=)|=>|:|,)\s*(?:::)?OpenSSL::SSL::VERIFY_NONE|\b(?:verify_ssl|ssl_verify|verify_peer)\s*(?::|=>|=)\s*false\b|\bssl:\s*\{\s*verify:\s*false/g, (m, at) => chosen(at) || off(at));
  else if (lang === "go") each(/\bInsecureSkipVerify\s*:\s*true\b|\.InsecureSkipVerify\s*=\s*true\b/g, (m, at) => /VerifyPeerCertificate|VerifyConnection/.test(code) || off(at));
  else if (lang === "cs") each(/ServerCertificate(?:Custom)?ValidationCallback\s*\+?=\s*(?:\([^)\n]*\)|delegate[^{\n]*|\w+)\s*(?:=>\s*)?(?:\{\s*return\s+)?true\b|DangerousAcceptAnyServerCertificateValidator/g, (m, at) => off(at));
  else each(/\bcheckServerTrusted\s*\([^)]*\)\s*(?:throws\s+\w+\s*)?\{\s*\}|NoopHostnameVerifier|ALLOW_ALL_HOSTNAME_VERIFIER|HostnameVerifier\s*\(\s*\(\s*\w+\s*,\s*\w+\s*\)\s*->\s*true/g, (m, at) => off(at));
}

/** The keys that sign sign-ins: written in the code, a word anyone can guess, or a spare for a setting that is missing. */
function signing(R, f, each, put) {
  const { lang, code, text } = f;
  const str = String.raw`(?:[rb]{0,2})?(["'\`])((?:(?!\2)[^\n\\]|\\.){1,200})\2`;
  const refused = (key, name) => {
    // "if SECRET_KEY == 'change-me': raise" is somebody who thought of it
    const again = text.split(`"${key}"`).length + text.split(`'${key}'`).length > 3 && /raise|throw|exit|abort|panic|Error/.test(text);
    return again || new RegExp(`\\bif\\b[^\\n]*\\b${name}\\b[^\\n]*(?:==|\\bin\\b|===|startswith|len\\()`, "i").test(code);
  };
  const said = (at, name, key, spare, shown = at) => {
    // a key of Stripe's, and one handed over next to an API key, belong to another service
    if (/^(?:sk|pk|rk|whsec|AKIA|gh[pos]|xox\w)[_-]?/.test(key) && key.length > 15) return;
    // what only checks a signature may be read by everybody (`JWT::decode($t, "-----BEGIN PUBLIC KEY-----...", ['RS256'])`)
    if (/^(?:\\[rn]|\s)*-----BEGIN (?:\w{1,20} )?(?:PUBLIC KEY|CERTIFICATE)-----/.test(key)) return;
    if (/\w{3}/.test(name) && new RegExp(`(?:api|access|app|consumer|client)_?(?:key|id|token)\\w*["'\\])]*\\s*,\\s*(?:\\w+\\s*=\\s*)?[\\w.$]*${plainly(name)}\\b`, "i").test(code)) return;
    if (/^(?:https?:|\/|\.\/|arn:|projects\/|<|\$\{|%)/.test(key) || /[{}<>]|^\s*$/.test(key) || /\.(?:pem|key|json|txt|ya?ml)$/.test(key)) return;
    const over = above(f, at);
    if (/\b(?:debug|dev|develop\w*|local|test\w*)\b/i.test(over) && !/\bnot\b|!/.test(over)) return;
    const under = !spare && indentAt(f.bare, at) > 0 && /^(?:if|else|elif|unless|except|rescue|\}\s*else)\b/.test(over);
    if ((spare || under) && refused(key, name)) return;
    put(spare || under ? "secret-fallback" : guessable(key) ? "sign-secret-known" : "sign-secret-code", shown);
  };
  const isKey = (name) => SECRET_NAME.test(name.replace(/^.*[.:>[]/, "").replace(/["'\]$@]/g, "")) && !(/access_?token_?secret/i.test(name) && /tweepy|twitter|oauth_?1/i.test(text));
  // TOKEN_KEY and SESSION_KEY are mostly the name something is kept under, and "secret" is a word for many things
  const vague = (name) => !/secret|sign|jwt|hmac/i.test(name) || /^\$?secret$/i.test(name);
  // what the key is for: a sign-in of this file's, or a setting of an app that has them
  const web = /jwt|\bjose\b|flask|django|cookie|itsdangerous|signWith|SecurityKey|starlette|fastapi|rails|sinatra/i.test(text);
  const theirs = /(?:^|[\s{,;(])(?:self\.|this\.|\$)?(?:api|access|app|consumer|merchant|client|public|publishable)_?(?:key(?:_?id)?|id|token)["']?\s*[:=]/im.test(code);
  const setting = /(?:^|\/)(?:config|settings?|security|constants|env\w*)(?:\/\w+)?\.\w+$/i.test(f.file) && (/SQLALCHEMY_|INSTALLED_APPS/.test(text) || R.has(lang, /\bflask\b|\bdjango\b|\bjwt\b|\bjose\b|firebase\/php-jwt|sinatra/i));
  if (!web && !setting && (theirs || !/session|hmac/i.test(text))) return;
  // SECRET_KEY = "...", app.config["SECRET_KEY"] = "...", $jwt_secret = "...", private static final String SECRET = "..."
  each(new RegExp(String.raw`(?:^|[\s(,;{.$@])((?:[\w.]{0,60}(?:config|settings)\s*\[\s*["'])?[\w]{3,40}(?:["']\s*\])?)[ \t]*(?::[ \t]*[\w.]{1,30}[ \t]*)?(?::=|=>|=)(?!=)\s*(?:\[\]byte\s*\(\s*)?` + str, "gm"), (m, at) => {
    const name = m[1].replace(/^[\w.]*(?:config|settings)\s*\[\s*["']/, "").replace(/["']\s*\]$/, "");
    if (!isKey(name)) return;
    // beside a signature it is the key
    if (vague(name) && !new RegExp(`\\b(?:(?:jwt(?:\\.|::)\\w+|hmac\\.new|\\w*(?:HMAC|sign|serializer|SecurityKey|SessionStore|CookieStore)\\w*)\\s*\\([^\\n]{0,160}|secret_key["'\\]]*\\s*=\\s*)(?<![\\w])${plainly(name)}(?!\\w)`, "i").test(code)) return;
    // TOKEN_KEY = "auth_token" and JWT_SECRET = "JWT_SECRET" are names of something, not the key itself
    if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(m[3]) || (!/secret/i.test(name) && !/secret|change.?me|passw/i.test(m[3]) && !(m[3].length >= 16 && /\d/.test(m[3])))) return;
    // pydantic's settings: what stands here is used only when the environment has none
    const model = lang === "py" && /BaseSettings/.test(text) && f.spans.some((c) => c.from < at && at < c.to);
    said(m.index + m[0].indexOf(m[1]), name, m[3], model);
  });
  // os.environ.get("SECRET_KEY", "dev"), ENV["SECRET_KEY"] || "dev", env('JWT_SECRET', 'x')
  const read = String.raw`(?:os\.environ\.get|os\.getenv|getenv|environ\.get|config|env(?:\.str)?|ENV\.fetch|env\(\)\.str)\s*\(\s*["']([\w.:]+)["']\s*(?:,\s*(?:default\s*=\s*)?|\)\s*(?:or|\|\||\?\?|\?:)\s*)`;
  const spare = (m) => m.index + m[0].length - m[3].length - 2;
  each(new RegExp(read + str, "g"), (m) => isKey(m[1]) && !vague(m[1]) && said(spare(m), m[1], m[3], true));
  each(new RegExp(String.raw`(?:ENV|\$_ENV|\$_SERVER|[cC]onfiguration|_config|config)\s*\[\s*["']([\w.:]+)["']\s*\]\s*(?:\|\||\?\?|\?:)\s*` + str, "g"), (m) => isKey(m[1].replace(/^.*:/, "Jwt").replace(/^JwtKey$/, "jwt_key")) && said(spare(m), m[1], m[3], true));
  // @Value("${jwt.secret:change-me}")
  each(/@Value\s*\(\s*"\$\{([\w.-]+):([^}"\n]+)\}"/g, (m, at) => isKey(m[1].replace(/[.-]/g, "_")) && said(at, m[1], m[2], true));
  // The key given to the call itself: the argument it stands in, whatever stands in the ones before it
  // (`jwt.encode({"sub": id, "exp": end}, settings.jwt_secret)`: "exp" is no key).
  const third = lang === "py" && /\bauthlib\b/.test(text);
  const calls = {
    py: [[/\bjwt\.(encode|decode)(?=\s*\()/g, (m) => (third && m[1] === "encode" ? 2 : 1), "key"], [/\bSessionMiddleware(?=\s*\()/g, -1, "secret_key"]],
    php: [[/\bJWT::(?:encode|decode)(?=\s*\()/g, 1], [/\bdefine(?=\s*\(\s*["'](?:JWT_SECRET(?:_KEY)?|SECRET_KEY|JWT_KEY)["'])/g, 1]],
    rb: [[/\bJWT\.(?:encode|decode)(?=[ (])/g, 1], [/\bset(?=[ (]\s*:session_secret\s*,)/g, 1]],
    go: [[/\b(?:NewCookieStore|NewStore|NewFilesystemStore|SignedString)(?=\s*\()/g, null]],
    java: [[/\b(?:Algorithm\.HMAC(?:256|384|512)|setSigningKey|hmacShaKeyFor)(?=\s*\()/g, 0], [/\bsignWith(?=\s*\(\s*SignatureAlgorithm\.)/g, 1]],
    cs: [[/\bnew\s+SymmetricSecurityKey(?=\s*\()/g, 0]],
  };
  calls.kt = calls.java;
  // a text and nothing else (`"v1" + KEY` is no key in the code), as it is or as bytes: b"...", "...".encode(), []byte("..."), Encoding.UTF8.GetBytes("...")
  const whole = new RegExp(String.raw`^\s*(\[\]byte\s*\(\s*|[\w.]{1,60}\.(?:GetBytes|decode)\s*\(\s*)?${str}(?:\s*\.\s*(?:encode|getBytes|toByteArray|toCharArray|freeze|to_s|strip|trim|b)\b(?:\s*\([^()\n]{0,60}\))?)?\s*\)?\s*$`);
  const taken = (at, open, which, named) => {
    const args = Array.isArray(open) ? open : givenAt(f, open);
    const nameOf = ([a, b]) => (lang === "py" ? /^\s*(\w+)\s*=(?!=)\s*/.exec(code.slice(a, Math.min(b, a + 80))) : null);
    for (const [i, arg] of args.slice(0, 40).entries()) {
      const name = nameOf(arg);
      if (name ? name[1] !== named : which !== null && i !== which) continue;
      const from = arg[0] + (name?.[0].length ?? 0);
      const text = code.slice(from, Math.min(arg[1], from + 400));
      const m = whole.exec(text);
      // (Go's store takes other texts too: the name of a host, and only its bytes are a key)
      if (m && (lang !== "go" || m[1])) said(at, "\u0000", m[3], false, from + text.search(/\S/));
    }
  };
  for (const [re, which, named] of calls[lang] ?? []) each(re, (m, at) => taken(at, m.index + m[0].length, typeof which === "function" ? which(m) : which, named));
  // app.add_middleware(SessionMiddleware, secret_key="...")
  const seen = new Set();
  if (lang === "py") each(/\bSessionMiddleware\s*,/g, (m, at) => {
    const back = f.bare.slice(Math.max(0, at - 200), at).lastIndexOf("(");
    const open = Math.max(0, at - 200) + back;
    if (back < 0 || seen.has(open)) return;
    seen.add(open);
    taken(at, open, -1, "secret_key");
  });
  // use Rack::Session::Cookie, secret: "..."
  if (lang === "rb") each(new RegExp(String.raw`\bRack::Session::\w+\s*,[^\n]{0,120}?secret:?\s*(?:=>)?\s*()${str}`, "g"), (m, at) => said(at, "\u0000", m[3], false));
}

function cors(R, f, each, put, argsText) {
  const { lang, code } = f;
  const all = (t, name) => new RegExp(String.raw`\b${name}\s*[=:]\s*(?:\[\s*)?["']\*["']`).test(t) || (new RegExp(String.raw`\b${name}\s*=\s*(\w+)`).exec(t)?.[1] && new RegExp(String.raw`(?:^|\n)[ \t]*${new RegExp(String.raw`\b${name}\s*=\s*(\w+)`).exec(t)[1]}\s*(?::[^=\n]*)?=\s*\[\s*["']\*["']\s*,?\s*\]`).test(code));
  if (lang === "py") {
    // without a cookie nothing of the visitor's goes along, and any site may ask
    const cookies = () => R.has("py", /set_cookie\s*\(|SessionMiddleware|APIKeyCookie|request\.cookies|\bsession\s*\[|login_user\s*\(|flask_login|\bCookie\s*\(/);
    each(/\bCORSMiddleware\s*,/g, (m, at) => {
      const open = f.bare.lastIndexOf("(", at);
      const t = open < 0 || !f.close[open] ? "" : code.slice(open, f.close[open]);
      if (/allow_credentials\s*=\s*True/.test(t) && (all(t, "allow_origins") || /allow_origin_regex\s*=\s*r?["'](?:\.\*|https\?:\/\/\.\*)["']/.test(t)) && cookies()) put("cors-any", at);
    });
    each(/(?<![\w.])(?:CORS|cross_origin)\s*\(/g, (m, at) => {
      const t = argsText(at);
      if (/supports_credentials\s*=\s*True/.test(t) && (!/origins/.test(t) || all(t, "origins") || /["']origins["']\s*:\s*(?:\[\s*)?["']\*["']/.test(t)) && cookies()) put("cors-any", at);
    });
    each(/^(?:CORS_ALLOW_ALL_ORIGINS|CORS_ORIGIN_ALLOW_ALL)\s*=\s*True\b/gm, (m, at) => /^CORS_ALLOW_CREDENTIALS\s*=\s*True\b/m.test(code) && !DEV_FILE.test(f.file) && put("cors-any", at));
  } else if (lang === "php") {
    each(/["']Access-Control-Allow-Origin\s*:\s*(?:["']\s*\.\s*|\{?)\$(?:_SERVER\s*\[\s*["']?HTTP_ORIGIN|origin\b)/gi, (m, at) => /Access-Control-Allow-Credentials\s*:\s*true/i.test(code) && !/in_array|preg_match|allowed|===?\s*["']http|str_ends_with/i.test(code.replace(/Access-Control-Allow-\w+/gi, "")) && put("cors-any", at));
    if (/(?:^|\/)config\/cors\.php$/.test(f.file) && /["']supports_credentials["']\s*=>\s*true/.test(code)) each(/["']allowed_origins["']\s*=>\s*\[\s*["']\*["']/g, (m, at) => put("cors-any", at));
  } else if (lang === "go") {
    each(/\bAllowOriginFunc\s*:\s*func\s*\([^)]*\)\s*bool\s*\{\s*return\s+true\s*;?\s*\}/g, (m, at) => /AllowCredentials\s*:\s*true/.test(code) && put("cors-any", at));
    each(/"Access-Control-Allow-Origin"\s*,\s*(?:\w+\.Header\.Get\(\s*"Origin"\s*\)|c\.GetHeader\(\s*"Origin"\s*\)|c\.Request\.Header\.Get\(\s*"Origin"\s*\)|origin)\s*\)/g, (m, at) => /"Access-Control-Allow-Credentials"\s*,\s*"true"/.test(code) && !/allowed|==\s*"http|HasSuffix|Contains\(/i.test(code) && put("cors-any", at));
  } else if (lang === "cs") each(/\.SetIsOriginAllowed\s*\(\s*\w+\s*=>\s*true\s*\)/g, (m, at) => /AllowCredentials\s*\(/.test(code) && put("cors-any", at));
  else if (lang === "java" || lang === "kt") each(/\.?(?:allowedOriginPatterns|addAllowedOriginPattern|setAllowedOriginPatterns)\s*\(\s*(?:List\.of\s*\(\s*|Arrays\.asList\s*\(\s*|listOf\s*\(\s*)?"\*"/g, (m, at) => /(?:allowCredentials|setAllowCredentials)\s*\(\s*true|allowCredentials\s*=\s*true/.test(code) && !/STATELESS/.test(code) && put("cors-any", at));
}

const PASSWORD = /(?<![\w-])(?:\w*_)?(?:password|passwd|pwd|passphrase)(?![\w]|\s*_)/i;
// (password_hash( is PHP's good one; password_hash = sha256(...) is a column's name)
const SLOW = /bcrypt|argon|scrypt|pbkdf2|\bpassword_hash\s*\(|pwned|hibp|crypt_sha|Rfc2898|PasswordHasher|PasswordEncoder|generate_password_hash|passlib/i;
function passwords(f, each, put, argsText) {
  const { lang, code } = f;
  const find = {
    py: /\bhashlib\.(?:md5|sha1|sha224|sha256|sha384|sha512|new)\s*\(/g,
    php: /(?<![\w>:$])(?:md5|sha1|hash)\s*\(/g,
    rb: /\bDigest::(?:MD5|SHA1|SHA256|SHA512|SHA2)\.(?:hexdigest|digest|base64digest)\b/g,
    go: /\b(?:md5\.Sum|sha1\.Sum|sha256\.Sum256|sha512\.Sum512)\s*\(/g,
    cs: /\b(?:MD5|SHA1|SHA256|SHA512)(?:Managed)?\.(?:Create|HashData)\s*\(/g,
    java: /\bMessageDigest\.getInstance\s*\(\s*"(?:MD5|SHA-?1|SHA-?256|SHA-?512)"|\bDigestUtils\.(?:md5|sha1|sha256|sha512)(?:Hex|DigestAsHex)?\s*\(/gi,
  };
  find.kt = find.java;
  each(find[lang], (m, at) => {
    const s = scopeAt(f, at);
    const body = s.top ? lineAt(code, at) : code.slice(s.from, s.to);
    if (SLOW.test(body) || SLOW.test(lineAt(code, at))) return;
    const args = argsText(at + m[0].length - 1);
    if (lang === "php" && /^hash/.test(m[0]) && !/^\s*["'](?:md5|sha1|sha256|sha512)["']/.test(args)) return;
    // md5(user:realm:password) and the like answer a mail or web server's question: its rule, not a stored password
    if (/realm|nonce|stamp|challenge/i.test(lineAt(code, at))) return;
    const given = lang === "rb" ? lineAt(code, at).slice(lineBefore(code, at).length + m[0].length) : args;
    // h = MD5.Create(), h.update(password.encode()): what it is fed a line later
    const fed = /(?:update|GetBytes|ComputeHash|digest|Write)\s*\(\s*(?:\[\]byte\()?\s*[\w.$]*(?:password|passwd|pwd)\b/i.test(body) || (/^(?:java|kt)$/.test(lang) && /(?:password|passwd|pwd)\.(?:getBytes|toByteArray)\s*\(/i.test(body));
    if (PASSWORD.test(given.replace(/password_?(?:reset|hash|token)\w*/gi, "")) || (!given.trim() || lang === "java" || lang === "kt" || lang === "cs" ? fed : false)) put("password-fast-hash", at);
  });
}

/** A token or a code made with the everyday random function. */
function codes(f, each, put) {
  const { lang, code, text } = f;
  const find = {
    py: /\brandom\.(?:choice|choices|randint|random|randrange|sample|getrandbits)\s*\(/g,
    php: /(?<![\w>:$])(?:rand|mt_rand|uniqid|str_shuffle|array_rand|lcg_value)\s*\(/g,
    rb: /(?<![\w.:])rand\b|\bRandom\.(?:new\.)?rand\b|\]\.sample\b|\)\.sample\b|\.shuffle\b/g,
    go: /\brand\.(?:Intn|IntN|Int63n?|Int31n?|Int|Uint32|Uint64|Read|N)\s*\(/g,
    java: /\bMath\.random\s*\(|\bnew\s+Random\s*\(|\bRandom\.(?:nextInt|Default)|\bRandomStringUtils\.random\w*\s*\(/g,
    cs: /\bnew\s+Random\s*\(|\bRandom\.Shared\b/g,
  };
  find.kt = /\bMath\.random\s*\(|(?<![\w.])Random\.next\w+\s*\(|(?<![\w.])Random\s*\(|\.random\s*\(\s*\)/g;
  if (lang === "py" && !/^[ \t]*(?:import\s+[^\n]*\brandom\b|from\s+random\s+import)/m.test(text)) return;
  if (lang === "go" && (!/"math\/rand(?:\/v2)?"/.test(text) || /"crypto\/rand"/.test(text))) return;
  if ((lang === "java" || lang === "kt") && /SecureRandom/.test(text)) return;
  const done = new Set();
  each(find[lang], (m, at) => {
    const s = scopeAt(f, at);
    if (done.has(s) && !s.top) return;
    const line = lineAt(code, at);
    if (/SystemRandom|\bsecrets\.|SecureRandom|random_bytes|random_int|openssl_random|RandomNumberGenerator/.test(line)) return;
    const names = [...lineBefore(code, at).matchAll(/(?<!\w)([A-Za-z_]\w*)["'\])]*\s*(?::=|=>|[:=])(?![=:>])/g)].map((x) => x[1]);
    const maker = !s.top && CODE_MAKER.test(snake(s.name)) && !/colou?r|mock|fake|sample|dummy|test/i.test(s.name);
    const name = names.find((x) => CODE_NAME.test(snake(x)));
    if (!name && !maker) return;
    // "token" is also a word of a text model: letters, digits or a range say it is a code
    if (/token/i.test(name ?? s.name) && lang === "py" && !/string\.|digits|letters|ascii|chars|alphabet|\d{3,}|getrandbits|["'][A-Za-z0-9]{10,}["']/i.test(line)) return;
    if (/\b(?:sleep|delay|jitter|backoff)\b/i.test(line)) return;
    // the safe generator makes it, and the everyday one only mends a letter
    if (!s.top && /\bsecrets\.|SystemRandom|os\.urandom|random_bytes|SecureRandom/.test(code.slice(s.from, s.to))) return;
    done.add(s);
    put("random-token", at);
  });
}

/** Whether a token came out of the answer of the sign-in service itself: over https that is proof enough of who made it. */
function handed(body, arg) {
  const from = /^\s*(\w+)\s*$/.exec(arg)?.[1];
  const said = from ? [...body.matchAll(new RegExp(`(?<![\\w.])${from}\\s*=(?!=)\\s*([^\\n]{1,200})`, "g"))].map((m) => m[1]).join("\n") : arg;
  // data = request.get_json() is the visitor's, whatever its name
  const base = /\b([A-Za-z_]\w*)\s*(?:\[|\.)/.exec(said)?.[1];
  if (base && new RegExp(`(?<![\\w.])${base}\\s*=(?!=)[^\\n]*\\brequest\\b`).test(body)) return false;
  return /\b\w*(?:resp(?:onse)?|result|tokens|token_\w+|data|creds|credentials|oauth\w*|answer)\s*(?:\[|\.(?:get|json|id_token|access_token)\b)/i.test(said) && !/\brequest\b|header|cookie/i.test(said);
}

/** A sign-in token that is read and not checked. */
function tokens(f, each, put, argsText) {
  const { lang, code } = f;
  const bad = (at) => {
    const s = scopeAt(f, at);
    if (!/unverified|peek|debug|inspect|expir|refresh|kid|header/i.test(s.name)) put("jwt-unverified", at);
  };
  if (lang === "py") {
    // read first to learn whose key it is, then checked: that is how it is done with many keys
    if (/PyJWKClient|get_signing_key|jwks|JWKS/.test(code)) return;
    each(/\bjwt\.decode\s*\(|\bjwt\.get_unverified_claims\s*\(/g, (m, at) => {
      const t = argsText(at);
      const off = /unverified/.test(m[0]) || /["']?verify_signature["']?\s*[:=]\s*False|\bverify\s*=\s*False/.test(t);
      const s = scopeAt(f, at);
      const body = code.slice(s.from, s.to);
      const checked = [...body.matchAll(/\bjwt\.decode\s*\(/g)].some((x) => !/verify_signature["']?\s*[:=]\s*False|\bverify\s*=\s*False/.test(argsText(s.from + x.index)));
      if (off && !checked && !handed(body, code.slice(...(listAt(f, f.bare.indexOf("(", at))[0] ?? [at, at])))) bad(at);
    });
  } else if (lang === "php") {
    if (!/hash_hmac|openssl_verify|JWT::decode|hash_equals/.test(code)) each(/\bexplode\s*\(\s*["']\.["']\s*,\s*\$(?:jwt|token|access_?token|id_?token)\s*\)/gi, (m, at) => /base64_decode/.test(code) && bad(at));
  } else if (lang === "rb") each(/\bJWT\.decode(?=[ (])/g, (m, at) => {
    // (`JWT.decode(token, nil, false)`: the third thing it is given, and not one of the call around it)
    const third = givenAt(f, m.index + m[0].length)[2];
    if (third && /^\s*false\s*$/.test(code.slice(...third)) && !/JWT\.decode[ (][^\n]*,\s*true/.test(code)) bad(at);
  });
  else if (lang === "go") each(/\.ParseUnverified\s*\(/g, (m, at) => /jwt\.Parse(?:WithClaims)?\s*\(|jwks|keyfunc/i.test(code) || bad(at));
  else if (lang === "java" || lang === "kt") each(/\.parseClaimsJwt\s*\(|\bJWT\.decode\s*\(/g, (m, at) => /\.verify\s*\(|parseClaimsJws|parseSignedClaims|JwkProvider/.test(code) || bad(at));
  else if (lang === "cs") {
    each(/\bRequireSignedTokens\s*=\s*false\b|\bSignatureValidator\s*=\s*(?:\([^)]*\)|\w+)\s*=>\s*new\s+J/g, (m, at) => bad(at));
    each(/\.(?:ReadJwtToken|ReadToken)\s*\(/g, (m, at) => /ValidateToken\w*\s*\(|AddJwtBearer|\[Authorize/.test(code) || bad(at));
  }
}

function debugPython(R, f, each, put, argsText) {
  const { code, file, text } = f;
  if (/\bflask\b/i.test(text)) {
    each(/\b\w+\.run\s*\(/g, (m, at) => {
      if (!/\bdebug\s*=\s*True\b/.test(argsText(at))) return;
      // under "if __name__" it runs only when somebody starts the file by hand, or a container does
      let over = above(f, at);
      for (let i = at, go = 0; over && !/__name__/.test(over) && go < 6; go++) (i = code.lastIndexOf(over, i)), (over = i > 0 ? above(f, i) : "");
      if (/__name__/.test(over) && !R.starts(file)) return;
      put("debug-console", at);
    });
  }
  each(/\b(?:FastAPI|Starlette)\s*\(/g, (m, at) => /\bdebug\s*=\s*True\b/.test(argsText(at)) && put("debug-on", at));
  if (!/(?:^|\/)settings(?:\/\w+|_\w+)?\.py$/.test(file) || DEV_FILE.test(file) || !/INSTALLED_APPS|ROOT_URLCONF|ALLOWED_HOSTS|MIDDLEWARE/.test(code)) return;
  // another file with the settings for the live site has the last word
  const dir = file.slice(0, file.lastIndexOf("/") + 1);
  if ([...R.files.keys()].some((p) => p !== file && p.startsWith(dir) && /(?:prod|production|live|deploy|staging)\w*\.py$/i.test(p)) || /^[ \t]*from\s+\S*(?:local|env|prod)\w*\s+import\s+\*/im.test(code)) return;
  if ((code.match(/^[ \t]*DEBUG\s*=/gm) ?? []).length === 1) each(/^DEBUG\s*(?::\s*bool\s*)?=\s*(?:True\s*$|(?!not\b)[^\n]*(?:get(?:env)?\s*\(\s*["'][^"'\n]+["']\s*,\s*["']?(?:True|1|on|yes)\b|default\s*=\s*["']?(?:True|1)\b))/gim, (m, at) => put("debug-on", at));
  if ((code.match(/^[ \t]*ALLOWED_HOSTS\s*\+?=/gm) ?? []).length === 1) each(/^ALLOWED_HOSTS\s*=\s*\[\s*["']\*["']\s*,?\s*\]/gm, (m, at) => put("hosts-any", at));
}

// ------------------------------------------------------------------------------------- all of it

/** The length of a text's longest line. */
function longest(text) {
  let most = 0;
  for (let a = 0; a < text.length; ) {
    let b = text.indexOf("\n", a);
    if (b < 0) b = text.length;
    if (b - a > most) most = b - a;
    a = b + 1;
  }
  return most;
}

/** Every hole of these kinds in the source files that are not JavaScript: Map(rule -> places). `repo`: repo.mjs readRepo. */
export function holes(repo) {
  const { found, add } = collector();
  const files = [...repo.files.keys()].filter((p) => langOf(p) && (repo.files.get(p) ?? "").length < 1_500_000 && !isTool(p, repo.files.get(p) ?? ""));
  const conf = [...repo.conf];
  const seen = new Map();
  const R = {
    files: repo.files, add, open: new Map(), classes: new Map(), defs: new Map(), queue: [], shown: [], depth: 0, web: new Set(),
    // the file being worked on, asked for again after others were read: packs.mjs leaves out the one asked for last
    // when a file takes too long
    now: null,
    back: () => void (R.now && repo.files.get(R.now)),
    // whether any file of a language says this
    has(lang, re) {
      const k = lang + re.source;
      if (!seen.has(k)) seen.set(k, files.some((p) => langOf(p) === lang && re.test(repo.files.get(p))));
      R.back();
      return seen.get(k);
    },
    // whether the thing that hosts the app starts it with this very file
    starts: (file) => conf.some(([p, t]) => /(?:^|\/)(?:Dockerfile|Containerfile|Procfile|(?:docker-)?compose|render\.yaml|railway|fly\.toml|nixpacks)/i.test(p) && new RegExp(`\\bpython3?["',\\s]+(?:-u["',\\s]+)?(?:[\\w./-]*/)?${plainly(baseOf(file))}\\.py\\b`).test(t)),
    keepsHome: conf.concat([...repo.files].filter(([p]) => /(?:^|\/)config\/.*\.rb$/.test(p))).some(([, t]) => /raise_on_open_redirects\s*=\s*true|load_defaults\s+(?:[7-9]|\d\d)\./.test(t)),
    oldRuby: conf.some(([p, t]) => (/(?:^|\/)Gemfile$/.test(p) && /^[ \t]*ruby\s+["'](?:2\.|3\.0)/m.test(t)) || (/\.ruby-version$/.test(p) && /^(?:ruby-)?(?:2\.|3\.0)/.test(t))),
  };
  for (const p of files) if (WEB_FILE[langOf(p)](repo.files.get(p), p)) R.web.add(langOf(p));
  const done = new Set();
  for (const p of files) {
    const text = repo.files.get(p);
    // a built or generated file of one long line is not somebody's code
    if (longest(text) > 20_000) continue;
    // in a file no visitor reaches by itself only the queries matter: another file may hand it the words
    if (!WEB_FILE[langOf(p)](text, p) && !(R.web.has(langOf(p)) && PASTED.test(text))) continue;
    R.now = p;
    const f = sourceOf(R, p);
    f.top = run(R, f, f.scopes[0], null);
  }
  for (let n = 0; R.queue.length && n < 4000; n++) {
    const q = R.queue.shift();
    const key = `${q.f.file}:${q.scope.at}:${[...q.got.keys()]}`;
    if (done.has(key)) continue;
    done.add(key);
    R.now = q.f.file;
    R.back();
    q.f.top ??= run(R, q.f, q.f.scopes[0], null, null, false);
    R.depth = q.depth;
    run(R, q.f, q.scope, q.f.top, q.got);
    R.depth = 0;
  }
  pages(R);
  // the same query, once it is known who fills it
  const sure = new Set((found.get("sql-visitor") ?? []).map((p) => `${p.file}:${p.line}`));
  const rest = (found.get("sql-pasted") ?? []).filter((p) => !sure.has(`${p.file}:${p.line}`));
  if (rest.length) found.set("sql-pasted", rest);
  else found.delete("sql-pasted");
  for (const p of files) if (longest(repo.files.get(p)) <= 20_000) {
    R.now = p;
    settings(R, p);
  }
  return found;
}
