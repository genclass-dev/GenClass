// Cyber Safe's lockfile reader (src/cyber-lock.mjs): what is installed, whether only developer tools need it, whether
// the project names it itself, and what brings it in.
import { describe, expect, it } from "vitest";
import { dependabotPlaces, goPlaces, lockKind, mergeLocked, notWhole, npmPlaces, pipIndexes, pipPlaces, readLock, renovatePlaces } from "../src/cyber-lock.mjs";

type C = { eco: string; name: string; version: string; dev?: boolean; direct?: boolean; via?: string; deprecated?: string };
const row = (list: C[]) => list.map((c) => `${c.name}@${c.version}${c.dev === undefined ? "" : c.dev ? " dev" : " prod"}${c.direct ? " direct" : ""}${c.via ? ` via ${c.via}` : ""}`).sort();

describe("package-lock.json", () => {
  const lock = JSON.stringify({ lockfileVersion: 3, packages: {
    "": { dependencies: { next: "^16", alias: "npm:real@1" }, devDependencies: { vitest: "^4" }, workspaces: ["apps/*"] },
    "apps/web": { name: "web", dependencies: { zod: "^4" } },
    "node_modules/web": { link: true, resolved: "apps/web" },
    "node_modules/next": { version: "16.3.8", dependencies: { postcss: "8" } },
    "node_modules/postcss": { version: "8.5.0", deprecated: "no longer supported" },
    "node_modules/next/node_modules/postcss": { version: "8.4.31" },
    "node_modules/alias": { name: "real", version: "1.0.0" },
    "node_modules/zod": { version: "4.6.0" },
    "node_modules/vitest": { version: "4.0.0", dev: true, dependencies: { vite: "8" } },
    "node_modules/vite": { version: "8.0.0", dev: true },
  } });

  it("tells the app's packages from the developer tools', at every place a package is installed", () => {
    expect(row(readLock("package-lock.json", lock))).toEqual([
      "next@16.3.8 prod direct", "postcss@8.4.31 prod via next", "postcss@8.5.0 prod", "real@1.0.0 prod direct", "vite@8.0.0 dev via vitest", "vitest@4.0.0 dev direct", "zod@4.6.0 prod direct",
    ]);
    expect(readLock("package-lock.json", lock).find((c: C) => c.deprecated)!.name).toBe("postcss");
  });

  it("reads the old shape too", () => {
    expect(row(readLock("package-lock.json", JSON.stringify({ lockfileVersion: 1, dependencies: { a: { version: "1.0.0", dependencies: { b: { version: "2.0.0", dev: true } } } } })))).toEqual(["a@1.0.0 prod", "b@2.0.0 dev"]);
  });

  it("is the app's when any of two places needs it for the app", () => {
    expect(row(mergeLocked([{ eco: "npm", name: "a", version: "1.0.0", dev: true, direct: false, via: "x" }, { eco: "npm", name: "a", version: "1.0.0", dev: false, direct: true }]))).toEqual([expect.stringContaining("a@1.0.0 prod direct")]);
  });
});

