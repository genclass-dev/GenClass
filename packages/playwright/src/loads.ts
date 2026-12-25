// What GenClass could record of a test, worked out from the pages the test went through. Pure.
//
// GenClass starts anew in every document: a navigation, a reload, a popup and a second tab are each a page load of
// their own. One of them may be recorded and the next keep the recorder out (a Content-Security-Policy, a service
// worker), so what a page says about itself (page.ts) is kept with its document (install.ts), and nothing a later
// page says takes it back. A race file has room for one answer per test: recorderOf() gives it, by these rules.
//
//   - a page of the app that could not be recorded is what the answer says, wherever in the test it came;
//   - a page of another origin (a documentation link, a payment or sign-in page) that could not be is no gap in what
//     was recorded of the app: it is named (`elsewhere`) and nothing more. The app's origin is the baseURL's when the
//     test went there, else that of the first page the test opened; an origin on which something was recorded counts
//     as the app's too;
//   - a page left before its recorder had loaded (a redirect, a click straight through) says nothing either way, unless
//     it stayed open for BRIEF_MS: then something kept the recorder from it, and it was not recorded.

/** The runtime's model status as a page reported it last. */
export interface ModelInfo {
  state?: string;
  name?: string;
  version?: string;
  device?: string;
}

/** One document of a test, as far as it told about itself. */
export interface PageLoad {
  /** Its origin ("" when it did not say). */
  origin: string;
  /** The runtime's mode there (null: it did not start). */
  mode: string | null;
  /** Its model status there (null: it did not start). */
  model: ModelInfo | null;
  /** Why not everything was recorded there (a word of AGENT, or a message): null when it was, AGENT.notLoaded until its recorder has said anything. */
  agent: string | null;
  /** The recorder ran there, also when `agent` names a part it could not see. */
  recorded: boolean;
  /** When it was first and last heard from, in ms on one clock for all pages of the test. */
  from: number;
  to: number;
}

/**
 * The words for why a page was not recorded, or not in full (page.ts says them, a race file's `fixture.agent` holds
 * them, summarize.ts gives them their sentence). Anything else there is a browser's or the runtime's own message.
 */
export const AGENT = {
  /** The page's recorder (the runtime's agent entry) had neither loaded nor failed to. */
  notLoaded: "not-loaded",
  /** The runtime did not start in the page; a message may follow after ": ". */
  notStarted: "not-started",
  /** The page's own off switch: ?genclass=off, or localStorage.genclass = "off". */
  switchedOff: "switched-off",
  /** Recorded, except for which response wrote React's state: something else on the page holds React's hooks. */
  hooksHeld: "hooks-held",
} as const;

/** A page whose recorder had not loaded counts as one that was not recorded when it was open for this long, in ms. */
export const BRIEF_MS = 2000;

/** What a race file says about the pages of a test. */
export interface Recorder {
  /** The runtime's mode (null: it started on no page). */
  mode: string | null;
  /** Its model status on the last of the app's pages it started on (null: it started on none). */
  model: ModelInfo | null;
  /** Null: every page of the app was recorded in full. Else why one was not (AGENT.notLoaded also for a test without any page). */
  agent: string | null;
  /** On how many page loads the recorder ran. */
  recorded: number;
  /** The origin of a page of another site that could not be recorded, when `agent` does not speak of it. */
  elsewhere: string | null;
}

/** The origin of an address, or null when it is none. */
export function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** The one answer for the page loads of a test. `baseURL`: Playwright's, when the test has one. */
export function recorderOf(all: readonly PageLoad[], baseURL?: string): Recorder {
  const loads = [...all].sort((a, b) => a.from - b.from);
  const base = originOf(baseURL);
  const recorded = loads.filter((l) => l.recorded);
  const own = new Set(recorded.map((l) => l.origin));
  if (base !== null && loads.some((l) => l.origin === base)) own.add(base);
  else if (loads.length) own.add(loads[0].origin);
  const missed = loads.filter((l) => l.agent !== null && (l.agent !== AGENT.notLoaded || l.to - l.from >= BRIEF_MS));
  /** Of several, the first that says why. */
  const why = (of: readonly PageLoad[]): PageLoad | undefined => of.find((l) => l.agent !== AGENT.notLoaded) ?? of[0];
  const mine = why(missed.filter((l) => own.has(l.origin)));
  const other = why(missed.filter((l) => !own.has(l.origin)));
  const started = loads.filter((l) => l.mode !== null);
  const last = started.filter((l) => own.has(l.origin)).pop() ?? started[started.length - 1];
  return {
    mode: last?.mode ?? null,
    model: last?.model ?? null,
    agent: mine ? mine.agent : recorded.length ? null : (other?.agent ?? AGENT.notLoaded),
    recorded: recorded.length,
    elsewhere: other && (mine || recorded.length) ? other.origin || null : null,
  };
}
