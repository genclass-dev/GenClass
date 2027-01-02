// The GitHub App's pages: its public page (/github), the page GitHub sends someone to after installing
// (/github/setup) and the signed-in page that links repositories to GenClass apps (/account/github).
//
// Invariants:
// - /github and /github/setup are static: they show nothing about any installation, account or repository, whatever
//   their address carries, so they can be opened by anyone.
// - /github/setup is where a person lands right after installing, so it is short: that the app is installed and what
//   that changed (nothing), one button ("Continue with GitHub": /github/connect signs them in and shows their
//   repositories), what the app does and cannot do in five lines (inShort), and the one step left. Everything else
//   is folded away below. The account page shows the same five lines once, right after connecting.
// - The account page says, per repository GitHub's answer lists, what the app is doing there: waiting for race files
//   (with a button that opens GitHub's new-file editor for the workflow file on the default branch, built by the
//   page's script like the setup page's form), reviewing, paused, or not reviewed for want of a plan.
// - On a server that has the workflow link on (config.ts GITHUB_APP_WORKFLOW_LINK), /github/setup has a small form: a
//   repository and a branch a person types, and a button that opens GitHub's new-file editor with the workflow file
//   filled in. The address is built by the page's script (workflow-file.ts WORKFLOW_LINK_JS), under the page's nonce,
//   from the file's text in a JSON data block and the two inputs, each checked against a pattern first. Nothing typed
//   there is sent to this server or put into the page as markup; the form has no action and no inline handler.
//   Without the setting the page says to copy the file from the repository.
// - Every value from GitHub or the account (logins, repository and app names) is escaped; the account page's script
//   reads only numeric repository ids and app ids from data attributes and form values.
// - The pages say only what the app does: every sentence about what it reads, writes and keeps is the same as in
//   docs/github-app/README.md and PRIVACY.md. A change there is a change here.

import { CLIENT_JS, ORG_CSS, orgRail } from "../account-pages.js";
import { DASH_CSS, esc, orgName, shell } from "../pages.js";
import { PLANS_FILE } from "../plans.js";

/** Free reviews private repositories too (plans.json version 10, the owner's 2026-12-04 decision): any account does. */
const FREE_PRIVATE = (PLANS_FILE.plans[0]?.entitlements as Record<string, boolean | undefined> | undefined)?.github_private === true;
import { studioPage } from "../studio.js";
import { SETTINGS_PATH } from "./settings.js";
import { WORKFLOW_LINK_JS, WORKFLOW_PATH, workflowLinkData } from "./workflow-file.js";

const DOCS = "https://github.com/genclass-dev/GenClass/blob/main/docs/github-app/README.md";
const PRIVACY = "https://github.com/genclass-dev/GenClass/blob/main/PRIVACY.md#the-github-app";
/** The workflow file in this repository, for someone who copies it by hand. */
const WORKFLOW_SOURCE = "https://github.com/genclass-dev/GenClass/blob/main/docs/github-app/workflows/genclass.yml";

const GH_CSS = `
ul.facts{list-style:none;display:grid;gap:8px;max-width:76ch;color:var(--ink2);font-size:14px}
ul.facts li{padding-left:16px;position:relative}
ul.facts li::before{content:"";position:absolute;left:0;top:.62em;width:6px;height:6px;background:var(--accent-f)}
ul.facts code,p.lead code,.steps code{font:13px var(--mono);color:var(--ink)}
ul.facts b{color:var(--ink);font-weight:500}
.steps{display:grid;grid-template-columns:minmax(0,1fr);gap:18px;max-width:76ch;counter-reset:s}
.steps>div{counter-increment:s;min-width:0}
.steps .snip{min-width:0}
.steps h3{font-size:16px;font-weight:500}
.steps h3::before{content:counter(s) ". ";color:var(--ink3)}
.steps p{font-size:14px;color:var(--ink2);margin-top:4px}
.gh-cta{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.gh-cta .btn.xl{min-height:52px;font-size:16px;padding:0 24px}
.gh-note{font-size:13px;color:var(--ink3);max-width:76ch}
.gh-p{font-size:14px;color:var(--ink2);max-width:76ch}
.gh-p code{font:13px var(--mono);color:var(--ink)}
.gh-wf{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr) auto;gap:10px;align-items:end;max-width:76ch}
.gh-wf label{display:grid;gap:6px;min-width:0;font-size:14px;font-weight:500}
.gh-wf-err{font-size:13px;color:var(--warn);max-width:76ch}
.gh-wf-err:empty{display:none}
@media (max-width:620px){.gh-wf{grid-template-columns:minmax(0,1fr)}}
details.gh-more{max-width:76ch;border-top:1px solid var(--rule);padding-top:14px}
details.gh-more>summary{cursor:pointer;font-size:14px;font-weight:500;color:var(--ink2)}
@media (max-width:620px){details.gh-more>summary{padding:11px 0}}
details.gh-more>summary:hover{color:var(--ink)}
details.gh-more[open]>summary{margin-bottom:6px}
.gh-st{font-size:13px;color:var(--ink2)}
.gh-st b{font-weight:500;color:var(--ink)}
.gh-st .btn{margin-top:6px}
`;

