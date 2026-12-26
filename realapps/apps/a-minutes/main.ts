import html from "solid-js/html";
import { render } from "solid-js/web";
import { For, Show, onCleanup, onMount } from "solid-js";
import { atomSignal } from "../_shared/solid-atom";
import { cancel, connect, edit, minutes, save, vote, write, type Part } from "./store";

const PARTS: [Part, string][] = [["item1", "1. Works"], ["item2", "2. Licences"], ["item3", "3. Grounds"]];

const App = () => {
  const s = atomSignal(minutes);
  onMount(() => onCleanup(connect()));

  const Item = (props: { part: Part; title: string }) => html`<section class="item">
    <h2>${props.title}</h2>
    <${Show} when=${() => s().editing === props.part} fallback=${html`<p>${() => s().doc?.[props.part] ?? ""}</p><button type="button" class="edit" onClick=${() => edit(props.part)}>Edit</button>`}>
      <textarea rows="2" prop:value=${() => s().draft} onInput=${(e: InputEvent) => write((e.currentTarget as HTMLTextAreaElement).value)}></textarea>
      <${Show} when=${() => s().note}><p class="note">${() => s().note}</p><//>
      <button type="button" class="save" disabled=${() => s().saving} onClick=${() => save()}>${() => (s().saving ? "Saving…" : "Save")}</button>
      <button type="button" class="cancel" onClick=${cancel}>Cancel</button>
    <//>
  </section>`;

  return html`<main>
    <h1>Council minutes</h1>
    <p class="link">${() => (s().link === "up" ? "Everybody sees the same page" : "Offline, reconnecting…")}</p>
    <${Show} when=${() => s().problem}><p role="alert">${() => s().problem}</p><//>
    <${Show} when=${() => s().doc !== null} fallback=${html`<p>Opening the minutes…</p>`}>
      <p class="present">Present: ${() => s().doc?.present}</p>
      <${For} each=${PARTS}>${([part, title]: [Part, string]) => html`<${Item} part=${part} title=${title} />`}<//>
      <div class="motion">
        <p>Motion: ${() => s().doc?.motion}</p>
        <p>${() => `${s().doc?.ayes} for, ${s().doc?.noes} against`}</p>
        <button type="button" onClick=${() => vote("ayes")}>Aye</button> <button type="button" onClick=${() => vote("noes")}>No</button>
      </div>
    <//>
  </main>`;
};

render(App, document.getElementById("app")!);
