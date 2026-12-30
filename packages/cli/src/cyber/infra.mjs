// Holes in how the app is stored, built and hosted: tables, policies and buckets of Supabase, Firebase's rules, containers,
// web servers, cloud templates, hosting settings, and keys that sit in a settings file. It reads `repo.conf` (and the
// source files where a setting only matters with the code that uses it). base.mjs holds the rules for these rules.
//
// Invariants:
// - A database is judged by what is left after every migration ran, in the order of their names: a table that a later
//   file locks, drops or takes the rights from is not named, and one DO block that locks every table silences the rule.
// - A setting of a development machine is told apart from one of a server (the file's name and what else it starts).
//   What cannot be told is read as development.
// - A key is named by the name of its setting, never by its value: `hidden` takes the value out of the line itself,
//   before base.mjs `place` looks for keys it knows.
// - The one thing that is not in the files is today's date, which says whether Firebase's test rules are still open:
//   holes(repo, now) takes it.

import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { importsOf } from "../code.mjs";
import { CLIENT, collector, place as plain, SERVER, TOOLING } from "./base.mjs";
import { lineTextOf, mask } from "./read.mjs";

/** @type {Record<string, import("./base.mjs").Rule>} */
export const RULES = {
  // Supabase
  "supabase-table-open": {
    title: "Anyone can read and change a table in your database", score: 86, cwe: ["CWE-862", "CWE-863"],
    why: "The key that opens your database is in every visitor's browser. Nothing in your migrations turns on row level security for this table, so that key reads, changes and deletes every row in it.",
    fix: "Run alter table <name> enable row level security, then add one policy for each thing people may do, such as using (auth.uid() = user_id).",
  },
  "supabase-table-unlocked": {
    title: "A table in your database has no lock of its own", score: 42, cwe: ["CWE-862", "CWE-863"],
    why: "Row level security is off for this table, so whoever has your project's public key can read and change every row. This one is a short list, or nothing here shows your pages using it, so it can wait a few days.",
    fix: "Run alter table <name> enable row level security. Your server's secret key keeps working without any policy.",
  },
  "supabase-policy-write": {
    title: "Anyone can change or delete the rows of a table", score: 82, cwe: ["CWE-862", "CWE-863"],
    why: "The policy says true and is given to everyone, signed in or not. A policy that names no role is for everyone, even when its title says it is for the server.",
    fix: "Name the row's owner: using (auth.uid() = user_id), and add to authenticated. A policy meant for your server can be deleted, because the secret key does not need one.",
  },
  "supabase-policy-signed-in": {
    title: "Any signed-in user can change what belongs to others", score: 46, cwe: ["CWE-863", "CWE-639"],
    why: "The policy only asks whether somebody is signed in. If people can sign up by themselves, one account is enough to change or delete everybody's rows or files.",
    fix: "Check the owner in the policy: using (auth.uid() = user_id), or for files (storage.foldername(name))[1] = auth.uid()::text.",
  },
  "supabase-policy-insert": {
    title: "Anyone can add rows to a table that matters", score: 45, cwe: ["CWE-862", "CWE-863"],
    why: "The policy lets everyone insert any row they like, with any value in any column. In a table like this one that means made-up orders, amounts or rights.",
    fix: "Insert these rows from your server, or write what a new row must look like in with check, such as with check (auth.uid() = user_id and status = 'new').",
  },
  "supabase-policy-read": {
    title: "Everyone can read a table that holds personal details", score: 62, cwe: ["CWE-863", "CWE-359", "CWE-200"],
    why: "The policy lets anyone read every row, and the table has a column with private details in it (an email, a phone number, an address or a token).",
    fix: "Limit the policy to the row's owner, and give the public part its own view or table.",
  },
  "supabase-self-promote": {
    title: "A user can give themselves more rights or credits", score: 74, cwe: ["CWE-269", "CWE-915"],
    why: "People may change their own row in this table, and the column that says what they are allowed to do, or have, is in that same row. One request from the browser's console sets it.",
    fix: "Run revoke update on the table from authenticated, then grant update (name, avatar_url) for the columns people may change. Or keep roles in a table of their own that nobody can write to.",
  },
  "supabase-metadata": {
    title: "Admin rights are read from a field the user can edit", score: 76, cwe: ["CWE-269", "CWE-863"],
    why: "user_metadata belongs to the user: anyone signed in can change it with auth.updateUser. A role kept there can be set to admin by the person themselves.",
    fix: "Keep the role in app_metadata, which only your server can change, or in a table of its own.",
  },
  "supabase-signup-role": {
    title: "A new user can pick their own role when they sign up", score: 72, cwe: ["CWE-269", "CWE-915"],
    why: "The sign-up function copies the role from what the browser sent. Anyone can send admin there.",
    fix: "Write the role yourself in the function, such as 'customer', and change it later from your server.",
  },
  "supabase-function-open": {
    title: "Anyone can call a database function that changes data", score: 56, cwe: ["CWE-862", "CWE-863"],
    why: "The function runs with the owner's rights, skips row level security, and does not look at who is calling. Everyone may run a new function unless you take that right away.",
    fix: "Check auth.uid() inside it, or run revoke execute on function <name> from public, anon, authenticated and call it from your server.",
  },
  "supabase-function-path": {
    title: "A database function can be pointed at the wrong tables", score: 22, cwe: ["CWE-426"],
    why: "It runs with the owner's rights and has no fixed search path. Somebody who can create objects in your database could slip in a table or function of the same name.",
    fix: "Add set search_path = '' to the function, and write the schema in front of every table, such as public.orders.",
  },
  "supabase-view-open": {
    title: "A view shows rows that your table's rules hide", score: 40, cwe: ["CWE-863", "CWE-200"],
    why: "A view runs with its owner's rights, so the row level security of the table behind it does not apply. This one has private details in it.",
    fix: "Create it with (security_invoker = true), or run revoke all on the view from anon, authenticated.",
  },
  "supabase-storage-write": {
    title: "Anyone can replace or delete files in your storage", score: 66, cwe: ["CWE-862", "CWE-434"],
    why: "The policy lets everyone change what is in the bucket without signing in, so a stranger can swap or remove the files your app shows.",
    fix: "Add to authenticated, and keep each user in a folder of their own: (storage.foldername(name))[1] = auth.uid()::text.",
  },
  "supabase-storage-add": {
    title: "Anyone can add files to your storage", score: 35, cwe: ["CWE-434", "CWE-862"],
    why: "The policy lets everyone upload without signing in. That may be what you want for a form, but strangers can also keep their own files on your account.",
    fix: "Give the bucket a file_size_limit and allowed_mime_types, or hand out signed upload links from your server.",
  },
  "supabase-service-key": {
    title: "The key that skips every database rule is in your code", score: 88, cwe: ["CWE-798", "CWE-200"],
    why: "This is Supabase's service key, written out. Whoever sees the code, or the page it ends up in, can read and change everything in the database.",
    fix: "Replace the key in Supabase's settings, keep the new one in a server environment variable, and take it out of the code.",
  },
  "supabase-service-public": {
    title: "The key that skips every database rule is sent to visitors", score: 90, cwe: ["CWE-200", "CWE-798"],
    why: "The framework puts a variable with this prefix into the page's JavaScript. With Supabase's service key, whoever reads it can read and change everything in the database.",
    fix: "Replace the key, take the public prefix off its name, and use it on the server only.",
  },
  "edge-function-open": {
    title: "A server function works for anyone who finds its address", score: 50, cwe: ["CWE-306", "CWE-862"],
    why: "verify_jwt is off for this function, nothing in it checks who is calling, and it works with one of your secret keys. A stranger can run it as often as they like.",
    fix: "Read the caller with supabase.auth.getUser(token) at the top of the function, or turn verify_jwt back on and check the user's id.",
  },
  "edge-webhook-unsigned": {
    title: "A webhook that believes anyone", score: 65, cwe: ["CWE-345", "CWE-347"],
    why: "The function acts on what is posted to it and never checks a signature, so anyone who finds the address can say \"paid\".",
    fix: "Verify the sender's signature on the raw body first (Stripe: webhooks.constructEventAsync).",
  },
  // Firebase
  "firebase-open": {
    title: "Anyone can read and change your whole database", score: 90, cwe: ["CWE-862", "CWE-284"],
    why: "The rules let everybody write to everything, without signing in. The settings needed to connect are in your page, so finding it takes minutes.",
    fix: "Replace the rule with one for each collection, such as allow read, write: if request.auth.uid == userId, and publish it with firebase deploy --only firestore:rules,storage,database.",
  },
  "firebase-test-mode": {
    title: "Your database is still in test mode, open to everyone", score: 84, cwe: ["CWE-862", "CWE-284"],
    why: "Firebase's test rules let anyone read and change everything until a date, and that date has not come yet.",
    fix: "Write real rules now: allow read, write: if request.auth.uid == userId for each collection.",
  },
  "firebase-test-ended": {
    title: "Your database rules are Firebase's test rules, and they ran out", score: 20, cwe: ["CWE-284"],
    why: "The date in the rule has passed, so it now refuses everyone. The usual quick repair is a later date, and that opens everything again.",
    fix: "Write real rules for each collection instead of moving the date.",
  },
  "firebase-write": {
    title: "Anyone can change or delete part of your database", score: 72, cwe: ["CWE-862", "CWE-284"],
    why: "This rule allows writing without signing in, so a stranger can change or delete what is kept there.",
    fix: "Ask for the owner: allow write: if request.auth.uid == userId.",
  },
  "firebase-read": {
    title: "Anyone can read your whole database", score: 72, cwe: ["CWE-862", "CWE-200"],
    why: "The rule allows reading everything without signing in, including what you add later.",
    fix: "Allow reading only for the collections that are meant to be public, each with a rule of its own.",
  },
  "firebase-signed-in": {
    title: "Any signed-in user can change everything in your database", score: 56, cwe: ["CWE-863", "CWE-639"],
    why: "The rule only asks whether somebody is signed in. One account is enough to read, change and delete what belongs to everyone else.",
    fix: "Compare the user with the owner: allow write: if request.auth.uid == resource.data.userId.",
  },
  // containers
  "compose-db-open": {
    title: "Your server's database can be reached from the internet", score: 66, cwe: ["CWE-668", "CWE-306"],
    why: "The port is published on every address of the server. Docker opens it past the ufw firewall, so a rule there does not close it.",
    fix: "Delete the ports lines: your app reaches the database by its service name. If you need it yourself, write \"127.0.0.1:5432:5432\" and use an SSH tunnel.",
  },
  "compose-db-local": {
    title: "Your development database answers your whole network", score: 15, cwe: ["CWE-668"],
    why: "The port is published on every address of your computer, so others on the same Wi-Fi can reach it. It is a real hole if this file also runs on a server.",
    fix: "Write 127.0.0.1 in front of the port, such as \"127.0.0.1:5432:5432\".",
  },
  "compose-password": {
    title: "A database on your server has a password everyone tries first", score: 60, cwe: ["CWE-1392", "CWE-798"],
    why: "The password is written in the file and is one of the first that attack scripts try.",
    fix: "Use a long random password from the environment: ${POSTGRES_PASSWORD:?set it}. Change it in the running database too.",
  },
  "docker-secret": {
    title: "A secret is baked into your app's container image", score: 60, cwe: ["CWE-798", "CWE-538"],
    why: "ENV and ARG values stay in the image. Whoever can pull the image, or read this file, can read the secret.",
    fix: "Replace the secret, and give the new one when the container starts (docker run --env-file, or your host's settings). For the build use RUN --mount=type=secret.",
  },
  "docker-secret-arg": {
    title: "A secret given to the build stays in the finished image", score: 28, cwe: ["CWE-538"],
    why: "The last stage copies a build argument into ENV, so docker history and docker inspect show it to whoever can pull the image.",
    fix: "Give it when the container starts, or for the build only with RUN --mount=type=secret.",
  },
  "docker-socket": {
    title: "A break-in to one container would give away the whole server", score: 58, cwe: ["CWE-250", "CWE-269"],
    why: "The container can talk to Docker itself. Any flaw in the app then lets someone start a container that owns the machine.",
    fix: "Take the docker.sock line out. If the app must start containers, put a proxy in between that allows only those calls.",
  },
  "docker-privileged": {
    title: "A container runs with full rights over the server", score: 45, cwe: ["CWE-250"],
    why: "privileged: true removes the walls between the container and the machine, so a flaw in the app is a flaw in the whole server.",
    fix: "Take it out, and add only what is needed with cap_add or devices.",
  },
  "docker-root": {
    title: "Your app's container runs as the administrator", score: 14, cwe: ["CWE-250"],
    why: "No USER is set, so the app runs as root inside the container and a flaw in it can do more.",
    fix: "Name a user before CMD: USER node in Node images. In others make one first, RUN useradd -m app and then USER app.",
  },
  "folder-served": {
    title: "Your web server hands out the whole project folder", score: 55, cwe: ["CWE-538", "CWE-552"],
    why: "The folder the web server shows is the project itself, with .git and any .env in it. Scripts ask every site for /.git/config and /.env.",
    fix: "Show only the finished site (COPY dist /usr/share/nginx/html, or root /srv/app/public), list .git and .env* in .dockerignore, and refuse hidden files in nginx: location ~ /\\. { deny all; }",
  },
  // web servers
  "nginx-alias": {
    title: "A web address can climb out of its folder on your server", score: 76, cwe: ["CWE-22"],
    why: "The location has no slash at its end and the alias has one, so /static../ reaches the folder above: settings, code, keys.",
    fix: "Write both with a slash at the end: location /static/ and alias /path/static/.",
  },
  "listing-on": {
    title: "Visitors can see the list of files in a folder", score: 40, cwe: ["CWE-548"],
    why: "Your web server shows everything in the folder, including files nobody linked to, such as backups and exports.",
    fix: "Turn the listing off: autoindex off in nginx, Options -Indexes in Apache, file_server without browse in Caddy.",
  },
  "tls-old": {
    title: "Your server still accepts old, broken encryption", score: 25, cwe: ["CWE-327", "CWE-326"],
    why: "TLS 1.0 and 1.1 are retired. No current browser needs them.",
    fix: "Allow only the new ones: ssl_protocols TLSv1.2 TLSv1.3.",
  },
  "proxy-any": {
    title: "Your site opens any address a visitor asks for", score: 72, cwe: ["CWE-918", "CWE-441"],
    why: "The host to fetch from is taken from the visitor's own address. Your server then reaches places only it can see, and shows other people's pages under your name.",
    fix: "Write the host into the rule yourself, one rule for each service you need.",
  },
  // cloud
  "cloud-db-open": {
    title: "A database port is open to the whole internet", score: 74, cwe: ["CWE-284", "CWE-668"],
    why: "The rule lets every address in the world connect. Scanners look for open database ports all day.",
    fix: "Allow only your app's own security group or private network instead of 0.0.0.0/0.",
  },
  "cloud-admin-open": {
    title: "Your server's sign-in port is open to the whole internet", score: 48, cwe: ["CWE-284", "CWE-668"],
    why: "SSH or remote desktop answers every address in the world, and password-guessing scripts never stop trying.",
    fix: "Allow only your own address, or use your cloud's session manager and close the port.",
  },
  "cloud-db-public": {
    title: "Your cloud database has a public address", score: 45, cwe: ["CWE-668", "CWE-284"],
    why: "It is set to be reachable from outside your private network, so one loose firewall rule or a leaked password is enough.",
    fix: "Set publicly_accessible to false and connect from inside the network.",
  },
  "bucket-write": {
    title: "Anyone can add or replace files in your storage bucket", score: 80, cwe: ["CWE-732", "CWE-284"],
    why: "The bucket lets the whole internet write to it. Strangers can replace the files your site serves, or fill it at your cost.",
    fix: "Make it private and block public access. Give people signed upload links from your server.",
  },
  "iam-star": {
    title: "A cloud role may do everything in your account", score: 44, cwe: ["CWE-250", "CWE-732"],
    why: "Every action on every resource is allowed. If the app that uses this role is broken into, the whole account is lost with it.",
    fix: "List the actions and the resources the app uses, such as s3:GetObject on one bucket.",
  },
  // hosting
  "build-key": {
    title: "Your build copies a secret key into the page", score: 80, cwe: ["CWE-200", "CWE-798"],
    why: "This setting writes the key into the JavaScript every visitor downloads. They can take it and spend on your account.",
    fix: "Take it out of the setting, call the service from your server, and replace the key: it has to be treated as public.",
  },
  "source-maps": {
    title: "Your site gives visitors its original source code", score: 18, cwe: ["CWE-540"],
    why: "Source maps are published with the site, so anyone can read your code with its names and comments. It makes other holes easier to find.",
    fix: "Turn them off, or use sourcemap: \"hidden\" and delete the .map files after your error tracker has them.",
  },
  "image-any": {
    title: "Anyone can use your site to fetch and resize any picture", score: 40, cwe: ["CWE-918", "CWE-770"],
    why: "The image optimiser accepts every host. Strangers can run their pictures through it, and you pay for the work.",
    fix: "List the hosts your pictures come from in images.remotePatterns.",
  },
  "image-local": {
    title: "Visitors can open addresses inside your network", score: 68, cwe: ["CWE-918"],
    why: "The image optimiser accepts every host, and dangerouslyAllowLocalIP lets it open private addresses too.",
    fix: "Take dangerouslyAllowLocalIP out, and list the hosts your pictures come from in images.remotePatterns.",
  },
  "cors-star": {
    title: "Your settings share signed-in answers with every site", score: 20, cwe: ["CWE-942"],
    why: "Allow-Origin: * together with Allow-Credentials is refused by browsers, so it protects nobody and helps nobody. The usual quick repair, repeating whatever site is asking, would open your app to every site.",
    fix: "Write the one site that may call you as the origin, or take the credentials line out.",
  },
  "graphql-open": {
    title: "Your API shows strangers everything it can do", score: 25, cwe: ["CWE-200"],
    why: "Introspection or the playground is always on, so anyone can list every query and field, also the ones your app never uses.",
    fix: "Turn it on only in development: introspection: process.env.NODE_ENV !== \"production\".",
  },
  "phpinfo": {
    title: "A page shows how your server is set up", score: 52, cwe: ["CWE-200", "CWE-497"],
    why: "phpinfo() prints paths, versions and environment variables, often with passwords in them. Scripts look for this page on every site.",
    fix: "Delete the phpinfo() line, or the whole file if it was only there for a test.",
  },
  // keys
  "config-key": {
    title: "A secret key is written in a settings file", score: 66, cwe: ["CWE-798", "CWE-312"],
    why: "Everyone who can see the project can use the key, and it stays in git's history after you delete the line.",
    fix: "Replace the key, then keep the new one in your host's secret store (wrangler secret put, or the environment variables page).",
  },
  "private-key": {
    title: "A private key is in your project's files", score: 84, cwe: ["CWE-321", "CWE-798"],
    why: "Whoever has the file can sign in as your server or service. Git keeps it after the file is deleted.",
    fix: "Make a new key and turn the old one off, take the file out of the project, and add its name to .gitignore.",
  },
  "npm-token": {
    title: "Your package registry key is in the project", score: 78, cwe: ["CWE-798", "CWE-522"],
    why: "Anyone who sees the file can install, and often publish, packages as you.",
    fix: "Revoke the token, and write _authToken=${NPM_TOKEN} so it comes from the environment.",
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// shared

const blank = (s) => s.replace(/[^\n]/g, " ");
const DEV_FILE = /(?:^|[._/-])(?:dev|develop|development|local|tests?|testing|ci|examples?|samples?|templates?|override|e2e|debug|devcontainer|sandbox|playground|demos?)(?:[._/-]|$)/i;
/** Folders whose files show how something is done and run nowhere. */
const SHOW_DIR = /(?:^|\/)(?:demos?|examples?|samples?|templates?|playgrounds?|sandbox|docs?|backups?)\//i;

/** Text with `/* *\/` and `//` comments blanked (`#` too with `hash`), what stands in double quotes kept. */
function noSlashes(text, hash = false) {
  let out = "";
  let at = 0;
  const re = hash ? /"(?:[^"\\\n]|\\.)*"|\/\*|(?:#|\/\/)[^\n]*/g : /"(?:[^"\\\n]|\\.)*"|\/\*|\/\/[^\n]*/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0][0] === '"') continue;
    let end = m.index + m[0].length;
    if (m[0] === "/*") {
      const shut = text.indexOf("*/", end);
      end = shut < 0 ? text.length : shut + 2;
    }
    out += text.slice(at, m.index) + blank(text.slice(m.index, end));
    at = re.lastIndex = end;
  }
  return out + text.slice(at);
}
/** Text with `#` comments blanked, strings kept: nginx, YAML, TOML. */
const noComments = (text) => text.replace(/"(?:[^"\\\n]|\\.)*"|'[^'\n]*'|(?:^|(?<=\s))#[^\n]*/gm, (m) => (/^["']/.test(m) ? m : blank(m)));