const snippet = (label: string, code: string): string =>
  `<div class="snip"><div class="row between"><h4 class="gh-note">${esc(label)}</h4><button class="btn sm ghost" type="button" data-copy="${esc(code)}" aria-label="Copy ${esc(label)}">Copy</button></div><pre class="code" tabindex="0">${esc(code)}</pre></div>`;

const FIXTURE = `// playwright.config.ts
use: { genclass: { chaos: { seed: 1, delayMs: [0, 600] } } },

// in your specs
import { test, expect } from "@genclass/playwright/fixture";`;

const WORKFLOW = `      - run: npx playwright test --repeat-each 2
      - uses: actions/upload-artifact@v4
        if: \${{ !cancelled() }}
        with:
          name: genclass-races
          path: test-results/genclass
          retention-days: 30`;

const SETTINGS = `# ${SETTINGS_PATH} (optional; these are the defaults)
reviews:
  auto: true          # review each pull request when it opens and on every push
  drafts: false
comment: findings     # findings | always | never
check:
  fail_on: never      # never | reproducible | any
baseline: true        # compare with the default branch's race files
ignore: []            # signatures to leave out, each a kind and an operation
inline: true
min_seeds: 2
artifact: genclass    # artifacts whose name starts with this are read
commands: true
issues: never         # never | merge`;

function steps(slug: string): string {
  return `<div class="steps">
<div><h3>Use the fixture in your Playwright tests</h3>
<p>The fixture puts the GenClass runtime on each page under test, in observe mode: it reports and never holds, delays or changes anything your app does. With chaos on, each seed delays and reorders responses differently.</p>
${snippet("Install", "npm i -D @genclass/playwright @genclass/runtime")}
${snippet("Configure", FIXTURE)}</div>
<div><h3>Upload the race files from your workflow</h3>
<p>The fixture writes one small JSON file per test and seed to <code>test-results/genclass</code>. ${esc(slug)}[bot] reads the artifact when the workflow run finishes, also for pull requests from forks, whose own token cannot comment. Run the job on pushes to your default branch too: a review compares a pull request's findings with the race files uploaded there, and lists what is already there as that, not as new.</p>
${snippet("In the job that runs Playwright", WORKFLOW)}</div>
<div><h3>Open a pull request</h3>
<p>The GenClass check appears on its commits. When something is flagged, one comment lists each finding with its test, its seeds and the evidence line; it is edited in place on later pushes. Reply <code>@${esc(slug)} help</code> on the pull request for the commands.</p></div>
</div>`;
}

function permissions(slug: string): string {
  return `<ul class="facts">
<li><b>Pull requests, read and write:</b> the list of files a pull request changes (their paths and which lines the diff shows) and its own comments.</li>
<li><b>Checks, write:</b> the GenClass check on each commit.</li>
<li><b>Actions, read:</b> the workflow runs of a pull request's head commit and the artifact with the race files. When those flag something, also the default branch's own workflow runs and the race files of its most recent commit that has them, to tell which findings are already there.</li>
<li><b>Issues, read and write:</b> GitHub delivers pull-request comments (the <code>@${esc(slug)}</code> commands) under this permission; the app reacts to a command to show it was seen, and opens an issue only when a setting or a person with write access asks.</li>
<li><b>One file, read:</b> <code>${esc(SETTINGS_PATH)}</code> on the default branch, your settings.</li>
<li><b>Metadata, read:</b> required by GitHub for every app.</li>
<li><b>Not asked for:</b> repository contents. The app cannot read, clone or change your code, branches, workflows, secrets or settings, and it never opens a pull request.</li>
</ul>`;
}

/**
 * What the app does and cannot do, in five lines, for someone who has just installed it (/github/setup, and the
 * account page right after connecting). The sentences are docs/github-app/README.md's ("Setup", "What it may read and
 * write", "What it keeps", "Plans").
 */
