// Front desk of an apartment house: what is waiting for whom, with a bell that counts what came in since you looked.
import $ from "jquery";
import { flag } from "../_shared/genclass";

interface Notice {
  id: number;
  kind: string;
  detail: string;
  flat: string;
  state: "waiting" | "done";
  pings: number;
  updatedAt?: string;
}
interface NoticeEvent {
  type: string;
  id: number;
  item: Notice | null;
  uid: string;
  raised: string;
}

const COPIES = flag("copies", "oneRowEach") as "oneRowEach" | "lastUid" | "seenUids" | "alwaysAdd";
const BADGE = flag("badge", "count") as "count" | "step";
const OUT_OF_ORDER = flag("outOfOrder", "compareTime") as "compareTime" | "write";
const FIRST = flag("first", "listenThenList") as "listenThenList" | "listThenListen";

$("#app").html(`
  <header><h1>Front desk</h1>
    <button type="button" class="bell">Bell</button>
    <select name="kind" aria-label="Kind"><option value="">Everything</option><option>Parcel</option><option>Visitor</option><option>Delivery</option><option>Repair</option></select>
    <span class="stream">Connecting…</span>
  </header>
  <div class="trouble"></div>
  <ul class="notices"></ul>
  <p class="summary"></p>`);

const $list = $("ul.notices");
let lookedAt = "0";
let bell = 0;

// ---- drawing
function noticeRow(n: Notice, raised: string, came = "") {
  return $('<li class="notice">')
    .attr({ "data-id": n.id, "data-state": n.state, "data-kind": n.kind, "data-raised": raised, "data-came": came })
    .append($("<b>").text(`${n.flat} ${n.kind}`), " ", $("<span>").text(n.detail), n.pings ? $("<small>").text(` rung ${n.pings}×`) : "", " ")
    .append(n.state === "done" ? $("<em>").text("Done") : [$('<button type="button" class="done">').text("Done"), " ", $('<button type="button" class="ping">').text("Ring the flat")]);
}
const rowOf = (id: number) => $list.children(`[data-id="${id}"]`);

function drawBell() {
  if (BADGE === "count") bell = $list.children().filter((_, el) => el.dataset.came! > lookedAt).length;
  $(".bell").text(bell ? `Bell (${bell})` : "Bell");
}
function tidy() {
  const kind = String($("select[name=kind]").val());
  $list.children().each((_, el) => void $(el).prop("hidden", Boolean(kind) && el.dataset.kind !== kind));
  $(".summary").text(`${$list.children("[data-state=waiting]").length} waiting, ${$list.children("[data-state=done]").length} done`);
  drawBell();
}

// ---- the stream
const seen = new Set<string>();
let lastUid = "";

function repeated(uid: string): boolean {
  if (COPIES === "lastUid") return uid === lastUid;
  if (COPIES === "seenUids") return seen.has(uid);
  return false;
}
function onNotice(raw: Event) {
  const e = JSON.parse((raw as MessageEvent<string>).data) as NoticeEvent;
  if (repeated(e.uid)) return;
  lastUid = e.uid;
  seen.add(e.uid);
  const $row = rowOf(e.id);
  if (e.type === "deleted" || !e.item) $row.remove();
  else if (e.type === "created" && (COPIES !== "oneRowEach" || !$row.length)) {
    noticeRow(e.item, e.raised, e.raised).prependTo($list);
    if (BADGE === "step") bell++;
  } else if ($row.length && (OUT_OF_ORDER === "write" || $row.attr("data-raised")! <= e.raised)) {
    $row.replaceWith(noticeRow(e.item, e.raised, $row.attr("data-came")));
  }
  tidy();
}
function listen() {
  const source = new EventSource("/api/events/notices");
  for (const name of ["created", "updated", "deleted"]) source.addEventListener(name, onNotice);
  source.onopen = () => void $(".stream").text("");
  source.onerror = () => void $(".stream").text("Reconnecting…");
}

function load(tries = 0): JQuery.Promise<unknown> {
  return $.getJSON("/api/notices", { sort: "-id" })
    .then((answer: { items: Notice[] }) => {
      $(".trouble").empty();
      $list.children(".loaded").remove();
      for (const n of answer.items) if (!rowOf(n.id).length) noticeRow(n, "").addClass("loaded").appendTo($list);
      tidy();
    })
    .catch(() => {
      $(".trouble").html('<p role="alert">The notice book could not be opened.</p>');
      setTimeout(() => load(tries + 1), Math.min(8000, 1500 * (tries + 1)));
    });
}

// ---- what the desk does
$list.on("click", "button", function () {
  const $row = $(this).closest("li");
  const verb = $(this).hasClass("done") ? "done" : "ping";
  $row.find("button").prop("disabled", true);
  $.post(`/api/notices/${$row.data("id")}/${verb}`)
    .done((saved: Notice) => {
      const $now = rowOf(saved.id);
      $now.replaceWith(noticeRow(saved, saved.updatedAt ?? "", $now.attr("data-came")));
      $(".trouble").empty();
      tidy();
    })
    .fail((xhr) => {
      $row.find("button").prop("disabled", false);
      $(".trouble").html(`<p role="alert">${xhr.status === 404 ? "That notice is gone." : "The book did not take that, try again."}</p>`);
    });
});
$(".bell").on("click", () => {
  lookedAt = new Date().toISOString();
  bell = 0;
  drawBell();
});
$("select[name=kind]").on("change", tidy);

if (FIRST === "listThenListen") load().then(listen);
else {
  listen();
  load();
}
