import { createRoot } from "react-dom/client";
import { observer } from "mobx-react-lite";
import "../_shared/genclass";
import { CommandDesk, StationLog, type Level } from "./store";

const station = new StationLog();
const desk = new CommandDesk();
const LEVELS: Level[] = ["info", "warn", "error"];
const CONTACT = { acquiring: "Acquiring signal…", locked: "Signal locked", lost: "Signal lost" };

const Filters = observer(() => (
  <div className="filters">
    <span className="levels">
      {LEVELS.map((l) => (
        <button key={l} type="button" aria-pressed={station.levels.has(l)} onClick={() => station.toggleLevel(l)}>
          {l}
        </button>
      ))}
    </span>
    <select name="system" aria-label="Subsystem" value={station.system} onChange={(e) => station.choose(e.target.value)}>
      <option value="">All subsystems</option>
      {["ADCS", "EPS", "COMMS", "OBC", "THERMAL"].map((s) => (
        <option key={s}>{s}</option>
      ))}
    </select>
    <button type="button" className="hold" onClick={() => station.toggleHold()}>
      {station.held ? "Resume" : "Hold"}
    </button>
  </div>
));

const LogTable = observer(() => (
  <table className="log">
    <tbody>
      {station.shown.map((e, i) => (
        <tr key={`${e.eid}:${i}`} className={e.level}>
          <td>{e.level}</td>
          <td>{e.system}</td>
          <td>{e.text}</td>
          <td>{e.orbit}</td>
        </tr>
      ))}
    </tbody>
  </table>
));

const Commands = observer(() => (
  <section>
    <h2>Commands</h2>
    {desk.problem && <p role="alert">{desk.problem}</p>}
    <ul className="commands">
      {desk.list.map((c) => (
        <li key={c.id}>
          {c.name}
          {c.runs > 0 && `, sent ${c.runs}×`}{" "}
          <button type="button" disabled={desk.running.has(c.id)} onClick={() => desk.run(c)}>
            Send
          </button>
        </li>
      ))}
    </ul>
  </section>
));

const App = observer(() => (
  <main>
    <h1>Ground station</h1>
    <p>
      {CONTACT[station.contact]}. {station.alarms} {station.alarms === 1 ? "error" : "errors"} in view.
    </p>
    <Filters />
    <LogTable />
    <Commands />
  </main>
));

createRoot(document.getElementById("app")!).render(<App />);
station.connect();
void desk.load();