function inShort(privateRepos: "plan" | "open"): string {
  return `<ul class="facts">
<li><b>What it does:</b> on a pull request it posts one check and, when something is flagged, one comment: a request that left twice, an older response applied over a newer one, a write that was overwritten, each with its test, its seeds and the evidence line.</li>
<li><b>What it reads:</b> the race files your workflow uploads, never your source code. It cannot read, clone or change your code, branches, workflows, secrets or settings, and it never opens a pull request.</li>
<li><b>What installing changed:</b> nothing. Nothing is written when the app is installed, and the GenClass runtime is not added to your app or your repositories: it runs only on the pages your tests open in that workflow's run.</li>
<li><b>What it costs:</b> public repositories are free, for every account and organization. ${privateRepos === "open" ? "This server reviews private repositories too." : FREE_PRIVATE ? "Private repositories are free too, once the installation is connected to a genclass.dev account." : "Private repositories come with a paid plan."}</li>
<li><b>How to remove it:</b> uninstall it in your GitHub settings. Uninstalling the app deletes what was kept for it at once.</li>
</ul>`;
}

/** /github: what the app is and does, for someone who has not installed it. */
export function githubLandingPage(nonce: string, o: { slug: string; privateRepos: "plan" | "open"; url?: string; listed?: boolean }): string {
  const bot = `${esc(o.slug)}[bot]`;
  const body = `
<style nonce="${nonce}">${GH_CSS}</style>
<section class="stack mt-xl">
  <h1 data-dev>Catch timing bugs in your pull requests</h1><h1 data-vibe>Catch the bug before you merge it.</h1>
  <p class="lead" data-vibe>GenClass watches your app while its tests run. If something goes wrong, it says so on the pull request. It never reads your code.</p>
  <p class="lead" data-dev>${bot} is GenClass's GitHub App. While your Playwright tests run, the GenClass runtime watches the page: which request was sent twice, which older response was applied over a newer one, which write was overwritten. The app puts that on the pull request, with the test, the seeds it happened in and the evidence line. It reads the race files your workflow uploads, never your source code. Free on public repositories.</p>
  <div class="gh-cta"><a class="btn green xl" href="/github/install">Install on GitHub</a><a class="btn ghost" href="${DOCS}">Read the guide</a></div>
</section>
<p class="lead mt-l" data-vibe>Free on public repositories. <button class="lnk ul" type="button" data-mode-set="dev">Show me the full page</button></p>
<div data-dev>
<section class="stack mt-l">
  <h2 class="h2l">What a review contains</h2>
  <ul class="facts">
    <li>One check on each commit and one comment per pull request, edited in place. With nothing flagged there is no comment.</li>
    <li>Each finding is one kind and operation (<code>POST /api/orders</code>), with the tests that flag it, how many seeds of a test flagged it, and the evidence line the runtime printed. One race that several tests reach is one finding. Flagged in two or more seeds of the same test, it is marked reproducible.</li>
    <li>From push to push a finding is new, still flagged, or not flagged at the new commit. One that the default branch's race files flag too is listed as already on the default branch, not as new. The app does not call anything fixed: a replay on your machine proves a fix.</li>
    <li>A signature your team has settled on is left out with one entry in the settings file, and every review says how many were left out.</li>
    <li>With a repository linked to a GenClass app: that app's production findings on the pages the pull request's files serve.</li>
    <li><code>@${esc(o.slug)} replay 1</code> gives the steps to reproduce a finding; <code>@${esc(o.slug)} fix 1</code> writes a brief your coding agent can work from with <code>@genclass/mcp</code>, in your own CI or on your machine.</li>
    <li>Each line is a diagnosis by the on-device model or a fact the runtime measured. Whether it is a bug is for you to decide.</li>
  </ul>
</section>
<section class="stack mt-l">
  <h2 class="h2l">Set it up</h2>
  ${steps(o.slug)}
</section>
<section class="stack mt-l">
  <h2 class="h2l">What it may read and write</h2>
  ${permissions(o.slug)}
</section>
<section class="stack mt-l">
  <h2 class="h2l">What it keeps</h2>
  <ul class="facts">
    <li>For an installation: its GitHub account's name and id. For a pull request: the ids of the app's own comment and check, the commit of the default branch its findings were compared with, and per finding a fingerprint, the short titles already in the comment, whether the default branch's race files flag it too and, when they do, a short hash of the title of each test it was flagged in.</li>
    <li>Never: code, diffs, file contents, race files, tokens. An artifact is read in memory for the review and dropped.</li>
    <li>Uninstalling removes everything kept for the installation at once. <a href="${PRIVACY}">The privacy policy</a> has the full list.</li>
  </ul>
</section>
<section class="stack mt-l" id="plans">
  <h2 class="h2l">Plans</h2>
  <ul class="facts">
    <li><b>Public repositories:</b> free, for every account and organization.</li>
    <li><b>Private repositories:</b> ${o.privateRepos === "open" ? "included while the app is in beta." : FREE_PRIVATE ? `with any genclass.dev account, Free included (<a href="/account/github">connect it</a>). Without one, a private repository is not read at all.` : `with a paid plan (<a href="/account/billing">the plans</a>). Without one, a private repository is not read at all.`}</li>
  </ul>
</section>
</div>`;
  // what a search result and a link preview say about the page (the lead paragraph, shortened)
  const description = `The ${o.slug}[bot] GitHub App comments on pull requests with what your Playwright tests hit: requests sent twice, older responses applied over newer ones.`;
  // listed (the default) is false only for a copy of the page on a host that is not this server's own address
  return shell(nonce, "GenClass for GitHub: Catch Timing Bugs in Pull Requests", body, "", { index: o.listed !== false, description, canonical: o.url, image: "https://genclass.dev/og-dark.jpg?v=3" });
}

