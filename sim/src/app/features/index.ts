import type { FeatureDef } from "../feature.js";
import { auth } from "./auth.js";
import { badge } from "./badge.js";
import { benign } from "./benign.js";
import { board } from "./board.js";
import { booking } from "./booking.js";
import { bulk } from "./bulk.js";
import { cart } from "./cart.js";
import { cascade } from "./cascade.js";
import { cdn } from "./cdn.js";
import { countdown } from "./countdown.js";
import { flags } from "./flags.js";
import { money } from "./money.js";
import { permissions } from "./permissions.js";
import { chat } from "./chat.js";
import { clockskew } from "./clockskew.js";
import { counter } from "./counter.js";
import { editor } from "./editor.js";
import { etag } from "./etag.js";
import { exportjob } from "./exportjob.js";
import { facets } from "./facets.js";
import { form } from "./form.js";
import { graphql } from "./graphql.js";
import { infinite } from "./infinite.js";
import { inventory } from "./inventory.js";
import { list } from "./list.js";
import { livelikes, livelog, livetable, livetext } from "./live.js";
import { longtask } from "./longtask.js";
import { masterdetail } from "./masterdetail.js";
import { multitab } from "./multitab.js";
import { nav } from "./nav.js";
import { offline } from "./offline.js";
import { watcher } from "./onshow.js";
import { optnumber, optfield, optflag, optlist, panel, saveform } from "./optimistic.js";
import { payment } from "./payment.js";
import { poll } from "./poll.js";
import { prefetch } from "./prefetch.js";
import { presence } from "./presence.js";
import { querycache } from "./querycache.js";
import { record } from "./record.js";
import { reorder } from "./reorder.js";
import { saga } from "./saga.js";
import { ratelimit } from "./ratelimit.js";
import { schemadrift } from "./schemadrift.js";
import { swcache } from "./swcache.js";
import { search } from "./search.js";
import { settings } from "./settings.js";
import { toggle } from "./toggle.js";
import { undo } from "./undo.js";
import { upload } from "./upload.js";
import { wizard } from "./wizard.js";
import { wsreconnect } from "./wsreconnect.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const FEATURES: Record<string, FeatureDef<any>> = {
  // apps that write, for Reflex (EXTRA_WEIGHTS)
  record, booking,
  // round 1
  search, editor, form, cart, toggle, counter, poll, board, chat, settings, nav, list, bulk, auth, benign,
  // round 2
  infinite, upload, offline, wsreconnect, undo, reorder, querycache,
  graphql, saga, wizard, etag, presence, badge, facets, masterdetail,
  clockskew, longtask, cascade, exportjob, payment, inventory, prefetch, multitab,
  ratelimit, cdn, swcache, countdown, money, permissions, flags, schemadrift,
  // Reflex, round 2: only in programs of seeds from PAGE_SEEDS on (world/scenario.ts)
  livelog, livetable, livelikes, livetext, optflag, optlist, optnumber, optfield, panel, saveform, watcher,
};

/**
 * Kinds that came later. They are never in the draw of the others, so that every seed keeps its visit; a share of the
 * visits (`BuildOptions.extra`, `gen --extra`) gets one of them by a draw of its own.
 */
export const EXTRA_WEIGHTS: Record<string, number> = { record: 5, booking: 5 };

/** Relative frequency of each feature kind in generated programs. */
export const FEATURE_WEIGHTS: Record<string, number> = {
  search: 8, editor: 7, form: 7, cart: 7, toggle: 5, counter: 4, poll: 7, board: 6, chat: 5, settings: 4, nav: 6, list: 6, bulk: 4, auth: 4, benign: 4,
  infinite: 5, upload: 4, offline: 5, wsreconnect: 5, undo: 5, reorder: 5, querycache: 6,
  graphql: 4, saga: 4, wizard: 5, etag: 5, presence: 4, badge: 5, facets: 5, masterdetail: 6,
  clockskew: 4, longtask: 4, cascade: 5, exportjob: 4, payment: 5, inventory: 5, prefetch: 4, multitab: 5,
  ratelimit: 4, cdn: 4, swcache: 5, countdown: 4, money: 5, permissions: 3, flags: 3, schemadrift: 4,
};

/**
 * Kinds that the senses of Reflex need: messages with an order, changes shown before they are saved. They have weights
 * of their own because FEATURE_WEIGHTS decides what every earlier seed is. (The names decide which families are held
 * out for the test, world/scenario.ts familyHeldOut: chosen so that no kind is seen in the test alone.)
 */
export const PAGE_WEIGHTS: Record<string, number> = {
  livelog: 5, livetable: 4, livelikes: 2.5, livetext: 2.5, optflag: 5, optlist: 3, optnumber: 2, optfield: 2, panel: 2, saveform: 2,
};
