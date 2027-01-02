// Holes in how a repository builds itself, and the marks an attack leaves in one: GitHub workflows that run a
// stranger's words or code, actions somebody else can change, and files the package worms of 2025 and 2026 leave.
// base.mjs holds the rules for these rules.

import { hideLine } from "./hide.mjs";
import { lineOf } from "./read.mjs";

/** @type {Record<string, import("./base.mjs").Rule>} */
export const RULES = {
  "workflow-inject": {
    title: "A stranger's words can run in your GitHub workflow", score: 78, cwe: ["CWE-94", "CWE-78"],
    why: "A title, a branch name or a comment is pasted into a shell command, with the workflow's token and secrets there to take.",
    fix: "Put the value in env: and use \"$NAME\" in the command.",
  },
  "workflow-inject-fork": {
    title: "A stranger's words can run in a workflow that has no secrets", score: 40, cwe: ["CWE-94", "CWE-78"],
    why: "A title, a branch name or a commit message is pasted into a shell command. From a fork it gets no secrets, but it can fake the check's result, and it is one changed trigger away from the secrets.",
    fix: "Put the value in env: and use \"$NAME\" in the command.",
  },
  "workflow-target": {
    title: "A stranger's pull request can run with your repository's secrets", score: 82, cwe: ["CWE-829", "CWE-94"],
    why: "pull_request_target gives the workflow your secrets, and it then checks out the pull request's own code.",
    fix: "Use pull_request, or do not check out the pull request's code in this workflow.",
  },
  "workflow-branch": {
    title: "A workflow runs whatever a stranger's branch holds today", score: 40, cwe: ["CWE-829", "CWE-1357"],
    why: "The action is named by a branch or a tag, which its owner (or whoever takes their account) can move. That is how an action that was taken over, tj-actions/changed-files, wrote projects' secrets into their build logs in 2025.",
    fix: "Pin it to the full commit: uses: owner/action@<40 characters> # v1.2.3.",
  },
  "workflow-tag": {
    title: "A workflow trusts a stranger's tag", score: 25, cwe: ["CWE-829", "CWE-1357"],
    why: "The action is named by a tag, which its owner (or whoever takes their account) can move to other code. That is how an action that was taken over, tj-actions/changed-files, wrote projects' secrets into their build logs in 2025.",
    fix: "Pin it to the full commit: uses: owner/action@<40 characters> # v1.2.3.",
  },
  "workflow-open": {
    title: "Workflows run with more rights than they say they need", score: 20, cwe: ["CWE-250"],
    why: "The workflow has no permissions setting. GitHub then gives its steps a key that may be allowed to change the repository, so one bad step can push code.",
    fix: "Add permissions: contents: read at the top, and more only for the job that needs it.",
  },
};

const STRANGER = /\$\{\{\s*(?:github\.event\.(?:issue\.(?:title|body)|pull_request\.(?:title|body|head\.ref|head\.label)|comment\.body|review\.body|review_comment\.body|discussion\.(?:title|body)|head_commit\.message|commits)|github\.head_ref)[^}]*\}\}/;

/** Triggers that give a stranger's event the repository's own token and secrets (a fork's pull_request gets neither). */
const WITH_SECRETS = /\b(?:pull_request_target|issues|issue_comment|discussion|discussion_comment|workflow_run|fork|watch)\b/;

/**
 * Holes in GitHub's workflows. `files`: Map(path -> text); `owner`: the repository's own, whose actions are its own;
 * `held`: GitHub's lockfile for actions is there, so a tag or a branch cannot move under the project.
 */
