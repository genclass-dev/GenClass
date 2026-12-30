#!/usr/bin/env node
// The npm dist-tag a release workflow publishes a version to (release.yml, release-mcp.yml, release-cli.yml,
// release-playwright.yml, each in its "Publish with provenance" step):
//
//   node .github/scripts/dist-tag.mjs <version> '<npm view <package> dist-tags --json>'
//
// A release goes to `latest`, a prerelease to the tag named after it (0.3.1-beta.2 -> beta). A version older than the
// one that tag already names goes to its own line's tag instead: 0.2.4 after 0.3.0 to `latest-0.2`, 0.2.5-beta.0 while
// `beta` is 0.3.1-beta.2 to `beta-0.2`. So a backport never moves `latest` or `beta` backwards: npm's own check for that
// ("Cannot implicitly apply the latest tag") is off once the workflow names a tag with --tag. A line tag is written
// <tag>-<major>.<minor>, like npm's own `latest-6`; `v0.2` would be refused, since a tag must not be a semver range.
// Prints the tag. Exits 1, and the workflow publishes nothing, on a version or a dist-tags answer it cannot read.
// No dependencies (versions compare by semver precedence, build metadata ignored).

import { pathToFileURL } from "node:url";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

/** A version's numbers and prerelease identifiers, or null when it is not semver. */
export function parse(v) {
  const m = SEMVER.exec(String(v).trim());
  return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] } : null;
}

/** Semver precedence: negative when a is older than b, 0 when they are equal, positive when a is newer. */
export function compare(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) throw new Error(`not a version: ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  // a release is newer than its prereleases
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    if (i >= x.pre.length) return -1;
    if (i >= y.pre.length) return 1;
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * The dist-tag for `version`, given the package's current dist-tags (`npm view <package> dist-tags --json`, parsed).
 * @param {string} version
 * @param {Record<string, string>} tags
 * @returns {string}
 */
export function distTag(version, tags) {
  const v = parse(version);
  if (!v) throw new Error(`not a version: ${version}`);
  if (!tags || typeof tags !== "object" || Array.isArray(tags)) throw new Error("the dist-tags are not an object");
  const tag = v.pre.length ? v.pre[0] : "latest";
  const current = tags[tag];
  if (current === undefined) return tag;
  return compare(version, current) < 0 ? `${tag}-${v.core[0]}.${v.core[1]}` : tag;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [version, json] = process.argv.slice(2);
    console.log(distTag(version, JSON.parse(json ?? "")));
  } catch (e) {
    console.error(`dist-tag: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