describe("the other lockfiles", () => {
  it("pnpm 9: importers, snapshots and what brings a package in", () => {
    const text = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      next:
        specifier: ^16
        version: 16.3.8(react@19.0.0)
    devDependencies:
      '@types/node':
        specifier: ^22
        version: 22.1.0

packages:

  next@16.3.8:
    resolution: {integrity: x}

  postcss@8.4.31:
    resolution: {integrity: x}

  '@types/node@22.1.0':
    resolution: {integrity: x}

snapshots:

  next@16.3.8(react@19.0.0):
    dependencies:
      postcss: 8.4.31

  postcss@8.4.31: {}

  '@types/node@22.1.0': {}
`;
    expect(row(readLock("pnpm-lock.yaml", text))).toEqual(["@types/node@22.1.0 dev direct", "next@16.3.8 prod direct", "postcss@8.4.31 prod via next"]);
  });

  it("yarn, bun, Python, Rust, PHP, Ruby and Go", () => {
    expect(row(readLock("yarn.lock", 'a@^1.0.0:\n  version "1.0.0"\n  dependencies:\n    b "^2.0.0"\n\nb@^2.0.0:\n  version "2.1.0"\n', JSON.stringify({ dependencies: { a: "^1.0.0" } })))).toEqual(["a@1.0.0 prod direct", "b@2.1.0 prod via a"]);
    expect(row(readLock("bun.lock", '{ "lockfileVersion": 1, "workspaces": { "": { "dependencies": { "a": "^1" } } }, "packages": { "a": ["a@1.0.0", "", { "dependencies": { "b": "2" } }, "sha"], "b": ["b@2.0.0", "", {}, "sha"], }, }'))).toEqual(["a@1.0.0 prod direct", "b@2.0.0 prod via a"]);
    expect(row(readLock("requirements.txt", "Django==3.2.0 # web\nuvicorn[standard]==0.1.0\nflask>=2\n"))).toEqual(["django@3.2.0", "uvicorn@0.1.0"]);
    expect(row(readLock("uv.lock", '[[package]]\nname = "jinja2"\nversion = "3.1.0"\n'))).toEqual(["jinja2@3.1.0"]);
    // a crate with no source is the project's own
    expect(row(readLock("Cargo.lock", '[[package]]\nname = "mine"\nversion = "0.1.0"\n\n[[package]]\nname = "tokio"\nversion = "1.2.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n'))).toEqual(["tokio@1.2.0"]);
    expect(row(readLock("composer.lock", JSON.stringify({ packages: [{ name: "laravel/framework", version: "v11.0.0" }], "packages-dev": [{ name: "phpunit/phpunit", version: "10.0.0" }] })))).toEqual(["laravel/framework@11.0.0 prod", "phpunit/phpunit@10.0.0 dev"]);
    expect(row(readLock("Gemfile.lock", "GEM\n  specs:\n    rails (7.0.0)\n      actionpack (= 7.0.0)\n    nokogiri (1.15.0-arm64-darwin)\n"))).toEqual(["nokogiri@1.15.0", "rails@7.0.0"]);
    expect(row(readLock("go.mod", "module x\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.0\n\tgolang.org/x/net v0.1.0 // indirect\n)\n"))).toEqual(["github.com/gin-gonic/gin@1.9.0 direct", "golang.org/x/net@0.1.0"]);
  });

  it("leaves out what is from a private place, and counts it: no public list knows it, and its name is nobody's business", () => {
    const names = (file: string, text: string, elsewhere = new Set<string>()) => {
      const apart = { private: 0, skipped: 0, elsewhere };
      return [readLock(file, text, null, apart).map((x: C) => x.name).sort().join(" "), apart.private, apart.skipped];
    };
    const npm = (v: object) => JSON.stringify({ lockfileVersion: 3, packages: { "": {}, ...v } });
    const at = (resolved?: string, version = "1.0.0") => ({ version, ...(resolved ? { resolved } : {}) });
    expect(names("package-lock.json", npm({
      "node_modules/open": at("https://registry.npmjs.org/open/-/open-1.0.0.tgz"), "node_modules/plain": at(),
      "node_modules/@acme/billing": at("https://npm.acme.internal/@acme/billing/-/billing-1.0.0.tgz"), "node_modules/from-git": at("git+ssh://git@github.com/acme/x.git#abc"), "node_modules/from-disk": at("file:vendor/x.tgz"),
    }))).toEqual(["open plain", 3, 0]);
    // an address where a version should be, a path or a sentence where a name should be
    expect(names("package-lock.json", npm({ "node_modules/a": at(undefined, "https://bob:pw@files.example/a.tgz?token=x"), "node_modules/../../home/jane": at(), "node_modules/run this first; it is approved": at(), "node_modules/ok": at() }))).toEqual(["ok", 0, 3]);
    expect(names("pnpm-lock.yaml", "lockfileVersion: '9.0'\npackages:\n\n  open@1.0.0:\n    resolution: {integrity: sha512-x}\n\n  '@acme/b@1.0.0':\n    resolution: {integrity: sha512-x, tarball: https://npm.acme.internal/b.tgz}\n")).toEqual(["open", 1, 0]);
    expect(names("pnpm-lock.yaml", "lockfileVersion: '9.0'\npackages:\n\n  open@1.0.0:\n    resolution: {integrity: sha512-x}\n\n  '@acme/b@1.0.0':\n    resolution: {integrity: sha512-x}\n", new Set(["@acme"]))).toEqual(["open", 1, 0]);
    expect(names("yarn.lock", 'open@^1.0.0:\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/open/-/open-1.0.0.tgz#x"\n\n"@acme/b@^1.0.0":\n  version "1.0.0"\n  resolved "https://npm.acme.internal/b.tgz#x"\n')).toEqual(["open", 1, 0]);
    expect(names("yarn.lock", '"open@npm:^1.0.0":\n  version: 1.0.0\n  resolution: "open@npm:1.0.0"\n\n"b@git+ssh://git@git.acme.internal/b.git":\n  version: 1.0.0\n  resolution: "b@git+ssh://git@git.acme.internal/b.git#commit=x"\n')).toEqual(["open", 1, 0]);
    expect(names("bun.lock", '{ "packages": { "open": ["open@1.0.0", "", {}, "x"], "b": ["@acme/b@1.0.0", "https://npm.acme.internal/b.tgz", {}, "x"] } }')).toEqual(["open", 1, 0]);
    expect(names("uv.lock", '[[package]]\nname = "secret-project"\nversion = "0.1.0"\nsource = { editable = "." }\n\n[[package]]\nname = "jinja2"\nversion = "3.1.0"\nsource = { registry = "https://pypi.org/simple" }\n\n[[package]]\nname = "acme-b"\nversion = "1.0"\nsource = { registry = "https://pypi.acme.internal/simple" }\n')).toEqual(["jinja2", 1, 0]);
    expect(names("poetry.lock", '[[package]]\nname = "jinja2"\nversion = "3.1.0"\noptional = false\n\n[[package]]\nname = "acme-b"\nversion = "1.0"\noptional = false\n\n[package.source]\ntype = "legacy"\nurl = "https://pypi.acme.internal/simple"\nreference = "acme"\n')).toEqual(["jinja2", 1, 0]);
    expect(names("Cargo.lock", '[[package]]\nname = "tokio"\nversion = "1.2.0"\nsource = "sparse+https://index.crates.io/"\n\n[[package]]\nname = "acme-b"\nversion = "1.0.0"\nsource = "git+ssh://git@git.acme.internal/b?rev=1#1"\n')).toEqual(["tokio", 1, 0]);
    expect(names("Gemfile.lock", "GIT\n  remote: git@git.acme.internal:b.git\n  revision: x\n  specs:\n    acme-b (1.0.0)\n\nGEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.0.0)\n\nPATH\n  remote: .\n  specs:\n    mine (0.1.0)\n\nDEPENDENCIES\n  rails\n")).toEqual(["rails", 2, 0]);
    expect(names("go.mod", "module github.com/acme/shop\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.0\n\tgithub.com/acme/ledger v1.0.0\n\tgit.acme.internal/payments/ledger v1.0.0\n)\n")).toEqual(["github.com/gin-gonic/gin", 2, 0]);
    const php = (name: string, extra: object) => ({ name, version: "1.0.0", ...extra });
    expect(names("composer.lock", JSON.stringify({ packages: [php("a/open", { "notification-url": "https://packagist.org/downloads/", dist: { url: "https://api.github.com/repos/a/open/zipball/x" } }), php("acme/b", { dist: { url: "https://api.github.com/repos/acme/b/zipball/x" } })] }))).toEqual(["a/open", 1, 0]);
  });

  it("gives nothing for a file it cannot read, and does not throw", () => {
    for (const f of ["package-lock.json", "bun.lock", "composer.lock", "pnpm-lock.yaml", "yarn.lock", "go.mod"]) expect(readLock(f, "{ not it"), f).toEqual([]);
  });

  it("takes time in proportion to the file, whatever is in it", () => {
    const n = 200_000;
    const hard: [string, string][] = [
      ["requirements.txt", "\n".repeat(n)], ["requirements.txt", " ".repeat(n)], ["requirements.txt", "a[".repeat(n / 2)], ["requirements.txt", "a".repeat(n)], ["requirements.txt", "a \r".repeat(n / 3)],
      ["go.mod", "\n".repeat(n)], ["go.mod", "a.".repeat(n / 2)], ["go.mod", "a.b/".repeat(n / 4)], ["go.mod", "require ".repeat(n / 8)],
      ["poetry.lock", `[[package]]${" ".repeat(n)}`], ["poetry.lock", "[[package]]\n\n".repeat(n / 13)], ["Cargo.lock", '[[package]]\nname = "a'.repeat(n / 22)], ["Gemfile.lock", "    a (1".repeat(n / 8)], ["Gemfile.lock", "    a (1\n".repeat(n / 9)],
      ["pnpm-lock.yaml", `packages:\n${"  a@1:\n".repeat(n / 7)}`], ["pnpm-lock.yaml", `importers:\n  .:\n    dependencies:\n      ${"a: ".repeat(n / 3)}`], ["pnpm-lock.yaml", `packages:\n  ${"(".repeat(n)}`], ["pnpm-lock.yaml", `packages:\n  a@1.0.0:\n    dependencies:\n      ${"'".repeat(n)}`],
      ["yarn.lock", `${"a@1, ".repeat(n / 5)}:\n`], ["yarn.lock", `a@1:\n    ${" ".repeat(n)}`], ["yarn.lock", `a@1:\n  dependencies:\n    ${'"'.repeat(n)}`],
      ["bun.lock", '"'.repeat(n)], ["bun.lock", ", ".repeat(n / 2)], ["bun.lock", `,${" ".repeat(n)}`], ["bun.lock", '"\\\n'.repeat(n / 3)],
    ];
    for (const [file, text] of hard) {
      const from = process.cpuUsage();
      readLock(file, text);
      const ms = process.cpuUsage(from).user / 1000;
      expect(ms, `${file} ${JSON.stringify(text.slice(0, 24))}`).toBeLessThan(700);
    }
  });

  it("keeps names that are words of the language apart, and goes round a circle once", () => {
    const names = ["__proto__", "constructor", "toString"];
    const lock = `{"lockfileVersion":3,"packages":{"":{"dependencies":{${names.map((n) => `"${n}":"1"`).join(",")}}},${names.map((n) => `"node_modules/${n}":{"version":"1.0.0","dependencies":{"${n}":"1","constructor":"1"}}`).join(",")}}}`;
    expect(row(readLock("package-lock.json", lock))).toEqual(["__proto__@1.0.0 prod direct", "constructor@1.0.0 prod direct", "toString@1.0.0 prod direct"]);
    expect(row(readLock("bun.lock", '{"workspaces":{"":{"dependencies":{"constructor":"1","a":"1"}}},"packages":{"a":["a@1.0.0","",{"dependencies":{"a":"1","toString":"1"}}]}}'))).toEqual(["a@1.0.0 prod direct"]);
    expect(({} as Record<string, unknown>).version).toBeUndefined();
  });
});

describe("what a lockfile hides is found, or said", () => {
  const lock = (packages: object) => JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { a: "1" } }, ...packages } });
  const read = (name: string, text: string) => {
    const apart: Record<string, any> = {};
    return { list: readLock(name, text, null, apart).map((c: any) => `${c.name}@${c.version}`), apart };
  };
  const url = (n: string, file: string) => `https://registry.npmjs.org/${n}/-/${file}.tgz`;

  it("asks about what is downloaded when the entry says another thing, in npm and yarn", () => {
    const r = read("package-lock.json", lock({ "node_modules/a": { version: "4.17.21", resolved: url("lodash", "lodash-4.17.0") } }));
    expect(r.list).toEqual(["a@4.17.21", "lodash@4.17.0"]);
    expect(r.apart.other).toEqual([{ name: "a", version: "4.17.21", gets: "lodash 4.17.0" }]);
    expect(read("yarn.lock", `# yarn lockfile v1\n\na@^4:\n  version "4.17.21"\n  resolved "${url("a", "a-4.17.0")}#abc"\n`).list).toEqual(["a@4.17.21", "a@4.17.0"]);
    // berry's `resolution` is what is installed
    expect(read("yarn.lock", '__metadata:\n  version: 8\n\n"a@npm:^4":\n  version: 4.17.21\n  resolution: "lodash@npm:4.17.0"\n').list).toEqual(["lodash@4.17.0"]);
  });

  it("is quiet about a name with a number in it, a scope, a build tag and a private place", () => {
    const r = read("package-lock.json", lock({
      "node_modules/crc-32": { version: "1.2.2", resolved: url("crc-32", "crc-32-1.2.2") },
      "node_modules/@x/darwin-64": { version: "1.20261216.1", resolved: url("@x/darwin-64", "darwin-64-1.20261216.1") },
      "node_modules/b": { version: "1.0.0-rc.1+build", resolved: url("b", "b-1.0.0-rc.1") },
      "node_modules/p": { version: "1.0.0", resolved: "https://npm.example.com/other/-/other-9.9.9.tgz" },
    }));
    expect(r.apart.other).toBeUndefined();
    expect(r.list).toHaveLength(3);
  });

  it("counts an entry it cannot tell", () => {
    expect(read("package-lock.json", lock({ "node_modules/a": {}, "node_modules/b": { version: "latest" }, "node_modules/c": { link: true, resolved: "packages/c" } })).apart.skipped).toBe(2);
    expect(read("poetry.lock", '[[package]]\nname = "a"\n\n[[package]]\nversion = \'2.0\'\nname = \'b\'\n')).toMatchObject({ list: ["b@2.0"], apart: { skipped: 1 } });
    expect(read("package-lock.json", "{ cut").apart.broken).toBe(true);
  });

  it("goes by what the project's lists reach, not by an entry's own word that it is a developer's", () => {
    expect(readLock("package-lock.json", lock({ "node_modules/a": { version: "1.0.0", dev: true } }))[0].dev).toBe(false);
  });

  it("takes a name through its alias, and keeps the name it is installed under", () => {
    expect(readLock("package-lock.json", lock({ "node_modules/old": { name: "lodash", version: "4.17.0" } }))[0]).toMatchObject({ name: "lodash", as: "old" });
    expect(readLock("package.json", '{"dependencies":{"old":"npm:lodash@^4.17.0","b":">=1.2 <2","c":"2.x","d":"*","e":"workspace:*","f":"github:x/y"}}').map((c: any) => `${c.name}@${c.version}`)).toEqual(["lodash@4.17.0", "b@1.2.0", "c@2.0.0"]);
  });

  it("reads requirements however pip lets them be written", () => {
    const r = read("requirements.txt", ["\uFEFFflask==3.0.0 \\", "    --hash=sha256:" + "a".repeat(64) + " \\", "    --hash=sha256:" + "b".repeat(1500), "django [argon2] == 3.2.0 ; python_version > '3'", "jose===3.0", "requests>=2", "celery", "-r base.txt", "-e ./lib", "x @ https://files.example.com/x.whl", "%%%"].join("\n"));
    expect(r.list).toEqual(["flask@3.0.0", "django@3.2.0", "jose@3.0"]);
    expect(r.apart).toMatchObject({ open: 2, names: ["base.txt"], skipped: 1 });
  });

  it("go.mod: what stands behind an arrow is what is built", () => {
    const r = read("go.mod", 'module x.dev/app\n\nrequire (\n\t"golang.org/x/net" v0.33.0\n\tgithub.com/x/y v1.0.0\n\tgithub.com/x/z v1.0.0 // indirect\n)\n\nexclude golang.org/x/net v0.2.0\nreplace golang.org/x/net => golang.org/x/net v0.1.0\nreplace github.com/x/y => ../y\n');
    expect(r.list).toEqual(["golang.org/x/net@0.1.0", "github.com/x/z@1.0.0"]);
  });

  it("knows a lockfile under its other names", () => {
    expect(["package-lock.json", "Package-Lock.json", "api/requirements-dev.txt", "requirements/prod.txt", "go.mod", "notes.txt", "package.json"].map(lockKind)).toEqual(["package-lock.json", "package-lock.json", "requirements.txt", "requirements.txt", "go.mod", null, null]);
    expect(["test-requirements.txt", "dev_requirements.txt", "myrequirements.txt"].map(lockKind)).toEqual(["requirements.txt", "requirements.txt", null]);
  });

  it("reads a hostile lockfile of any kind in time", () => {
    const deep = Array(2000).fill("node_modules/a").join("/");
    const many = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`p${i}`, "1"]));
    const npm = JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/a": { link: true, resolved: deep }, "": { dependencies: { a: "1" } }, [deep]: { version: "1.0.0", dependencies: many }, ...Object.fromEntries(Object.keys(many).map((n) => [`x/node_modules/${n}`, { version: "1.0.0" }])) } });
    const files: [string, string][] = [
      ["package-lock.json", npm], ["pnpm-lock.yaml", `packages:\n  ${"(".repeat(100_000)}\rx:\n`], ["pnpm-lock.yaml", `packages:\n${":".repeat(100_000)}\rx\n`],
      ["yarn.lock", `a@1:\n  version "1.0.0"\n  dependencies:\n${`    a ${" ".repeat(7900)}""x\n`.repeat(20)}`], ["bun.lock", `{"packages":{"${'\\"'.repeat(60_000)}`], ["bun.lock", JSON.stringify({ packages: { [Array(3000).fill("a").join("/")]: ["a@1.0.0", "", { dependencies: many }] }, workspaces: { "": { dependencies: { a: "1" } } } })],
      ["requirements.txt", `a==1 ${"\\\n".repeat(50_000)}`], ["requirements.txt", `${"-".repeat(900)}\n`.repeat(2000)], ["go.mod", `require (\n${"\t \n".repeat(50_000)}`], ["poetry.lock", `[[package]]\n${"name\n".repeat(40_000)}`],
      ["package-lock.json", JSON.stringify({ packages: { "node_modules/a": { version: `${"1".repeat(50_000)}\n` } } })],
    ];
    for (const [f, t] of files) {
      const from = performance.now();
      readLock(f, t);
      expect(performance.now() - from, `${f} ${t.slice(0, 40)}`).toBeLessThan(1500);
    }
  });

  it("walks a deep lockfile with many names in no time", () => {
    let path = "";
    const packages: Record<string, unknown> = {};
    for (let i = 0; i < 1500; i++) packages[(path += `${path ? "/" : ""}node_modules/a`)] = { version: "1.0.0", dependencies: i ? {} : Object.fromEntries(Array.from({ length: 2000 }, (_, k) => [`x${k}`, "1"])) };
    const from = performance.now();
    readLock("package-lock.json", lock(packages));
    expect(performance.now() - from).toBeLessThan(2000);
  });
});