/**
 * JSON for a data block (a script element of type application/json): "<", ">" and "&" are written as escapes, so
 * nothing in the text can end the element or start markup, and the two line separators JSON leaves as they are.
 */
const dataBlock = (v: unknown): string =>
  JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/**
 * The script of the setup page's form (after WORKFLOW_LINK_JS, which defines gcWorkflowLink): on submit, the two
 * inputs are checked against the patterns of the data block, the address is built from them and the file's text, and
 * it is opened in a new tab. What a person typed goes nowhere else; a message is set with textContent.
 */
const SETUP_FORM_JS = `
(function(){
  var form = document.getElementById("gh-wf"), block = document.getElementById("gh-wf-data");
  if (!form || !block) return;
  var d;
  try { d = JSON.parse(block.textContent || ""); } catch (e) { return; }
  var repo = document.getElementById("gh-wf-repo"), branch = document.getElementById("gh-wf-branch"), err = document.getElementById("gh-wf-err");
  function say(t){ if (err) err.textContent = t; }
  form.addEventListener("submit", function(ev){
    ev.preventDefault();
    var r = repo.value.trim(), b = branch.value.trim();
    if (!new RegExp(d.repo).test(r)) { say("Write the repository as owner/name, for example acme/shop."); repo.focus(); return; }
    if (!new RegExp(d.branch).test(b)) { say("That is not a branch name. The default branch of most repositories is main."); branch.focus(); return; }
    var url = gcWorkflowLink(d, r, b);
    if (!url) { say("No address could be built for that branch. Copy the file from the repository instead."); return; }
    say("");
    window.open(url, "_blank", "noopener,noreferrer");
  });
})();`;

/** What the one workflow file does, in the words of docs/github-app/README.md ("Setup", step 1). */
const WORKFLOW_DOES = "It runs your existing Playwright suite under GenClass in a job of its own that is allowed to fail, and uploads the race files.";

/**
 * The setup page's section about the workflow file. With the link on: a form (repository, branch) whose button opens
 * GitHub's new-file editor with the file filled in, and the file's text and the patterns in a data block for the
 * page's script. Without it: where to copy the file from.
 */
function workflowSection(link: { web: string } | null): string {
  const path = `<code>${esc(WORKFLOW_PATH)}</code>`;
  const source = `<a href="${WORKFLOW_SOURCE}"><code>workflows/genclass.yml</code></a>`;
  if (!link) {
    return `<section class="stack mt-l" id="workflow">
  <h2 class="h2l">The one step left, with no change to your tests</h2>
  <p class="gh-p">Copy ${source} from the GenClass repository to ${path} in yours. ${WORKFLOW_DOES}</p>
</section>`;
  }
  return `<section class="stack mt-l" id="workflow">
  <h2 class="h2l">The one step left, with no change to your tests</h2>
  <p class="gh-p">Add one workflow file, ${path}. ${WORKFLOW_DOES} The button opens GitHub's new-file editor in a new tab with the file filled in; you review it and commit it there.</p>
  <form class="gh-wf" id="gh-wf" novalidate>
    <label for="gh-wf-repo">Repository<input type="text" id="gh-wf-repo" name="repo" placeholder="owner/name" maxlength="140" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>
    <label for="gh-wf-branch">Branch<input type="text" id="gh-wf-branch" name="branch" value="main" maxlength="255" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>
    <button class="btn" type="submit">Open the file on GitHub</button>
  </form>
  <p class="gh-wf-err" id="gh-wf-err" role="alert"></p>
  <p class="gh-note">The address is built in this page: what you type here is not sent to GenClass. The same file is in the GenClass repository, ${source}.</p>
  <script type="application/json" id="gh-wf-data">${dataBlock(workflowLinkData(link.web))}</script>
</section>`;
}

