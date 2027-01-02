// The real-browser check of `genclass flake` (not in vitest's run: it needs Chromium and the built packages). It makes
// tiny Playwright projects in temporary folders that name GenClass nowhere: a config whose web server is the search
// page of @genclass/playwright's own end-to-end check (packages/playwright/test/e2e/server.mjs: a buggy page where a
// slower older answer can land over newer results, and the fixed page that keeps only the latest), and ordinary tests.
// Their node_modules link the built @genclass/runtime and @genclass/playwright of this checkout and this checkout's
// @playwright/test. It runs the built command, `genclass flake --json`, in each, and requires:
//
// 1. A spec with four tests:
//   - the buggy page's test (it asserts the results of the last query): racy, failing on at least one seed with
//     `overwrote-newer` on GET /api/search seen on a failing seed, and passing in the natural order;
//   - the fixed page's same test: passed on every run, with no race seen on any run; and no race seen on any run
//     of the three tests on the fixed page (the false reports on the correct variant: counted, printed and
//     required to be 0);
//   - a test on the fixed page that fails on its third repeat only (a flake planted by the repeat index, which stands
//     for an ordinary flaky test: timing, isolation): flaky, failing on seed 3 only, with no race seen there;
//   - a test that asserts what the page never shows: broken;
//   - then the replay command the run printed for the racy test: run as it is, it fails again on that seed with the
//     same race (the seed reproduces the order); and a replay of a failing seed of 2 or more, which checks that a
//     seed is its run's base plus the repeat index (skipped, and said, when no such seed failed).
// 2. What GenClass cannot check is never "passed", nor said to have no race: the fixed page with GenClass switched off
//    in its address, and a test of the API that opens no page, both pass every time and are unchecked, with why; the
//    buggy page with GenClass switched off, whose race is real, is flaky with no failing run checked, never "likely the
//    test".
// 3. The tests Playwright never gets to, which only our reporter's last lines tell of: behind a setup project that
//    fails on the seeds (the test ran in the natural order only: not passed, exit code 1), and after the first failure
//    of a run with -x (the test never ran, and is counted as that).
// The projects have nothing in common, so they run at the same time; each runs its own tests one at a time. It prints
// the verdicts and the numbers (the RESULT lines). Nothing in the fixture is tuned to GenClass: the tests are what a
// project has. Not in CI (it needs Chromium); its numbers are in docs/runtime/RESULTS.md section 32.
//
// Usage: npm run build -w @genclass/runtime && npm run build -w @genclass/playwright && npm run build -w genclass
//        node packages/cli/test/e2e/flake.e2e.mjs [--runs N] [--keep]

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../../..");
const cli = join(repo, "packages/cli/bin/genclass.mjs");
const server = join(repo, "packages/playwright/test/e2e/server.mjs");
const argv = process.argv.slice(2);
const runs = argv.includes("--runs") ? Number(argv[argv.indexOf("--runs") + 1]) : 5;
const keep = argv.includes("--keep");
/** The longest one command may take (two runs of four tests, a browser start, a web server start each). */
const LIMIT_MS = 300_000;

for (const need of [join(repo, "packages/runtime/dist/genclass.global.js"), join(repo, "packages/playwright/dist/run.js"), join(repo, "packages/cli/dist/genclass.mjs"), join(repo, "node_modules/@playwright/test/package.json")]) {
  if (!existsSync(need)) {
    console.error(`flake e2e: ${need} is missing. Build first: npm run build -w @genclass/runtime && npm run build -w @genclass/playwright && npm run build -w genclass`);
    process.exit(2);
  }
}