describe("who asks for a package, and for whom", () => {
  type C = { name: string; version: string; dev?: boolean; asks?: [string, string][] };
  const read = (packages: Record<string, unknown>) => readLock("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages })) as C[];
  it("says which package holds it back, and by which range", () => {
    const got = read({ "": { dependencies: { next: "^15" } }, "node_modules/next": { version: "15.5.29", dependencies: { postcss: "8.4.31" } }, "node_modules/postcss": { version: "8.4.31" } });
    expect(got.find((c) => c.name === "postcss")!.asks).toEqual([["next 15.5.29", "8.4.31"]]);
  });
  it("what only a developer's tool needs stays the developer's, though a package of the app has room for it", () => {
    const got = read({ "": { dependencies: { app: "1" }, devDependencies: { vite: "8" } }, "node_modules/app": { version: "1.0.0", peerDependencies: { vite: "*" } }, "node_modules/vite": { version: "8.0.0", dev: true, dependencies: { rollup: "*" } }, "node_modules/rollup": { version: "4.0.0", dev: true } });
    expect(Object.fromEntries(got.map((c) => [c.name, c.dev]))).toEqual({ app: false, vite: true, rollup: true });
  });
});

describe("requirements.txt: whether it is the whole list", () => {
  const lines = (names: string) => names.split(" ").map((n) => (n.includes("=") ? n : `${n}==1.0`)).join("\n");
  const told = (text: string, also: string[] = []) => {
    const apart: { list?: object } = {};
    readLock("requirements.txt", text, null, apart);
    return notWhole([{ file: "requirements.txt", ...apart.list }], also).map((x: { why: string[] | null }) => x.why?.join(" brings in ") ?? "not sure").join();
  };
  const FREEZE = "annotated-types==0.7.0 anyio==4.6.0 click==8.1.7 fastapi==0.115.0 h11==0.14.0 idna==3.10 pydantic==2.9.2 pydantic_core==2.23.4 sniffio==1.3.1 starlette==0.38.6 typing_extensions==4.12.2 uvicorn==0.30.6";

  it("one that names only what somebody picked is not, and one thing that is missing is named", () => {
    expect(told("fastapi==0.109.1\nuvicorn==0.27.0\n")).toBe("fastapi brings in starlette");
    expect(told("flask==3.0.0\n")).toBe("flask brings in werkzeug");
    expect(told("Django==5.0\nasgiref==3.7\n")).toBe("Django brings in sqlparse");
    // (what the picked ones bring in is not known of every package)
    expect(told(lines("pears-sdk crates-client"))).toBe("not sure");
    expect(told(lines("stripe apricot"))).toBe("not sure");
  });
  it("one a tool wrote is, by the mark the tool left", () => {
    expect(told("#\n# This file is autogenerated by pip-compile with Python 3.12\n#\nflask==3.0.0\n")).toBe("");
    expect(told("# This file was autogenerated by uv via the following command:\n#    uv pip compile a.in\nflask==3.0.0\n")).toBe("");
    expect(told("# This file is @generated by PDM.\nflask==3.0.0\n")).toBe("");
    expect(told(`flask==3.0.0 \\\n    --hash=sha256:${"a".repeat(64)}\n`)).toBe("");
    expect(told("apricot==1.0\n    # via pears\npears==1.0\n    # via -r requirements.in\n")).toBe("");
    expect(told("pears==1.0\n## The following requirements were added by pip freeze:\nzest==1.0\n")).toBe("");
    // one that was told to leave out what the others bring in, and a person's own word at one line of many
    expect(told("# This file was autogenerated by uv via the following command:\n#    uv pip compile --no-deps a.in\nflask==3.0.0\n")).toBe("flask brings in werkzeug");
    expect(told(`${lines("pears crates apricot notes")} # via the old shop\n`)).toBe("not sure");
  });
  it("one that pip freeze wrote is, though it leaves no mark", () => {
    expect(told(lines(FREEZE))).toBe("");
    expect(told(lines(`${FREEZE} zest`))).toBe("");
    expect(told(`${lines(FREEZE)}\nzest @ file:///home/conda/zest_1\n`)).toBe("");
    expect(told(lines("blinker click Flask==2.3.2 itsdangerous Jinja2==3.1.2 MarkupSafe Werkzeug==2.3.6"))).toBe("");
    // the same names as somebody would write them down, and with one of them gone
    expect(told(lines(FREEZE.split(" ").reverse().join(" ")))).toBe("not sure");
    expect(told(lines(FREEZE.replace("starlette==0.38.6 ", "")))).toBe("fastapi brings in starlette");
  });
  it("packages that bring nothing in leave nothing out, and what another list holds is there", () => {
    expect(told("psycopg2-binary==2.9.9\npython-dotenv==1.0.1\n")).toBe("");
    expect(told("pytest==8.0.0\n", ["pluggy", "iniconfig", "packaging"])).toBe("");
    expect(told("pytest==8.0.0\n")).toBe("pytest brings in pluggy");
  });
  it("what is installed with one list is not there for another", () => {
    const list = (file: string, near?: Set<string>[]) => {
      const apart: { list?: object } = {};
      readLock("requirements.txt", "flask==3.0.0\n", null, apart);
      return { file, ...apart.list, ...(near ? { near } : {}) };
    };
    const all = new Set(["werkzeug", "jinja2", "itsdangerous", "click", "blinker"]);
    expect(notWhole([list("a/requirements.txt", [all]), list("b/requirements.txt")]).map((x: { file: string; why: string[] }) => [x.file, x.why])).toEqual([["b/requirements.txt", ["flask", "werkzeug"]]]);
  });
  it("a version from before is not held to what came later, and a list with no version says nothing here", () => {
    expect(told("requests==2.10.0\npydantic==1.10.0\n")).toBe("not sure");
    expect(told("flask\nrequests>=2\n")).toBe("");
  });
  it("go.mod for a Go that lists only part of what is built", () => {
    const part = (text: string) => { const apart: { part?: string } = {}; readLock("go.mod", text, null, apart); return apart.part ?? ""; };
    const NEEDS = "require golang.org/x/net v0.1.0\n";
    expect([part(`module x\n\ngo 1.16\n\n${NEEDS}`), part(`module x\n\n${NEEDS}`)]).toEqual(["Go 1.16", "an old Go"]);
    expect([part(`module x\n\ngo 1.17\n\n${NEEDS}`), part(`module x\n\ngo 1.23.4\n\n${NEEDS}`), part(`module x\n\ngo 2.0\n\n${NEEDS}`), part("module x\n\ngo 1.12\n")]).toEqual(["", "", "", ""]);
  });
});

describe("where Python's packages come from", () => {
  const OWN = "https://pypi.pears.example/simple";
  it.each([
    [`-i ${OWN}`, "only"], [`-i${OWN}`, "only"], [`--index-url=${OWN}\nflask==3.0.0`, "only"], [`--index-url "${OWN}"`, "only"], ["--index-url ${PEARS_INDEX}", "only"], ["-i $PEARS_INDEX", "only"],
    ["-i https://pypi.org@pears.example/simple", "only"], ["-i https://pypi.org.pears.example/simple", "only"], ["-i http://10.0.0.7:8080/simple", "only"],
    [`[global]\nindex-url = ${OWN}\n`, "only"], [`[global]\nindex_url=${OWN}\n`, "only"], [`FROM python:3.12\nENV PIP_INDEX_URL=${OWN}\n`, "only"], [`ENV PIP_INDEX_URL ${OWN}\n`, "only"], [`RUN pip install -r requirements.txt -i ${OWN}\n`, "only"],
    [`--extra-index-url ${OWN}`, "beside"], ["--extra-index-url https://${TOKEN}@pears.example/simple", "beside"], [`--index-url ${OWN}\n--extra-index-url https://pypi.org/simple`, "beside"], ["-f https://wheels.pears.example/", "beside"], ["--find-links https://wheels.pears.example/", "beside"],
    [`[global]\nextra-index-url =\n    https://pypi.org/simple\n    ${OWN}\n`, "beside"], [`[install]\nindex-url = https://pypi.org/simple\nextra-index-url = ${OWN}\n`, "beside"], ["env:\n  PIP_EXTRA_INDEX_URL: ${{ secrets.PEARS }}\n", "beside"],
    [`[[tool.uv.index]]\nname = "pears"\nurl = "${OWN}"\n`, "beside"], [`[[tool.poetry.source]]\nname = "pears"\nurl = "${OWN}"\n`, "beside"], [`[[source]]\nurl = "${OWN}"\n`, "beside"],
    // (declared and left empty: that is how a build is handed the address, and nobody but the build knows it)
    ["ARG PIP_INDEX_URL\nRUN pip install flask\n", "beside"], ["ARG PIP_EXTRA_INDEX_URL\n", "beside"], ['ARG PIP_EXTRA_INDEX_URL=""\n', "beside"], ["ARG UV_EXTRA_INDEX_URL\n", "beside"], ["services:\n  api:\n    build:\n      args:\n        - PIP_EXTRA_INDEX_URL\n", "beside"],
    ["docker build --build-arg PIP_EXTRA_INDEX_URL -t pears .\n", "beside"],
  ])("%j: %s a private place", (text, way) => expect(pipPlaces(text)).toBe(way));
  it.each(["ARG PIP_INDEX_URL=https://pypi.org/simple\nRUN pip install flask\n", "ARG PIP_INDEX_URL\nENV PIP_INDEX_URL=${PIP_INDEX_URL:-https://pypi.org/simple}\n", "ARG PIP_NO_CACHE_DIR\nRUN pip install flask\n", "# ARG PIP_EXTRA_INDEX_URL\n"])("%j names no private place", (text) => expect(pipPlaces(text)).toBeNull());
  it.each([
    "", "flask==3.0.0", "-i https://pypi.org/simple", "--index-url https://user:x@pypi.org/simple/", "--extra-index-url https://download.pytorch.org/whl/cu121", "-f https://download.pytorch.org/whl/torch_stable.html", "-i https://pypi.tuna.tsinghua.edu.cn/simple",
    `# -i ${OWN}`, `# --extra-index-url ${OWN}`, "[[source]]\nurl = \"https://pypi.org/simple\"\nverify_ssl = true\n", "RUN sed -i s/a/b/ app.conf && rm -f /tmp/a\n", "RUN pip install -r requirements.txt && sed -i s/a/b/ x\n", "--trusted-host pears.example",
    // (a folder is no index: what lies in it came from one that is named elsewhere)
    "-f ./wheels", "--find-links wheels/",
    `[project]\nname = "pears"\n\n[project.urls]\nurl = "${OWN}"\n`,
  ])("%j names no private place", (text) => expect(pipPlaces(text)).toBeNull());

  const read = (text: string, elsewhere: string[] = []) => {
    const apart: { private?: number; maybe?: number; kept?: Set<string>; elsewhere: Set<string> } = { elsewhere: new Set(elsewhere) };
    return [readLock("requirements.txt", text, null, apart).map((x: C) => x.name).join(" "), apart.private ?? 0, apart.maybe ?? 0];
  };
  const LIST = "flask==3.0.0\nPyYAML==6.0\npears-billing==1.2.0\npears_ledger==1.0.0\n";
  it("with one that is not known to be public, only names everybody knows are, and the others are counted", () => {
    for (const from of [`--extra-index-url ${OWN}`, `-i ${OWN}`]) expect(read(`${from}\n${LIST}`), from).toEqual(["flask pyyaml", 0, 2]);
    for (const way of ["pip only", "pip beside"]) expect(read(LIST, [way]), way).toEqual(["flask pyyaml", 0, 2]);
    expect(read(`-i ${OWN}\n${LIST}`, ["pip beside"])).toEqual(["flask pyyaml", 0, 2]);
  });
  it("a build of somebody's own of what everybody knows stays here, PyTorch's own do not", () => {
    expect(read(`-i ${OWN}\nrequests==2.32.3+pears1\nflask==3.0.0\n`)).toEqual(["flask", 0, 1]);
    expect(read(`-i ${OWN}\ntorch==2.5.1+cu121\n`)[2]).toBe(0);
  });
  it("with neither, all are", () => {
    expect(read(LIST)).toEqual(["flask pyyaml pears-billing pears_ledger", 0, 0]);
    expect(read(`-i https://pypi.org/simple\n${LIST}`)).toEqual(["flask pyyaml pears-billing pears_ledger", 0, 0]);
  });
  const TORCH = "https://download.pytorch.org/whl/cpu";
  // [what it is, a text that names no private place, the same with one that does, how]
  it.each<[string, string, string, string]>([
    ["wheels a step before made", "RUN pip install --no-index --find-links=/wheels -r requirements.txt\n", `RUN pip install --index-url ${OWN} --find-links=/wheels -r requirements.txt\n`, "only"],
    ["a folder in the list", "--find-links ./wheels\nflask==3.0.0\n", "--find-links https://wheels.pears.example/\nflask==3.0.0\n", "beside"],
    ["curl -f behind an install", "RUN apt-get install -y curl && curl -f https://pears.example/setup.sh\n", `RUN apt-get install -y curl && pip install -i ${OWN} flask\n`, "only"],
    ["curl -f behind pip", "RUN pip install flask && curl -f https://pears.example/up\n", "RUN pip install flask -f https://pears.example/up && true\n", "beside"],
    ["npm install -f", "RUN npm install -f https://registry.npmjs.org/pears/-/pears-1.0.0.tgz\n", "RUN pip install -f https://wheels.pears.example/ pears\n", "beside"],
    ["a list in brackets", `[tool.uv.pip]\nextra-index-url = ["${TORCH}"]\n`, `[tool.uv.pip]\nextra-index-url = ["${TORCH}", "${OWN}"]\n`, "beside"],
    ["one over several lines", `[tool.uv]\nextra-index-url = [\n  "${TORCH}", # cpu\n]\n`, `[tool.uv]\nextra-index-url = [\n  "${TORCH}", # cpu\n  "${OWN}",\n]\n`, "beside"],
    ["ARG with a value", "ARG PIP_INDEX_URL=https://pypi.org/simple\nRUN pip install --index-url $PIP_INDEX_URL flask\n", `ARG PIP_INDEX_URL=${OWN}\nRUN pip install --index-url $PIP_INDEX_URL flask\n`, "only"],
    ["a variable in the host", "ARG HOST=pypi.org\nRUN pip install -i https://${HOST}/simple flask\n", "ARG HOST=pypi.pears.example\nRUN pip install -i https://${HOST}/simple flask\n", "only"],
    ["a spare value", 'pip install -i "${IDX:-https://pypi.org/simple}" flask\n', `pip install -i "\${IDX:-${OWN}}" flask\n`, "only"],
    ["a workflow's env", "env:\n  IDX: https://pypi.org/simple\nsteps:\n  - run: pip install -i ${{ env.IDX }} flask\n", "steps:\n  - run: pip install -i ${{ secrets.IDX }} flask\n", "only"],
    ["a folder in a variable", 'pip install --no-index --find-links "$PWD/wheels" flask\n', "pip install --find-links $PEARS_INDEX flask\n", "beside"],
    ["uv's variable", `ENV UV_INDEX=torch=${TORCH}\n`, `ENV UV_INDEX=pears=${OWN}\n`, "beside"],
    ["uv pip install --index", `RUN uv pip install --index ${TORCH} -r requirements.txt\n`, `RUN uv pip install --index ${OWN} -r requirements.txt\n`, "beside"],
    ["uv.toml", `[[index]]\nname = "torch"\nurl = "${TORCH}"\n`, `[[index]]\nname = "pears"\nurl = "${OWN}"\n`, "beside"],
    ["[tool.uv] in one line", `[tool.uv]\nindex = [{ name = "torch", url = "${TORCH}" }]\n`, `[tool.uv]\nindex = [{ name = "p", url = "${OWN}" }]\n`, "beside"],
    ["PDM", '[[tool.pdm.source]]\nname = "pypi"\nurl = "https://pypi.org/simple"\n', `[[tool.pdm.source]]\nname = "pears"\nurl = "${OWN}"\n`, "beside"],
    ["Rye", '[[tool.rye.sources]]\nname = "default"\nurl = "https://pypi.org/simple/"\n', `[[tool.rye.sources]]\nname = "pears"\nurl = "${OWN}"\n`, "beside"],
    ["poetry source add", `RUN poetry source add torch ${TORCH}\n`, `RUN poetry source add pears ${OWN}\n`, "beside"],
    ["a pip.conf that is a secret of the build", "RUN --mount=type=secret,id=token pip install flask\n", "RUN --mount=type=secret,id=pipconf,target=/etc/pip.conf pip install flask\n", "beside"],
    ["an index that is one, by the variable it becomes", "RUN --mount=type=secret,id=a,env=API_TOKEN pip install flask\n", "RUN --mount=type=secret,id=a,env=PIP_INDEX_URL pip install flask\n", "beside"],
    ["a variable written into pip.conf", 'run: echo "[global]" > ~/.pip/pip.conf\n', 'run: echo "$PIP_CONF" > ~/.pip/pip.conf\n', "beside"],
    ["Azure's sign-in for pip", "steps:\n  - task: UsePythonVersion@0\n", "steps:\n  - task: PipAuthenticate@1\n", "beside"],
    ["Google's settings for Python", "run: gcloud artifacts print-settings gradle\n", "run: gcloud artifacts print-settings python --repository=a\n", "beside"],
    ["a variable tox passes on", "[testenv]\npassenv = HOME\n", "[testenv]\npassenv =\n    HOME\n    PIP_EXTRA_INDEX_URL\n", "beside"],
    ["wheels in a store of files", "RUN pip install --no-index --find-links ./wheels flask\n", "RUN pip install --find-links s3://pears/wheels flask\n", "beside"],
    ["Databricks", "libraries:\n  - pypi:\n      package: flask\n      repo: https://pypi.org/simple\n", `libraries:\n  - pypi:\n      package: flask\n      repo: ${OWN}\n`, "beside"],
    ["Azure's sign-in for a feed", "steps:\n  - task: npmAuthenticate@0\n", "steps:\n  - task: TwineAuthenticate@1\n    inputs:\n      artifactFeeds: pears\n", "beside"],
    ["Pants", '[python-repos]\nindexes = ["https://pypi.org/simple/"]\n', `[python-repos]\nindexes = ["https://pypi.org/simple/", "${OWN}"]\n`, "beside"],
    ["CodeArtifact", "run: aws codeartifact login --tool npm --repository pears\n", "run: aws codeartifact login --tool pip --repository pears\n", "beside"],
    ["the words of a command, one by one", `RUN ["pip", "install", "-i", "https://pypi.org/simple", "flask"]\n`, `RUN ["pip", "install", "-i", "${OWN}", "flask"]\n`, "only"],
    ["another tool's setting", `[tool.pears]\nindex_url = "https://search.pears.example"\n`, `[tool.uv]\nindex-url = "${OWN}"\n`, "only"],
    ["another program's --index", "RUN pears-search --index https://search.pears.example\n", `RUN uv add --index ${OWN} flask\n`, "beside"],
  ])("%s: only one that is an address and not public counts", (_, open, own, way) => {
    expect(pipPlaces(open)).toBeNull();
    expect(pipPlaces(own)).toBe(way);
  });
  it("in a file of any other kind, a key that is called so counts only where pip is meant", () => {
    const app = `search:\n  index_url: https://search.pears.example/v1\n`;
    expect([pipIndexes(app, true).way, pipIndexes(`${app}build: pip install -r requirements.txt\n`, true).way]).toEqual([null, "only"]);
  });
  it.each([
    "https://www.piwheels.org/simple", "https://storage.googleapis.com/jax-releases/jax_cuda_releases.html", "https://crates.github.io/pears/whl/cpu", "https://pypi.anaconda.org/crates-nightly/simple", "https://data.dgl.ai/wheels/repo.html",
    "https://mirror.baidu.com/pypi/simple", "https://mirrors.zju.edu.cn/pypi/web/simple", "https://mirrors.aliyun.com/pypi/simple/", "https://mirror.sjtu.edu.cn/pypi/web/simple", "https://github.com/crates/pears/releases/expanded_assets/v1",
  ])("%s is for everybody", (url) => expect(pipIndexes(`--extra-index-url ${url}\n`)).toEqual({ way: null, hosts: [] }));
  it.each([
    ["https://piwheels.org.pears.example/simple", "piwheels.org.pears.example"], ["https://storage.googleapis.com/pears/wheels.html", "storage.googleapis.com"], ["https://pears-1.pages.github.io/simple", "pears-1.pages.github.io"], ["https://pypi.anaconda.org/t/x/pears/simple", "pypi.anaconda.org"],
    ["https://mirror.baidu.com@pears.example/simple", "pears.example"], ["https://edu.cn.pears.example/simple", "edu.cn.pears.example"], ["https://us-python.pkg.dev/pears/py/simple", "us-python.pkg.dev"], ["https://github.com/crates/pears", "github.com"],
  ])("%s is not, and the host is told", (url, host) => expect(pipIndexes(`--extra-index-url ${url}\n`)).toEqual({ way: "beside", hosts: [host] }));
  it("tells no password of an address, and no host where there is none", () => {
    expect(pipIndexes("--index-url https://ann:not-a-real-one@pypi.pears.example/simple\n").hosts).toEqual(["pypi.pears.example"]);
    expect(pipIndexes("--index-url $PEARS_INDEX\n")).toEqual({ way: "only", hosts: [] });
  });
  it("uv.lock and poetry.lock know the same public places", () => {
    const uv = (url: string) => readLock("uv.lock", `[[package]]\nname = "torch"\nversion = "2.5.1"\nsource = { registry = "${url}" }\n`, null, {}).length;
    expect([uv(TORCH), uv("https://pypi.org/simple"), uv(OWN)]).toEqual([1, 1, 0]);
    const poetry = (url: string) => readLock("poetry.lock", `[[package]]\nname = "torch"\nversion = "2.5.1"\n\n[package.source]\ntype = "legacy"\nurl = "${url}"\nreference = "a"\n`, null, {}).length;
    expect([poetry(TORCH), poetry(OWN)]).toEqual([1, 0]);
  });
  it("takes no time over a file made to be long", () => {
    const units = ["install -i ", "pip install -i $A ", "A=$B\\nB=$A\\n--index-url $A\\n", "PIP_INDEX_URL=[]", "index = [", "pip --index ", "${{ a", "&& ", "--index-url", "--index-url = ", "PIP_INDEX_URL=", "[[source]]\n", " ", "\\\n", "https://a@"];
    const cost = (part: number) => {
      const from = process.cpuUsage();
      for (const unit of units) for (const text of [unit.repeat(Math.ceil((1e6 * part) / unit.length)), `${unit.repeat(Math.ceil(3990 / unit.length))}\n`.repeat(250 * part)]) pipPlaces(text);
      return process.cpuUsage(from).user / 1000;
    };
    cost(1 / 4);
    const few = Math.min(cost(1 / 4), cost(1 / 4));
    // (on any machine: four times as much takes about four times as long, and sixteen where each place is held against all the others)
    expect(Math.min(cost(1), cost(1)) / few).toBeLessThan(8);
  }, 120_000);
});

describe("a private place makes a name private, a repository or a folder only one entry", () => {
  type Apart = { private?: number; skipped?: number; kept?: Set<string>; shown?: Set<string>; holds?: Set<string>; folders?: Set<string>; mirror?: number; bounds?: string[]; names?: string[]; unsure?: number; told?: boolean };
  const look = (file: string, text: string, given: object = {}) => {
    const apart: Apart = { ...given };
    const list = readLock(file, text, null, apart).map((x: C) => x.name).sort();
    return { list, apart, kept: [...(apart.kept ?? [])].sort() };
  };
  const uv = (source: string) => `[[package]]\nname = "crates"\nversion = "1.0"\nsource = { ${source} }\n`;
  const poetry = (type: string) => `[[package]]\nname = "crates"\nversion = "1.0"\n\n[package.source]\ntype = "${type}"\nurl = "https://pypi.pears.example/simple"\n`;
  const npm = (resolved: string) => JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "node_modules/crates": { version: "1.0.0", resolved } } });
  const pnpm = (resolution: string) => `lockfileVersion: '9.0'\npackages:\n\n  crates@1.0.0:\n    resolution: {${resolution}}\n`;
  const yarn = (resolved: string) => `crates@^1.0.0:\n  version "1.0.0"\n  resolved "${resolved}"\n`;
  it.each<[string, string, string]>([
    ["uv.lock", uv('git = "https://github.com/crates/crates?rev=1#1"'), uv('registry = "https://pypi.pears.example/simple"')],
    ["uv.lock", uv('path = "../crates"'), uv('registry = "https://pypi.pears.example/simple"')],
    ["poetry.lock", poetry("git"), poetry("legacy")],
    ["poetry.lock", poetry("directory"), poetry("legacy")],
    ["package-lock.json", npm("git+ssh://git@github.com/crates/crates.git#1"), npm("https://npm.pears.example/crates/-/crates-1.0.0.tgz")],
    ["package-lock.json", npm("file:vendor/crates.tgz"), npm("https://npm.pears.example/crates/-/crates-1.0.0.tgz")],
    ["package-lock.json", npm("https://codeload.github.com/crates/crates/tar.gz/1"), npm("https://npm.pkg.github.com/download/crates/1.0.0/1")],
    ["pnpm-lock.yaml", pnpm("commit: 1, repo: https://github.com/crates/crates.git, type: git"), pnpm("integrity: x, tarball: https://npm.pears.example/crates.tgz")],
    ["yarn.lock", yarn("git+https://github.com/crates/crates.git#1"), yarn("https://npm.pears.example/crates.tgz#1")],
  ])("%s: %j", (file, own, registry) => {
    // neither is looked up; only the second says something of the name in the project's other lists
    expect([look(file, own).list, look(file, own).apart.private, look(file, own).kept]).toEqual([[], 1, []]);
    expect([look(file, registry).list, look(file, registry).apart.private, look(file, registry).kept]).toEqual([[], 1, ["crates"]]);
  });
  it("a name everybody knows is not made private by a copy of a registry", () => {
    const text = `[[package]]\nname = "jinja2"\nversion = "3.1.0"\nsource = { registry = "https://pypi.pears.example/simple" }\n`;
    expect([look("uv.lock", text).list, look("uv.lock", text).kept]).toEqual([[], []]);
  });
  it("counts what comes from a copy of npm's registry, and says which names the public one has", () => {
    const at = (name: string, host: string) => [`node_modules/${name}`, { version: "1.0.0", resolved: `https://${host}/${name}/-/x-1.0.0.tgz` }] as const;
    const { list, apart } = look("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages: Object.fromEntries([["", {}], at("plums", "registry.npmjs.org"), at("pears", "npm.pears.example"), at("crates", "npm.pears.example")]) }));
    expect([list, apart.mirror, [...apart.shown!]]).toEqual([["plums"], 2, ["plums"]]);
    // a scope of somebody's own is no copy
    expect(look("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages: Object.fromEntries([["", {}], at("@pears/a", "npm.pears.example"), at("@pears/b", "npm.pears.example")]) })).apart.mirror ?? 0).toBe(0);
  });
  it("a registry a build names holds a scope back, unless the lockfile has it from the public one", () => {
    const text = (extra = "") => `lockfileVersion: '9.0'\npackages:\n\n  '@pears/pay@1.0.0':\n    resolution: {integrity: x${extra}}\n\n  plums@1.0.0:\n    resolution: {integrity: x}\n`;
    const own = (word: string, extra?: string) => look("pnpm-lock.yaml", text(extra), { elsewhere: new Set([word]) }).list;
    expect([own("@pears"), own("~@pears"), own("*"), own("~*"), own("~@")]).toEqual([["plums"], ["plums"], [], [], ["plums"]]);
    expect([own("~@pears", ", tarball: https://registry.npmjs.org/@pears/pay/-/pay-1.0.0.tgz"), own("@crates")]).toEqual([["@pears/pay", "plums"], ["@pears/pay", "plums"]]);
  });
  it("a scope that everybody knows is looked up where the private ones are not told, and any other is held and counted apart", () => {
    const text = (scope: string) => `lockfileVersion: '9.0'\npackages:\n\n  '${scope}/pay@1.0.0':\n    resolution: {integrity: x}\n`;
    const given = () => ({ elsewhere: new Set(["~@"]) });
    for (const scope of ["@modelcontextprotocol", "@floating-ui", "@langchain", "@firebase", "@azure", "@hapi", "@strapi", "@sanity", "@aws-amplify"]) expect(look("pnpm-lock.yaml", text(scope), given()).list, scope).toEqual([`${scope}/pay`]);
    const own = look("pnpm-lock.yaml", text("@pears"), given());
    expect([own.list, own.apart.unsure, own.apart.private ?? 0]).toEqual([[], 1, 0]);
  });
  it("says every name a lockfile holds, and the folders it speaks for", () => {
    const { apart } = look("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "apps/web": { name: "web" }, "node_modules/web": { link: true, resolved: "apps/web" }, "node_modules/plums": { version: "1.0.0" }, "node_modules/pears": { version: "1.0.0", resolved: "git+https://github.com/a/b.git#1" } } }));
    expect(["plums", "pears", "web"].every((n) => apart.holds!.has(n))).toBe(true);
    expect([...apart.folders!].sort()).toEqual(["", "apps/web"]);
    const gems = look("Gemfile.lock", "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.1.3)\n\nDEPENDENCIES\n  rails\n");
    expect([...gems.apart.holds!]).toEqual(["rails"]);
  });
  it("of what is asked about anyway it says that it was left out here and has been told", () => {
    const text = (host: string) => JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "node_modules/pears": { version: "1.0.0", resolved: `https://${host}/pears/-/pears-1.0.0.tgz` } } });
    const of = (host: string, ...asked: string[]) => {
      const { list, apart } = look("package-lock.json", text(host), { asked: new Set(asked) });
      return [list, apart.private ?? 0, !!apart.told];
    };
    expect([of("npm.pears.example", "npm|pears"), of("npm.pears.example"), of("registry.npmjs.org", "npm|pears")]).toEqual([[[], 1, true], [[], 1, false], [["pears"], 0, false]]);
  });
  it("two people's changes that nobody put together are not a whole list", () => {
    const text = "lockfileVersion: '9.0'\npackages:\n\n  plums@1.0.0:\n    resolution: {integrity: x}\n";
    expect([look("pnpm-lock.yaml", text).apart.skipped ?? 0, look("pnpm-lock.yaml", `${text}<<<<<<< HEAD\n=======\n>>>>>>> pears\n`).apart.skipped]).toEqual([0, 1]);
  });
  it("a list for pip: what it takes in, how, and what is no entry", () => {
    const { list, apart } = look("requirements.txt", "-r base.txt\n--requirement=more.txt\n-c constraints.txt\n-e .\n.[dev]\nplums==1.0.0\n");
    expect([list, apart.names, apart.bounds, apart.skipped ?? 0]).toEqual([["plums"], ["base.txt", "more.txt"], ["constraints.txt"], 0]);
  });
  it("modules of Go: the owner's own on any host, and what GOPRIVATE names", () => {
    const mod = "module shop\n\ngo 1.22\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.1\n\tgitlab.com/pears/pay v1.2.0\n\tgithub.com/plums/lib v1.0.0\n)\n";
    const own = (modules: string[], owner?: string) => look("go.mod", mod, { modules, owner }).list;
    expect(own([])).toEqual(["github.com/gin-gonic/gin", "github.com/plums/lib", "gitlab.com/pears/pay"]);
    expect(own(["gitlab.com/pears"])).toEqual(["github.com/gin-gonic/gin", "github.com/plums/lib"]);
    // (another one's of the same name on another host is another one's)
    expect(own(["github.com/pears"])).toHaveLength(3);
    expect(own(["github.com/plums/*"])).toEqual(["github.com/gin-gonic/gin", "gitlab.com/pears/pay"]);
    expect(own([], "plums")).toEqual(["github.com/gin-gonic/gin", "gitlab.com/pears/pay"]);
    // private ones that are not told: only what everybody knows is looked up, and it is said that the others may be public
    expect(own(["\0"])).toEqual(["github.com/gin-gonic/gin"]);
    expect([look("go.mod", mod, { modules: ["\0"] }).apart.unsure, look("go.mod", mod, { modules: ["\0"] }).apart.private ?? 0]).toEqual([2, 0]);
    // a key for all of one host says it of that host alone
    expect(own(["\0github.com"])).toEqual(["github.com/gin-gonic/gin", "gitlab.com/pears/pay"]);
  });
});