/** Where the brace, bracket or round bracket open at `i` closes (the text's end when it never does). */
function closes(text, i, max = text.length) {
  const open = text[i];
  const shut = { "{": "}", "[": "]", "(": ")" }[open];
  let depth = 0;
  for (let k = i; k < Math.min(text.length, i + max); k++) {
    if (text[k] === open) depth++;
    else if (text[k] === shut && --depth === 0) return k;
  }
  return text.length;
}

/** The blocks a pattern that ends in "{" opens: [{ m, at, from, body }]. One that never closes is not a block. */
function blocks(text, re) {
  const list = [...text.matchAll(re)];
  if (!list.length) return [];
  const ends = new Map();
  const open = [];
  for (let k = 0; k < text.length; k++) {
    if (text[k] === "{") open.push(k);
    else if (text[k] === "}" && open.length) ends.set(open.pop(), k);
  }
  return list.map((m) => ({ m, at: m.index, from: m.index + m[0].length })).filter((b) => ends.has(b.from - 1)).map((b) => ({ ...b, body: text.slice(b.from, ends.get(b.from - 1)) }));
}

/** The block around `i`: its text, from its brace to where it closes (a long way off, it is only what is near). */
function around(text, i, max = 6000) {
  let depth = 0;
  for (let k = i; k >= 0 && k > i - max; k--) {
    if (text[k] === "}") depth++;
    else if (text[k] === "{" && depth-- === 0) return text.slice(k, Math.min(closes(text, k, 2 * max) + 1, k + 2 * max));
  }
  return text.slice(Math.max(0, i - max), i + max);
}

/** base.mjs place, with the keys it does not know (a signed token, Supabase's, npm's) taken out of the line first. */
function place(file, text, i, extra = {}) {
  const line = lineTextOf(text, i).replace(/eyJ[\w-]{10,}(?:\.[\w-]*)*/g, "[redacted]").replace(ALL_KNOWN, "[redacted]");
  return { ...plain(file, text, i, extra), text: plain(file, line, 0).text };
}

/** A place whose line has `value` taken out, whatever it looks like. */
function hidden(file, text, i, value, extra = {}) {
  const p = place(file, text, i, extra);
  const line = lineTextOf(text, i);
  const at = value ? line.indexOf(value) : -1;
  return at < 0 ? p : { ...p, text: place(file, `${line.slice(0, at)}[redacted]${line.slice(at + value.length)}`.split(value).join("[redacted]"), 0).text };
}

/** A file the repository lists and repo.mjs did not read (a JSON file of keys, .dockerignore): its first `max` bytes. */
function peek(repo, p, max = 200_000) {
  const known = repo.conf.get(p) ?? repo.files.get(p);
  if (known !== undefined) return known;
  try {
    const full = join(repo.cwd, p);
    const st = statSync(full);
    if (!st.isFile()) return "";
    if (st.size <= max) return readFileSync(full, "utf8");
    const buf = Buffer.alloc(max);
    const fd = openSync(full, "r");
    try {
      readSync(fd, buf, 0, max, 0);
    } finally {
      closeSync(fd);
    }
    return buf.toString("utf8");
  } catch {
    return "";
  }
}

