// The release workflows (.github/workflows/release.yml, and release-*.yml of the other packages): their
// steps run here the way a GitHub runner runs them (`bash --noprofile --norc -eo pipefail`), with npm, npx, node's
// import check, timeout and sleep stubbed, so nothing is published or fetched.
// - "Publish with provenance": the npm dist-tag. A version older than the one its tag already names (a 0.2.x backport
//   after 0.3.0) must not move `latest` or `beta` backwards: an explicit --tag turns npm's own check off.
// - "Verify the registry signature and provenance": the step fails when `npm audit signatures` never passes.
// Needs bash (CI: ubuntu); skipped without it.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../..");
const hasBash = spawnSync("bash", ["-c", "true"]).status === 0;
const scratch = mkdtempSync(join(tmpdir(), "gc-release-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const WORKFLOWS = [
  { file: "release.yml", pkg: "@genclass/runtime", dir: "packages/runtime" },
  { file: "release-mcp.yml", pkg: "@genclass/mcp", dir: "packages/mcp" },
  { file: "release-cli.yml", pkg: "genclass", dir: "packages/cli" },
  { file: "release-playwright.yml", pkg: "@genclass/playwright", dir: "packages/playwright" },
  { file: "release-nuxt.yml", pkg: "@genclass/nuxt", dir: "packages/nuxt" },
  { file: "release-astro.yml", pkg: "@genclass/astro", dir: "packages/astro" },
  { file: "release-sv.yml", pkg: "@genclass/sv", dir: "packages/sv" },
] as const;

/** A step's `run: |` script and `working-directory`, read from the workflow file (no YAML parser: the layout is fixed). */
function step(file: string, name: string): { script: string; wd: string | null } {
  const lines = readFileSync(join(ROOT, ".github/workflows", file), "utf8").split("\n");
  const at = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  if (at < 0) throw new Error(`${file}: no step "${name}"`);
  const keys = lines[at].indexOf("-") + 2;
  const lead = (l: string) => l.length - l.trimStart().length;
  let wd: string | null = null;
  let script: string | null = null;
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() && lead(l) < keys) break;
    if (lead(l) !== keys) continue;
    if (l.trim().startsWith("working-directory:")) wd = l.trim().slice("working-directory:".length).trim();
    if (l.trim() === "run: |") {
      const body: string[] = [];
      for (i++; i < lines.length && (!lines[i].trim() || lead(lines[i]) > keys); i++) body.push(lines[i].slice(keys + 2));
      script = body.join("\n");
      i--;
    }
  }
  if (script === null) throw new Error(`${file}: step "${name}" has no run block`);
  return { script, wd };
}

let n = 0;
/** Runs a step's script with stub commands first on PATH; `npm.log` records every npm and npx call. */
function run(script: string, o: { cwd: string; version: string; tags?: string; viewFails?: string; auditFailures?: number }) {
  const dir = join(scratch, `run-${++n}`);
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(dir, "npm.log");
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub(
    "npm",
    `echo "npm $*" >> "${log}"
case "$1" in
  view) [ -n "$NPM_VIEW_FAILS" ] && { printf '{\\n  "error": {\\n    "code": "%s"\\n  }\\n}\\n' "$NPM_VIEW_FAILS"; exit 1; }; case "$*" in *dist-tags*) printf '%s\\n' "$NPM_TAGS" ;; *) echo "$NPM_VERSION" ;; esac ;;
  audit) c=$(cat "${dir}/audits" 2>/dev/null || echo 0); echo $((c + 1)) > "${dir}/audits"; [ "$c" -ge "$NPM_AUDIT_FAILURES" ] || exit 1 ;;
esac
exit 0`,
  );
  // the smoke checks after the signature check: the MCP server's initialize answer, the run command's usage line
  stub(
    "npx",
    `echo "npx $*" >> "${log}"
case "$*" in
  *genclass-mcp*) cat > /dev/null; echo '{"result":{"serverInfo":{"name":"genclass"}}}' ;;
  *genclass-playwright-run*) echo 'usage: genclass-playwright-run' ;;
  *) echo ok ;;
esac`,
  );
  // node's import of the published package (release-playwright.yml and the integrations); every other node call is the real node
  stub(
    "node",
    `if [ "$1" = "--input-type=module" ]; then
  case "$*" in
    *@genclass/nuxt*) echo "module: @genclass/nuxt genclass" ;;
    *@genclass/astro*) echo "integration: function @genclass/astro astro:config:setup" ;;
    *@genclass/sv*) echo "add-on: @genclass/sv function" ;;
    *) echo "register entry: idle" ;;
  esac
  exit 0
fi
exec "${process.execPath}" "$@"`,
  );
  stub("timeout", `shift\nexec "$@"`);
  stub("sleep", "exit 0");
  const file = join(dir, "step.sh");
  writeFileSync(file, script.replaceAll("${{ steps.pack.outputs.file }}", "package.tgz"));
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", file], {
    cwd: o.cwd,
    encoding: "utf8",
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: dir,
      RUNNER_TEMP: dir,
      GITHUB_WORKSPACE: ROOT,
      NPM_TAGS: o.tags ?? "{}",
      NPM_VERSION: o.version,
      NPM_VIEW_FAILS: o.viewFails ?? "",
      NPM_AUDIT_FAILURES: String(o.auditFailures ?? 0),
    },
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { status: r.status, out: `${r.stdout}${r.stderr}`, calls, publish: calls.find((c) => c.startsWith("npm publish")) ?? null };
}