const freePort = () =>
  new Promise((done, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

const CONFIG = (port, projects = '[{ name: "chromium" }]') => `// A Playwright project as a repository has it: nothing here names GenClass.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: /.*\\.spec\\.ts/,
  workers: 1,
  timeout: 30_000,
  globalTimeout: 240_000,
  reporter: [["list"]],
  projects: ${projects},
  webServer: { command: ${JSON.stringify(`node ${JSON.stringify(server)} ${port}`)}, url: "http://127.0.0.1:${port}/", reuseExistingServer: false, timeout: 30_000 },
  use: { baseURL: "http://127.0.0.1:${port}", headless: true },
});
`;

const SEARCH = `import { expect, test } from "@playwright/test";

async function searchFor(page, path, query) {
  let answered = 0;
  page.on("requestfinished", (r) => {
    if (new URL(r.url()).pathname === "/api/search") answered++;
  });
  await page.goto(path);
  await page.getByLabel("Search").pressSequentially(query, { delay: 80 });
  await expect.poll(() => answered, { timeout: 15_000 }).toBe(query.length);
}
`;

const SPEC = `// Four ordinary tests of a search page.
${SEARCH}
test.describe("search", () => {
  test("buggy page shows the results of the last query", async ({ page }) => {
    await searchFor(page, "/", "react");
    await expect(page.locator("#for")).toHaveText("Results for react", { timeout: 1500 });
  });

  test("fixed page shows the results of the last query", async ({ page }) => {
    await searchFor(page, "/?fixed=1", "react");
    await expect(page.locator("#for")).toHaveText("Results for react", { timeout: 1500 });
  });

  test("fixed page, a flaky check", async ({ page }) => {
    await searchFor(page, "/?fixed=1", "vue");
    // stands for an ordinary flake (timing, isolation): it fails on the third repeat, whatever the network did
    expect(test.info().repeatEachIndex === 2 ? "flaked" : "ok").toBe("ok");
  });

  test("shows a heading it never shows", async ({ page }) => {
    await page.goto("/?fixed=1");
    await expect(page.locator("#for")).toHaveText("Results for nothing", { timeout: 500 });
  });
});
`;

/** Three tests GenClass cannot check: its own off switch in the page's address, and no page at all. */
const UNCHECKED = `${SEARCH}
test("fixed page with GenClass switched off", async ({ page }) => {
  await searchFor(page, "/?fixed=1&genclass=off", "vue");
  await expect(page.locator("#for")).toHaveText("Results for vue", { timeout: 1500 });
});

test("buggy page with GenClass switched off", async ({ page }) => {
  await searchFor(page, "/?genclass=off", "react");
  await expect(page.locator("#for")).toHaveText("Results for react", { timeout: 1500 });
});

test("the search API answers", async ({ request }) => {
  expect((await request.get("/api/search?q=vue")).ok()).toBe(true);
});
`;

/** A project whose setup fails whenever responses are held, and one test behind it. */
const SETUP = `// Stands for a sign-in that breaks when responses come late: it fails on every seed.
import { expect, test } from "@playwright/test";

test("signs in", async ({ page }) => {
  await page.goto("/?fixed=1");
  expect(process.env.GENCLASS_CHAOS).not.toBe("on");
});
`;
const BEHIND = `${SEARCH}
test("shows the results of the last query", async ({ page }) => {
  await searchFor(page, "/?fixed=1", "vue");
  await expect(page.locator("#for")).toHaveText("Results for vue", { timeout: 1500 });
});
`;

/** Two tests, of which -x runs only the first. */
const STOPPED = `import { expect, test } from "@playwright/test";

test("adds up", () => {
  expect(1 + 1).toBe(3);
});

test("comes after it", () => {
  expect(1 + 1).toBe(2);
});
`;

function runCli(args, cwd) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [cli, "flake", ...args], { cwd, env: { ...process.env, GENCLASS_NO_INSTALL: "1", CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    }, LIMIT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out, err });
    });
  });
}

const made = [];
/** A project in a folder of its own: its config (`projects`: Playwright's, as source) on a free port, and its files. */
async function project(files, projects) {
  const dir = mkdtempSync(join(tmpdir(), "genclass-flake-e2e-"));
  made.push(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "flake-fixture", private: true, type: "module" }, null, 2));
  writeFileSync(join(dir, "playwright.config.ts"), CONFIG(await freePort(), projects));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  mkdirSync(join(dir, "node_modules", "@genclass"), { recursive: true });
  mkdirSync(join(dir, "node_modules", "@playwright"), { recursive: true });
  symlinkSync(join(repo, "packages/playwright"), join(dir, "node_modules/@genclass/playwright"), "dir");
  symlinkSync(join(repo, "packages/runtime"), join(dir, "node_modules/@genclass/runtime"), "dir");
  symlinkSync(join(repo, "node_modules/@playwright/test"), join(dir, "node_modules/@playwright/test"), "dir");
  return dir;
}

/** The JSON a `genclass flake --json` run printed; throws with the end of its stderr when there is none. */
function answerOf(r) {
  try {
    return JSON.parse(r.out);
  } catch {
    console.error(r.err.slice(-4000));
    throw new Error(`genclass flake --json did not print JSON (exit ${r.code})`);
  }
}

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};
/** `genclass flake <args> --json` in a project of its own: { code, j, secs, dir }. */
async function flakeIn(files, args, projects) {
  const dir = await project(files, projects);
  const t0 = Date.now();
  const r = await runCli([...args, "--json"], dir);
  return { code: r.code, j: answerOf(r), secs: ((Date.now() - t0) / 1000).toFixed(1), dir };
}
const shown = (j) => {
  for (const t of j.tests) console.log(`  ${t.verdict.padEnd(9)} ${t.file}:${t.line} ${t.test}: failed seeds [${t.failed_seeds}], natural ${t.natural}, races ${t.races.map((g) => `${g.kind} ${g.op} on failing seeds [${g.failing_seeds}] passing [${g.passing_seeds}]`).join("; ") || "none"}`);
};
const racesOf = (t) => t?.races.map((g) => `${g.kind} ${g.op}`).join("; ") || "none";

