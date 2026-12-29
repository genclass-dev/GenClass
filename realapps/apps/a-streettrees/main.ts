// Register of the trees on public streets: find a street, narrow by species and health, report a damaged tree.
import $ from "jquery";
import { flag } from "../_shared/genclass";

type Street = { id: number; name: string; ward: string; trees: number };
type Tree = { id: number; tag: string; street: string; spot: string; species: string; planted: number; health: string; girth: number };

const SUGGEST = flag("suggest", "abortPrevious") as "abortPrevious" | "compareText" | "whenever";
const REGISTER = flag("register", "stamp") as "stamp" | "abortPrevious" | "whenever";
const VEIL = flag("veil", "counter") as "counter" | "global" | "firstDone";
const PER_PAGE = 12;

$("#app").html(`
  <h1>Street trees</h1>
  <form class="filters" onsubmit="return false">
    <input name="street" autocomplete="off" placeholder="Street" aria-label="Street">
    <ul class="suggestions" hidden></ul>
    <select name="species" aria-label="Species">
      <option value="">Any species</option><option>London plane</option><option>Silver birch</option><option>Field maple</option><option>Small-leaved lime</option><option>Rowan</option>
    </select>
    <fieldset class="health"><legend>Health</legend>
      <button type="button" data-health="">any</button><button type="button" data-health="good">good</button><button type="button" data-health="fair">fair</button><button type="button" data-health="poor">poor</button>
    </fieldset>
  </form>
  <p class="heading"></p>
  <p class="veil" hidden>Consulting the register…</p>
  <div class="messages"></div>
  <table class="trees"><tbody></tbody></table>
  <p class="pager"><button type="button" class="back">Back</button> <span></span> <button type="button" class="next">Next</button></p>
`);

const $street = $<HTMLInputElement>("input[name=street]");
const $suggestions = $("ul.suggestions");
const $rows = $("table.trees tbody");
const filters = { street: "", species: "", health: "", page: 1 };

function complain(text: string) {
  $(".messages").empty().append($('<p role="alert">').text(text));
}

// ---- the veil over the table
let running = 0;
function veilOn() {
  running++;
  if (VEIL !== "global") $(".veil").prop("hidden", false);
}
function veilOff() {
  running--;
  if (VEIL === "firstDone" || (VEIL === "counter" && running === 0)) $(".veil").prop("hidden", true);
}
if (VEIL === "global") {
  $(document).on("ajaxStart", () => void $(".veil").prop("hidden", false));
  $(document).on("ajaxStop", () => void $(".veil").prop("hidden", true));
}

// ---- the table
let stamp = 0;
let tableRequest: JQuery.jqXHR | null = null;

function describeFilters() {
  const parts = [filters.health && `${filters.health} health`, filters.species || "all species", filters.street ? `in ${filters.street}` : "in every street"].filter(Boolean);
  $(".heading").text(parts.join(", "));
}

function row(t: Tree) {
  return $("<tr>")
    .data("tree", t)
    .append($("<td>").text(t.tag), $("<td>").text(t.species), $("<td>").text(`${t.street}, ${t.spot}`), $("<td>").text(`${t.planted}`), $("<td>").text(t.health), $("<td>").text(`${t.girth} cm`))
    .append($("<td>").append($('<button type="button" class="report">').text("Report damage")));
}

function refresh() {
  describeFilters();
  if (REGISTER === "abortPrevious") tableRequest?.abort();
  const mine = ++stamp;
  const { page, ...rest } = filters;
  const data: Record<string, string | number> = { page, limit: PER_PAGE, sort: "tag" };
  for (const [k, v] of Object.entries(rest)) if (v) data[k] = v;
  veilOn();
  tableRequest = $.ajax({ url: "/api/trees", data, dataType: "json" })
    .done((answer: { items: Tree[]; total: number }) => {
      if (REGISTER === "stamp" && mine !== stamp) return;
      $(".messages").empty();
      const list = answer.items ?? [];
      $rows.empty().append(list.length ? list.map(row) : $("<tr>").append($("<td>").text("No trees match.")));
      const pages = Math.max(1, Math.ceil((answer.total ?? list.length) / PER_PAGE));
      $(".pager span").text(`Page ${page} of ${pages}`);
      $(".pager .back").prop("disabled", page <= 1);
      $(".pager .next").prop("disabled", page >= pages);
    })
    .fail((xhr, reason) => {
      if (reason === "abort" || (REGISTER === "stamp" && mine !== stamp)) return;
      complain(xhr.status ? `The register answered ${xhr.status}.` : "The register cannot be reached.");
    })
    .always(veilOff);
}

function narrow(change: Partial<typeof filters>) {
  Object.assign(filters, { page: 1 }, change);
  refresh();
}

// ---- street suggestions
let suggestRequest: JQuery.jqXHR | null = null;

function drawSuggestions(list: Street[]) {
  $suggestions.empty().prop("hidden", list.length === 0);
  for (const s of list) {
    $("<li>")
      .append($('<button type="button">').text(`${s.name} (${s.ward})`).data("street", s.name))
      .appendTo($suggestions);
  }
}

$street.on("input", () => {
  const text = $street.val()!.trim();
  if (SUGGEST === "abortPrevious") suggestRequest?.abort();
  if (text.length < 2) {
    drawSuggestions([]);
    if (!text && filters.street) narrow({ street: "" });
    return;
  }
  suggestRequest = $.getJSON("/api/streets", { q: text }).done((list: Street[]) => {
    if (SUGGEST === "compareText" && $street.val()!.trim() !== text) return;
    drawSuggestions(list);
  });
});

$suggestions.on("click", "button", function () {
  const name = String($(this).data("street"));
  suggestRequest?.abort();
  $street.val(name);
  drawSuggestions([]);
  narrow({ street: name });
});

$("select[name=species]").on("change", function () {
  narrow({ species: String($(this).val()) });
});
$("fieldset.health").on("click", "button", function () {
  $("fieldset.health button").removeAttr("aria-pressed");
  $(this).attr("aria-pressed", "true");
  narrow({ health: String($(this).data("health")) });
});
$(".pager .next").on("click", () => {
  filters.page++;
  refresh();
});
$(".pager .back").on("click", () => {
  filters.page = Math.max(1, filters.page - 1);
  refresh();
});

$rows.on("click", "button.report", function () {
  const $button = $(this).prop("disabled", true).text("Reporting…");
  const tree = $button.closest("tr").data("tree") as Tree;
  $.ajax({ url: "/api/reports", method: "POST", contentType: "application/json", data: JSON.stringify({ tree: tree.tag, kind: "damage" }) })
    .done(() => $button.replaceWith($("<em>").text("Reported")))
    .fail(() => $button.prop("disabled", false).text("Try again"));
});

refresh();