/** Keys whose shape says whose they are and that they open something. */
const KNOWN_KEY = /(?<![A-Za-z0-9_-])(?:[sr]k_live_[A-Za-z0-9]{16,}|sk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|xox[baprs]-[A-Za-z0-9-]{20,}|SG\.[\w-]{16,}\.[\w-]{16,}|sb_secret_[\w-]{16,}|npm_[A-Za-z0-9]{30,}|whsec_[A-Za-z0-9+/=]{20,}|re_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|glpat-[\w-]{20,}|shp(?:at|ss|ca)_[0-9a-f]{32})/;
const ALL_KNOWN = new RegExp(KNOWN_KEY.source, "g");
/** Values that open nothing. */
const FILLER = /your|example|placeholder|change|replace|dummy|fake|sample|redact|insert|here|x{3,}|\*{3}|1234|abcd|\.{3}|test|dev|local|default|todo|secret|passw|foo|demo|none|null|undef|build|mock|stub|not[-_]?set|required|optional|random|generate/i;
const REFERS = /\$|\{\{|<|>|^(?:env\(|ENC\[)|^(?:env|vault|arn|ssm|secret|op|file|projects):|^[./~]/;
const SECRET_NAME = /(?:^|_)(?:SECRET|TOKEN|PASSWORD|PASSWD|PWD|PASS|CREDENTIALS?|(?:API|PRIVATE|ACCESS|SECRET|SERVICE|SIGNING|ENCRYPTION|ADMIN|AUTH|MASTER|ROLE)_?KEYS?)$|(?:^|_)(?:SECRET|PASSWORD|PRIVATE_KEY|SERVICE_ROLE)(?:_|$)/;
const OPEN_NAME = /PUBLIC|PUBLISHABLE|^SHOPIFY_API_KEY$|SITE_?KEY|ANON|MAPS?_|MAPBOX|FIREBASE|POSTHOG|ALGOLIA_SEARCH|SEARCH_KEY|MIXPANEL|AMPLITUDE|SEGMENT|SENTRY|CLIENT_TOKEN|_(?:FILE|PATH|URL|URI|NAME|TTL|ID|ARN|TYPE|ALG|HEADER|LENGTH|ENDPOINT|HOST|REF|SELECTOR|PREFIX|COOKIE|MINUTES|SECONDS|DAYS|EXPIRY|EXPIRES?|VERSION|REGION|COUNT|LIMIT)$|^(?:MAX|MIN|HAS|IS|USE|ENABLE|DISABLE|REQUIRE|ALLOW)_/;
/** stripeSecretKey and stripe-secret-key as STRIPE_SECRET_KEY. */
const loud = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[.-]/g, "_").toUpperCase();
const secretName = (name) => SECRET_NAME.test(loud(name)) && !OPEN_NAME.test(loud(name));

/** Whether the comment right above a setting, or behind it, says that its value is public: somebody looked at it. */
function saidPublic(text, at) {
  const lines = text.slice(Math.max(0, at - 1500), at).split("\n");
  let said = /[#/].*/.exec(text.slice(at, at + 400).split("\n")[0].replace(/"[^"]*"|'[^']*'/g, ""))?.[0] ?? "";
  for (let i = lines.length - 2; i >= 0 && /^\s*(?:#|\/\/)/.test(lines[i]); i--) said = `${lines[i]} ${said}`;
  return /\bpublic\b/i.test(said) && !/\b(?:not|never|no|isn't|must|keep|out of)\b[^.;]{0,60}\bpublic\b/i.test(said);
}

/** Whether a value is a key somebody made, not a word, a reference or a filler. */
function realKey(v) {
  if (KNOWN_KEY.test(v)) return true;
  if (v.length < 16 || /\s/.test(v) || REFERS.test(v) || FILLER.test(v) || /^https?:|^\d+$/i.test(v)) return false;
  // prod-db-creds-2024 is what something is called; 550e8400-e29b-... is a key
  if (/^(?:[a-z]+|v?\d{1,6})(?:[-_./](?:[a-z]+|v?\d{1,6}))+$/i.test(v)) return false;
  return /\d/.test(v) && /[A-Za-z]/.test(v) && new Set(v).size >= 8;
}

/** The passwords every script tries first. */
const COMMON = /^(?:postgres|postgresql|password\d*|passw0rd|pass|root|admin\d*|administrator|secret|mysql|mariadb|mongo|mongodb|redis|test|example|changeme|change_me|letmein|guest|user|default|qwerty\d*|12345\d*|minioadmin|rabbitmq|supersecret|toor)$/i;

// ---------------------------------------------------------------------------------------------------------------------
// Supabase

/**
 * SQL as three texts of one length: `code` without comments, `open` with the insides of strings blanked too, `closed`
 * with the bodies of functions and DO blocks blanked as well (their places are in `bodies`).
 */
export function sqlMask(text) {
  let code = "";
  let open = "";
  let closed = "";
  const bodies = [];
  let tag = null;
  let from = 0;
  let at = 0;
  const put = (c, o = c) => {
    code += c;
    open += o;
    closed += tag === null ? o : blank(o);
  };
  const re = /--|\/\*|'|"|\$(?:[A-Za-z_]\w*)?\$/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    put(text.slice(at, m.index));
    const i = m.index;
    let end;
    if (m[0] === "--") {
      end = text.indexOf("\n", i);
      if (end < 0) end = text.length;
      const s = blank(text.slice(i, end));
      put(s);
    } else if (m[0] === "/*") {
      end = text.indexOf("*/", i + 2);
      end = end < 0 ? text.length : end + 2;
      put(blank(text.slice(i, end)));
    } else if (m[0] === "'") {
      const escapes = /(?:^|[^\w])[eE]$/.test(text.slice(Math.max(0, i - 2), i));
      end = i + 1;
      while (end < text.length && (text[end] !== "'" || text[end + 1] === "'")) end += text[end] === "'" || (escapes && text[end] === "\\") ? 2 : 1;
      end = Math.min(text.length, end + 1);
      const s = text.slice(i, end);
      put(s, s.length > 1 ? `'${blank(s.slice(1, -1))}'` : s);
    } else if (m[0] === '"') {
      end = text.indexOf('"', i + 1);
      end = end < 0 ? text.length : end + 1;
      put(text.slice(i, end));
    } else {
      end = i + m[0].length;
      if (tag === null) {
        put(m[0], blank(m[0]));
        tag = m[0];
        from = end;
      } else if (tag === m[0]) {
        bodies.push([from, i]);
        tag = null;
        put(m[0], blank(m[0]));
      } else {
        // a text inside a body, with a tag of its own: SQL that is put together while it runs
        const shut = text.indexOf(m[0], end);
        end = shut < 0 ? text.length : shut + m[0].length;
        const s = text.slice(i, end);
        put(s, blank(s));
      }
    }
    at = end;
    re.lastIndex = end;
  }
  put(text.slice(at));
  return { code, open, closed, bodies };
}

const ID = String.raw`(?:"[^"\n]+"|[\w$]+)`;
const NAME = String.raw`${ID}(?:\s*\.\s*${ID})?`;
const rx = (s) => new RegExp(s, "i");
const SQL = {
  table: rx(String.raw`^create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?(${NAME})`),
  alterTable: rx(String.raw`^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(${NAME})\s*\*?\s*`),
  dropTable: /^drop\s+(?:table|(?:materialized\s+)?view)\s+(?:if\s+exists\s+)?([^;]+)/i,
  policy: rx(String.raw`^create\s+policy\s+(${ID})\s+on\s+(?:table\s+)?(${NAME})`),
  dropPolicy: rx(String.raw`^drop\s+policy\s+(?:if\s+exists\s+)?(${ID})\s+on\s+(${NAME})`),
  alterPolicy: rx(String.raw`^alter\s+policy\s+(${ID})\s+on\s+(${NAME})`),
  view: rx(String.raw`^create\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?(${NAME})`),
  alterView: rx(String.raw`^alter\s+view\s+(?:if\s+exists\s+)?(${NAME})\s+set\s*\(`),
  fn: rx(String.raw`^create\s+(?:or\s+replace\s+)?function\s+(${NAME})\s*\(`),
  alterFn: rx(String.raw`^alter\s+function\s+(${NAME})`),
  dropFn: rx(String.raw`^drop\s+function\s+(?:if\s+exists\s+)?(${NAME})`),
  trigger: rx(String.raw`^create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+${ID}\s+([\s\S]*?)\bon\s+(${NAME})`),
  type: rx(String.raw`^create\s+type\s+(${NAME})\s+as\s+enum\s*\(`),
};
/** Tables a tool keeps for itself, or PostGIS's own list. */
const TOOL_TABLE = /^(?:_?prisma_migrations|schema_migrations|migrations|knex_migrations\w*|__drizzle_migrations|spatial_ref_sys|flyway_schema_history|alembic_version|goose_db_version|ar_internal_metadata)$/;
/** Since 2026-10-30 a new table is closed to the browser's key until a grant opens it (supabase.com/changelog/45329). */
const CLOSED_FROM = 20261030;
/** New projects got the same from 2026-05-30, over a few weeks. */
const CLOSED_FOR_NEW = 20260701;

const lower = (raw) => (raw.startsWith('"') ? raw.slice(1, -1) : raw.toLowerCase());
const dayOf = (file) => Number(/(?:^|\/)(20\d{6})\d*[_-][^/]*(?:\/migration\.sql)?$/.exec(file)?.[1] ?? 0);

/** The whole of a database after its files ran, in order. */
class Database {
  constructor(fresh) {
    this.tables = new Map();
    this.policies = new Map();
    this.views = new Map();
    this.fns = new Map();
    this.enums = new Map();
    this.lockedAll = false;
    this.granted = false;
    this.schema = "public";
    this.fresh = fresh;
    this.rights = { anon: { r: !fresh, w: !fresh }, authenticated: { r: !fresh, w: !fresh } };
    this.runs = true;
    this.schemaFile = "";
  }

  /** "public.orders" and orders are one name; what is in another schema keeps it. */
  name(raw) {
    const parts = (raw.match(new RegExp(ID, "g")) ?? [""]).map(lower);
    const [schema, name] = parts.length > 1 ? parts : [this.schema, parts[0]];
    return schema === "public" ? name : `${schema}.${name}`;
  }

  /** Runs one file. `loose`: a file with no place in the order (pasted into the editor by hand). */
  run(file, text, loose = false) {
    const cut = text.search(/^[^\S\n]*--\s*(?:migrate:down|\+goose\s+down|\+migrate\s+down)/im);
    const t = (cut < 0 ? text : text.slice(0, cut)).replace(/^COPY [^\n]+ FROM stdin;\n[\s\S]*?^\\\.$/gm, blank);
    const sql = sqlMask(t);
    this.schema = "public";
    const day = dayOf(file);
    const at = { file, text, loose, closed: this.fresh || day >= CLOSED_FROM };
    let from = 0;
    for (let to = sql.closed.indexOf(";"); from < t.length; to = sql.closed.indexOf(";", from)) {
      const end = to < 0 ? t.length : to;
      const word = /[A-Za-z]+/.exec(sql.closed.slice(from, end));
      if (word) {
        const start = from + word.index;
        if (/^do$/i.test(word[0])) this.block(sql, start, end, at);
        else this.statement(sql.open.slice(start, end), sql.code.slice(start, end), start, at, sql);
      }
      if (to < 0) break;
      from = to + 1;
    }
    this.schema = "public";
  }

  /** A DO block: its own statements, and the ones it writes while it runs. */
  block(sql, start, end, at) {
    for (const [a, b] of sql.bodies) {
      if (a < start || b > end) continue;
      const code = sql.code.slice(a, b);
      const open = sql.open.slice(a, b);
      const names = [...code.matchAll(/'(?:public\.)?([a-z_]\w*)'/g)].map((m) => m[1]);
      // SQL the block puts together as text: execute format('revoke ... %s', fn)
      const says = (re) => re.test(code) && !re.test(open);
      if (says(/enable\s+row\s+level\s+security/i)) {
        if (/pg_tables|pg_class|information_schema|pg_stat/i.test(code) || !names.some((n) => this.tables.has(n))) this.lockedAll = true;
        else for (const n of names) this.lock(n);
      }
      // the ones it names, or all of them when it names none that is known
      const meant = (map) => {
        const list = names.filter((n) => map.has(n)).map((n) => map.get(n));
        return list.length ? list : [...map.values()];
      };
      if (says(/revoke\s+(?:all|execute)[^;']*\bon\s+(?:function|routine)/i)) for (const f of meant(this.fns)) f.exec = false;
      if (says(/\bset\s+search_path\b/i)) for (const f of meant(this.fns)) f.path = true;
      if (says(/revoke\s+[^;']*\bon\s+(?!function|routine|all\s+(?:functions|routines|sequences)|sequence|schema)/i)) for (const t of [...meant(this.tables), ...meant(this.views)]) t.rights = { anon: { r: false, w: false }, authenticated: { r: false, w: false } };
      let from = a;
      while (from < b) {
        let to = sql.open.indexOf(";", from);
        if (to < 0 || to > b) to = b;
        const m = /\b(?:create|alter|drop|grant|revoke|insert\s+into|update)\b/i.exec(sql.open.slice(from, to));
        if (m) this.statement(sql.open.slice(from + m.index, to), sql.code.slice(from + m.index, to), from + m.index, at, sql);
        from = to + 1;
      }
    }
  }

  lock(name) {
    const t = this.tables.get(name);
    if (t) t.rls = true;
    else this.tables.set(name, { rls: true, cols: new Map(), rights: null, unknown: true });
  }

  statement(o, c, i, at, sql) {
    const kind = /^\w+/.exec(o)?.[0].toLowerCase();
    if (kind === "create") this.create(o, c, i, at, sql);
    else if (kind === "alter") this.alter(o, c, i, at);
    else if (kind === "drop") this.drop(o);
    else if (kind === "grant" || kind === "revoke") this.right(o, kind === "grant");
    else if (kind === "set") {
      const m = /^set\s+(?:local\s+|session\s+)?search_path\s*(?:=|to)\s*"?(\w+)/i.exec(o);
      if (m) this.schema = m[1].toLowerCase();
    }
  }

  create(o, c, i, at, sql) {
    let m = SQL.table.exec(o);
    if (m) {
      const name = this.name(m[1]);
      if (/^\s*partition\s+of\b/i.test(o.slice(m[0].length))) return;
      const cols = columns(o, c, m[0].length);
      const t = this.tables.get(name);
      if (t && !t.unknown) return void cols.forEach((v, k) => t.cols.has(k) || t.cols.set(k, v));
      const shut = at.closed;
      const rights = { anon: { ...this.rights.anon }, authenticated: { ...this.rights.authenticated } };
      if (shut) for (const r of Object.values(rights)) r.r = r.w = false;
      return void this.tables.set(name, { file: at.file, text: at.text, at: i, rls: t?.rls ?? false, off: null, cols, rights: t?.rights ?? rights, shut });
    }
    m = SQL.policy.exec(o);
    if (m) {
      const p = policy(o, c, m[0].length);
      // the same policy in a second file (setup-all.sql) is a copy of the first
      if (at.loose && this.policies.has(`${this.name(m[2])} ${lower(m[1])}`)) return;
      return void this.policies.set(`${this.name(m[2])} ${lower(m[1])}`, { ...p, table: this.name(m[2]), name: lower(m[1]), file: at.file, text: at.text, at: i });
    }
    m = SQL.view.exec(o);
    if (m) {
      const body = c.slice(m[0].length);
      const name = this.name(m[1]);
      return void this.views.set(name, { body, safe: invoker(body.slice(0, body.search(/\bas\b/i) + 1 || 200)), rights: { anon: { ...this.rights.anon }, authenticated: { ...this.rights.authenticated } }, shut: at.closed, file: at.file, text: at.text, at: i });
    }
    m = SQL.fn.exec(o);
    if (m) {
      const from = m[0].length - 1;
      const end = closes(o, from);
      const outside = sql.closed.slice(i, i + o.length).slice(end);
      const body = sql.bodies.find(([a]) => a >= i && a <= i + o.length);
      const name = this.name(m[1]);
      return void this.fns.set(name, {
        args: o.slice(from + 1, end), definer: /\bsecurity\s+definer\b/i.test(outside), path: /\bset\s+search_path\b/i.test(outside), trigger: /\breturns\s+(?:event_)?trigger\b/i.test(outside),
        body: body ? sql.code.slice(...body) : c.slice(end), open: body ? sql.open.slice(...body) : "", from: body ? body[0] : i,
        exec: this.fns.get(name)?.exec ?? this.execs !== false, file: at.file, text: at.text, at: i,
      });
    }
    m = SQL.trigger.exec(o);
    if (m) {
      const t = this.tables.get(this.name(m[2]));
      if (t && /\bupdate\b/i.test(m[1])) (t.runs ??= []).push(this.name(/\bexecute\s+(?:function|procedure)\s+([\w$."]+)/i.exec(o)?.[1] ?? "?"));
      return;
    }
    if (/^create\s+event\s+trigger\b/i.test(o)) {
      // a trigger that locks every new table
      if ([...this.fns.values()].some((f) => /enable\s+row\s+level\s+security/i.test(f.body))) this.lockedAll = true;
      return;
    }
    m = SQL.type.exec(o);
    if (m) this.enums.set(this.name(m[1]), c.slice(m[0].length));
  }

  alter(o, c, i, at) {
    let m = /^alter\s+default\s+privileges\b([\s\S]*?)\b(grant|revoke)\b([\s\S]+?)\bon\s+(tables|functions|routines)\s+(?:to|from)\s+([\s\S]+)/i.exec(o);
    if (m) {
      const give = /grant/i.test(m[2]);
      if (!/^tables$/i.test(m[4])) this.execs = give && /\b(?:anon|public)\b/i.test(m[5]) ? true : false;
      else for (const role of rolesIn(m[5])) shift(this.rights[role], m[3], give);
      return;
    }
    m = SQL.alterTable.exec(o);
    if (m) {
      const name = this.name(m[1]);
      const rest = o.slice(m[0].length);
      if (/\benable\s+row\s+level\s+security\b/i.test(rest)) return this.lock(name);
      const t = this.tables.get(name);
      if (/\bdisable\s+row\s+level\s+security\b/i.test(rest)) {
        const off = { file: at.file, text: at.text, at: i, rls: false, off: true };
        if (t) Object.assign(t, off, { unknown: false, rights: t.rights ?? { anon: { ...this.rights.anon }, authenticated: { ...this.rights.authenticated } } });
        else this.tables.set(name, { ...off, cols: new Map(), rights: { anon: { ...this.rights.anon }, authenticated: { ...this.rights.authenticated } } });
        return;
      }
      if (!t) return;
      const to = /^rename\s+to\s+("[^"\n]+"|[\w$]+)/i.exec(rest);
      const moved = /^set\s+schema\s+("[^"\n]+"|[\w$]+)/i.exec(rest);
      if (to || moved) {
        this.tables.delete(name);
        const now = to ? (name.includes(".") ? `${name.split(".")[0]}.${lower(to[1])}` : lower(to[1])) : lower(moved[1]) === "public" ? name.split(".").at(-1) : `${lower(moved[1])}.${name.split(".").at(-1)}`;
        this.tables.set(now, t);
        for (const [k, p] of [...this.policies]) if (p.table === name) this.policies.delete(k), this.policies.set(`${now} ${p.name}`, { ...p, table: now });
        return;
      }
      for (const x of rest.matchAll(/\badd\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?("[^"\n]+"|[\w$]+)\s+([^,]*)/gi)) if (!/^(?:constraint|primary|foreign|unique|check|exclude)$/i.test(x[1])) t.cols.set(lower(x[1]), c.slice(m[0].length + x.index, m[0].length + x.index + x[0].length));
      for (const x of rest.matchAll(/\bdrop\s+(?:column\s+)(?:if\s+exists\s+)?("[^"\n]+"|[\w$]+)/gi)) t.cols.delete(lower(x[1]));
      return;
    }
    m = SQL.alterPolicy.exec(o);
    if (m) {
      const key = `${this.name(m[2])} ${lower(m[1])}`;
      const old = this.policies.get(key);
      const p = policy(o, c, m[0].length);
      if (!old) return;
      if (/^\s*rename\s+to\b/i.test(o.slice(m[0].length))) return;
      this.policies.set(key, { ...old, using: p.using ?? old.using, check: p.check ?? old.check, roles: p.roles.length ? p.roles : old.roles });
      return;
    }
    m = SQL.alterView.exec(o);
    if (m) {
      const v = this.views.get(this.name(m[1]));
      if (v && invoker(c.slice(m[0].length - 1))) v.safe = true;
      return;
    }
    m = SQL.alterFn.exec(o);
    if (m) {
      const f = this.fns.get(this.name(m[1]));
      if (f && /\bset\s+search_path\b/i.test(o)) f.path = true;
      if (f && /\bsecurity\s+invoker\b/i.test(o)) f.definer = false;
    }
  }

  drop(o) {
    if (/^drop\s+schema\s+(?:if\s+exists\s+)?"?public"?/i.test(o)) {
      this.tables.clear();
      this.policies.clear();
      this.views.clear();
      this.fns.clear();
      return;
    }
    let m = SQL.dropTable.exec(o);
    if (m) {
      for (const raw of m[1].replace(/\b(?:cascade|restrict)\b/gi, "").split(",")) {
        if (!new RegExp(ID).test(raw)) continue;
        const name = this.name(raw);
        this.tables.delete(name);
        this.views.delete(name);
        for (const [k, p] of [...this.policies]) if (p.table === name) this.policies.delete(k);
      }
      return;
    }
    m = SQL.dropPolicy.exec(o);
    if (m) return void this.policies.delete(`${this.name(m[2])} ${lower(m[1])}`);
    m = SQL.dropFn.exec(o);
    if (m) this.fns.delete(this.name(m[1]));
  }

  right(o, give) {
    const on = /\son\s+/i.exec(o);
    if (!on) return;
    const what = o.slice(0, on.index);
    const rest = o.slice(on.index + on[0].length);
    const cut = /\s(?:to|from)\s+/i.exec(rest);
    if (!cut) return;
    const target = rest.slice(0, cut.index).trim();
    const who = rest.slice(cut.index + cut[0].length);
    const roles = rolesIn(who);
    if (/^(?:schema|sequence|all\s+sequences|database|type|language)\b/i.test(target)) return;
    const fn = /^(?:function|routine|procedure)\s+/i.exec(target);
    if (fn || /^all\s+(?:functions|routines)\b/i.test(target)) {
      const list = fn ? [...target.slice(fn[0].length).replace(/\([^)]*\)/g, "").split(",")].map((x) => this.fns.get(this.name(x.trim() || "x"))) : [...this.fns.values()];
      // a right that was given by name was meant
      if (roles.length) for (const f of list) if (f) f.exec = give ? "given" : false;
      return;
    }
    const all = /^all\s+tables\s+in\s+schema\s+([\s\S]+)/i.exec(target);
    if (all && !/\bpublic\b/i.test(all[1])) return;
    if (give && roles.length) this.granted = true;
    const list = all ? [...this.tables.entries(), ...this.views.entries()].filter(([n]) => !n.includes(".")).map(([, t]) => t) : target.replace(/^table\s+/i, "").split(",").filter((x) => new RegExp(ID).test(x)).flatMap((x) => [this.tables.get(this.name(x)), this.views.get(this.name(x))]);
    for (const t of list) {
      if (!t) continue;
      t.rights ??= { anon: { ...this.rights.anon }, authenticated: { ...this.rights.authenticated } };
      // a right on some columns: the people who wrote it thought about which
      if (/\(/.test(what)) {
        if (roles.length) t.byColumn = true;
        if (!give) continue;
      }
      for (const role of roles) shift(t.rights[role], what, give);
      if (!give && roles.includes("authenticated") && /\b(?:all|update)\b/i.test(what)) t.byColumn = true;
    }
  }
}

/** anon and authenticated, as a GRANT or REVOKE names them; "public" is both. */
const rolesIn = (s) => {
  const l = (s.toLowerCase().match(/\w+/g) ?? []).filter((x) => /^(?:anon|authenticated|public)$/.test(x));
  return l.includes("public") ? ["anon", "authenticated"] : [...new Set(l)];
};
const shift = (right, what, give) => {
  if (/\b(?:all|select)\b/i.test(what)) right.r = give;
  if (/\b(?:all|insert|update|delete)\b/i.test(what)) right.w = give;
};
const invoker = (s) => /security_invoker\s*(?:=\s*'?(?:true|on|yes|1)\b|[,)])/i.test(s);

/** The columns of a CREATE TABLE: Map(name -> its definition). `at`: where its bracket is looked for. */
function columns(o, c, at) {
  const cols = new Map();
  const from = o.indexOf("(", at);
  if (from < 0 || /\S/.test(o.slice(at, from))) return cols;
  const end = closes(o, from);
  let start = from + 1;
  let depth = 0;
  for (let k = from + 1; k <= end; k++) {
    if (o[k] === "(") depth++;
    else if (o[k] === ")" && k < end) depth--;
    else if (k === end || (o[k] === "," && depth === 0)) {
      const m = /^\s*("[^"\n]+"|[\w$]+)\s+\S/.exec(o.slice(start, k));
      if (m && !/^(?:constraint|primary|foreign|unique|check|like|exclude)$/i.test(m[1])) cols.set(lower(m[1]), c.slice(start, k));
      start = k + 1;
    }
  }
  return cols;
}

/** What a policy says after its table's name. `using` and `check` are null when it does not say. */
function policy(o, c, at) {
  const part = (re) => {
    const m = re.exec(o.slice(at));
    if (!m) return null;
    const from = at + m.index + m[0].length - 1;
    // a dump puts quotes around every name: "auth"."uid"()
    return { at: at + m.index, expr: c.slice(from + 1, closes(o, from)).replace(/"/g, "") };
  };
  const using = part(/\busing\s*\(/i);
  const check = part(/\bwith\s+check\s*\(/i);
  const head = o.slice(at, Math.min(using?.at ?? o.length, check?.at ?? o.length));
  const to = /\bto\s+([\s\S]+)$/i.exec(head);
  return {
    restrictive: /\bas\s+restrictive\b/i.test(head),
    cmd: (/\bfor\s+(all|select|insert|update|delete)\b/i.exec(head)?.[1] ?? "all").toLowerCase(),
    roles: to ? (to[1].toLowerCase().match(/\w+/g) ?? []) : [],
    using: using?.expr ?? null,
    check: check?.expr ?? null,
  };
}

/** Who a condition lets in: "anyone", "signed" (whoever is signed in), "bucket" (only the bucket is named), or null. */
export function lets(expr) {
  if (expr === null) return null;
  const e = expr.toLowerCase().replace(/::\w+/g, "").replace(/\bselect\b|[()\s]/g, "").replace(/asuid|asrole/g, "");
  if (/^(?:true|1=1|true=true)$/.test(e)) return "anyone";
  if (/^(?:auth\.role='authenticated'|'authenticated'=auth\.role|auth\.uidisnotnull|auth\.jwtisnotnull)$/.test(e)) return "signed";
  if (/^bucket_id='[^']*'(?:andauth\.role='anon')?$/.test(e)) return "bucket";
  if (/^(?:bucket_id='[^']*'and(?:auth\.role='authenticated'|auth\.uidisnotnull)|(?:auth\.role='authenticated'|auth\.uidisnotnull)andbucket_id='[^']*')$/.test(e)) return "bucket-signed";
  return null;
}

/** Columns whose content is somebody's own business. */
const PRIVATE = /^(?:\w+_)?(?:e?mail|email_address|phone|phone_number|mobile|address|street|address_line_?1|shipping_address|billing_address|date_of_birth|dob|birth_?date|ssn|passport\w*|password|password_hash|hashed_password|api_key|secret|access_token|refresh_token|token|iban|card_number)$/i;
/** Columns of a coin or a contract: its address and its token are public. */
const ON_CHAIN = /^(?:contract|token|wallet|mint|nft|eth|btc|sol|pair|pool|program|deployer|ip|mac)_address$|^(?:mint|base|quote|native|reward|lp)_token$/i;
const COIN = /^(?:symbol|ticker|decimals|chain|chain_id|contract_address|token_address|mint|mint_address|tx_hash)$/i;
/** Whether a column holds somebody's own business, by its name and by what stands beside it. */
const isPrivate = (c, cols) => PRIVATE.test(c) && !ON_CHAIN.test(c) && !(/^(?:address|token)$/i.test(c) && cols.some((x) => COIN.test(x)));

/** Columns that say what somebody may do or has. */
const POWER = /^(?:role|user_role|roles|is_admin|admin|is_superuser|is_staff|is_moderator|access_level|permissions?|credits?|credit_balance|balance|plan|subscription_tier|subscription_status|subscription_plan|tier|is_pro|is_premium|is_paid)$/i;
/** Tables a stranger is meant to write to. */
const LETTERBOX = /contact|message|newsletter|subscriber|waitlist|waiting|lead|feedback|sign_?up|inquir|enquir|event|analytic|view|visit|click|log|report|rsvp|survey|response|submission|application|quote|request|comment|guest|vote|like|reaction|poll|session|score|leaderboard|question|answer|review|rating|testimonial|run|job|metric|track/i;
/** Tables where a made-up row is worth something. */
const VALUABLE = /order|payment|invoice|transaction|purchase|subscription|credit|balance|wallet|payout|refund|coupon|discount|voucher|gift|role|admin|permission|member|user|profile|account|product|price|inventor|stock|licen[cs]e|entitlement|booking|reservation|ticket/i;

/** Tables of places and businesses: their phone number is on the sign outside. */
const PLACE_TABLE = /store|shop|location|business|restaurant|compan|vendor|venue|place|branch|listing|propert|event|clinic|setting|site|hotel|salon|agent|office|service|school|partner|provider|contact_info/i;

const SKIP_SQL = /(?:^|\/)(?:seeds?|dumps?|backups?|rollbacks?|down|snippets?|examples?|docker|volumes|archive[ds]?|old|history|\w+-history)\/|(?:^|[/._-])(?:down|rollback|undo|revert|seeds?|backup|dump)\.sql$/i;
/** A file for Supabase by its name, or by the comment at its top: "Run this in the Supabase SQL editor". */
const FOR_SUPABASE = { test: (p, t) => /supabase/i.test(p.split("/").at(-1)) || /^[^\S\n]*(?:--|\/?\*)[^\n]*\bsupabase\b/im.test(t.slice(0, 3000)) };
const SAYS_SUPABASE = /\bauth\.(?:uid|users|jwt|role)\b|\bstorage\.(?:buckets|objects)\b|\b(?:to|from)\s+"?(?:anon|authenticated|service_role)\b/i;
/** The public key where a browser (or a phone) gets it. */
const KEY_IN_PAGE = /\b(?:NEXT_PUBLIC|VITE|PUBLIC|REACT_APP|EXPO_PUBLIC|NUXT_PUBLIC|GATSBY)_SUPABASE_(?!\w*SERVICE)\w*KEY\b|\bcreate(?:Browser|Pages?Browser|ClientComponent)Client\s*(?:<[^>]*>)?\s*\(|\bsb_publishable_|\buseSupabaseClient\b|@nuxtjs\/supabase/;

function supabase(add, repo) {
  const sql = [...repo.conf].filter(([p, t]) => /\.sql$/i.test(p) && !SKIP_SQL.test(p) && t.length < 1_500_000);
  const own = /(?:^|\/)supabase\//;
  const uses = sql.some(([p]) => own.test(p)) || [...repo.conf].some(([p, t]) => (/(?:^|\/)package\.json$/.test(p) && /"@supabase\/(?:supabase-js|ssr|auth-helpers-\w+)"/.test(t)) || (/pyproject\.toml$/.test(p) && /^[^\S\n]*"?supabase\b/m.test(t)));
  if (uses) {
    // one database for each supabase/ folder; SQL kept elsewhere counts when it speaks of Supabase's own roles
    const rootOf = (p) => /^(.*?)(?:(?<=^|\/)supabase\/)/.exec(p)?.[1] ?? "";
    const roots = [...new Set(sql.filter(([p]) => own.test(p)).map(([p]) => rootOf(p)))];
    const folder = (p) => p.replace(/((?:^|\/)(?:migrations?|drizzle[\w-]*)\/).*|[^/]*$/, "$1");
    const says = new Set(sql.filter(([p, t]) => !own.test(p) && (SAYS_SUPABASE.test(t) || (!roots.length && FOR_SUPABASE.test(p, t)))).map(([p]) => folder(p)));
    // Prisma's or Drizzle's own settings can say that their database is Supabase's
    const orm = [...repo.conf].some(([p, t]) => /(?:^|\/)(?:schema\.prisma|drizzle\.config\.[cm]?[jt]s)$/.test(p) && /supabase/i.test(t));
    const elsewhere = sql.filter(([p]) => !own.test(p) && (says.has(folder(p)) || (orm && /(?:^|\/)(?:prisma|drizzle[\w-]*)\//.test(p))));
    const inPage = [...repo.files.values(), ...repo.conf.values()].some((t) => KEY_IN_PAGE.test(t));
    for (const root of roots.length ? roots : [""]) {
      // the settings can close the public door altogether
      const set = noComments(repo.conf.get(`${root}supabase/config.toml`) ?? "");
      const api = /^[^\S\n]*\[api\][^\n]*\n((?:(?![^\S\n]*\[)[^\n]*(?:\n|$))*)/m.exec(set)?.[1] ?? "";
      if (/^[^\S\n]*enabled\s*=\s*false/m.test(api) || (/^[^\S\n]*schemas\s*=/m.test(api) && !/^[^\S\n]*schemas\s*=\s*\[[^\]]*["']public["']/m.test(api))) continue;
      const files = [...sql.filter(([p]) => own.test(p) && rootOf(p) === root), ...elsewhere];
      if (files.length) database(add, repo, files, inPage);
    }
  }
  serviceKeys(add, repo);
  edgeFunctions(add, repo);
}

function database(add, repo, files, inPage) {
  const inOrder = ([p]) => /(?:^|\/)(?:migrations?|drizzle[\w-]*)\//.test(p);
  // Prisma keeps each step in a folder of its own: 20260101_init/migration.sql
  const nameOf = (p) => p.split("/").slice(/\/migration\.sql$/.test(p) ? -2 : -1).join("/");
  const byName = ([a], [b]) => (nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0);
  const first = files.filter(inOrder).sort(byName);
  const loose = files.filter((x) => !inOrder(x)).sort(byName);
  const days = first.map(([p]) => dayOf(p)).filter(Boolean);
  const db = new Database(days.length === first.length && days.length > 0 && Math.min(...days) >= CLOSED_FOR_NEW);
  for (const [p, t] of first) db.run(p, t);
  for (const [p, t] of loose) db.run(p, t, true);
  // a loose file has no place in the order: what one of them locks counts as locked, unless another opens it on purpose
  for (const [, t] of loose) {
    const open = sqlMask(t).open;
    for (const m of open.matchAll(new RegExp(String.raw`\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(${NAME})\s+enable\s+row\s+level\s+security`, "gi"))) {
      const x = db.tables.get(db.name(m[1]));
      if (x && !x.off) x.rls = true;
    }
  }
  const code = [...repo.files].filter(([p]) => !TOOLING.test(p));
  const asked = new Set();
  for (const [, t] of code) if (t.includes(".from(")) for (const m of t.matchAll(/\.from\(\s*["'`](\w+)["'`]/g)) asked.add(m[1]);
  // a table that starts closed is open after all when the app itself uses it and no file says who may
  const reach = (t, name, role, how) => t.rights?.[role]?.[how] ?? true ? true : !!t.shut && !db.granted && inPage && asked.has(name);
  const here = (x, at = x.at) => place(x.file, x.text, at);
  const bare = new Set();
  // a schema known only by its title has no date, and a table made lately may be closed: the app has to use it
  const sure = (t, name) => /(?:^|\/)supabase\//.test(t.file) || inOrder([t.file]) || SAYS_SUPABASE.test(t.text) || db.granted || asked.has(name);

  for (const [name, t] of db.tables) {
    if (name.includes(".") || t.unknown || t.rls || TOOL_TABLE.test(name) || (db.lockedAll && !t.off)) continue;
    if (!["anon", "authenticated"].some((r) => reach(t, name, r, "r") || reach(t, name, r, "w"))) continue;
    bare.add(name);
    const small = !t.off && t.cols.size > 0 && t.cols.size < 3 && !VALUABLE.test(name) && ![...t.cols.keys()].some((c, _, all) => isPrivate(c, all));
    add(inPage && !small && sure(t, name) ? "supabase-table-open" : "supabase-table-unlocked", here(t));
  }

  // buckets that say how large a file may be, or of which kind
  const limits = new Set();
  for (const [, t] of files) if (/storage\.buckets/i.test(t)) for (const m of t.matchAll(/insert\s+into\s+storage\.buckets\s*\(([^)]{0,400})\)([^;]{0,4000})/gi)) if (/file_size_limit|allowed_mime_types/i.test(m[1])) for (const x of m[2].matchAll(/\(\s*'([^']+)'/g)) limits.add(x[1]);
  /** Columns with somebody's own details: a shop's phone number and address are there to be seen. */
  const personal = (name, cols) => cols.some((c) => isPrivate(c, cols) && (!PLACE_TABLE.test(name) || /passw|token|secret|key|card|iban|ssn|birth|dob/i.test(c)));

  let admins = null;
  /** Whether a rule of the database asks for a role by its name: role = 'seller'. */
  const byRole = () => [...db.policies.values()].some((p) => /\brole\b"?\s*(?:=|in\b|=\s*any)\s*\(?\s*(?:array\[)?'(?!authenticated|anon|service_role)/i.test(`${p.using ?? ""} ${p.check ?? ""}`));
  const hasAdmins = () => (admins ??= [...files.map(([, t]) => t), ...code.map(([, t]) => t)].some((t) => /["']admin["']|\bis_?admin\b/i.test(t)));
  /** Whether a column can hold a grave value, as far as its own list of values says. */
  const canBeAdmin = (def) => {
    const list = /\bcheck\s*\(([\s\S]+)/i.exec(def)?.[1] ?? db.enums.get((/^\s*\S+\s+(?:public\.)?"?(\w+)"?/i.exec(def)?.[1] ?? "").toLowerCase());
    return !list || !/'/.test(list) || /admin|owner|staff|super|moderator|pro\b|premium|paid/i.test(list);
  };
  /** Whether a trigger on the table looks after a column. The one that sets updated_at does not. */
  const guards = (t, col) => (t.runs ?? []).some((fn) => {
    const f = db.fns.get(fn);
    return f ? new RegExp(`\\b${col}\\b|raise\\s+exception`, "i").test(f.body) : !/updated|modif|moddatetime|timestamp|touch/i.test(fn);
  });
  const strict = new Set([...db.policies.values()].filter((p) => p.restrictive).map((p) => p.table));

  for (const p of db.policies.values()) {
    const files = p.table === "storage.objects";
    if (p.restrictive || strict.has(p.table) || (p.table.includes(".") && !files) || bare.has(p.table)) continue;
    const t = db.tables.get(p.table);
    const all = `${p.using ?? ""} ${p.check ?? ""}`;
    if (/\b(?:raw_)?user_meta_?data\b/i.test(all) && !/raw_app_meta|app_metadata/i.test(all) && /role|admin|plan|tier|permission/i.test(all)) add("supabase-metadata", here(p));
    const anon = !p.roles.length || p.roles.includes("public") || p.roles.includes("anon");
    const signed = p.roles.includes("authenticated");
    if (!anon && !signed) continue;
    const writes = p.cmd !== "select";
    const u = lets(p.cmd === "insert" ? p.check : p.using);
    if (files) {
      if (!writes) continue;
      if ((u === "anyone" || u === "bucket") && anon) {
        if (p.cmd !== "insert") add("supabase-storage-write", here(p));
        else if (!limits.has(/bucket_id\s*=\s*'([^']*)'/i.exec(all)?.[1])) add("supabase-storage-add", here(p));
      }
      else if (u && p.cmd !== "insert") add("supabase-policy-signed-in", here(p));
      continue;
    }
    const can = (role, how) => !t || reach(t, p.table, role, how);
    if (u === "anyone" && anon && (can("anon", writes ? "w" : "r") || can("authenticated", writes ? "w" : "r"))) {
      if (p.cmd === "insert") {
        if (VALUABLE.test(p.table) && !LETTERBOX.test(p.table)) add("supabase-policy-insert", here(p));
      } else if (writes) add("supabase-policy-write", here(p));
      else if (t && !t.byColumn && can("anon", "r") && personal(p.table, [...t.cols.keys()])) add("supabase-policy-read", here(p));
    } else if (writes && p.cmd !== "insert" && (u === "signed" || (u === "anyone" && signed)) && can("authenticated", "w")) add("supabase-policy-signed-in", here(p));
    // their own row, with their own rights in it
    else if ((p.cmd === "update" || p.cmd === "all") && t && !t.byColumn && /^\(*\s*(?:\(\s*select\s+)?auth\.uid\(\)|=\s*\(?\s*(?:select\s+)?auth\.uid\(\)/i.test(p.using ?? "") && can("authenticated", "w")) {
      const col = [...t.cols].find(([c, def]) => POWER.test(c) && canBeAdmin(def));
      if (col && !guards(t, col[0]) && !new RegExp(`\\b${col[0]}\\b`, "i").test(all) && /^(?:id|user_id|auth_id|auth_user_id|uid)$/i.test(/([a-z_]+)\s*\)*\s*=|=\s*\(*\s*([a-z_]+)/i.exec((p.using ?? "").replace(/\(?\s*(?:select\s+)?auth\.uid\(\)(?:\s+as\s+uid)?\s*\)?/gi, "").trim())?.slice(1).find(Boolean) ?? "") && /profile|user|account|member|customer|admin|staff/i.test(p.table) && (!/role|admin|staff|moderator|permission|access/i.test(col[0]) || hasAdmins())) add("supabase-self-promote", { ...here(p), note: `column ${col[0]}` });
    }
  }

  for (const [name, f] of db.fns) {
    if (!f.definer) continue;
    if (!f.path && !name.includes(".")) add("supabase-function-path", here(f));
    const role = /raw_user_meta_data\s*->>?\s*'(role|user_role|is_admin|admin|account_type|plan|tier)'/i.exec(f.body);
    if (role && /\binsert\s+into\b/i.test(f.open) && !/\bcase\b|\bnot\s+in\b|\bin\s*\(|<>|!=|=\s*any\b|\bif\b/i.test(f.open.slice(Math.max(0, role.index - 200), role.index + 200)) && (hasAdmins() || byRole())) {
      const defs = [...db.tables.values()].map((t) => t.cols.get(role[1].toLowerCase())).filter(Boolean);
      if (!defs.length || defs.some(canBeAdmin)) add("supabase-signup-role", place(f.file, f.text, f.from + role.index));
    }
    if (name.includes(".") || f.trigger || f.exec !== true || !f.args.trim()) continue;
    // what it is given and what it asks: a caller, a role, a code only the right person has
    if (/\bauth\.|request\.jwt|request\.headers|current_setting|current_user|session_user|is_?admin|has_role|owns_|can_|_role\b/i.test(f.body) || /token|secret|hash|code|key|signature|passw|otp|pin\b/i.test(f.args)) continue;
    if (/view|visit|click|count|track|log|hit|newsletter|subscribe|rate|limit|contact|vote|like|cleanup|refresh/i.test(name)) continue;
    const writes = /\b(?:insert\s+into|update|delete\s+from)\s+(?:only\s+)?(?:public\.)?"?([a-z_]\w*)/i.exec(f.open);
    if (writes && VALUABLE.test(`${name} ${writes[1]}`)) add("supabase-function-open", here(f));
  }

  for (const [name, v] of db.views) {
    if (name.includes(".") || v.safe || /public/i.test(name) || !["anon", "authenticated"].some((r) => reach(v, name, r, "r"))) continue;
    if (/"?\bauth"?\s*\.\s*"?(?!users\b)|current_setting|request\.jwt/i.test(v.body)) continue;
    const from = [...v.body.matchAll(new RegExp(String.raw`\b(?:from|join)\s+(${NAME})`, "gi"))].map((m) => db.tables.get(db.name(m[1]))).filter((t) => t?.rls && t.cols.size);
    const shows = v.body.slice(0, v.body.search(/\bfrom\b/i));
    // Supabase keeps everybody's email in auth.users, which nobody can read but through a view
    const people = /\b(?:from|join)\s+"?auth"?\s*\.\s*"?users\b/i.test(v.body) && /(?:^|[\s,.])\*|\b(?:email|phone|raw_user_meta_data|encrypted_password)\b/i.test(shows);
    if (people || from.some((t) => [...t.cols.keys()].some((c, _, all) => isPrivate(c, all) && (/(?:^|[\s,.])\*/.test(shows) || new RegExp(`\\b${c}\\b`, "i").test(shows))))) add("supabase-view-open", here(v));
  }
}

/** Supabase's service key, written out: a signed token whose own content says service_role, or a new sb_secret_ key. */
function serviceKeys(add, repo) {
  for (const [p, t] of [...repo.files, ...repo.conf]) {
    if (t.includes("eyJ")) {
      for (const m of t.matchAll(/eyJ[\w-]{10,}\.(eyJ[\w-]{20,2000})\.[\w-]{20,}/g)) {
        let says = "";
        try {
          says = Buffer.from(m[1], "base64url").toString("utf8");
        } catch {
          continue;
        }
        // the key every local Supabase starts with is printed in its documentation
        if (/"role"\s*:\s*"service_role"/.test(says) && !/supabase-demo/.test(says)) add("supabase-service-key", hidden(p, t, m.index, m[0]));
      }
    }
    if (t.includes("sb_secret_")) for (const m of t.matchAll(/sb_secret_[\w-]{20,}/g)) if (!FILLER.test(m[0].slice(10)) && !/^sb_secret_N7UND0UgjKTVK/.test(m[0])) add("supabase-service-key", hidden(p, t, m.index, m[0]));
    const named = t.includes("SUPABASE") ? /\b(?:NEXT_PUBLIC_|VITE_|PUBLIC_|REACT_APP_|NUXT_PUBLIC_|EXPO_PUBLIC_|GATSBY_)SUPABASE_(?:SERVICE_KEY|ADMIN_KEY|SERVICE_TOKEN)\b/.exec(t) : null;
    if (named) add("supabase-service-public", place(p, t, named.index));
  }
}

/** What an edge function does to know its caller. The CORS line that lists the header's name is not a check. */
const ASKS_WHO = /getUser\s*\(|getClaims\s*\(|getSession\s*\(|verif|signature|hmac|timingSafe|constructEvent|jwt|svix|captcha|turnstile|unauthori[sz]ed|forbidden|\b40[13]\b|headers\.get\(\s*["'`](?:authorization|apikey|x-[\w-]*(?:key|secret|token|signature|auth)[\w-]*|[\w-]*signature)["'`]|req\.header\(\s*["'`]authorization|(?:CRON|WEBHOOK|SHARED|INTERNAL|ADMIN|FUNCTION)_?\w*(?:SECRET|TOKEN|KEY)|rate_?limit/i;

function edgeFunctions(add, repo) {
  for (const [p, t] of repo.conf) {
    if (!/(?:^|\/)supabase\/config\.toml$/.test(p)) continue;
    const text = noComments(t);
    for (const m of text.matchAll(/^[^\S\n]*\[functions\.["']?([\w-]+)["']?\][^\n]*\n((?:(?![^\S\n]*\[)[^\n]*(?:\n|$))*)/gm)) {
      const off = /^[^\S\n]*verify_jwt\s*=\s*false/m.exec(m[2]);
      if (!off) continue;
      const base = `${p.slice(0, -"config.toml".length)}functions/${m[1]}/`;
      const file = [...repo.files.keys()].find((x) => x.startsWith(base) && /^index\.[cm]?[jt]sx?$/.test(x.slice(base.length)));
      if (!file) continue;
      const own = repo.files.get(file);
      let all = own;
      for (const to of importsOf(repo.code, file)) all += `\n${repo.code.files.get(to) ?? ""}`;
      all = mask(all).code.replace(/["'`]?Access-Control-Allow-Headers["'`]?\s*[:,]\s*(?:["'`][^"'`]*["'`]|\[[^\]]*\])/gi, "");
      if (ASKS_WHO.test(all)) continue;
      const at = Math.max(0, own.search(/\bDeno\.serve\s*\(|\bserve\s*\(|export\s+default/));
      const extra = { note: `verify_jwt = false in ${p}` };
      if (/webhook/i.test(m[1])) {
        if (/\.json\s*\(|\.text\s*\(/.test(all) && /\.(?:insert|update|upsert|delete|rpc)\s*\(/.test(all)) add("edge-webhook-unsigned", place(file, own, at, extra));
      } else if (/checkout|payment|contact|newsletter|subscribe|track|sitemap|rss|og-|image|health|ping|public|callback|oauth|auth|login|sign|reset|lead|waitlist|feedback|search|get-|list-|share|embed|proxy|redirect/i.test(m[1])) continue;
      else if (/Deno\.env\.get\(\s*["'`]\w*(?:SERVICE_ROLE|API_KEY|SECRET|AUTH_TOKEN|ACCESS_TOKEN)\w*["'`]/.test(all)) add("edge-function-open", place(file, own, at, extra));
    }
  }
}

/** A role read from user_metadata in the server's own code. */
function metadataInCode(add, repo) {
  for (const [p, t] of repo.code.files) {
    if (!t.includes("user_metadata") || TOOLING.test(p) || CLIENT.test(t)) continue;
    // in a page that only hides a button it decides nothing: the code has to run on the server
    if (!SERVER.test(p) && !/next\/headers|createServerClient|createServerComponentClient|["']use server["']|NextResponse|SUPABASE_SERVICE_ROLE/.test(t)) continue;
    const kept = /\b(?:const|let)\s+(\w*[rR]ole\w*)\s*=\s*[^;\n]*\buser_metadata\s*(?:\?\.|\.)\s*role\b/.exec(mask(t).code);
    const m = (kept && new RegExp(`\\b${kept[1]}\\s*(?:===|!==|==|!=)\\s*["'\`](?:super_?)?(?:admin|owner|staff)`, "i").exec(t)) || /\buser_metadata\s*(?:\?\.|\.|!\.|\?\.\[|\[)\s*["'`]?(?:role|is_?admin|admin)["'`]?\]?\s*(?:===|!==|==|!=)\s*(?:["'`](?:super_?)?(?:admin|owner|staff)|true)/i.exec(mask(t).code);
    if (m) add("supabase-metadata", place(p, t, m.index));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Firebase

const DAY = (ms) => new Date(ms).toISOString().slice(0, 10);

/** What Firestore's or Storage's rules allow: [{ path, methods, cond, at }]. */
export function firebaseRules(text) {
  const t = noSlashes(text);
  const out = [];
  const stack = [];
  for (const m of t.matchAll(/\bmatch\s+((?:[^\s{]|\{[^}\n]*\})+)\s*\{|\ballow\s+([a-z][a-z,\s]{0,80}?)\s{0,20}(?::\s*if\b([^;}]*)|(?=;|\}))|[{}]/g)) {
    if (m[1]) stack.push(m[1]);
    else if (m[0] === "{") stack.push("");
    else if (m[0] === "}") stack.pop();
    else out.push({ path: stack.join(""), methods: m[2].split(/[\s,]+/).filter(Boolean), cond: m[3] === undefined ? "true" : m[3].replace(/\s+/g, ""), at: m.index });
  }
  return out;
}

/** The one condition that lets everybody in, whoever is signed in, or everybody until a day (in ms), or null. */
function admits(cond) {
  const c = cond.replace(/^\((.*)\)$/, "$1");
  if (/^true(?:\|\||$)/.test(c)) return { who: "anyone" };
  const d = /^request\.time<timestamp\.date\((\d{4}),(\d{1,2}),(\d{1,2})\)$/.exec(c);
  if (d) return { who: "anyone", until: Date.UTC(+d[1], +d[2] - 1, +d[3]) };
  const n = /^now<=?(\d{12,13})$/.exec(c);
  if (n) return { who: "anyone", until: +n[1] };
  if (/^(?:request\.)?auth(?:\.uid)?!==?null$|^(?:isSignedIn|isAuthenticated|isLoggedIn|signedIn|isAuthed)\(\)$/i.test(c)) return { who: "signed" };
  return null;
}

function firebase(add, repo, now) {
  let whole = new Map();
  // a file open for writing is open for reading too: said once
  const done = () => {
    if (whole.has("firebase-open")) whole.delete("firebase-read");
    for (const [id, list] of whole) for (const x of list) add(id, x);
    whole = new Map();
  };
  const say = (a, p, t, at, everything, writes, changes) => {
    if (a.until !== undefined) return add(a.until > now ? "firebase-test-mode" : "firebase-test-ended", place(p, t, at, { note: a.until > now ? `open until ${DAY(a.until)}` : `ran out on ${DAY(a.until)}` }));
    if (a.who === "anyone") {
      if (everything) whole.set(writes ? "firebase-open" : "firebase-read", [...(whole.get(writes ? "firebase-open" : "firebase-read") ?? []), place(p, t, at)]);
      // a collection that only takes new entries is often a contact form
      else if (changes) add("firebase-write", place(p, t, at));
    } else if (everything && writes) add("firebase-signed-in", place(p, t, at));
  };
  for (const [p, t] of repo.conf) {
    if (!/\.rules$/i.test(p) || DEV_FILE.test(p) || !/service\s+(?:cloud\.firestore|firebase\.storage)/.test(t)) continue;
    for (const r of firebaseRules(t)) {
      const a = admits(r.cond);
      if (!a) continue;
      const everything = /(?:\/documents|\/o)\/\{\w+=\*\*\}$/.test(r.path) || (/\/o\/\{\w+\}$/.test(r.path) && /firebase\.storage/.test(t));
      say(a, p, t, r.at, everything, r.methods.some((x) => /^(?:write|create|update|delete)$/.test(x)), r.methods.some((x) => /^(?:write|update|delete)$/.test(x)));
    }
    done();
  }
  for (const p of repo.paths) {
    if (!/(?:^|\/)(?:database|firebase|rtdb)[\w.-]*rules[\w.-]*\.json$/i.test(p) || DEV_FILE.test(p)) continue;
    const t = peek(repo, p);
    if (!/"rules"\s*:/.test(t)) continue;
    const text = noSlashes(t);
    const stack = [];
    let key = "";
    for (const m of text.matchAll(/"((?:[^"\\\n]|\\.)*)"\s*:\s*(?:(true|false)\b|"((?:[^"\\\n]|\\.)*)")?|[{}]/g)) {
      if (m[0] === "{") stack.push(key), (key = "");
      else if (m[0] === "}") stack.pop();
      else if (/^\.(?:read|write)$/.test(m[1])) {
        const a = admits((m[2] ?? m[3] ?? "false").replace(/\s+/g, ""));
        const top = stack.filter(Boolean).join("/") === "rules";
        if (a) say(a, p, t, m.index, top, m[1] === ".write", m[1] === ".write");
      } else key = m[1];
    }
    done();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// containers

/** The services of a compose file: [{ name, at, keys: Map(key -> { at, value, lines: [{ at, text }] }) }]. */
export function composeServices(text) {
  const out = [];
  let at = 0;
  let base = -1;
  let svc = null;
  let key = null;
  let keyInd = -1;
  for (const raw of noComments(text).split("\n")) {
    const here = at;
    at += raw.length + 1;
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    const ind = line.length - line.trimStart().length;
    const s = line.trim();
    if (ind === 0 && !/^-/.test(s)) {
      base = /^services\s*:/.test(s) ? 0 : -1;
      svc = key = null;
      continue;
    }
    if (base < 0) continue;
    const m = /^["']?([\w.$<{}-]+)["']?\s*:\s*(.*)$/.exec(s);
    if (!svc || ind <= svc.ind) {
      if (!m) continue;
      svc = { name: m[1], at: here + ind, ind, keys: new Map() };
      keyInd = -1;
      key = null;
      out.push(svc);
      continue;
    }
    if (keyInd < 0) keyInd = ind;
    if (ind === keyInd && m && !/^-/.test(s)) svc.keys.set(m[1], (key = { at: here + ind, value: m[2], lines: [] }));
    else key?.lines.push({ at: here + ind, text: s });
  }
  return out;
}

/** A service's list, whichever way it is written: [{ at, text }]. */
const listOf = (k) => (!k ? [] : k.value.startsWith("[") ? [...k.value.matchAll(/"([^"]*)"|'([^']*)'|([^\s,[\]]+)/g)].map((m) => ({ at: k.at, text: m[1] ?? m[2] ?? m[3] })) : k.lines.map((l) => ({ at: l.at, text: l.text.replace(/^-\s*/, "").replace(/^(["'])(.*)\1$/, "$2") })));
/** NAME: value or - NAME=value. */
const envOf = (k) => (k ? k.lines.map((l) => ({ at: l.at, m: /^(?:-\s*)?["']?([A-Za-z_]\w*)["']?\s*[:=]\s*["']?(.*?)["']?$/.exec(l.text.replace(/^-\s*(["'])(.*)\1$/, "- $2")) })).filter((x) => x.m).map((x) => ({ at: x.at, name: x.m[1], value: x.m[2] })) : []);

const DB_PORT = new Map(Object.entries({ 5432: "Postgres", 3306: "MySQL", 1433: "SQL Server", 6379: "Redis", 27017: "MongoDB", 9200: "Elasticsearch", 11211: "Memcached", 5984: "CouchDB", 9042: "Cassandra", 8123: "ClickHouse", 7687: "Neo4j", 8086: "InfluxDB" }));
const PANEL = /(?:^|\/)(?:adminer|phpmyadmin|pgadmin4?|mongo-express|redis-commander|redisinsight|kibana)(?::|$|@)/i;
const DB_PASSWORD = /^(?:POSTGRES_PASSWORD|MYSQL_(?:ROOT_)?PASSWORD|MARIADB_(?:ROOT_)?PASSWORD|MONGO_INITDB_ROOT_PASSWORD|REDIS_PASSWORD|MSSQL_SA_PASSWORD|SA_PASSWORD|MINIO_ROOT_PASSWORD|RABBITMQ_DEFAULT_PASS|PGADMIN_DEFAULT_PASSWORD|NEO4J_AUTH|HASURA_GRAPHQL_ADMIN_SECRET|DOCKER_INFLUXDB_INIT_PASSWORD)$/;
/** Tools whose work is Docker itself. */
const NEEDS_DOCKER = /traefik|portainer|watchtower|autoheal|dozzle|nginx-proxy|docker-gen|acme|letsencrypt|cadvisor|diun|glances|promtail|alloy|fluent|vector|datadog|agent|runner|drone|woodpecker|jenkins|localstack|lazydocker|socket-proxy|caddy-docker|ofelia|dind|docker|homepage|uptime-kuma|coolify|dokku|telegraf|netdata|crowdsec|sandbox|executor/i;

/** Whether a compose file runs on a server: its name says so, or it starts what only a server needs. */
function onServer(file, services) {
  if (DEV_FILE.test(file)) return false;
  if (/(?:^|[._/-])(?:prod|production|deploy|deployment|server|vps|live|release|swarm|staging|coolify|hosting)(?:[._/-]|$)/i.test(file)) return true;
  if (services.some((s) => listOf(s.keys.get("volumes")).some((v) => /^\.{1,2}\/?(?:\w[\w./-]*)?:\/(?:app|usr\/src\/app|code|workspace|src)\/?(?::|$)/.test(v.text)))) return false;
  return services.some((s) => listOf(s.keys.get("ports")).some((x) => /^(?:0\.0\.0\.0:)?(?:80|443):/.test(x.text)) || envOf(s.keys.get("environment")).some((e) => /^(?:NODE_ENV|APP_ENV|RAILS_ENV|ENVIRONMENT|FLASK_ENV|DJANGO_ENV)$/.test(e.name) && /^prod/i.test(e.value)));
}

/** The ports a service opens on every address: [{ at, inside }]. */
function published(svc) {
  const ports = svc.keys.get("ports");
  const out = [];
  let long = null;
  for (const { at, text } of listOf(ports)) {
    const m = /^(?:(\[[^\]]*\]|[\d.]+|\$\{[^}]+\}|localhost):)?(?:\d+(?:-\d+)?|\$\{[^}]+\}|\$\w+):(\d+)(?:-\d+)?(?:\/tcp)?$/.exec(text);
    if (m) {
      if (!m[1] || /^(?:0\.0\.0\.0|\[::\])$/.test(m[1])) out.push({ at, inside: m[2] });
      continue;
    }
    const kv = /^(target|published|host_ip|mode|protocol|name)\s*:\s*["']?([^"']*)/.exec(text);
    if (!kv) continue;
    if (!long || kv[1] in long) out.push((long = { at }));
    long[kv[1]] = kv[2];
  }
  return out.filter((x) => x.inside || (x.target && x.published && (!x.host_ip || x.host_ip === "0.0.0.0"))).map((x) => ({ at: x.at, inside: x.inside ?? x.target }));
}

function containers(add, repo) {
  let root = null;
  for (const [p, t] of repo.conf) {
    const name = p.split("/").at(-1);
    if (SHOW_DIR.test(p)) continue;
    if (/^(?:docker-)?compose[\w.-]*\.ya?ml$/i.test(name) && !/(?:^|\/)\.devcontainer\//.test(p)) {
      const services = composeServices(t);
      const server = onServer(p, services);
      let said = false;
      for (const s of services) {
        const image = (s.keys.get("image")?.value ?? "").replace(/["']/g, "");
        const built = s.keys.has("build");
        for (const port of published(s)) {
          if (!(DB_PORT.has(port.inside) && !built) && !PANEL.test(image)) continue;
          if (server) add("compose-db-open", place(p, t, port.at, { note: PANEL.test(image) ? `${s.name}, an admin page` : `${s.name}, ${DB_PORT.get(port.inside)}` }));
          else if (!said) (said = true), add("compose-db-local", place(p, t, port.at, { note: s.name }));
        }
        if (server) for (const e of envOf(s.keys.get("environment"))) if (DB_PASSWORD.test(e.name) && COMMON.test(e.value.replace(/^neo4j\//, ""))) add("compose-password", hidden(p, t, e.at, e.value, { note: e.name }));
        if (!NEEDS_DOCKER.test(`${s.name} ${image}`)) {
          for (const v of listOf(s.keys.get("volumes"))) if (/docker\.sock/.test(v.text) && !DEV_FILE.test(p) && (server || published(s).length)) add("docker-socket", place(p, t, v.at, { note: s.name }));
          if (/^true\b/.test(s.keys.get("privileged")?.value ?? "") && (server || (built && !DEV_FILE.test(p)))) add("docker-privileged", place(p, t, s.keys.get("privileged").at, { note: s.name }));
        }
      }
    }
    if (/^(?:Dockerfile|Containerfile)/i.test(name) && !/dockerignore$/i.test(name)) root = dockerfile(add, repo, p, t) ?? root;
  }
  if (root) add("docker-root", root);
}

/** One Dockerfile. Gives back a place when its app runs as root. */
function dockerfile(add, repo, p, t) {
  const text = t.replace(/^[^\S\n]*#[^\n]*/gm, blank);
  const steps = [...text.matchAll(/^[^\S\n]*([A-Za-z]+)[^\S\n]+((?:[^\n\\]|\\[^\n]|\\\n)*)/gm)].map((m) => ({ at: m.index + m[0].search(/\S/), word: m[1].toUpperCase(), rest: m[2] }));
  const last = steps.map((s) => s.word).lastIndexOf("FROM");
  if (last < 0) return null;
  const args = new Set();
  const dev = DEV_FILE.test(p) || /(?:^|\/)\.devcontainer\//.test(p);
  steps.forEach((s, i) => {
    if (s.word === "ARG" || s.word === "ENV") {
      const pairs = /^[\w.-]+\s+[^=\s]/.test(s.rest) && s.word === "ENV" ? [[...s.rest.matchAll(/^([\w.-]+)\s+([\s\S]+)$/g)][0]] : [...s.rest.matchAll(/([A-Za-z_][\w.-]*)=("(?:[^"\\]|\\.)*"|'[^']*'|[^\s]*)/g)];
      if (s.word === "ARG" && !pairs.length) args.add(s.rest.trim());
      for (const m of pairs) {
        if (!m) continue;
        const value = m[2].replace(/^(["'])([\s\S]*)\1$/, "$2").trim();
        if (!secretName(m[1])) continue;
        if (realKey(value)) add("docker-secret", hidden(p, t, s.at + t.slice(s.at).indexOf(m[0]), value, { note: m[1] }));
        else if (i > last && !dev && s.word === "ENV" && args.has(/^\$\{?(\w+)\}?$/.exec(value)?.[1])) add("docker-secret-arg", place(p, t, s.at + t.slice(s.at).indexOf(m[0]), { note: m[1] }));
      }
    }
    if (i > last && /^(?:COPY|ADD)$/.test(s.word)) {
      const m = /^(?:--(?:chown|chmod)=\S+\s+)*\.\/?\s+(\/usr\/share\/nginx\/html|\/var\/www\/html|\/usr\/local\/apache2\/htdocs)\/?\s*$/.exec(s.rest);
      if (m && !dev && /nginx|httpd|apache/i.test(steps[last].rest) && !/\/public\b|DOCUMENT_ROOT|rm\s+-rf?[^\n]*\.git/.test(text)) {
        const folder = p.includes("/") ? p.slice(0, p.lastIndexOf("/") + 1) : "";
        const ignored = [`${p}.dockerignore`, `${folder}.dockerignore`, ".dockerignore"].filter((x) => repo.paths.includes(x)).map((x) => peek(repo, x)).join("\n");
        const keepsOut = (what) => new RegExp(String.raw`^[^\S\n]*(?:\*\*/|/)?(?:\.\*|\*|${what})(?:[*/]*)?\s*$`, "m").test(ignored);
        const denied = [...repo.conf].some(([q, c]) => /nginx|\.conf$|\.htaccess$/i.test(q) && /location\s+~[^{]*\\\.|\\\.git|FilesMatch[^>]*\\\./.test(c));
        if (!(keepsOut(String.raw`\.git`) && keepsOut(String.raw`\.env`)) && !denied) add("folder-served", place(p, t, s.at));
      }
    }
  });
  const base = steps[last].rest;
  const named = /\bas\s+(\S+)/i;
  const stage = (x, deep = 0) => {
    // a stage that starts from another of this file has that one's user
    const i = steps.findIndex((s) => s.word === "FROM" && named.exec(s.rest)?.[1].toLowerCase() === x.split(/\s/)[0].toLowerCase());
    return i >= 0 && deep < 5 ? [i, ...stage(steps[i].rest, deep + 1)] : [];
  };
  const mine = [last, ...stage(base)];
  const user = mine.some((from) => {
    const to = steps.findIndex((s, i) => i > from && s.word === "FROM");
    return steps.slice(from + 1, to < 0 ? undefined : to).some((s) => s.word === "USER" && !/^(?:root|0)\b/.test(s.rest.trim()));
  });
  const image = mine.map((i) => steps[i].rest).join(" ");
  const runs = steps.slice(last).some((s) => s.word === "CMD" || s.word === "ENTRYPOINT");
  if (dev || user || !runs || !/(?:^|[\s/])(?:node|python|php|ruby|golang|bun|deno|openjdk|eclipse-temurin|oven\/bun|denoland\/deno|alpine|debian|ubuntu)(?::|@|\s|$)/i.test(image) || /nonroot|distroless|unprivileged/i.test(image) || /\b(?:gosu|su-exec|setpriv)\b/.test(text)) return null;
  return place(p, t, steps[last].at);
}

// ---------------------------------------------------------------------------------------------------------------------
// web servers

function webServers(add, repo) {
  for (const [p, t] of repo.conf) {
    const name = p.split("/").at(-1);
    if (SHOW_DIR.test(p)) continue;
    const isNginx = /nginx/i.test(p) || (/\.conf(?:\.template)?$/i.test(name) && /\b(?:server|location)\b[^;{}\n]*\{/.test(t));
    const text = isNginx || /Caddyfile|\.htaccess|\.conf$/i.test(name) ? noComments(t) : "";
    if (!text) continue;
    if (isNginx) {
      for (const b of blocks(text, /\blocation\s+(?:\^~\s*)?(\/[^\s{;]*)\s*\{/g)) {
        const alias = /(?:^|[\s;{])alias\s+["']?([^\s;"']+)/.exec(b.body);
        if (alias && !b.m[1].endsWith("/") && alias[1].endsWith("/")) add("nginx-alias", place(p, t, b.at));
      }
      const on = /\bautoindex\s+on\s*;/.exec(text);
      if (on) add("listing-on", place(p, t, on.index));
      // the root of a PHP project, where index.php sits next to its settings
      const root = /(?:^|[\s;{])root\s+["']?([^\s;"']+)/.exec(text);
      if (root && !/\/(?:public|web|dist|build|out|htdocs|static|www|public_html)\/?$/.test(root[1]) && /\.php/.test(text) && repo.paths.includes("index.php") && repo.paths.includes("composer.json") && !/location\s+~\*?\s*[^{]*\\\./.test(text.replace(/location\s+~\*?\s*[^{]*\\\.\(?php[^{]*/g, ""))) add("folder-served", place(p, t, root.index + root[0].search(/root/)));
      const any = /\bproxy_pass\s+["']?(?:https?:\/\/)?\$(?:arg_\w+|http_(?!host\b|x_forwarded_host\b)\w+)/.exec(text);
      if (any) add("proxy-any", place(p, t, any.index));
      // location ~ ^/proxy/(.*)$ { proxy_pass http://$1; }
      for (const b of blocks(text, /\blocation\s+~\*?\s*(\^?\/[^\s{]*\((?:\.\*|\.\+|\[\^\/\]\+)\)[^\s{]*)\s*\{/g)) {
        const to = /\bproxy_pass\s+["']?(?:https?:\/\/)?\$1(?![\w.])/.exec(b.body);
        if (to) add("proxy-any", place(p, t, b.from + to.index));
      }
      const tls = /\bssl_protocols\b[^;]*\bTLSv1(?:\.1)?(?=[\s;])/.exec(text);
      if (tls) add("tls-old", place(p, t, tls.index));
    } else if (/Caddyfile/i.test(name)) {
      const m = /\bfile_server\s+(?:\S+\s+)?browse\b|\bfile_server\s*\{[^}]*\bbrowse\b/.exec(text);
      if (m) add("listing-on", place(p, t, m.index));
    } else {
      const m = /^[^\S\n]*Options\b[^\n]*(?:\s\+?Indexes\b)/im.exec(text);
      if (m) add("listing-on", place(p, t, m.index + m[0].search(/\S/)));
      const tls = /^[^\S\n]*SSLProtocol\b[^\n]*\s\+?TLSv1(?:\.1)?(?=\s|$)/im.exec(text);
      if (tls) add("tls-old", place(p, t, tls.index + tls[0].search(/\S/)));
    }
  }
  for (const [p, t] of repo.files) {
    if (!/\.(?:php|phtml)$/i.test(p) || !/phpinfo\s*\(/i.test(t)) continue;
    const m = /(?<![\w$>:'"])phpinfo\s*\(\s*(?:(?:INFO_\w+|-?\d+)\s*)?\)/i.exec(mask(t).code.replace(/^[^\S\n]*#[^\n]*/gm, blank));
    if (m) add("phpinfo", place(p, t, m.index));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// cloud templates

const EVERYONE = /(?:^|[^\d.])0\.0\.0\.0\/0|(?:^|[^\w:])::\/0/;
/** What a range of ports lets in: "db", "admin" or null. All ports is both, so the graver. */
function doorOf(from, to) {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  const has = (x) => from <= x && x <= to;
  if ([...DB_PORT.keys()].some((x) => has(+x)) || has(2375)) return "cloud-db-open";
  return has(22) || has(3389) ? "cloud-admin-open" : null;
}

function cloud(add, repo) {
  const tf = [...repo.conf].filter(([p]) => /\.tf$/i.test(p)).map(([p, t]) => [p, t, noSlashes(t, true)]);
  const vars = new Map();
  for (const [, , text] of tf) for (const b of blocks(text, /\bvariable\s+"([\w-]+)"\s*\{/g)) vars.set(b.m[1], /\bdefault\s*=\s*(\[[^\]]*\]|"[^"\n]*"|[^\s]+)/.exec(b.body)?.[1] ?? "");
  const filled = (s) => s.replace(/\bvar\.([\w-]+)/g, (m, x) => vars.get(x) || m);
  const attr = (body, name) => filled(new RegExp(String.raw`(?:^|[\n{])[^\S\n]*${name}[^\S\n]*=[^\S\n]*(\[[^\]]*\]|"[^"\n]*"|[^\n]+)`).exec(body)?.[1] ?? "");
  const num = (s) => (/^\s*"?-?\d+"?\s*$/.test(s) ? Number(s.replace(/"/g, "")) : NaN);
  for (const [p, t, text] of tf) {
    const door = (at, body, sources) => {
      if (!sources.some((x) => EVERYONE.test(attr(body, x)))) return;
      const all = /^"?(?:-1|all)"?$/i.test(attr(body, "(?:ip_)?protocol").trim());
      const id = all ? "cloud-db-open" : doorOf(num(attr(body, "from_port")), num(attr(body, "to_port")));
      if (id) add(id, place(p, t, at));
    };
    for (const b of blocks(text, /\bresource\s+"(\w+)"\s+"([\w-]+)"\s*\{/g)) {
      const kind = b.m[1];
      if (kind === "aws_security_group") for (const g of blocks(b.body, /\bingress\s*\{/g)) door(b.from + g.at, g.body, ["cidr_blocks", "ipv6_cidr_blocks"]);
      else if (kind === "aws_security_group_rule" && /"ingress"/.test(attr(b.body, "type"))) door(b.at, b.body, ["cidr_blocks", "ipv6_cidr_blocks"]);
      else if (kind === "aws_vpc_security_group_ingress_rule") door(b.at, b.body, ["cidr_ipv4", "cidr_ipv6"]);
      else if (kind === "google_compute_firewall" && EVERYONE.test(attr(b.body, "source_ranges")) && !/"EGRESS"/i.test(attr(b.body, "direction"))) {
        const ids = blocks(b.body, /\ballow\s*\{/g).flatMap((g) => (/"all"/.test(attr(g.body, "protocol")) ? ["cloud-db-open"] : [...attr(g.body, "ports").matchAll(/"(\d+)(?:-(\d+))?"/g)].map((m) => doorOf(+m[1], +(m[2] ?? m[1]))))).filter(Boolean);
        if (ids.length) add(ids.includes("cloud-db-open") ? "cloud-db-open" : "cloud-admin-open", place(p, t, b.at));
      } else if (/^aws_(?:db_instance|rds_cluster_instance|redshift_cluster)$/.test(kind) && attr(b.body, "publicly_accessible").trim() === "true") add("cloud-db-public", place(p, t, b.from + b.body.search(/\bpublicly_accessible\b/)));
      else if (/^aws_s3_bucket(?:_acl)?$/.test(kind) && /"public-read-write"/.test(attr(b.body, "acl"))) add("bucket-write", place(p, t, b.from + b.body.search(/\bacl\b/)));
      else if (kind === "google_storage_bucket_iam_member" && /"all(?:Authenticated)?Users"/i.test(attr(b.body, "member")) && /admin|creator|legacyBucketWriter/i.test(attr(b.body, "role"))) add("bucket-write", place(p, t, b.at));
    }
  }
  const S3_WRITE = /^s3:(?:\*|PutObject\*?|DeleteObject\*?|Put\*)$/i;
  // a policy written as JSON, HCL or YAML: every action on every resource, or a bucket everyone may write to
  for (const [p, t] of repo.conf) {
    const isTf = /\.tf$/i.test(p);
    const isYaml = /\.ya?ml$/i.test(p) && /AWS::|AWSTemplateFormatVersion|^provider\s*:/m.test(t);
    if (!isTf && !isYaml) continue;
    const text = isTf ? noSlashes(t, true) : noComments(t);
    if (isTf) {
      for (const m of text.matchAll(/"?\bactions?"?\s*[=:]\s*(\[[^\]]{0,4000}\]|"[^"\n]+")/gi)) {
        const st = around(text, m.index);
        const does = [...m[1].matchAll(/"([^"\n]+)"/g)].map((x) => x[1]);
        if (/"?effect"?\s*[=:]\s*"deny"/i.test(st)) continue;
        if (does.some((x) => /^\*(?::\*)?$/.test(x)) && /"?\bresources?"?\s*[=:]\s*\[?\s*"\*"/i.test(st)) add("iam-star", place(p, t, m.index));
        else if (does.some((x) => S3_WRITE.test(x)) && /"?principals?"?\s*(?:[=:]\s*"\*"|[=:]?\s*\{[^}]*"\*")/i.test(st) && !/condition/i.test(st)) add("bucket-write", place(p, t, m.index));
      }
      continue;
    }
    const lines = text.split("\n");
    let at = 0;
    lines.forEach((l, i) => {
      const here = at + (l.length - l.trimStart().length);
      at += l.length + 1;
      if (/^\s*(?:-\s*)?CidrIp(?:v6)?\s*:/.test(l) && EVERYONE.test(l)) {
        const item = itemAt(lines, i);
        if (/Egress/.test(itemHead(lines, i)) || /AWS::EC2::SecurityGroupEgress/.test(lines.slice(Math.max(0, i - 12), i).join("\n"))) return;
        if (/^[^\S\n]*(?:-\s*)?IpProtocol\s*:\s*["']?-1/m.test(item)) add("cloud-db-open", place(p, t, here));
        const port = (k) => Number(new RegExp(String.raw`^[^\S\n]*(?:-\s*)?${k}\s*:\s*["']?(\d+)`, "m").exec(item)?.[1] ?? NaN);
        const id = doorOf(port("FromPort"), port("ToPort"));
        if (id) add(id, place(p, t, here));
      } else if (/^\s*PubliclyAccessible\s*:\s*["']?true/i.test(l)) add("cloud-db-public", place(p, t, here));
      else if (/^\s*AccessControl\s*:\s*["']?PublicReadWrite/.test(l)) add("bucket-write", place(p, t, here));
      else if (/^\s*(?:-\s*)?Action\s*:\s*(?:\[\s*)?["']\*(?::\*)?["']/i.test(l) || (/^\s*(?:-\s*)?Action\s*:\s*$/i.test(l) && /^\s*-\s*["']\*(?::\*)?["']\s*$/.test(lines[i + 1] ?? ""))) {
        const item = itemAt(lines, i);
        if (/\bResource\s*:\s*(?:\[\s*)?(?:\n\s*-\s*)?["']\*["']/i.test(item) && !/Effect\s*:\s*["']?Deny/i.test(item)) add("iam-star", place(p, t, here));
      } else if (/^\s*(?:-\s*)?Action\s*:/i.test(l)) {
        const item = itemAt(lines, i);
        const does = (/\bAction\s*:([\s\S]*?)(?=\n\s*(?:-\s*)?(?:Sid|Effect|Principal|Resource|Condition|NotResource)\s*:|$)/i.exec(item)?.[1] ?? "").match(/s3:[\w*]+/gi) ?? [];
        if (does.some((x) => S3_WRITE.test(x)) && /\bPrincipal\s*:\s*(?:\{\s*)?(?:\n?\s*AWS\s*:\s*)?(?:\[\s*)?["']\*["']/i.test(item) && !/\bCondition\s*:|Effect\s*:\s*["']?Deny/i.test(item)) add("bucket-write", place(p, t, here));
      }
    });
  }
}

/** The list entry of a YAML text that line `i` is in: its lines, from the dash down. */
function itemAt(lines, i) {
  const ind = (l) => l.length - l.trimStart().replace(/^-\s*/, "").length;
  const mine = ind(lines[i]);
  let a = i;
  while (a > 0 && a > i - 80 && !/^\s*-/.test(lines[a]) && (!lines[a - 1].trim() || ind(lines[a - 1]) >= mine)) a--;
  let b = i + 1;
  while (b < lines.length && b < i + 80 && (!lines[b].trim() || (ind(lines[b]) >= mine && !(/^\s*-/.test(lines[b]) && ind(lines[b]) === mine)))) b++;
  return lines.slice(a, b).join("\n");
}
/** The key the entry of line `i` is listed under. */
function itemHead(lines, i) {
  const ind = (l) => l.length - l.trimStart().length;
  let a = i;
  while (a > 0 && a > i - 80 && !/^\s*-/.test(lines[a])) a--;
  const mine = ind(lines[a]);
  for (let k = a - 1; k >= 0 && k > a - 300; k--) if (lines[k].trim() && !/^\s*-/.test(lines[k]) && ind(lines[k]) <= mine) return lines[k];
  return "";
}

// ---------------------------------------------------------------------------------------------------------------------
// hosting

/** Where a rule sends what a visitor asked for: the host itself is a hole when it comes from the address. */
const ANY_HOST = /^(?:https?:\/\/)?(?::(?!\d)\w+[*+]?|\$\d)(?:[/:?]|$)|^https?:\/\/:?(?:splat|\$1)/;

function hosting(add, repo) {
  for (const [p, t] of repo.conf) {
    const name = p.split("/").at(-1);
    if (DEV_FILE.test(name) || SHOW_DIR.test(p)) continue;
    if (/^next\.config\.[cm]?[jt]s$/.test(name)) nextConfig(add, repo, p, t);
    else if (/^(?:vite|webpack|vue|rspack|rsbuild|app)[\w.-]*\.config\.[cm]?[jt]s$|^app\.config\.[jt]s$/.test(name)) bundler(add, repo, p, t);
    else if (/^(?:vercel|now)\.json$/.test(name)) {
      for (const m of t.matchAll(/"(?:destination|dest)"\s*:\s*"([^"\n]+)"/g)) if (ANY_HOST.test(m[1]) && !/"(?:permanent|statusCode)"\s*:/.test(around(t, m.index))) add("proxy-any", place(p, t, m.index));
      corsStar(add, p, t, t);
    } else if (name === "netlify.toml") {
      const text = noComments(t);
      for (const m of text.matchAll(/^[^\S\n]*to\s*=\s*"([^"\n]+)"/gm)) {
        const next = text.slice(m.index).search(/\n\s*\[/);
        const before = text.lastIndexOf("[[", m.index);
        const rule = text.slice(Math.max(0, before), next < 0 ? undefined : m.index + next);
        if (/^(?:https?:\/\/)?:splat/.test(m[1]) && /^[^\S\n]*status\s*=\s*200/m.test(rule)) add("proxy-any", place(p, t, m.index + m[0].search(/\S/)));
      }
      corsStar(add, p, t, text);
    } else if (name === "_redirects") {
      for (const m of t.matchAll(/^[^\S\n]*(?!#)\S+[^\S\n]+(?:https?:\/\/)?:splat\S*[^\S\n]+200!?/gm)) add("proxy-any", place(p, t, m.index + m[0].search(/\S/)));
    } else if (name === "_headers" || /nginx|\.htaccess$/i.test(name)) corsStar(add, p, t, noComments(t));
  }
  for (const [p, t] of repo.files) {
    if (TOOLING.test(p) || SHOW_DIR.test(p) || !/\.[cm]?[jt]s$/.test(p) || !/introspection|playground|graphiql/.test(t) || !/new\s+ApolloServer|createYoga|graphqlHTTP|new\s+GraphQLServer|mercurius|GraphQLModule/.test(t)) continue;
    const m = /(?<![\w$.])(?:introspection|playground|graphiql)\s*:\s*true\b/.exec(mask(t).code);
    if (m) add("graphql-open", place(p, t, m.index));
  }
}

/** Allow-Origin: * next to Allow-Credentials: true, in one block of headers. */
function corsStar(add, p, t, text) {
  const m = /Access-Control-Allow-Origin["']?[\s:=,]{1,60}(?:"?value"?[\s:]{1,8})?["']?\*/i.exec(text.replace(/\}\s*,\s*\{/g, (x) => " ".repeat(x.length)));
  if (!m) return;
  const near = text.slice(Math.max(0, m.index - 600), m.index + 600);
  if (/Access-Control-Allow-Credentials["']?[\s:=,"']{1,60}(?:value["']?[\s:"']{1,8})?true/i.test(near)) add("cors-star", place(p, t, m.index));
}

function nextConfig(add, repo, p, t) {
  const { code } = mask(t);
  const maps = /\bproductionBrowserSourceMaps\s*:\s*true\b/.exec(code);
  if (maps && !/withSentry|filesToDelete|deleteSourcemaps/i.test(code)) add("source-maps", place(p, t, maps.index));
  // with a loader of its own, no optimiser or a plain export, nothing on the server opens a picture
  if (!/\bunoptimized\s*:\s*true|\bloader(?:File)?\s*:|\boutput\s*:\s*["'`]export/.test(code)) {
    const any = /\bhostname\s*:\s*["'`]\*\*["'`]|new\s+URL\(\s*["'`]https?:\/\/\*\*(?:\/|["'`])/.exec(code);
    if (any) add(/\bdangerouslyAllowLocalIP\s*:\s*true/.test(code) ? "image-local" : "image-any", place(p, t, any.index));
  }
  for (const b of blocks(code, /\brewrites\s*(?:\([^)]{0,80}\)\s*|:\s*(?:async\s*)?(?:\([^)]{0,80}\)|function\s*\([^)]{0,80}\))\s*(?:=>\s*)?)\{/g)) for (const m of b.body.matchAll(/\bdestination\s*:\s*["'`]([^"'`\n]+)/g)) if (ANY_HOST.test(m[1])) add("proxy-any", place(p, t, b.from + m.index));
  corsStar(add, p, t, code);
  for (const b of blocks(code, /(?<![\w$.])(?:env|publicRuntimeConfig)\s*:\s*\{/g)) copied(add, repo, p, t, b, (n) => new RegExp(`process\\.env\\.${n}\\b|publicRuntimeConfig[\\s\\S]{0,80}\\b${n}\\b`), true);
}

function bundler(add, repo, p, t) {
  const { code } = mask(t);
  if (/^vite/.test(p.split("/").at(-1))) {
    for (const b of blocks(code, /(?<![\w$.])build\s*:\s*\{/g)) {
      const m = /\bsourcemap\s*:\s*true\b/.exec(b.body);
      if (m && !/\blib\s*:/.test(b.body) && !/sentry|filesToDelete/i.test(code)) add("source-maps", place(p, t, b.from + m.index));
    }
  }
  for (const b of blocks(code, /(?<![\w$.])define\s*:\s*\{|\bDefinePlugin\s*\(\s*\{|(?<![\w$.])extra\s*:\s*\{/g)) {
    // the whole environment, with every key of the machine that builds it
    const all = /["'`]process\.env["'`]\s*:\s*(?:JSON\.stringify\(\s*)?(?:process\.env|env)\s*(?:[),}\n]|$)/.exec(b.body);
    if (all && (/:\s*(?:JSON\.stringify\(\s*)?process\.env/.test(all[0]) || /loadEnv\((?:[^()\n]|\([^()\n]*\)){0,200}?,\s*(?:\[\s*)?(["'`])\1/.test(code) || /\benv\s*=\s*(?:\{\s*\.\.\.)?process\.env/.test(code))) add("build-key", place(p, t, b.from + all.index, { note: "every variable" }));
    copied(add, repo, p, t, b, (n) => new RegExp(`(?<![\\w$])${n.replace(/\./g, "\\.")}\\b`), false);
  }
}

/** Settings of a block that carry a secret of the environment into code the browser runs. `used`: how code reads one. */
function copied(add, repo, p, t, b, used, next) {
  const expo = b.m[0].startsWith("extra");
  for (const m of b.body.matchAll(/(?:^|[{,\n])[^\S\n]*(?:["'`]([\w.]+)["'`]|([\w$]+))\s*:\s*(?:JSON\.stringify\(\s*)?(?:(?:process\.env|env|import\.meta\.env)(?:\.(\w+)|\[\s*["'`](\w+)["'`]\s*\])|["'`]([^"'`\n]+)["'`])/g)) {
    const name = m[1] ?? m[2];
    const from = m[3] ?? m[4];
    const at = b.from + m.index + m[0].search(/["'`\w$]/);
    if (from ? !secretName(from) : !(secretName(name.split(".").at(-1)) && realKey(m[5]))) continue;
    if (/^(?:NEXTAUTH_|AUTH_)?(?:CI|NODE)_/.test(from ?? "")) continue;
    // only what the browser's own code reads ends up in it
    // (Expo puts all of `extra` in the app, read or not)
    if (expo) {
      add("build-key", from ? place(p, t, at, { note: from }) : hidden(p, t, at, m[5], { note: name }));
      continue;
    }
    const re = used(name);
    const file = [...repo.code.files].find(([q, c]) => q !== p && !TOOLING.test(q) && (next ? CLIENT.test(c) || /(?:^|\/)components?\/|(?:^|\/)pages\/(?!api\/)/.test(q) : !SERVER.test(q)) && re.test(c));
    if (file) add("build-key", from ? place(p, t, at, { from: file[0], note: from }) : hidden(p, t, at, m[5], { from: file[0], note: name }));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// keys

/** The settings a file gives a value: [{ name, value, at }]. */
function settings(p, text) {
  const out = [];
  const push = (m, name, value) => out.push({ name, value, at: m.index + m[0].indexOf(name) });
  if (/\.toml$/i.test(p)) for (const m of text.matchAll(/(?<![\w.-])["']?([A-Za-z_][\w.-]*)["']?\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)')/g)) push(m, m[1], m[2] ?? m[3]);
  else if (/\.jsonc?$/i.test(p)) for (const m of text.matchAll(/"([A-Za-z_][\w.-]*)"\s*:\s*"([^"\n]*)"/g)) push(m, m[1], m[2]);
  else if (/\.ya?ml$/i.test(p)) {
    for (const m of text.matchAll(/^[^\S\n]*(?:-[^\S\n]*)?["']?([A-Za-z_][\w.-]*)["']?[^\S\n]*[:=][^\S\n]*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"'#][^\s#]*))/gm)) push(m, m[1], m[2] ?? m[3] ?? m[4]);
    // - key: NAME, then value: ... on the next line (render.yaml, Kubernetes)
    for (const m of text.matchAll(/^[^\S\n]*-[^\S\n]*(?:key|name)[^\S\n]*:[^\S\n]*["']?([A-Za-z_]\w*)["']?[^\S\n]*\n[^\S\n]*value[^\S\n]*:[^\S\n]*["']?([^\s"'#]+)/gm)) out.push({ name: m[1], value: m[2], at: m.index + m[0].lastIndexOf("value") });
  }
  return out;
}

const HOSTING_FILE = /(?:^|\/)(?:wrangler\.(?:toml|jsonc?)|netlify\.toml|fly[\w.-]*\.toml|railway\.(?:json|toml)|vercel\.json|now\.json|app\.json|firebase\.json|render\.yaml|app\.ya?ml|serverless\.ya?ml|template\.ya?ml|(?:docker-)?compose[\w.-]*\.ya?ml|config\.toml|[\w.-]*(?:secrets?|config|settings|env|deployment|values|application)[\w.-]*\.(?:ya?ml|toml|jsonc?))$/i;
const PRIVATE_KEY = /-----BEGIN (?:(?:RSA|EC|OPENSSH|DSA|ENCRYPTED) )?PRIVATE KEY-----(?:\\+r|\\+n|\s)*[A-Za-z0-9+/=]{40,}/;

function keys(add, repo) {
  const said = new Set();
  // the shortest path first: a copy in a backup folder is the same key
  for (const [p, t] of [...repo.conf].sort(([a], [b]) => a.length - b.length)) {
    const name = p.split("/").at(-1);
    if (name === ".npmrc" || name === ".yarnrc.yml") {
      for (const m of t.matchAll(/^[^#;\n]*(?:_authToken|_auth|_password|npmAuthToken|npmAuthIdent)["']?\s*[=:]\s*["']?([^\s"'$]{12,})/gm)) if (!FILLER.test(m[1]) || KNOWN_KEY.test(m[1])) add("npm-token", hidden(p, t, m.index + m[0].length - 1, m[1]));
      continue;
    }
    const workflow = /(?:^|\/)\.github\//.test(p);
    if ((!HOSTING_FILE.test(p) && !workflow) || (DEV_FILE.test(name) && !/^config\.toml$/.test(name)) || /openapi|swagger/i.test(name)) continue;
    const text = /\.jsonc?$/.test(p) ? noSlashes(t) : noComments(t);
    // encrypted with sops or Sealed Secrets: made to be in the project
    if (/\bENC\[|^[^\S\n]*kind\s*:\s*SealedSecret\b|^sops\s*:/m.test(text)) continue;
    const secret = /^[^\S\n]*kind\s*:\s*Secret\s*$/m.test(text);
    let section = null;
    for (const s of settings(p, text)) {
      const known = KNOWN_KEY.test(s.value);
      if (workflow && !known) continue;
      if (!known && !(realKey(s.value) && (secretName(s.name) || (secret && !/^(?:name|namespace|type|apiVersion|kind|uid|resourceVersion)$/i.test(s.name))))) continue;
      // a value for the developer's own machine: [env.dev.vars]
      if (/\.toml$/.test(p)) {
        const heads = [...text.slice(0, s.at).matchAll(/^[^\S\n]*\[+([^\]\n]+)\]/gm)];
        section = heads.at(-1)?.[1] ?? null;
        if (section && DEV_FILE.test(section) && !known) continue;
      }
      if (/service_role/.test(s.name) && /^eyJ/.test(s.value)) continue;
      // Kubernetes keeps them in base64: what is inside may still be a filler
      if (secret && /^[A-Za-z0-9+/]+=*$/.test(s.value)) {
        const inside = Buffer.from(s.value, "base64").toString("utf8");
        if (FILLER.test(inside) || COMMON.test(inside.trim())) continue;
      }
      if (said.has(s.value) || (!known && saidPublic(t, s.at))) continue;
      said.add(s.value);
      add("config-key", hidden(p, t, s.at, s.value, { note: s.name }));
    }
  }
  // a key file, or a service account's JSON: opened only when its name says so
  for (const p of repo.paths) {
    const name = p.split("/").at(-1);
    const json = /\.json$/i.test(name) && /service[-_]?account|adminsdk|credential|gcp|gcloud|google|firebase|sa[-_]?key|key/i.test(name) && !/package|tsconfig|lock|google-services|keyboard|keyframe|keywords/i.test(name);
    const file = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)|[\w.-]*\.(?:key|p8|pem))$/i.test(name);
    if ((!json && !file) || /(?:^|\/)(?:tests?|__tests__|fixtures?|testdata|spec|e2e|mocks?|__mocks__|examples?|node_modules|vendor|third_party|dist|build)\//i.test(p) || DEV_FILE.test(name) || /localhost|mkcert/i.test(name)) continue;
    const t = peek(repo, p, 20_000);
    const m = PRIVATE_KEY.exec(t);
    if (m && !FILLER.test(m[0].slice(27, 90).replace(/PRIVATE KEY/, ""))) add("private-key", { file: p, line: place(p, t, m.index).line, text: json ? "\"private_key\": \"[redacted]\"" : "-----BEGIN PRIVATE KEY----- [redacted]" });
  }
  for (const [p, t] of [...repo.files, ...repo.conf]) {
    if (!t.includes("PRIVATE KEY-----") || TOOLING.test(p)) continue;
    const m = PRIVATE_KEY.exec(t);
    // a key made for a test, in the file it tests
    if (!m || t.slice(0, m.index).includes("#[cfg(test)]") || /test|mock|fake|dummy|example|sample/i.test(t.slice(Math.max(0, m.index - 300), m.index))) continue;
    add("private-key", { file: p, line: place(p, t, m.index).line, text: "-----BEGIN PRIVATE KEY----- [redacted]" });
  }
}

/**
 * Every hole of these kinds: Map(rule -> places). `repo`: repo.mjs readRepo. `now`: today, for Firebase's test rules.
 * A place may carry `note`: the service, column or setting it is about, or the day a test rule ends.
 */
export function holes(repo, now = Date.now()) {
  const { found, add } = collector();
  supabase(add, repo);
  metadataInCode(add, repo);
  firebase(add, repo, now);
  containers(add, repo);
  webServers(add, repo);
  cloud(add, repo);
  hosting(add, repo);
  keys(add, repo);
  return found;
}