/**
 * /github/setup: where GitHub sends someone right after installing. Static: it shows nothing about any installation.
 * Short on purpose: that the app is installed and what is left to do, one button, five lines on what the app does and
 * cannot do, the one step left; the rest is folded away.
 * `canConnect`: this server can ask GitHub who someone is, so the page has "Continue with GitHub" (/github/connect:
 * it signs the person in, with a new free account when they have none, and shows their repositories).
 * `workflowLink`: this server shows the link that opens GitHub's new-file editor (config.ts `workflowLink`), with its
 * GitHub web root; absent or null, the page says to copy the workflow file from the repository.
 * `privateRepos`: "open" on a server that reviews every repository (config.ts `privateRepos`); default "plan".
 */
export function githubSetupPage(nonce: string, o: { slug: string; canConnect: boolean; workflowLink?: { web: string } | null; privateRepos?: "plan" | "open" }): string {
  const link = o.workflowLink ?? null;
  const next = o.canConnect
    ? `<div class="gh-cta"><a class="btn green xl" href="/github/connect">Continue with GitHub</a></div>
  <p class="gh-note">This signs you in to GenClass with your GitHub account, free, and makes an account if you have none. You then see each repository the app is on and what the app is doing there. Your GitHub token is used for that question and not kept. With a GenClass account already, <a href="/login?next=%2Faccount%2Fgithub">sign in to it</a> and choose Connect GitHub. Reviews need no account.</p>`
    : `<p class="gh-note">Reviews need no account.</p>`;
  const body = `
<style nonce="${nonce}">${GH_CSS}</style>
<section class="stack mt-xl">
  <h1>${esc(o.slug)}[bot] is installed</h1>
  <p class="lead" data-vibe>One step left: add one file to your repository.</p>
  <p class="lead" data-dev>One step is left: a workflow file that runs your Playwright tests under GenClass. Until race files were read for a repository once, the app stays silent there.</p>
  ${next}
</section>
<section class="stack mt-l" data-dev>
  <h2 class="h2l">In short</h2>
  ${inShort(o.privateRepos ?? "plan")}
</section>
${workflowSection(link)}
<details class="gh-more mt-l" data-dev>
<summary>Other ways to set it up, settings and commands</summary>
<section class="stack mt-l">
  <h2 class="h2l">Or in your own e2e job</h2>
  ${steps(o.slug)}
</section>
<section class="stack mt-l">
  <h2 class="h2l">Optional</h2>
  <ul class="facts">
    <li><b>Settings:</b> add <code>${esc(SETTINGS_PATH)}</code> on the default branch. A pull request cannot change how it is reviewed.</li>
    ${o.canConnect ? `<li><b>Production findings:</b> <a href="/account/github">link the repository to a GenClass app</a> and reviews also list that app's findings on the pages a pull request touches.</li>` : ""}
    <li><b>Coding agents:</b> <a href="${DOCS}#fix">a workflow</a> can pick up <code>@${esc(o.slug)} fix</code> and run your agent with <code>@genclass/mcp</code> in your own CI, with your own key.</li>
  </ul>
  ${snippet("Settings file", SETTINGS)}
  <p class="gh-note"><a href="${DOCS}">The guide</a> has every setting and command.</p>
</section>
</details>`;
  return shell(nonce, `${o.slug}[bot] is installed | GenClass`, body, link ? WORKFLOW_LINK_JS + SETUP_FORM_JS : "", {});
}

export interface GithubAccountView {
  /** The signed-in person, as the account pages name them. */
  who: string;
  plan: string;
  slug: string;
  /** This server can ask GitHub who someone is (the app's client id and secret are set). */
  canConnect: boolean;
  /** GitHub's answer for this account, while it lasts. */
  connected: { login: string; expires: string; more: boolean } | null;
  /**
   * `managed`: this account manages the installation (it is on the GitHub account the person connected as, or the
   * server's operator set it). `managedElsewhere`: another GenClass account does. Neither: nobody does.
   */
  installations: { id: number; login: string; type: string; selection: string; suspended: boolean; managed: boolean; managedElsewhere: boolean }[];
  /**
   * The repositories GitHub's answer lists. `needsPlan`: private, and its installation has no plan that includes
   * private repositories (the managing account's, or a Marketplace plan), so it is not reviewed.
   */
  repos: {
    id: number;
    name: string;
    private: boolean;
    installation: number;
    push: boolean;
    project: string | null;
    linkedElsewhere: boolean;
    paused: boolean;
    needsPlan: boolean;
    /** The default branch as GitHub named it, when GitHub's answer has one the workflow link takes. */
    branch: string | null;
    /** Race files were read for it once: from then on every pull request there gets the check. */
    evidence: boolean;
    /** Pull requests the app wrote something on (among the rows still kept), and when the newest last changed. */
    prs: number;
    last: string | null;
  }[];
  /**
   * Repositories linked to one of this account's apps that GitHub's answer does not list (there is no answer now, or
   * the person cannot reach them any more): the link can be taken away, nothing else. `name` is null for a private one.
   */
  linked: { id: number; name: string | null; private: boolean; project: string }[];
  projects: { id: string; name: string }[];
  notice: string | null;
  /** This account's own plan includes private repositories, or the server reviews every repository. */
  privatePlan: boolean;
  /** Just connected (also: just installed, and signed in from /github/setup): the page says in short what the app does. */
  welcome: boolean;
  /** The server reviews every repository (config.ts `privateRepos` "open"). */
  openRepos: boolean;
  /** This server links to GitHub's new-file editor for the workflow file (config.ts `workflowLink`), with its web root. */
  workflowLink: { web: string } | null;
}

/**
 * What the app is doing on one repository of the account page, in a few words (HTML). `canAdd`: the page has the
 * button's script and data, the person can push, and GitHub named a default branch the link takes.
 */
function repoStatus(r: GithubAccountView["repos"][number], canAdd: boolean): string {
  if (r.needsPlan) return "<b>Not reviewed</b>";
  if (r.paused) return "<b>Paused</b>";
  if (r.evidence) {
    const n = r.prs === 1 ? "1 pull request" : `${r.prs} pull requests`;
    return `<b>Reviewing</b>${r.prs > 0 ? `<br>${n} so far${r.last ? `, the latest on ${esc(r.last.slice(0, 10))}` : ""}` : "<br>race files were read"}`;
  }
  // the repository's name and branch go into attributes escaped; the script checks both against the link's patterns
  const add = canAdd ? `<br><button class="btn sm" type="button" data-wf-repo="${esc(r.name)}" data-wf-branch="${esc(r.branch ?? "")}" aria-label="Add the workflow file to ${esc(r.name)}"><span>Add the workflow file</span></button>` : "";
  return `<b>Waiting for race files</b>${add}`;
}

/** Who manages an installation, and what that decides (HTML; the same sentences as docs/github-app/README.md, "Plans"). */
const managing = (): string => `The plan that counts for an installation's private repositories is the plan of the GenClass account that manages it. An installation on your own GitHub account is managed by the GenClass account you connect GitHub from (Connect GitHub here, or Continue with GitHub after installing). For an organization, the managing account is set when the plan is agreed: write to <a href="mailto:${esc(PLANS_FILE.contact)}">${esc(PLANS_FILE.contact)}</a>. Being able to push to a repository does not make an account the manager of its installation.`;

/** What the list of links outside GitHub's answer is (the same sentences as docs/github-app/README.md, "Production findings"). */
const LINKED_ELSEWHERE =
  "These repositories are linked to one of your apps, and GitHub's answer does not list them: this page has not asked GitHub in the last 30 minutes, or you can no longer reach them. The link puts your app's production findings on their pull requests. You can take it away here at any time. Anything else needs GitHub's answer that you have write access.";

/** /account/github: which repositories the app is on, and which GenClass app each one is linked to. */
export function accountGithubPage(nonce: string, v: GithubAccountView): string {
  const org = orgName(v.who);
  const options = (current: string | null): string =>
    `<option value="">Not linked</option>${v.projects.map((p) => `<option value="${esc(p.id)}"${p.id === current ? " selected" : ""}>${esc(p.name)}</option>`).join("")}`;
  const appName = (id: string): string => v.projects.find((p) => p.id === id)?.name ?? "one of your apps";
  // the one control an app's own account has on a repository it cannot write to: take its app's link away
  const unlink = (repoId: number, what: string): string => `<button class="btn sm ghost" type="button" data-unlink="${repoId}" aria-label="Unlink ${esc(what)}"><span>Unlink</span></button>`;
  // "Add the workflow file": for a repository the person can commit to, still waiting for race files, on a server
  // that shows the link, when GitHub named its default branch
  const canAdd = (r: GithubAccountView["repos"][number]): boolean => !!v.workflowLink && r.push && !!r.branch && !r.evidence && !r.paused && !r.needsPlan;
  const adds = v.repos.some(canAdd);
  const rows = v.repos
    .map((r) => {
      const where = `<a href="https://github.com/${esc(r.name)}" rel="noreferrer">${esc(r.name)}</a>${r.private ? ' <span class="aside">· private</span>' : ""}`;
      const link = r.push
        ? `<select data-repo="${r.id}" aria-label="GenClass app for ${esc(r.name)}"${v.projects.length ? "" : " disabled"}>${options(r.project)}</select>${r.linkedElsewhere ? ' <span class="aside">linked to an app of another account</span>' : ""}`
        : r.project
          ? `<span class="aside" data-linkstate>Linked to ${esc(appName(r.project))} (you need write access on GitHub to change anything but this link)</span>`
          : `<span class="aside">${r.linkedElsewhere ? "Linked" : "Not linked"} (you need write access on GitHub to change it)</span>`;
      const act = r.push ? `<button class="btn sm ghost" type="button" data-pause="${r.id}" data-on="${r.paused ? "1" : "0"}"><span>${r.paused ? "Resume" : "Pause"}</span></button>` : r.project ? unlink(r.id, r.name) : "";
      const note = r.needsPlan
        ? ` <span class="aside">· not reviewed: ${v.privatePlan ? "your plan counts for the installations this account manages, and it does not manage this one" : "private repositories need a plan"}</span>`
        : r.paused
          ? ' <span class="aside">· paused</span>'
          : "";
      return `<tr><td data-l="Repository">${where}${note}</td><td data-l="What the app is doing" class="gh-st">${repoStatus(r, canAdd(r))}</td><td data-l="GenClass app">${link}</td><td class="act">${act}</td></tr>`;
    })
    .join("");
  const linkedRows = v.linked
    .map((r) => {
      const where = r.name ? `<a href="https://github.com/${esc(r.name)}" rel="noreferrer">${esc(r.name)}</a>` : `A private repository <span class="aside">· GitHub's id ${r.id}</span>`;
      return `<tr><td data-l="Repository">${where}</td><td data-l="GenClass app"><span class="aside" data-linkstate>Linked to ${esc(appName(r.project))}</span></td><td class="act">${unlink(r.id, r.name ?? "the private repository")}</td></tr>`;
    })
    .join("");
  const installs = v.installations.length
    ? `<ul class="facts">${v.installations.map((i) => `<li><b>${esc(i.login)}</b> (${i.type === "Organization" ? "organization" : "personal account"}, ${i.selection === "all" ? "all repositories" : "selected repositories"})${i.suspended ? ", suspended on GitHub" : ""}, ${i.managed ? "managed by this account" : i.managedElsewhere ? "managed by another GenClass account" : "managed by no GenClass account"}</li>`).join("")}</ul><p class="gh-note">${managing()}</p>`
    : `<p class="intro">No installation is connected to this account yet.</p>`;
  const connect = !v.canConnect
    ? `<p class="intro">This server cannot ask GitHub who you are, so repositories cannot be linked here. Reviews work without it.</p>`
    : v.connected
      ? `<p class="intro">Connected as <b>${esc(v.connected.login)}</b>. GitHub's answer about your repositories is used for 30 minutes, then this page asks again.${v.connected.more ? " Only the first 300 repositories are listed." : ""} <a href="/github/connect">Refresh from GitHub</a></p>`
      : `<p class="intro">To link a repository, this page asks GitHub which installations of ${esc(v.slug)}[bot] and which repositories you can reach. Your GitHub token is used for that question and not kept.</p><div class="row mt-s"><a class="btn" href="/github/connect"><span>Connect GitHub</span></a></div>`;
  const table = v.repos.length
    ? `<div class="tablewrap"><table class="dt rows"><thead><tr><th>Repository</th><th>What the app is doing</th><th>GenClass app</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>${
        adds
          ? `<p class="gh-note">Add the workflow file opens GitHub's new-file editor in a new tab with <code>${esc(WORKFLOW_PATH)}</code> filled in; you review it and commit it there. ${WORKFLOW_DOES}</p><script type="application/json" id="gh-wf-data">${dataBlock(workflowLinkData(v.workflowLink!.web))}</script>`
          : ""
      }`
    : v.connected
      ? `<p class="intro">GitHub lists no repository you can reach through an installation of ${esc(v.slug)}[bot]. <a href="/github/install">Install it</a> on an account or an organization first.</p>`
      : "";
  // one place for what a failed change says, in whichever table is on the page
  const errp = `<p class="err" id="gherr" role="alert"></p>`;
  const body = `
<div class="sb-page" id="mc" tabindex="-1">
<style nonce="${nonce}">${GH_CSS}.gh .pnl+.pnl{margin-top:20px}.gh .pnl-b{padding:16px 20px}.gh .pnl-h h1{font-size:14px;color:var(--ink)}.gh select{max-width:260px}.gh .aside{font-size:12px;color:var(--ink3)}.gh .gh-note{margin:10px 0 14px}.gh-ok{font-size:14px;color:var(--ink2);margin-bottom:16px}.gh-ok b{font-weight:500;color:var(--accent)}.gh table.dt td{white-space:normal;overflow-wrap:anywhere}.gh table.dt td.act{white-space:nowrap}.gh table.dt td.gh-st{min-width:170px;overflow-wrap:normal}</style>
<div class="gh">
${v.notice ? `<p class="gh-ok" role="status"><b>Done.</b> ${esc(v.notice)}</p>` : ""}
<section class="pnl">
  <div class="pnl-h"><h1>GitHub</h1><a class="btn sm ghost" href="/github/install">Install on another account</a></div>
  <div class="pnl-b">
    <p class="intro">${esc(v.slug)}[bot] reviews pull requests from the race files their test runs upload; that needs no link. Linking a repository to one of your apps adds that app's production findings (kinds, page routes and counts) for the pages a pull request touches. On a public repository everyone who can see the pull request sees them.</p>
    ${installs}
    ${connect}
  </div>
</section>
${table ? `<section class="pnl"><div class="pnl-h"><h2>Repositories</h2><span class="aside">${v.repos.length} you can reach</span></div><div class="pnl-b">${table}${errp}</div></section>` : ""}
${linkedRows ? `<section class="pnl"><div class="pnl-h"><h2>Linked, not in GitHub's answer</h2><span class="aside">${v.linked.length} linked to your apps</span></div><div class="pnl-b"><p class="intro">${LINKED_ELSEWHERE}${v.linked.some((r) => !r.name) ? " A private repository is listed without its name." : ""}</p><div class="tablewrap"><table class="dt rows"><thead><tr><th>Repository</th><th>GenClass app</th><th></th></tr></thead><tbody>${linkedRows}</tbody></table></div>${table ? "" : errp}</div></section>` : ""}
${v.welcome ? `<section class="pnl"><div class="pnl-h"><h2>What ${esc(v.slug)}[bot] does, in short</h2><a class="btn sm ghost" href="${DOCS}">The guide</a></div><div class="pnl-b">${inShort(v.openRepos ? "open" : "plan")}</div></section>` : ""}
</div>
</div>`;
  const script = `
(function(){
  var err = document.getElementById("gherr");
  function say(e){ if (err) err.textContent = e ? gcWhy(e) : ""; }
  document.querySelectorAll("select[data-repo]").forEach(function(sel){
    var was = sel.value;
    sel.addEventListener("change", function(){
      say(null); sel.disabled = true;
      gcPost("/api/account/github/repos/" + encodeURIComponent(sel.getAttribute("data-repo")), { project_id: sel.value || null })
        .then(function(){ was = sel.value; }, function(e){ sel.value = was; say(e); })
        .then(function(){ sel.disabled = false; });
    });
  });
  document.querySelectorAll("button[data-pause]").forEach(function(b){
    b.addEventListener("click", function(){
      var on = b.getAttribute("data-on") === "1";
      say(null); b.disabled = true;
      gcPost("/api/account/github/repos/" + encodeURIComponent(b.getAttribute("data-pause")), { paused: !on })
        .then(function(){ b.setAttribute("data-on", on ? "0" : "1"); b.lastChild.textContent = on ? "Pause" : "Resume"; }, say)
        .then(function(){ b.disabled = false; });
    });
  });
  document.querySelectorAll("button[data-unlink]").forEach(function(b){
    b.addEventListener("click", function(){
      say(null); b.disabled = true;
      gcPost("/api/account/github/repos/" + encodeURIComponent(b.getAttribute("data-unlink")), { project_id: null })
        .then(function(){
          var row = b.closest("tr"), st = row && row.querySelector("[data-linkstate]");
          if (st) st.textContent = "Not linked";
          b.lastChild.textContent = "Unlinked";
        }, function(e){ b.disabled = false; say(e); });
    });
  });
})();`;
  // "Add the workflow file" (after WORKFLOW_LINK_JS, which defines gcWorkflowLink): the address is built here from the
  // button's repository and branch, each checked against the link's patterns, and opened in a new tab. Nothing is sent
  // to this server; a message is set with textContent.
  const addScript = `
(function(){
  var block = document.getElementById("gh-wf-data"), err = document.getElementById("gherr"), d;
  if (!block) return;
  try { d = JSON.parse(block.textContent || ""); } catch (e) { return; }
  document.querySelectorAll("button[data-wf-repo]").forEach(function(b){
    b.addEventListener("click", function(){
      var url = gcWorkflowLink(d, b.getAttribute("data-wf-repo") || "", b.getAttribute("data-wf-branch") || "");
      if (err) err.textContent = url ? "" : "No address could be built for that repository. Copy the file from the guide instead.";
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    });
  });
})();`;
  return studioPage(nonce, {
    title: "GitHub | GenClass",
    account: true,
    org: { name: org, plan: v.plan, href: "/account" },
    projects: v.projects,
    project: null,
    user: { label: v.who, sub: org },
    ...orgRail("projects"),
    railLabel: "Organization",
    css: DASH_CSS + ORG_CSS,
    body,
    script: CLIENT_JS + script + (adds ? WORKFLOW_LINK_JS + addScript : ""),
  });
}