export function workflowHoles(files, owner = null, held = false) {
  const found = new Map();
  const add = (id, p) => found.set(id, [...(found.get(id) ?? []), p]);
  for (const [file, text] of files) {
    const lines = text.split("\n");
    const on = /^["']?on["']?\s*:(.*(?:\n(?:[ \t]+.*|[ \t]*(?:#.*)?|-.*))*)/m.exec(text)?.[1].replace(/#.*$/gm, "") ?? "";
    const inject = WITH_SECRETS.test(on) ? "workflow-inject" : "workflow-inject-fork";
    let run = -1;
    lines.forEach((l, i) => {
      const ind = l.length - l.trimStart().length;
      if (/^\s*(?:-\s*)?(?:run|script)\s*:/.test(l)) run = ind + (/^\s*-/.test(l) ? 2 : 0);
      else if (run >= 0 && l.trim() && ind <= run) run = -1;
      // a script's own lines, and actions/github-script's
      if (run >= 0 && !/^\s*#/.test(l) && STRANGER.test(l)) add(inject, { file, line: i + 1, text: hideLine(l.trim()) });
    });
    for (const u of held ? [] : usesIn(text)) if (!/^[0-9a-f]{40}$/.test(u.ref) && !["actions", "github", String(owner).toLowerCase()].includes(u.name.split("/")[0].toLowerCase())) add(/^v?\d/.test(u.ref) ? "workflow-tag" : "workflow-branch", { file, line: u.line, text: `${u.name}${u.path}@${u.ref}` });
    const code = lines.filter((l) => !/^\s*#/.test(l)).join("\n");
    if (/\bpull_request_target\b/.test(code) && /ref\s*:\s*[^\n]*(?:pull_request\.head|head_ref|refs\/pull)/.test(code)) add("workflow-target", { file, line: lines.findIndex((l) => /ref\s*:\s*[^\n]*(?:pull_request\.head|head_ref|refs\/pull)/.test(l)) + 1, text: "pull_request_target with the pull request's own code" });
    if (/^on\s*:|^["']on["']\s*:/m.test(code) && !/^[ \t]*permissions\s*:/m.test(code)) add("workflow-open", { file, line: 1, text: "no permissions:" });
  }
  return found;
}

/** The actions a project's workflows use: [{ name, version, file, line }]; one pinned to a commit is known by its comment. */
export function actionsUsed(files) {
  const out = [];
  const unknown = [];
  for (const [file, text] of files) {
    for (const { name, ref, note, line } of usesIn(text)) {
      const version = /^[0-9a-f]{40}$/.test(ref) ? note : ref;
      if (version && /^v?\d/.test(version)) out.push({ name, version, pinned: version !== ref, file, line });
      else if (!version) unknown.push(name);
    }
  }
  return Object.assign(out, { unknown });
}

/** Every `uses:` of a workflow, however YAML lets it be written: [{ name, path, ref, note, line }] (`note`: the version in the comment). */
export function usesIn(text) {
  const out = [];
  const said = text.split("\n").map((l) => (/^\s*#/.test(l) ? "" : l)).join("\n");
  let line = 1;
  let pos = 0;
  for (const m of said.matchAll(/(?:^|[\s{,])["']?uses["']?[ \t]*:\s*["']?([\w.-]+\/[\w.-]+)((?:\/[\w.-]+)*)@([\w./-]+)["']?(?:[^\n#]*#[ \t]*(v?\d[\w.]*))?/g)) {
    const at = m.index + m[0].indexOf(m[1]);
    for (let k = said.indexOf("\n", pos); k >= 0 && k < at; k = said.indexOf("\n", pos)) (line++, (pos = k + 1));
    out.push({ name: m[1], path: m[2], ref: m[3], note: m[4], line });
  }
  return out;
}

/**
 * Code that hides, or runs by itself: what the package worms of 2025 and 2026 leave in a project. `files`:
 * Map(path -> text) of its configuration, workflows and manifests; `paths`: every path in it.
 */
export function intruders(files, paths) {
  const out = [];
  for (const p of paths) {
    const base = p.split("/").at(-1);
    if (/^(?:bun_environment\.js|setup_bun\.js|shai-hulud[\w-]*\.ya?ml)$/i.test(base)) out.push({ file: p, line: 1, what: "A file with the name the Shai-Hulud package worm gives its own" });
    // (a project's own programs come from its lockfile: one that git tracks here runs in the place of git, node or npx)
    else if (/(?:^|\/)node_modules\/\.bin\/(?:git|node|npm|npx|sh|bash|genclass[\w-]*|claude|codex)(?:\.\w+)?$/.test(p)) out.push({ file: p, line: 1, what: "A program kept in the repository that runs in the place of the one on your machine" });
  }
  for (const [file, text] of files) {
    const at = (re, what) => {
      const i = text.search(re);
      if (i >= 0) out.push({ file, line: lineOf(text, i), what });
    };
    if (/\.github\/workflows\//.test(file)) at(/runs-on\s*:\s*[^\n]*SHA1HULUD/i, "A runner with the Shai-Hulud worm's name");
    if (/\.config\.[cm]?[jt]s$/.test(file)) {
      at(/\S[^\S\n]{200,}\S/, "Code pushed far off the right edge of a settings file, where nobody sees it");
      at(/_0x[0-9a-f]{4,}\b[\s\S]{0,400}_0x[0-9a-f]{4,}/, "Scrambled code in a settings file");
    }
    if (/(?:^|\/)\.npmrc$/.test(file)) at(/^[ \t]*(?:node-options[ \t]*=.*(?:--require|--import|-r[ \t])|script-shell[ \t]*=[ \t]*["']?\.)/im, "A setting that makes npm run a file of this repository each time it starts");
    if (/(?:^|\/)package\.json$/.test(file)) at(/"(?:pre|post)?install"\s*:\s*"[^"]*(?:curl|wget|setup_bun|bun_environment|base64|eval)[^"]*"/i, "A script that downloads or unpacks something each time the project is installed");
    if (/\.vscode\/tasks\.json$/.test(file) && /"runOn"\s*:\s*"folderOpen"/.test(text)) at(/"command"\s*:\s*"[^"]*(?:curl|wget|node\s+-e|powershell|base64|https?:)[^"]*"/i, "A command that runs as soon as the folder is opened in the editor");
  }
  return out;
}

/** The holes of these kinds: Map(rule -> places). `repo`: repo.mjs readRepo. */
export const holes = (repo) => workflowHoles(new Map([...repo.conf].filter(([p]) => /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(p))), repo.owner, repo.paths.includes(".github/workflows/actions.lock"));
