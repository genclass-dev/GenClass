// What code does when the page is shown again (`visibilitychange`, `focus`): reading again as the libraries do, and
// everything else that listens there: counting a visit, going on with a video, saying "welcome back".

import type { AppEnv } from "../env.js";
import type { Rng } from "../../rng.js";
import { h, type View } from "../../run/page.js";
import type { FeatureDef, UserStep } from "../feature.js";
import { weightsOf } from "./common.js";

export interface OnShow {
  /**
   * query: TanStack Query (window `visibilitychange`; only data older than `staleMs`); swr: SWR (document
   * `visibilitychange` and window `focus`, at most every 5 s, not in the first 5 s); visible, focus: the app's own line.
   */
  how: "none" | "query" | "swr" | "visible" | "focus";
  staleMs: number;
}

export function onShowOf(rng: Rng): OnShow {
  return { how: rng.weighted([["none", 4], ["query", 3], ["swr", 1.5], ["visible", 1.2], ["focus", 1]] as const), staleMs: rng.weighted([[0, 5], [10000, 1], [30000, 2], [60000, 2]] as const) };
}

/** `readAt`: when the data came; `busy`: a save is under way. */
export function onShow(env: AppEnv, s: OnShow, readAt: () => number, busy: () => boolean, read: () => Promise<unknown>): void {
  let reading = false;
  const go = () => {
    if (reading) return; // (the libraries answer one question once)
    reading = true;
    void read().finally(() => (reading = false));
  };
  if (s.how === "query") env.on("visibilitychange", () => env.visible && env.online && !busy() && env.now() - readAt() >= s.staleMs && go());
  else if (s.how === "swr") {
    let next = env.now() + 5000;
    const f = () => {
      if (!env.visible || !env.online || env.now() < next) return;
      next = env.now() + 5000;
      go();
    };
    env.onDocument("visibilitychange", f);
    env.on("focus", f);
  } else if (s.how === "visible") env.onDocument("visibilitychange", () => env.visible && go());
  else if (s.how === "focus") env.on("focus", go);
}

export interface WatchSpec {
  id: string;
  store: string;
  track: boolean;
  trackPath: string;
  /** Going on after a break: as it was (most), always, or the other way round each time (a page that only counts events). */
  video: "none" | "remembers" | "plays" | "flips";
  /** The player is a video element that says whether it plays; else something drawn by a script. */
  element: boolean;
  /** "Welcome back": only after a real absence, or whenever the page says it is shown. */
  banner: "none" | "away" | "always";
  title: string;
}

/** A video, a visit counter, a greeting: nothing here is wrong, and nothing here may be woken for no reason. */
export const watcher: FeatureDef<WatchSpec> = {
  kind: "watcher",
  make({ rng, naming, id, domain }) {
    return {
      id,
      store: naming.store(rng.pick(["player", "session", "media"]), rng.pick(["state", ""]) || "state"),
      track: rng.bool(0.7),
      trackPath: naming.route(rng.pick(["collect", "track", "beacon", "analytics"])),
      video: rng.weighted([["none", 3], ["remembers", 5], ["plays", 0.7], ["flips", 0.3]] as const),
      element: rng.bool(0.85),
      banner: rng.weighted([["none", 7], ["away", 2.5], ["always", 0.5]] as const),
      title: `${domain.titles[0] ?? "Demo"} tour`,
    };
  },
  pattern: (s) => [s.track ? "tracks" : "notrack", `video:${s.video}`, `banner:${s.banner}`],
  server(s, srv) {
    srv.route("POST", s.trackPath, () => ({ status: 204 }), { feature: s.id, kind: "write", idempotent: false });
  },
  client(s, env, kit) {
    const S = env.store(s.store, s.id, { playing: false, banner: false }, { weights: weightsOf([["playing", 1], ["banner", 0.6]]) });
    const play = (on: boolean) => kit.write(S, (p) => ({ ...p, playing: on }), { role: "status", key: `${s.id}.playing` });
    const greet = (on: boolean) => kit.write(S, (p) => ({ ...p, banner: on }), { role: "status", key: `${s.id}.banner` });
    let was = false;
    let left: number | null = null;
    env.onDocument("visibilitychange", () => {
      const shown = env.visible;
      if (s.track) {
        const op = kit.op({ role: "track", method: "POST", url: s.trackPath, body: { event: shown ? "show" : "hide" }, key: `${s.id}.track`, background: true, handled: true });
        kit.spawn(() => kit.call(op).then(() => undefined), "swallow");
      }
      if (s.video === "flips") play(!S.get().playing);
      else if (s.video !== "none") {
        if (!shown) {
          was = S.get().playing;
          play(false);
        } else if (s.video === "plays" || was) play(true);
        if (shown) was = false;
      }
      if (shown && (s.banner === "always" || (s.banner === "away" && left !== null && env.now() - left > 3000))) {
        greet(true);
        env.setTimeout(() => greet(false), 4000);
      }
      left = shown ? null : env.now();
    });
    const view: View = (p: { playing: boolean; banner: boolean }) =>
      h("aside", null, h("h2", null, s.title), s.video === "none" ? null : h(s.element ? "video" : "canvas", { key: "player", ...(s.element ? { paused: String(!p.playing) } : {}) }), h("button", { ui: `button "Play tour"`, "aria-pressed": String(p.playing) }, p.playing ? "Pause" : "Play"), p.banner ? h("p", { key: "hi", role: "status" }, "Welcome back") : null);
    return {
      views: { [s.store]: view },
      handle: (_step: UserStep, intent: number) => kit.write(S, (p) => ({ ...p, playing: !p.playing }), { role: "toggle", intent, key: `${s.id}.playing` }),
    };
  },
  session(s, user, win) {
    if (s.video === "none") return [];
    const steps: UserStep[] = [];
    for (let t = win.t0 + user.think(2); t < win.t1; t += user.think(8)) steps.push(...user.click(t, `button "Play tour"`, "play", { kind: "play", key: `${s.id}.play` }, { doubleP: 0 }).steps);
    return steps;
  },
};
