import { render } from "preact";
import { useEffect } from "preact/hooks";
import { computed, signal } from "@preact/signals";
import { flag } from "../_shared/genclass";
import { changed, connected, games, remarks, start, type Game } from "./feed";

const HIGHLIGHT = flag("highlight", "changed") === "changed";

const followed = signal<string | null>(null);
const cheers = signal<Record<string, number>>({});
const cheerProblem = signal("");

const board = computed(() => Object.values(games.value).sort((a, b) => a.sheet.localeCompare(b.sheet)));
const box = computed(() => remarks.value.filter((r) => !followed.value || r.sheet === followed.value));
const headline = computed(() => {
  const playing = board.value.filter((g) => g.state === "playing");
  if (!board.value.length) return "Waiting for the first stones…";
  if (!playing.length) return "All games are over";
  const close = playing.filter((g) => Math.abs(g.redScore - g.yellowScore) <= 1).length;
  return `${playing.length} games on the ice, ${close} of them close`;
});

async function cheer(g: Game) {
  cheers.value = { ...cheers.value, [g.sheet]: (cheers.value[g.sheet] ?? 0) + 1 };
  cheerProblem.value = "";
  try {
    const res = await fetch("/api/cheers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sheet: g.sheet, at: g.end }) });
    if (!res.ok) throw new Error();
  } catch {
    cheers.value = { ...cheers.value, [g.sheet]: Math.max(0, (cheers.value[g.sheet] ?? 0) - 1) };
    cheerProblem.value = `Sheet ${g.sheet} did not hear you.`;
  }
}

function Sheet({ game }: { game: Game }) {
  const lead = game.redScore === game.yellowScore ? "level" : game.redScore > game.yellowScore ? `${game.red} ahead` : `${game.yellow} ahead`;
  return (
    <tr class={HIGHLIGHT && changed.value === game.id ? "changed" : ""}>
      <th>{game.sheet}</th>
      <td>
        {game.red}
        {game.hammer === "red" && " ⚒"}
      </td>
      <td class="score">
        {game.redScore} : {game.yellowScore}
      </td>
      <td>
        {game.yellow}
        {game.hammer === "yellow" && " ⚒"}
      </td>
      <td>{game.state === "final" ? "Final" : `End ${game.end}, ${lead}`}</td>
      <td>
        <button class="follow" onClick={() => (followed.value = game.sheet)}>
          Follow {game.sheet}
        </button>
        <button class="cheer" onClick={() => cheer(game)}>
          Cheer{cheers.value[game.sheet] ? ` (${cheers.value[game.sheet]})` : ""}
        </button>
      </td>
    </tr>
  );
}

function App() {
  useEffect(start, []);
  const { games: boardUp, commentary: boxUp } = connected.value;
  return (
    <main>
      <h1>Bonspiel live</h1>
      <p class="headline">{headline}</p>
      {!(boardUp && boxUp) && <p class="link">Connecting to the rink…</p>}
      <table class="board">
        <tbody>
          {board.value.map((g) => (
            <Sheet key={g.id} game={g} />
          ))}
        </tbody>
      </table>
      {cheerProblem.value && <p role="alert">{cheerProblem}</p>}
      <section>
        <h2>{followed.value ? `From sheet ${followed.value}` : "From the box"}</h2>
        {followed.value && (
          <button class="everything" onClick={() => (followed.value = null)}>
            All sheets
          </button>
        )}
        <ol class="remarks">
          {box.value.map((r) => (
            <li>
              <b>{r.sheet}</b> {r.remark}
            </li>
          ))}
        </ol>
      </section>
    </main>
  );
}

render(<App />, document.getElementById("app")!);
