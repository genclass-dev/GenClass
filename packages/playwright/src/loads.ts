// What GenClass could record of a test, worked out from the documents the test went through. Pure.
//
// GenClass starts anew in every document: a navigation, a reload, a popup and a second tab are each a page load of
// their own. What a page says about itself (page.ts) is kept with its document (install.ts), so nothing a later page
// says takes it back. A race file has room for one answer per test: recorderOf() gives it. A page that was not
// recorded, or not in full, is what the answer says, wherever in the test it came.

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
  /** Why not everything was recorded there (a word of AGENT, or a message): null when it was. */
  agent: string | null;
  /** The recorder ran there, also when `agent` names a part it could not see. */
  recorded: boolean;
  /** The runtime recorded a request (fetch or XHR) the page sent. */
  sent: boolean;
}

/**
 * The words for why a test was not recorded, or not in full (page.ts and install.ts say them, a race file's
 * `fixture.agent` holds them, summarize.ts gives them their sentence). Anything else there is a browser's or the
 * runtime's own message.
 */
export const AGENT = {
  /** GenClass ran on no page of the test. */
  notLoaded: "not-loaded",
  /** The runtime did not start in the page; a message may follow after ": ". */
  notStarted: "not-started",
  /** The page's own off switch: ?genclass=off, or localStorage.genclass = "off". */
  switchedOff: "switched-off",
  /** A page with an app's scripts on which GenClass was not. */
  absent: "absent",
  /** The fixture puts GenClass on the test's `page`; the test opened another page of the app. */
  otherPage: "other-page",
  /** Recorded, except for which response wrote React's state: something else on the page holds React's hooks. */
  hooksHeld: "hooks-held",
  /** Recorded, except for React's state: React is on the page, and its DevTools hook, through which GenClass sees it, is off. */
  reactUnseen: "react-unseen",
  /** Something recorded there could not be passed to the test. */
  notHandedOver: "not-handed-over",
  /** GenClass may have started after the page's first script: a window the app opened. */
  late: "started-late",
  /** Recorded, except for clicks and typing after the document was written anew (page.setContent, document.write). */
  rewritten: "rewritten",
  /** Every page was recorded, and none of them sent the requests chaos held: an iframe or a web worker did. */
  unseen: "requests-unseen",
} as const;

/** What a race file says about the pages of a test. */
export interface Recorder {
  /** The runtime's mode (null: it started on no page). */
  mode: string | null;
  /** Its model status on the last page it started on (null: it started on none). */
  model: ModelInfo | null;
  /** Null: every page was recorded in full. Else why the first that was not was not (AGENT.notLoaded for a test without any page). */
  agent: string | null;
  /** On how many page loads the recorder ran. */
  recorded: number;
}

/** The one answer for the page loads of a test, in the order they were heard of. `held`: how many requests chaos held. */
export function recorderOf(loads: readonly PageLoad[], held: number): Recorder {
  const last = loads.filter((l) => l.mode !== null).pop();
  const recorded = loads.filter((l) => l.recorded).length;
  const missed = loads.find((l) => l.agent !== null);
  let agent = missed ? missed.agent : recorded ? null : AGENT.notLoaded;
  if (agent === null && held > 0 && !loads.some((l) => l.sent)) agent = AGENT.unseen;
  return { mode: last?.mode ?? null, model: last?.model ?? null, agent, recorded };
}
