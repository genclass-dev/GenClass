// The texts of the emails Karan sends a new account (src/founder.ts decides who gets which, and when). Pure.
//
// Invariants:
// - Plain text, no HTML part: they read like something typed, and a reply is the only thing they ask for.
// - Every fact about the person's app is one its dashboard shows them. A problem is named in the words of PROBLEMS, by
//   its kind and count only: page names and other words come from visitors' browsers, so none is in here. A kind that
//   is not in the list is not described.
// - Nothing is guessed: no name means "Hey there,", and no text says why somebody stopped.
// - No price, plan or upgrade in any of them.
// - The app's name is what its owner typed, on one line and cut.

import { FIX_COMMAND } from "./pages.js";
import { line } from "./suggest.js";

export type Step = "welcome" | "stuck" | "live" | "story";
export const STEPS: readonly Step[] = ["welcome", "stuck", "live", "story"];

/** What the texts may say of an account. */
export interface Told {
  firstName: string | null;
  /** The app the email is about, or null when the account has none. */
  app: { id: string; name: string; /** a page of it has reported */ live: boolean; /** init said it is in the code */ installed: boolean; /** a Shopify store: no code, folder or terminal of theirs */ shop?: boolean } | null;
  /** The last 7 days of that app, for "live"; null otherwise. */
  week: { loads: number; /** what stands out: a kind of PROBLEMS and how often */ top: { kind: string; count: number } | null; /** anything at all was found */ any: boolean; observing: boolean; recordings: number } | null;
  /** The genclass command was signed in to the account at some time. */
  terminal: boolean;
  origin: string;
  /** Stops these emails. */
  stop: string;
  /** The company's postal address for the last line, when it is set. */
  address?: string | null;
}

/** Kinds worth telling somebody about in a sentence, as "what I'd look at first is ...". Others are not described. */
export const PROBLEMS: Record<string, string> = {
  duplicate: "the same request going out twice",
  stale: "an older answer landing on top of newer data",
  failing: "a request that keeps failing",
  conflict: "two saves overwriting each other",
  inconsistent: "numbers in the app that stopped matching each other",
  "page-blank": "a page that came up blank",
  "click-blocked": "clicks landing on an invisible layer",
  "pointer-events-leak": "a page that stopped taking clicks",
  "scroll-lock-stuck": "a page that stopped scrolling",
  "request-stalled": "a request that never finished",
  "control-unreachable": "a button people can't reach",
  "dialog-covered": "a dialog stuck under something else",
  "image-broken": "images that don't load",
  "stylesheet-failed": "a stylesheet that doesn't load",
  "text-invisible": "text that people can't see",
  "text-template-leak": "template code showing up as text",
};

/**
 * The first name in a checked Google id_token's `given_name`, or null when it does not look like one (a digit, an
 * address, a sentence). All capitals or all small letters are written like a name.
 */
export function firstNameOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!/^\p{L}[\p{L}\p{M}'’-]*(?: \p{L}[\p{L}\p{M}'’-]*){0,2}$/u.test(s) || [...s].length < 2 || [...s].length > 30) return null;
  const up = s.toUpperCase(), low = s.toLowerCase();
  return s === low || (s === up && [...s].length > 2) ? low.replace(/(^|[ -])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase()) : s;
}

const times = (n: number): string => (n === 1 ? "once" : n === 2 ? "twice" : `${n.toLocaleString("en-US")} times`);
const count = (n: number, one: string): string => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

function welcome(t: Told): { subject: string; body: string[] } {
  return {
    subject: "Hey, it's Karan from GenClass",
    body: [
      "I'm Karan, one of the founders of GenClass. Just wanted to personally welcome you!",
      ...(t.app?.live ? [`I saw that ${t.app.name} is already connected, that was quick!`] : []),
      "My brother and I built GenClass because we got tired of finding out our software was broken from our customers.",
      "One of the coolest things we've built is a model that runs directly in your user's browser and can intervene when something breaks, while they're still using your app.",
      "I'd love to hear what you're building and what brought you to GenClass.",
      "You can reply directly to this email. I read these myself.",
    ],
  };
}

