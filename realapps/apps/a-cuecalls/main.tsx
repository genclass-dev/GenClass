// Cue calls: the headset channel of a theatre crew, as text. Shows the latest calls and lets the deputy answer.
import { createRoot } from "react-dom/client";
import { useEffect, useMemo, useReducer, useState, type FormEvent } from "react";
import { flag } from "../_shared/genclass";
import { openLine, say, type Heard, type LineState } from "./line";

const REPLAY = flag<"knownIds" | "fresh" | "highest" | "append">("replay", "knownIds");
const ORDER = flag<"bySent" | "arrival">("order", "bySent");
const AT_ONCE = flag<"whenHeard" | "atOnce">("mine", "whenHeard") === "atOnce";
const SHOWN = 15;
const ME = "Deputy";
const QUICK = ["Copy", "Standing by", "Go"];

interface Outgoing {
  nonce: string;
  text: string;
  failed?: boolean;
}
interface Channel {
  state: LineState;
  heard: Heard[];
  outgoing: Outgoing[];
  problem: string | null;
}
type Action =
  | { type: "line"; state: LineState }
  | { type: "heard"; heard: Heard }
  | { type: "saying"; nonce: string; text: string }
  | { type: "said"; nonce: string }
  | { type: "unsaid"; nonce: string; problem: string }
  | { type: "dismiss"; nonce: string };

function place(list: Heard[], h: Heard): Heard[] {
  const next = [...list, h];
  if (ORDER === "bySent" && list.length && h.sent < list[list.length - 1]!.sent) next.sort((a, b) => a.sent - b.sent || a.no - b.no);
  return next.slice(-40);
}

function reducer(s: Channel, a: Action): Channel {
  switch (a.type) {
    case "line":
      return { ...s, state: a.state, heard: a.state === "open" && REPLAY === "fresh" ? [] : s.heard };
    case "heard": {
      const outgoing = s.outgoing.filter((o) => o.nonce !== a.heard.call.nonce);
      if (REPLAY === "knownIds" && s.heard.some((h) => h.call.id === a.heard.call.id)) return { ...s, outgoing };
      if (REPLAY === "highest" && s.heard.some((h) => h.no >= a.heard.no)) return { ...s, outgoing };
      return { ...s, outgoing, heard: place(s.heard, a.heard) };
    }
    case "saying":
      return { ...s, problem: null, outgoing: [...s.outgoing, { nonce: a.nonce, text: a.text }] };
    case "said":
      return AT_ONCE ? s : { ...s, outgoing: s.outgoing.filter((o) => o.nonce !== a.nonce) };
    case "unsaid":
      return { ...s, problem: a.problem, outgoing: s.outgoing.map((o) => (o.nonce === a.nonce ? { ...o, failed: true } : o)) };
    case "dismiss":
      return { ...s, problem: null, outgoing: s.outgoing.filter((o) => o.nonce !== a.nonce) };
  }
}

const LABEL: Record<LineState, string> = { connecting: "Joining the channel…", open: "On channel A", lost: "Off the channel, rejoining…" };

function App() {
  const [channel, dispatch] = useReducer(reducer, { state: "connecting", heard: [], outgoing: [], problem: null });
  const [line, setLine] = useState("");
  const [who, setWho] = useState("");

  useEffect(
    () =>
      openLine({
        state: (state) => dispatch({ type: "line", state }),
        call: (heard) => dispatch({ type: "heard", heard }),
      }),
    [],
  );

  const send = async (text: string) => {
    const nonce = crypto.randomUUID();
    dispatch({ type: "saying", nonce, text });
    try {
      await say({ from: ME, text, nonce });
      dispatch({ type: "said", nonce });
    } catch {
      dispatch({ type: "unsaid", nonce, problem: `"${text}" was not sent.` });
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = line.trim();
    if (!text) return;
    setLine("");
    void send(text);
  };

  const shown = useMemo(() => channel.heard.slice(-SHOWN).filter((h) => !who || h.call.from === who), [channel.heard, who]);
  const waiting = AT_ONCE ? channel.outgoing : channel.outgoing.filter((o) => o.failed);
  return (
    <main>
      <header>
        <h1>Cue calls</h1>
        <p className={`line ${channel.state}`}>{LABEL[channel.state]}</p>
        <select name="who" aria-label="Show" value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">Whole crew</option>
          {["Stage left", "Flies", "Sound", "Follow spot", "Props"].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </header>
      <ol className="calls">
        {shown.map((h, i) => (
          <li key={`${h.call.id}-${i}`}>
            <b>{h.call.from}</b> {h.call.text}
          </li>
        ))}
        {waiting.map((o) => (
          <li key={o.nonce} className={o.failed ? "failed" : "going"}>
            <b>{ME}</b> {o.text} {o.failed && <button onClick={() => dispatch({ type: "dismiss", nonce: o.nonce })}>Dismiss</button>}
          </li>
        ))}
      </ol>
      {channel.problem && <p role="alert">{channel.problem}</p>}
      <form className="say" onSubmit={submit}>
        <input name="line" value={line} onChange={(e) => setLine(e.target.value)} placeholder="Say something" aria-label="Call" />
        <button type="submit">Say</button>
      </form>
      <p className="quick">
        {QUICK.map((q) => (
          <button key={q} type="button" onClick={() => void send(q)}>
            {q}
          </button>
        ))}
      </p>
    </main>
  );
}

createRoot(document.getElementById("app")!).render(<App />);