/** The publish step of one workflow, run from a package directory whose package.json has `version`. */
function publish(file: string, version: string, tags: Record<string, string> | null, extra: { viewFails?: string } = {}) {
  const { script } = step(file, "Publish with provenance");
  const cwd = join(scratch, `pkg-${++n}`);
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ version }));
  return run(script, { cwd, version, tags: tags ? JSON.stringify(tags) : undefined, ...extra });
}

describe.skipIf(!hasBash)("release workflows: the npm dist-tag never moves backwards (Publish with provenance)", () => {
  for (const w of WORKFLOWS) {
    describe(w.file, () => {
      it("a backport older than `latest` goes to its line's tag (0.2.4 after 0.3.0: latest-0.2), and `latest` stays", () => {
        const r = publish(w.file, "0.2.4", { latest: "0.3.0", beta: "0.3.0" });
        expect(r.status, r.out).toBe(0);
        expect(r.calls).toContain(`npm view ${w.pkg} dist-tags --json --prefer-online`);
        expect(r.publish).toBe("npm publish package.tgz --provenance --access public --tag latest-0.2");
      });

      it("a newer release goes to `latest`, a prerelease to the tag named after it", () => {
        expect(publish(w.file, "0.3.1", { latest: "0.3.0", beta: "0.3.0" }).publish).toMatch(/ --tag latest$/);
        expect(publish(w.file, "0.3.1-beta.0", { latest: "0.3.0", beta: "0.3.0" }).publish).toMatch(/ --tag beta$/);
        // prerelease numbers compare as numbers: beta.12 is newer than beta.2
        expect(publish(w.file, "0.3.0-beta.12", { latest: "0.2.3", beta: "0.3.0-beta.2" }).publish).toMatch(/ --tag beta$/);
        // a tag the package does not have yet
        expect(publish(w.file, "0.4.0-rc.1", { latest: "0.3.0" }).publish).toMatch(/ --tag rc$/);
      });

      it("an older line's prerelease goes to that line's tag (0.2.5-beta.0 while beta is 0.3.1-beta.2: beta-0.2)", () => {
        expect(publish(w.file, "0.2.5-beta.0", { latest: "0.3.0", beta: "0.3.1-beta.2" }).publish).toMatch(/ --tag beta-0\.2$/);
        // the release of a prerelease line is newer than its prereleases
        expect(publish(w.file, "0.3.0-beta.11", { latest: "0.3.0", beta: "0.3.0" }).publish).toMatch(/ --tag beta-0\.3$/);
      });

      it("publishes nothing when npm cannot say what the tags point at", () => {
        const r = publish(w.file, "0.2.4", null, { viewFails: "ECONNREFUSED" });
        expect(r.status).not.toBe(0);
        expect(r.publish).toBeNull();
      });

      // the integrations were never published: npm's "no such package" means no tags yet
      const first = /-(nuxt|astro|sv)\.yml$/.test(w.file);
      it(first ? "a package npm does not know yet has no tags: its first version goes to `latest`" : "publishes nothing when npm does not know the package", () => {
        const r = publish(w.file, "0.1.0", null, { viewFails: "E404" });
        if (first) {
          expect(r.status, r.out).toBe(0);
          expect(r.publish).toBe("npm publish package.tgz --provenance --access public --tag latest");
        } else {
          expect(r.status).not.toBe(0);
          expect(r.publish).toBeNull();
        }
      });
    });
  }
});

describe.skipIf(!hasBash)("release workflows: the signature step fails when npm audit signatures never passes", () => {
  for (const w of WORKFLOWS) {
    describe(w.file, () => {
      const { script, wd } = step(w.file, "Verify the registry signature and provenance");
      const version = JSON.parse(readFileSync(join(ROOT, w.dir, "package.json"), "utf8")).version as string;
      const cwd = join(ROOT, wd ?? "");

      it("fails after the retries when every `npm audit signatures` fails, even though the smoke checks pass", () => {
        const r = run(script, { cwd, version, auditFailures: 1000 });
        expect(r.calls.filter((c) => c === "npm audit signatures").length).toBe(20);
        expect(r.status, r.out).not.toBe(0);
      });

      it("passes once the attestations are served, after a few failed tries, and still runs the smoke checks", () => {
        const r = run(script, { cwd, version, auditFailures: 2 });
        expect(r.status, r.out).toBe(0);
        expect(r.calls.filter((c) => c === "npm audit signatures").length).toBe(3);
        if (w.file !== "release.yml") expect(r.calls.some((c) => /^(npx --no-install|npm ls) /.test(c))).toBe(true);
      });
    });
  }
});