function stuck(t: Told): { subject: string; body: string[] } {
  const start = `${t.origin}/account/get-started`;
  if (!t.app) {
    return {
      subject: "Adding your app to GenClass",
      body: [
        "It's Karan again. I saw that you made an account but there's no app in it yet, so GenClass doesn't have anything to watch.",
        `The easiest way is to let your coding agent do it. You give your app a name, and then you get a prompt to paste into Claude Code or Cursor: ${start}`,
        "What are you building it with? If you tell me, I can help you get it in.",
      ],
    };
  }
  if (t.app.installed) {
    return {
      subject: `Getting ${t.app.name} live on GenClass`,
      body: [
        `It's Karan again. GenClass is in ${t.app.name}'s code now, but it hasn't seen a visit yet.`,
        "It stays quiet on localhost, so it only starts once the change is published and somebody opens the real site. That part is easy to miss.",
        "If it's already published, send me the address and I'll take a look.",
      ],
    };
  }
  return {
    subject: `Getting ${t.app.name} on GenClass`,
    body: [
      `It's Karan again. You added ${t.app.name} to your account, but GenClass hasn't heard from it yet.`,
      `If you use Claude Code or Cursor, there's a prompt here that does the whole setup for you: ${start}`,
      "It also stays quiet on localhost, so you'll only see something once it's on your real site.",
      `What's ${t.app.name} built with? If you tell me, I can help you get it in.`,
    ],
  };
}

/** One thing they have not used yet, the most useful one first; null when they have used them all. */
function undiscovered(t: Told): string | null {
  const w = t.week!, app = t.app!;
  if (w.top && !t.terminal && !app.shop) return "If you use a coding agent, run npx genclass fix in the project folder. It hands the problem over with everything GenClass saw, so you don't have to explain it.";
  if (w.observing && !app.shop) return `Also, GenClass is only watching ${app.name} right now. If you want it to step in while somebody is still on the page, run ${FIX_COMMAND} in the project folder. You can switch it back any time.`;
  if (w.recordings) return `Also, you can watch how people use ${app.name}. There ${w.recordings === 1 ? "is" : "are"} ${count(w.recordings, "recording")} on your dashboard from this week, and what people type is never in them.`;
  return null;
}

function live(t: Told): { subject: string; body: string[] } {
  const w = t.week!, app = t.app!;
  const seen = `It's Karan again. GenClass has looked at ${count(w.loads, "page load")} on ${app.name} in the last week`;
  const what = w.top
    ? `${seen}, and what I'd look at first is ${PROBLEMS[w.top.kind]}. It saw that ${times(w.top.count)}.`
    : w.any
      ? `${seen}, and so far it only found small things.`
      : `${seen}, and it hasn't caught anything breaking.`;
  const more = undiscovered(t);
  return {
    subject: `What GenClass saw on ${app.name}`,
    body: [what, `It's all here: ${t.origin}/account/apps/${encodeURIComponent(app.id)}`, ...(more ? [more] : []), app.shop ? `How did you get started with ${app.name}?` : `How did you end up building ${app.name}?`],
  };
}

function story(): { subject: string; body: string[] } {
  return {
    subject: "How we taught GenClass what a bug is",
    body: [
      "It's Karan. I thought you might like to know how GenClass learned what a bug looks like.",
      "We built 144 web apps just for this and added 14 open source ones. Then we ran them all in a real browser and messed with their network on purpose, so answers came back late, or failed, or landed in the wrong order. Every time something looked off, we ran that same moment again with a different choice, and checked which one left the app right.",
      "A big part of it is learning when to do nothing, because two requests that look the same can be exactly what the app wanted.",
      "What was the last bug you had to chase down?",
    ],
  };
}

/** One email of the series, or null when the facts it needs are missing. */
export function founderEmail(step: Step, told: Told): { subject: string; text: string } | null {
  if (step === "live" && (!told.app || !told.week)) return null;
  if (step === "stuck" && told.app?.shop) return null; // its setup is in the Shopify admin, which says what is left
  const t: Told = told.app ? { ...told, app: { ...told.app, name: line(told.app.name, 60) ?? "your app" } } : told;
  const { subject, body } = step === "welcome" ? welcome(t) : step === "stuck" ? stuck(t) : step === "live" ? live(t) : story();
  const company = ["GenClass, Inc.", ...(t.address ? [t.address] : [])].join(", ");
  const text = [`Hey ${t.firstName ?? "there"},`, ...body, "Karan\nCo-founder & CEO, GenClass", `--\n${company}\nDon't want emails from me? This stops them: ${t.stop}`].join("\n\n");
  return { subject, text: `${text}\n` };
}
