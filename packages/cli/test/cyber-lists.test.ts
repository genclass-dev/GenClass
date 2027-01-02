// What `genclass cyber` could not look up is named, never passed over in silence (src/cyber/lists.mjs).
import { describe, expect, it } from "vitest";
import { listsNotRead, namedInBuild, usesNoList } from "../src/cyber/lists.mjs";

const told = (files: Record<string, string>) => listsNotRead(Object.keys(files), (p: string) => files[p] ?? null);
const CSPROJ = '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <ItemGroup>\n    <PackageReference Include="Newtonsoft.Json" Version="12.0.1" />\n  </ItemGroup>\n</Project>\n';

describe("genclass cyber: lists of packages that could not be looked up", () => {
  it(".NET's lists, in the project file, in one for all projects, and the old one", () => {
    expect(told({ "package-lock.json": "{}", "api/Api.csproj": CSPROJ }).other).toEqual(["api/Api.csproj"]);
    expect(told({ "Directory.Packages.props": '<Project><ItemGroup><PackageVersion Include="A" Version="1.0.0" /></ItemGroup></Project>', "old/packages.config": "<packages/>" }).other).toEqual(["Directory.Packages.props", "old/packages.config"]);
    // a project file that names no package, and one whose lockfile is named already
    expect(told({ "api/Api.csproj": "<Project/>" })).toEqual({ other: [], bare: [] });
    expect(told({ "api/Api.csproj": CSPROJ, "api/packages.lock.json": "{}" }).other).toEqual(["api/packages.lock.json"]);
  });

  it.each([
    ["pyproject.toml", '[project]\nname = "api"\ndependencies = [\n  "django==3.2.0",\n]\n', "uv.lock"],
    ["pyproject.toml", '[tool.poetry]\nname = "api"\n\n[tool.poetry.dependencies]\npython = "^3.12"\ndjango = "^3.2"\n', "poetry.lock"],
    ["pyproject.toml", '[project]\ndependencies = ["django"]\n', "requirements.txt"],
    ["Pipfile", '[[source]]\nurl = "https://pypi.org/simple"\n\n[packages]\ndjango = "*"\n', "requirements.txt"],
    ["composer.json", '{"require":{"php":"^8.2","laravel/framework":"^8.0"}}', "composer.lock"],
    ["Gemfile", 'source "https://rubygems.org"\n\ngem "rails", "5.2.0"\n', "Gemfile.lock"],
    ["Cargo.toml", '[package]\nname = "api"\n\n[dependencies]\ntokio = { version = "1" }\n', "Cargo.lock"],
  ])("%s with packages and no lockfile is named; with its lockfile it is not", (file, text, lock) => {
    expect(told({ "package-lock.json": "{}", [`api/${file}`]: text })).toEqual({ other: [], bare: [`api/${file}`] });
    expect(told({ [`api/${file}`]: text, [`api/${lock}`]: "" }).bare).toEqual([]);
  });

  it.each([
    ["pyproject.toml", '[build-system]\nrequires = ["hatchling"]\n\n[tool.ruff]\nline-length = 120\n'],
    ["pyproject.toml", '[tool.poetry.dependencies]\npython = "^3.12"\n\n[tool.black]\nline-length = 120\n'],
    ["pyproject.toml", '[project]\nname = "api"\ndependencies = []\n'],
    ["composer.json", '{"require":{"php":"^8.2","ext-json":"*"}}'],
    ["composer.json", "{ not json"],
    ["Gemfile", 'source "https://rubygems.org"\n# gem "rails"\n'],
    ["Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n'],
  ])("%s that names no package is nothing to miss", (file, text) => {
    expect(told({ [file]: text })).toEqual({ other: [], bare: [] });
  });

  it("a workspace has one lockfile, at its top; another folder's is not its own", () => {
    const cargo = '[dependencies]\ntokio = "1"\n';
    expect(told({ "Cargo.lock": "", "crates/a/Cargo.toml": cargo }).bare).toEqual([]);
    expect(told({ "crates/b/Cargo.lock": "", "crates/a/Cargo.toml": cargo }).bare).toEqual(["crates/a/Cargo.toml"]);
    expect(told({ "requirements/base.txt": "", "pyproject.toml": '[project]\ndependencies = ["django"]\n' }).bare).toEqual([]);
  });

  it("a file made to be long takes no time", () => {
    const started = process.hrtime.bigint();
    told({ "pyproject.toml": `[project]\n${"dependencies = [\n".repeat(60_000)}`, "Pipfile": `[packages]\n${" ".repeat(900_000)}`, "Gemfile": " ".repeat(900_000), "a.csproj": "<".repeat(900_000) });
    expect(Number(process.hrtime.bigint() - started) / 1e6).toBeLessThan(2000);
  });

  it.each<[string, string, string, string]>([
    ["setup.py", 'from setuptools import setup\nsetup(name="api", install_requires=["django==3.2.0", "crates"])\n', 'from setuptools import setup\nsetup(name="api", version="1.0")\n', "requirements.txt"],
    ["setup.py", 'REQS = [\n    "django==3.2.0",\n]\nsetup(name="api", install_requires=REQS)\n', "from setuptools import setup\nsetup()\n", "requirements.txt"],
    ["setup.cfg", "[metadata]\nname = api\n\n[options]\npackages = find:\ninstall_requires =\n    django==3.2.0\n    crates\n", "[flake8]\nmax-line-length = 100\n", "requirements.txt"],
    ["requirements.in", "django\ncrates\n", "# nothing yet\n", "requirements.txt"],
    ["environment.yml", "name: api\ndependencies:\n  - python=3.12\n  - django=3.2\n  - pip:\n    - crates==1.0.0\n", "name: api\ndependencies:\n  - python=3.12\n  - pip\n", "requirements.txt"],
    ["api.gemspec", 'Gem::Specification.new do |s|\n  s.add_dependency "rails", "~> 5.2"\nend\n', 'Gem::Specification.new do |s|\n  s.name = "api"\nend\n', "Gemfile.lock"],
    ["deno.json", '{ "imports": { "crates": "npm:crates@^1.0.0" } }', '{ "tasks": { "dev": "deno run main.ts" } }', "deno.lock"],
    ["pubspec.yaml", "name: api\ndependencies:\n  shelf: ^1.4.0\n", "name: api\nenvironment:\n  sdk: ^3.0.0\n", "pubspec.lock"],
    ["mix.exs", 'defp deps do\n  [{:phoenix, "~> 1.7"}]\nend\n', "defp deps do\n  []\nend\n", "mix.lock"],
  ])("%s names packages: said with no lockfile, and not when it names none", (file, text, none, lock) => {
    expect(told({ [`api/${file}`]: text }).bare).toEqual([`api/${file}`]);
    expect(told({ [`api/${file}`]: none }).bare).toEqual([]);
    expect(told({ [`api/${file}`]: text, [`api/${lock}`]: "" }).bare).toEqual([]);
  });
  it("a build of Scala's names them too", () => {
    expect(told({ "build.sbt": 'libraryDependencies += "org.typelevel" %% "cats-core" % "2.10.0"\n' }).bare).toEqual(["build.sbt"]);
    expect(told({ "build.sbt": 'scalaVersion := "3.4.0"\n' }).bare).toEqual([]);
  });

  describe("a list that is there and does not hold what the project names", () => {
    /** The lists named, with what each lockfile that was read holds. */
    const bare = (files: Record<string, string>, held: Record<string, string[]>) => listsNotRead(Object.keys(files), (p: string) => files[p] ?? null, (p: string) => (held[p] ? new Set(held[p]) : null)).bare;
    const PROJECT = '[project]\nname = "api"\ndependencies = ["Django>=5", "crates_pay[async]==1.0; python_version > \'3\'"]\n';
    it("is said for Python, and one that holds all of it is not", () => {
      const files = { "pyproject.toml": PROJECT, "requirements.txt": "" };
      expect(bare(files, { "requirements.txt": ["django"] })).toEqual(["pyproject.toml"]);
      expect(bare(files, { "requirements.txt": ["django", "crates-pay"] })).toEqual([]);
      // two lists beside it hold it between them
      expect(bare({ ...files, "requirements/more.txt": "" }, { "requirements.txt": ["django"], "requirements/more.txt": ["crates-pay"] })).toEqual([]);
      expect(bare({ "requirements.in": "django\ncrates-pay\n", "requirements.txt": "" }, { "requirements.txt": ["django"] })).toEqual(["requirements.in"]);
    });
    it("a list that a program makes is not told, and one that is not read is named itself", () => {
      const files = { "setup.py": 'setup(name="api", install_requires=read_reqs())\n', "requirements.txt": "" };
      expect(bare(files, { "requirements.txt": ["django"] })).toEqual([]);
      expect(listsNotRead(["pyproject.toml", "pdm.lock"], () => PROJECT)).toEqual({ other: ["pdm.lock"], bare: [] });
    });
    it("a tool of its developers' and a folder of the project's own are nothing to miss", () => {
      const dev = `${PROJECT}\n[dependency-groups]\ndev = ["ruff", "pytest"]\n`;
      expect(bare({ "pyproject.toml": dev, "requirements.txt": "" }, { "requirements.txt": ["django", "crates-pay"] })).toEqual([]);
      const own = { "pyproject.toml": '[project]\nname = "api"\ndependencies = ["django", "pears-lib"]\n', "lib/pyproject.toml": '[project]\nname = "pears_lib"\ndependencies = []\n', "uv.lock": "" };
      expect(bare(own, { "uv.lock": ["django"] })).toEqual([]);
    });
  });

  it("packages that a Dockerfile installs by name", () => {
    const named = (text: string, held: string[] = []) => namedInBuild([["Dockerfile", text]], (eco: string, name: string) => held.includes(`${eco} ${name}`)).map((x) => x.slice(0, 2));
    expect(named("FROM python:3.12\nRUN pip install --no-cache-dir flask==2.0.0 \\\n    crates_pay && rm -rf /tmp/x\n")).toEqual([["Dockerfile", ["flask", "crates-pay"]]]);
    expect(named('FROM python:3.12\nRUN ["pip", "install", "flask"]\nRUN uv pip install --system plums\n')).toEqual([["Dockerfile", ["flask", "plums"]]]);
    expect(named("FROM node:24\nRUN npm install -g @pears/serve@1.2.3\nRUN gem install sinatra -v 2.0.0\n")).toEqual([["Dockerfile", ["@pears/serve", "sinatra"]]]);
    // what a list holds, what builds the project, and what is a list, a file or a folder itself
    expect(named("FROM python:3.12\nRUN pip install flask==2.0.0\n", ["PyPI flask"])).toEqual([]);
    for (const text of ["RUN pip install --upgrade pip setuptools wheel uv\n", "RUN pip install -r requirements.txt\n", "RUN pip install --index-url https://pypi.org/simple -r requirements.txt\n", "RUN pip install . ./wheels/a.whl $PEARS\n", "RUN npm install -g pnpm corepack\n", "RUN npm ci && npm install\n", "# RUN pip install flask\n", "RUN apt-get install -y curl\n"]) expect(named(`FROM python:3.12\n${text}`), text).toEqual([]);
    expect(namedInBuild([["docs/a.md", "RUN pip install flask\n"]], () => false)).toEqual([]);
  });

  // (`flask` is named each time, so that a list which came out empty for another reason does not pass)
  it.each<[string, string]>([
    ["a comment behind it", "RUN pip install flask # the web server, by name\n"],
    ["a line of comment inside it", "RUN pip install \\\n    # what serves the pages\n    flask\n"],
    ["where its output goes", "RUN pip install flask > /tmp/pip.log 2>&1\n"],
    ["errors sent away", "RUN pip install flask 2> /dev/null\n"],
    ["the values of its options", "RUN pip install --progress-bar off --default-timeout 100 --timeout 60 --retries 5 --keyring-provider subprocess --prefix /opt flask\n"],
    ["packages that are options of another", "RUN pip install --no-binary lxml --only-binary pillow flask\n"],
    ["options with their value in them", "RUN pip install --no-binary=lxml --timeout=60 -q --no-cache-dir --upgrade flask\n"],
  ])("of a Dockerfile's command only the packages are named: %s", (_, text) => {
    expect(namedInBuild([["Dockerfile", `FROM python:3.12\n${text}`]], () => false).map((x) => x[1])).toEqual([["flask"]]);
  });
  it("npm's and gem's options are no packages either, and a version is no redirection", () => {
    const of = (text: string) => namedInBuild([["Dockerfile", `FROM node:24\n${text}`]], () => false).map((x) => x[1]);
    expect(of("RUN npm install -g --loglevel error --prefix /opt pears-serve\n")).toEqual([["pears-serve"]]);
    expect(of("RUN gem install sinatra --source https://gems.pears.example --version 2.0.0\n")).toEqual([["sinatra"]]);
    expect(of('RUN pip install "flask>=2.0" "plums<3"\n')).toEqual([["flask", "plums"]]);
    expect(of("RUN npm install -g --loglevel error pnpm\n")).toEqual([]);
  });
  it("a command whose output stands in the line is no list of names, and what it installs itself is seen", () => {
    const of = (text: string) => namedInBuild([["Dockerfile", `FROM ruby:3.3\n${text}\n`]], () => false).map((x) => x.slice(1));
    for (const text of [
      `RUN gem install bundler -v "$(grep -A 1 'BUNDLED WITH' Gemfile.lock | tail -n 1)"`, "RUN gem install bundler -v $(tail -n1 Gemfile.lock)", 'RUN gem install bundler:$(cat Gemfile.lock | tail -1 | tr -d " ")', "RUN gem install bundler:2.5.6",
      "RUN gem install bundler -v `tail -n 1 Gemfile.lock | tr -d ' '` && bundle install", `RUN npm install -g npm@$(node -p "require('./package.json').engines.npm")`, "RUN pip install $(grep gunicorn requirements.txt | tr ')' ' ')", "RUN pip install $(cat a.txt",
    ]) expect(of(text), text).toEqual([]);
    expect(of("RUN gem install bundler:$(cat v) sinatra:4.0.0 && gem install puma")).toEqual([[["sinatra", "puma"], []]]);
    expect(of('RUN gem install "sinatra" -v "$(cat v | tail -1)"; pip install "flask==$(cat w)"')).toEqual([[["sinatra", "flask"], []]]);
    expect(of("RUN echo $(pip install flask | tail -1) `gem install sinatra`")).toEqual([[["flask", "sinatra"], []]]);
    expect(of("RUN gem install https://gems.pears.example/a-1.0.gem")).toEqual([[[], ["gems.pears.example"]]]);
  });
  it("an address is told by its host, and what signs in to it by nothing", () => {
    // (made of parts, so that this file holds no key)
    const word = ["blue", "pear", "summer"].join("");
    const of = (text: string) => namedInBuild([["Dockerfile", `FROM python:3.12\n${text}`]], () => false);
    expect(of("RUN pip install https://files.pears.example/a-1.0.tar.gz flask\n")).toEqual([["Dockerfile", ["flask"], ["files.pears.example"]]]);
    expect(of(`RUN pip install git+https://ci:${word}@git.pears.example/a.git\n`)).toEqual([["Dockerfile", [], ["git.pears.example"]]]);
    for (const text of [`RUN pip install --username ci --password ${word} flask\n`, `RUN npm i -g --//npm.pears.example/:_password ${word} crates\n`, `RUN gem install crates --source https://ci:${word}@gems.pears.example\n`]) expect(JSON.stringify(of(text)), text).not.toContain(word);
  });
  it("pip and setuptools in a requirements.in are not missing: pip-compile leaves them out", () => {
    const bare = (text: string) => listsNotRead(["requirements.in", "requirements.txt"], (p: string) => (p.endsWith(".in") ? text : ""), (p: string) => (p === "requirements.txt" ? new Set(["django"]) : null)).bare;
    expect([bare("django\nsetuptools\npip\nwheel\n"), bare("django\nplums\n")]).toEqual([[], ["requirements.in"]]);
  });

  it("code that uses packages of a language none of whose lists is there", () => {
    const uses = (files: Record<string, string>, held: string[] = []) => usesNoList(Object.entries(files).filter(([p]) => /\.(?:py|php|rb|go)$/.test(p)), Object.keys(files), (p: string) => held.includes(p));
    const APP = { "app.py": "import os\nfrom flask import Flask\napp = Flask(__name__)\n" };
    expect(uses(APP)).toEqual([["app.py", "flask", "Python"]]);
    expect(uses({ ...APP, "requirements.txt": "flask==3.0.0\n" }, ["requirements.txt"])).toEqual([]);
    // (a list that is there and holds nothing says as little as none)
    expect(uses({ ...APP, "requirements.txt": "" })).toEqual([["app.py", "flask", "Python"]]);
    expect(uses({ "index.php": "<?php\nrequire __DIR__ . '/vendor/autoload.php';\n" })).toEqual([["index.php", "vendor/autoload.php", "PHP"]]);
    expect(uses({ "app.rb": "require 'sinatra'\n" })).toEqual([["app.rb", "sinatra", "Ruby"]]);
    expect(uses({ "main.go": 'package main\n\nimport "github.com/gin-gonic/gin"\n' })).toEqual([["main.go", "github.com/gin-gonic/gin", "Go"]]);
    // the language's own, the project's own of the same name, and a script for its developers
    for (const files of [{ "a.py": "import json\nimport unittest\n" }, { "a.py": "import flask\n", "flask/__init__.py": "x = 1\n" }, { "index.php": "<?php\nrequire 'lib/a.php';\n" }, { "a.rb": "require 'json'\n" }, { "main.go": 'package main\n\nimport "net/http"\n' }, { "setup.py": "import numpy\n" }] as Record<string, string>[]) expect(uses(files), JSON.stringify(files)).toEqual([]);
  });

  it("long files of every kind take no time", () => {
    const started = process.hrtime.bigint();
    const long = (unit: string) => unit.repeat(Math.ceil(400_000 / unit.length));
    told({ "setup.py": `setup(install_requires=${long("[")}`, "a/setup.py": long("install_requires=X "), "setup.cfg": `[options]\ninstall_requires =${long("\n ")}`, "requirements.in": long("a[ "), "environment.yml": `dependencies:\n${long("  - ")}`, "a.gemspec": long(".add_dependency "), "deno.json": long(': "'), "pubspec.yaml": `dependencies:${long("\n#")}`, "mix.exs": long("{ :a "), "build.sbt": long('" % '), "b/pyproject.toml": long("[tool.poetry.group.a.dependencies]\n") });
    for (const unit of ["pip install ", "pip install a && ", "gem install a ", "npm i -g ", "yarn global add ", "pip install --a ", "pip install a # ", "pip install a > ", "pip install https://a@", "npm i -g @a/", '["pip", "install", ', "\\\n", " ", "$(", "`", "$(a) ", "$(a '", "gem install $(cat a) "]) namedInBuild([["Dockerfile", long(unit)]], () => false);
    for (const [file, unit] of [["a.py", "import a\n"], ["b.php", "require "], ["c.rb", "require '"], ["d.go", '"github.com/']] as const) usesNoList([[file, long(unit)]], [file], () => false);
    expect(Number(process.hrtime.bigint() - started) / 1e6).toBeLessThan(6000);
  });
});