try {
  const N = ["--runs", String(runs)];
  const [main, off, behind, stopped] = await Promise.all([
    flakeIn({ "search.spec.ts": SPEC }, N),
    flakeIn({ "unchecked.spec.ts": UNCHECKED }, N),
    flakeIn({ "sign-in.setup.ts": SETUP, "search.spec.ts": BEHIND }, ["--runs", "2"], '[{ name: "setup", testMatch: /sign-in\\.setup\\.ts/ }, { name: "chromium", dependencies: ["setup"] }]'),
    flakeIn({ "sum.spec.ts": STOPPED }, ["-x", "--runs", "2"]),
  ]);

  // 1. racy, passed, flaky, broken
  const { j } = main;
  console.log(`genclass flake --json --runs ${runs}: exit ${main.code} in ${main.secs} s; ${j.totals?.tests} tests: ${JSON.stringify(j.totals)}`);
  shown(j);
  const by = (title) => j.tests.find((t) => t.test === `search › ${title}`);
  const buggy = by("buggy page shows the results of the last query");
  const fixed = by("fixed page shows the results of the last query");
  const flaky = by("fixed page, a flaky check");
  const broken = by("shows a heading it never shows");
  check(main.code === 1 && j.ok === false, "exit code 1 (a test did not pass every time)");
  check(j.runs?.natural === true && j.runs.seeds.length === runs, `the natural order and ${runs} seeds`);
  check(j.checked === true && j.tests.every((t) => t.checked), "GenClass checked every run of every test");
  check(buggy?.verdict === "racy", "the buggy page's test is racy");
  check(buggy?.natural === "passed", "it passed in the natural order");
  check(!!buggy?.races.some((g) => g.kind === "overwrote-newer" && g.op === "GET /api/search" && g.failing_seeds.length > 0), "with overwrote-newer on GET /api/search on a failing seed");
  check(fixed?.verdict === "passed", "the fixed page's test passed every time");
  check(!!fixed && fixed.races.length === 0 && fixed.also_seen.length === 0 && fixed.runs.every((r) => r.races.length === 0), "no race seen on any run of the fixed page's same test");
  // every run of every test on the fixed page (the correct variant): the false reports, counted and required to be 0
  const onFixed = [fixed, flaky, broken].filter(Boolean);
  const fixedRuns = onFixed.flatMap((t) => t.runs);
  const falseReports = fixedRuns.filter((r) => r.races.length).length + onFixed.reduce((n, t) => n + t.races.length + t.also_seen.length, 0);
  console.log(`RESULT fixed page: ${onFixed.length} tests, ${fixedRuns.length} runs, ${fixedRuns.filter((r) => r.coverage === "checked").length} checked in full, ${falseReports} with a race seen (false reports on the correct variant)`);
  const buggyFailing = (buggy?.runs ?? []).filter((r) => !r.ok);
  console.log(`RESULT buggy page: ${buggy?.verdict}, ${buggyFailing.length} of ${(buggy?.runs ?? []).length} runs failed, ${buggyFailing.filter((r) => r.races.length).length} of them with the race seen; failing seeds [${buggy?.failed_seeds}]`);
  check(onFixed.length === 3 && fixedRuns.length === 3 * (runs + 1) && falseReports === 0, `no race seen on any of the ${fixedRuns.length} runs of the three fixed-page tests (false reports on the correct variant: 0)`);
  check(flaky?.verdict === "flaky" && JSON.stringify(flaky.failed_seeds) === "[3]" && flaky.checked_failing_runs === 1, "the planted flake is flaky: seed 3 only, checked, no race");
  check(broken?.verdict === "broken", "the test that asserts what the page never shows is broken");
  check(typeof j.replay === "string" && /^(npx )?genclass flake search\.spec\.ts:\d+ /.test(j.replay) && / --seed \d+$/.test(j.replay), `one replay command: ${j.replay}`);
  check(typeof j.prompt === "string" && /Reproduce: (npx )?genclass flake /.test(j.prompt), "a prompt for the coding agent");

  // 2. what GenClass could not check
  console.log(`genclass flake on what GenClass cannot check: exit ${off.code} in ${off.secs} s: ${JSON.stringify(off.j.totals)}`);
  shown(off.j);
  const un = (title) => off.j.tests.find((t) => t.test === title);
  for (const [t, coverage, why, what] of [
    [un("fixed page with GenClass switched off"), "none", /^GenClass is switched off in the page /, "a page with GenClass switched off"],
    [un("the search API answers"), "no-file", /^there is no race file for it /, "a test that opens no page"],
  ]) {
    const [g, ...more] = t?.unchecked ?? [];
    check(t?.verdict === "unchecked" && !t.checked && !more.length && g?.coverage === coverage && why.test(g.why) && g.natural && g.seeds.length === runs && t.runs.every((r) => r.ok), `${what} passes every time and is unchecked on every run: ${g?.why}`);
  }
  const buggyOff = un("buggy page with GenClass switched off");
  check(buggyOff?.verdict === "flaky" && !buggyOff.races.length && buggyOff.checked_failing_runs === 0, `the buggy page with GenClass switched off fails on seeds [${buggyOff?.failed_seeds}], and none of those runs is said to be checked`);
  check(off.j.checked === false && off.j.totals.passed === 0, "nothing there is listed as passed");
  check(/^Flaky, and a race is not ruled out/m.test(off.j.prompt ?? "") && !/likely the test itself/.test(off.j.prompt ?? ""), "the prompt says a race is not ruled out, and does not blame the test");
  console.log(`RESULT not checked: ${off.j.tests.filter((t) => !t.checked).length} of ${off.j.tests.length} tests, ${off.j.tests.flatMap((t) => t.runs).filter((r) => r.coverage !== "checked").length} runs; ${off.j.totals.passed} listed as passed, ${off.j.tests.filter((t) => t.verdict === "flaky" && t.checked_failing_runs === t.runs.filter((r) => !r.ok).length).length} as flaky with every failing run checked`);

  // 3. the tests Playwright never got to
  const signIn = behind.j.tests.find((t) => t.test === "signs in");
  const shows = behind.j.tests.find((t) => t.test === "shows the results of the last query");
  console.log(`RESULT a setup that fails on the seeds: exit ${behind.code}: ${JSON.stringify(behind.j.totals)}; behind it: ${shows?.verdict}, ${JSON.stringify(shows?.unchecked)}`);
  check(signIn?.verdict === "flaky" && signIn.natural === "passed", "the setup passes in the natural order and fails on the seeds");
  check(behind.code === 1 && behind.j.ok === false && behind.j.totals.passed === 0 && shows?.verdict === "unchecked" && shows.natural === "passed" && JSON.stringify(shows.unchecked.map((g) => [g.coverage, g.seeds, g.natural])) === '[["not-run",[1,2],false]]', "the test behind it did not run on the seeds, is not listed as passed, and the exit code is 1");
  console.log(`RESULT a run stopped at its first failure: exit ${stopped.code}: ${JSON.stringify(stopped.j.totals)}, ${stopped.j.never_ran} never ran`);
  check(stopped.code === 1 && stopped.j.tests.length === 1 && stopped.j.tests[0].verdict === "broken" && stopped.j.never_ran === 1, "with -x, the test after the failing one is counted as never run");

  // the replay of the racy test, as printed (its words after "npx genclass flake"), and of a failing seed of 2 or more
  // (the seed a run reports is its base plus Playwright's repeat index, and --seed N must hold the requests that run
  // held: a replay of seed 1 alone never tells the two apart), each in a copy of the project
  const words = (buggy?.replay ?? "").replace(/^(npx )?genclass flake /, "").split(" ").filter(Boolean);
  const printed = Number(words.at(-1));
  const later = buggy?.races.flatMap((g) => g.failing_seeds).find((s) => s >= 2);
  const replays = await Promise.all([words.length ? printed : undefined, later].map((seed) => (seed === undefined ? null : flakeIn({ "search.spec.ts": SPEC }, [...words.slice(0, -1), String(seed)]))));
  for (const [i, seed] of [printed, later].entries()) {
    const r = replays[i];
    if (!r) {
      console.log(`skip no failing seed of 2 or more with the race on this run (failing seeds [${buggy?.failed_seeds}]): the later-seed replay was not made`);
      continue;
    }
    const t = r.j.tests[0];
    console.log(`RESULT replay of seed ${seed}: exit ${r.code} in ${r.secs} s: ${t?.verdict}, failed seeds [${t?.failed_seeds}], races ${racesOf(t)}`);
    check(r.j.tests.length === 1 && t.verdict === "racy" && JSON.stringify(t.failed_seeds) === `[${seed}]` && t.races.some((g) => g.kind === "overwrote-newer"), `the replay of seed ${seed}${i ? "" : ", as printed,"} fails again with the same race`);
  }
} catch (e) {
  failures.push(String(e?.message ?? e));
  console.error(`FAIL ${e?.message ?? e}`);
} finally {
  for (const dir of made) {
    if (keep) console.log(`kept ${dir}`);
    else rmSync(dir, { recursive: true, force: true });
  }
}
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