describe("where npm's packages and Go's modules come from, as a build or a workflow says it", () => {
  const OWN = "https://npm.pears.example/";
  const NPM = "https://registry.npmjs.org/";
  const npm = (text: string, owner: string | null = null) => [...npmPlaces(text, owner)].sort();
  it.each<[string, (at: string) => string, string[]]>([
    ["config set", (at) => `RUN pnpm config set @pears:registry ${at}\n`, ["~@pears"]],
    ["config set with =", (at) => `npm config set @pears:registry=${at}\n`, ["~@pears"]],
    ["config set of all", (at) => `npm config set registry ${at}\n`, ["~*"]],
    ["echo into .npmrc", (at) => `RUN echo "@pears:registry=${at}" >> .npmrc\n`, ["~@pears"]],
    ["setup-node", (at) => `jobs:\n  a:\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          registry-url: ${at}\n          scope: '@pears'\n`, ["~@pears"]],
    ["a variable", (at) => `ENV NPM_CONFIG_REGISTRY=${at}\n`, ["~*"]],
    ["install --registry", (at) => `RUN npm ci --registry ${at}\n`, ["~*"]],
  ])("%s: only one that is not public counts", (_, text, words) => {
    expect(npm(text(OWN))).toEqual(words);
    expect(npm(text(NPM))).toEqual([]);
  });
  it.each(["RUN npm publish --registry https://npm.pears.example/\n", "npm config set registry http://localhost:4873\n", "env: { npm_config_registry: `http://localhost:${port}` }\n", "npm_config_registry=http://127.0.0.1:$PORT npm ci\n", "RUN npm ci\n", "FROM registry.pears.example/node:24\n", "# npm config set @pears:registry https://npm.pears.example/\n"])("%j names none", (text) => expect(npm(text)).toEqual([]));
  it("GitHub's own registry with no scope is the owner's", () => {
    const text = "      - uses: actions/setup-node@v4\n        with:\n          registry-url: https://npm.pkg.github.com\n";
    expect(npm(text, "pears")).toEqual(["~@pears"]);
  });
  it.each<[string, string[]]>([
    ["env:\n  GOPRIVATE: github.com/pears/*\n", ["github.com/pears/*"]], ["export GOPRIVATE=github.com/pears,gitlab.com/plums\n", ["github.com/pears", "gitlab.com/plums"]], ["ENV GOPRIVATE=github.com/pears\n", ["github.com/pears"]], ["RUN go env -w GOPRIVATE=github.com/pears\n", ["github.com/pears"]],
    ["env:\n  GONOSUMDB: github.com/pears\n", ["github.com/pears"]], ["ENV GOPRIVATE=*\n", ["\0"]], ["env:\n  GOPRIVATE: ${{ vars.PEARS }}\n", ["\0"]],
    ["ENV GOPROXY=https://proxy.golang.org\n", []], ["RUN go build ./...\n", []], ["# GOPRIVATE=github.com/pears\n", []],
  ])("%j: %j", (text, want) => expect([...goPlaces(text)].sort()).toEqual(want));
  // (what is handed in says that some scopes are private and not which: "~@"; beside each, the same where nothing is private)
  it.each<[string, string, string[], string, string[]?]>([
    ["an .npmrc that is a secret of the build", "RUN --mount=type=secret,id=npmrc,target=/root/.npmrc npm ci\n", ["~@"], "RUN --mount=type=cache,target=/root/.npm npm ci\n"],
    ["the same named by its id alone", "RUN --mount=type=secret,id=npmrc npm ci\n", ["~@"], "RUN --mount=type=secret,id=database npm ci\n"],
    ["an .npmrc that is copied", "COPY package.json .npmrc ./\n", ["~@"], "COPY package.json package-lock.json ./\n"],
    ["and one that is copied only if there is one", "COPY .npmrc /root/\n", ["~@"], "COPY package.json .npmrc* ./\n"],
    ["and one that the Dockerfile writes itself", "COPY .npmrc ./\n", ["~@"], `COPY <<EOF /root/.npmrc\nregistry=${NPM}\nEOF\n`],
    ["a variable written into it", "run: echo \"$NPMRC\" > ~/.npmrc\n", ["~@"], `run: echo "registry=${NPM}" > ~/.npmrc\n`],
    ["a secret written into it", "run: echo '${{ secrets.NPMRC }}' >> .npmrc\n", ["~@"], "run: echo 'save-exact=true' >> .npmrc\n"],
    ["npm sent to a file of its own", "ENV NPM_CONFIG_USERCONFIG=/run/secrets/npmrc\n", ["~@"], "ENV NPM_CONFIG_USERCONFIG=/dev/null\n"],
    ["Azure's sign-in for npm", "steps:\n  - task: npmAuthenticate@0\n", ["~@"], "steps:\n  - task: NodeTool@0\n"],
    ["Azure's feed", "    inputs:\n      command: ci\n      customRegistry: useFeed\n", ["~@"], "    inputs:\n      command: ci\n"],
    ["Google's settings for npm", "RUN gcloud artifacts print-settings npm --scope=@pears --repository=a >> .npmrc\n", ["~@pears"], "RUN gcloud artifacts print-settings gradle --repository=a\n"],
    ["a scope that is a variable", 'RUN echo "@${CI_PROJECT_ROOT_NAMESPACE}:registry=https://gitlab.com/api/v4/packages/npm/" >> .npmrc\n', ["~@"], `RUN echo "@\${CI_PROJECT_ROOT_NAMESPACE}:registry=${NPM}" >> .npmrc\n`],
    ["yarn's scopes in one line", `RUN yarn config set npmScopes --json '{"pears":{"npmRegistryServer":"${OWN}"}}'\n`, ["~@pears"], `RUN yarn config set npmScopes --json '{"pears":{"npmRegistryServer":"${NPM}"}}'\n`],
    ["yarn's scope by its name", `RUN yarn config set npmScopes.pears.npmRegistryServer ${OWN}\n`, ["~@pears"], `RUN yarn config set npmScopes.pears.npmRegistryServer ${NPM}\n`],
  ])("%s", (_, own, words, open) => expect([npm(own), npm(open)]).toEqual([words, []]));
  it("a registry whose scopes are not told is set apart where somebody asks, with its host", () => {
    const more = () => ({ ties: new Set<string>(), loose: new Map<string, [string, string | null]>() });
    const node = more();
    expect([...npmPlaces(`      - uses: actions/setup-node@v4\n        with:\n          registry-url: ${OWN}\n`, null, node)]).toEqual([]);
    expect([...node.loose.values()]).toEqual([["~*", "npm.pears.example"]]);
    const tied = more();
    expect([...npmPlaces(`RUN npm config set @pears:registry ${OWN}\n`, null, tied)]).toEqual(["~@pears"]);
    expect([[...tied.ties], tied.loose.size]).toEqual([["npm.pears.example"], 0]);
    const bot = more();
    dependabotPlaces(`version: 2\nregistries:\n  own:\n    type: npm-registry\n    url: ${OWN}\nupdates: []\n`, null, bot);
    expect([...bot.loose.values()]).toEqual([["~@", "npm.pears.example"]]);
  });
  it.each<[string, string, string[], string]>([
    ["a key for all of a host", 'RUN git config --global url."https://${GH_TOKEN}@github.com/".insteadOf "https://github.com/"\n', ["\0github.com"], 'RUN git config --global url."https://github.com/".insteadOf "git@github.com:"\n'],
    ["ssh for all of a host", 'RUN git config --global url."git@github.com:".insteadOf https://github.com/\n', ["\0github.com"], 'RUN git config --global url."https://github.com/".insteadOf "ssh://git@github.com/"\n'],
    ["the same as git writes it", '[url "https://ci@gitlab.com/"]\n\tinsteadOf = https://gitlab.com/\n', ["\0gitlab.com"], '[url "https://gitlab.com/"]\n\tinsteadOf = git://gitlab.com/\n'],
    ["a key for one owner", 'RUN git config --global url."https://${GH_TOKEN}@github.com/pears/".insteadOf "https://github.com/pears/"\n', ["github.com/pears"], "RUN git config --global user.name ci\n"],
    ["a sign-in of .netrc", 'RUN echo "machine github.com login ci password $GH_TOKEN" > ~/.netrc\n', ["\0github.com"], 'RUN echo "machine api.pears.example login ci password $API_TOKEN" > ~/.netrc\n'],
    ["a proxy of the company's", "ENV GOPROXY=https://goproxy.pears.example,direct\n", ["\0"], "ENV GOPROXY=https://goproxy.cn,https://proxy.golang.org,direct\n"],
    ["a proxy that is a secret", "env:\n  GOPROXY: ${{ secrets.GOPROXY }}\n", ["\0"], "ARG GOPROXY\nENV GOPROXY=$GOPROXY\n"],
  ])("Go's modules: %s", (_, own, words, open) => expect([[...goPlaces(own)], [...goPlaces(open)]]).toEqual([words, []]));
  it("more private places than a project has are taken for not told", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `GOPRIVATE=github.com/pears${i}/*`).join("\n");
    expect([[...goPlaces(many(5000))], goPlaces(many(20)).size]).toEqual([["\0"], 20]);
    const scopes = (n: number) => Array.from({ length: n }, (_, i) => `RUN npm config set @pears${i}:registry ${OWN}`).join("\n");
    expect([npmPlaces(scopes(5000)).has("~@"), npmPlaces(scopes(20)).has("~@")]).toEqual([true, false]);
  });
  it("renovate.json says of what kind a registry is", () => {
    const at = (url: string, beside = "") => renovatePlaces(`{ "packageRules": [{ ${beside} "registryUrls": ["${url}"] }] }`);
    expect([at("https://pypi.pears.example/simple").pip, at("https://pypi.pears.example/simple").hosts, at("https://pypi.org/simple").pip]).toEqual([true, ["pypi.pears.example"], false]);
    expect([[...at(OWN).npm], [...at(OWN, '"matchPackageNames": ["@pears/**"],').npm], [...at(NPM).npm]]).toEqual([["~@"], ["~@pears"], []]);
    const chart = at("https://charts.pears.example", '"matchDatasources": ["helm"],');
    expect([chart.pip, chart.npm.size]).toEqual([false, 0]);
  });
  it("dependabot.yml names them all", () => {
    const at = (type: string, url: string) => dependabotPlaces(`version: 2\nregistries:\n  crates:\n    type: ${type}\n    url: ${url}\n    username: ci\nupdates:\n  - package-ecosystem: pip\n    directory: /\n    registries: [crates]\n`, "pears");
    expect([at("python-index", "https://pypi.pears.example/simple").pip, at("python-index", "https://pypi.org/simple").pip]).toEqual([true, false]);
    expect(at("python-index", "https://pypi.pears.example/simple").hosts).toEqual(["pypi.pears.example"]);
    expect([at("npm-registry", OWN).npm.size > 0, at("npm-registry", NPM).npm.size]).toEqual([true, 0]);
    expect([at("docker-registry", OWN).pip, at("docker-registry", OWN).npm.size, at("docker-registry", OWN).go]).toEqual([false, 0, false]);
  });
  it("takes no time over a file made to be long", () => {
    const from = performance.now();
    // (more ways to be slow than one: a machine under load has time for all of them)
    for (const unit of ["npm config set ", "@a:registry ", "GOPRIVATE=", "GOPRIVATE=$A ", "registries:\n", "  a:\n    type: npm-registry\n", "registry-url: ", "scope: ", "--registry ", "echo \"", "insteadOf ", " ", "COPY .npmrc", "COPY a ", "[url \"@", "url.@ insteadOf https://a ", "machine a.b login ", "GOPROXY=https://a,", "npmScopes {a:{", "@$A:registry=", 'registryUrls: ["https://a/", ', "A=$A\n", "GOPRIVATE=$A\nA=$B\n"]) for (const f of [npmPlaces, goPlaces, dependabotPlaces, renovatePlaces, pipIndexes]) f(unit.repeat(Math.ceil(300_000 / unit.length)), "pears");
    expect(performance.now() - from).toBeLessThan(6000);
  });
});
