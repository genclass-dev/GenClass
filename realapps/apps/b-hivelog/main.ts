// A beekeeper's notebook: one page per hive that saves itself while you write (Alpine.js, XMLHttpRequest).
import Alpine from "alpinejs";
import { rt, flag } from "../_shared/genclass";

type Page = { note: string; brood: number; queenSeen: boolean; temper: string };
type Stored = Page & { version: number };
type Field = keyof Page;

const OVERLAP = flag("overlap", "newest-after") as "newest-after" | "stop-older" | "free";
const CLASH = flag("clash", "merge") as "merge" | "theirs" | "overwrite";
const LEAVING = flag("leaving", "flush") as "flush" | "keep-timer";
const WAIT = Number(flag("wait", 900));
const TROUBLE = flag("trouble", "again-later") as "again-later" | "tell";
const STATUS = flag("status", "honest") as "honest" | "saved-anyway";
const HIVES = ["Amber", "Birch", "Clover"];
const EMPTY: Page = { note: "", brood: 0, queenSeen: false, temper: "calm" };

const book = rt.atom("book", { hive: "Amber", page: EMPTY, loading: true, status: "", warning: "" });
Alpine.store("book", { ...book.get() });
book.subscribe((v) => Object.assign(Alpine.store("book") as object, v));
const show = (part: Partial<ReturnType<typeof book.get>>) => book.update((b) => ({ ...b, ...part }));

function send(method: string, url: string, body: unknown, done: (status: number, data: any) => void): XMLHttpRequest {
  const x = new XMLHttpRequest();
  x.open(method, url);
  x.timeout = 12000;
  x.setRequestHeader("Content-Type", "application/json");
  x.onload = () => {
    let data: unknown = null;
    try {
      data = JSON.parse(x.responseText);
    } catch {
      /* not JSON */
    }
    done(x.status, data);
  };
  x.onerror = x.ontimeout = () => done(0, null);
  x.send(body === undefined ? null : JSON.stringify(body));
  return x;
}

/** One hive's page: what we know, what was changed here and is not stored yet, and the save under way. */
class HivePage {
  copy: Page | null = null;
  version = 0;
  dirty: Partial<Page> = {};
  private timer: ReturnType<typeof setTimeout> | undefined;
  private current: XMLHttpRequest | null = null;
  private more = false;

  constructor(readonly hive: string) {}

  private get url() {
    return `/api/docs/hive-${this.hive.toLowerCase()}`;
  }
  private get open() {
    return book.get().hive === this.hive;
  }
  private get clean() {
    return Object.keys(this.dirty).length === 0;
  }
  private tell(status: string, warning = "") {
    if (this.open) show({ status, warning });
    else if (warning) show({ warning: `${this.hive}: ${warning}` });
  }

  load() {
    send("GET", this.url, undefined, (status, data: Stored | null) => {
      if (status !== 200 || !data) {
        if (this.open && !this.copy) {
          show({ warning: "The notebook page is stuck. Turning it again…" });
          setTimeout(() => this.open && !this.copy && this.load(), 2500);
        }
        return;
      }
      if (this.current || !this.clean) return;
      this.take(data);
      if (this.open) show({ page: this.copy!, loading: false, warning: "" });
    });
  }

  private take(data: Stored) {
    this.version = data.version;
    this.copy = { note: data.note ?? "", brood: data.brood ?? 0, queenSeen: !!data.queenSeen, temper: data.temper ?? "calm" };
  }

  change(part: Partial<Page>) {
    if (!this.copy) return;
    this.copy = { ...this.copy, ...part };
    this.dirty = { ...this.dirty, ...part };
    show({ page: this.copy, status: "Not saved yet", warning: "" });
    this.later(WAIT);
  }

  private later(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), ms);
  }

  leave() {
    if (LEAVING === "flush") this.save();
  }

  save(withVersion = true) {
    clearTimeout(this.timer);
    if (this.clean || !this.copy) return;
    if (this.current && OVERLAP === "newest-after") {
      this.more = true;
      return;
    }
    if (this.current && OVERLAP === "stop-older") this.current.abort();
    const part = this.dirty;
    this.dirty = {};
    this.tell("Saving…");
    const request: XMLHttpRequest = send("PUT", this.url, { ...this.copy, ...(withVersion ? { version: this.version } : {}) }, (status, data) => {
      if (this.current === request) this.current = null;
      this.answered(status, data, part);
      if (this.more && !this.current) {
        this.more = false;
        this.save();
      }
    });
    request.onabort = () => {
      this.dirty = { ...part, ...this.dirty };
    };
    this.current = request;
  }

  private answered(status: number, data: any, part: Partial<Page>) {
    if (status >= 200 && status < 300) {
      if (typeof data?.version === "number") this.version = data.version;
      return this.tell(this.clean ? "All saved" : "Not saved yet");
    }
    if (status === 409 && data?.current) {
      const mine = { ...part, ...this.dirty };
      if (CLASH === "overwrite") {
        this.dirty = mine;
        return this.save(false);
      }
      this.take(data.current as Stored);
      if (CLASH === "merge") {
        this.copy = { ...this.copy!, ...mine };
        this.dirty = mine;
        if (this.open) show({ page: this.copy });
        return this.later(50);
      }
      this.dirty = {};
      if (this.open) show({ page: this.copy!, status: "Changed by Jorun", warning: "Jorun wrote on this page too. Her version is shown." });
      return;
    }
    if (STATUS === "saved-anyway") return this.tell("All saved");
    this.dirty = { ...part, ...this.dirty };
    const refused = status >= 400 && status < 500 && status !== 429;
    this.tell("Not saved", refused ? data?.message ?? data?.error ?? "This page was not accepted." : "The notebook is offline.");
    if (!refused && TROUBLE === "again-later") this.later(3500);
  }
}

const pages = new Map(HIVES.map((h) => [h, new HivePage(h)]));
const page = () => pages.get(book.get().hive)!;

function turnTo(hive: string) {
  if (hive === book.get().hive) return;
  page().leave();
  const next = pages.get(hive)!;
  show({ hive, page: next.copy ?? EMPTY, loading: !next.copy, status: "", warning: "" });
  next.load();
}

Alpine.data("notebook", () => ({
  hives: HIVES,
  get book() {
    return Alpine.store("book") as ReturnType<typeof book.get>;
  },
  get words() {
    return this.book.page.note.split(/\s+/).filter(Boolean).length;
  },
  turnTo,
  set(field: Field, value: Page[Field]) {
    page().change({ [field]: value });
  },
  frames(by: number) {
    page().change({ brood: Math.min(10, Math.max(0, book.get().page.brood + by)) });
  },
  saveNow: () => page().save(),
}));

document.getElementById("app")!.innerHTML = `
  <main x-data="notebook">
    <h1>Hive notebook</h1>
    <nav><template x-for="h in hives" :key="h"><button type="button" :aria-current="h === book.hive" @click="turnTo(h)" x-text="h"></button></template></nav>
    <p role="alert" :hidden="!book.warning" x-text="book.warning"></p>
    <p :hidden="!book.loading">Opening the page…</p>
    <section :hidden="book.loading">
      <h2 x-text="'Hive ' + book.hive"></h2>
      <textarea name="note" rows="4" :value="book.page.note" @input="set('note', $event.target.value)"></textarea>
      <p x-text="words + ' words'"></p>
      <p>Frames with brood: <button type="button" class="frame" @click="frames(-1)">−</button> <b x-text="book.page.brood"></b> <button type="button" class="frame" @click="frames(1)">+</button></p>
      <label><input type="checkbox" name="queen" :checked="book.page.queenSeen" @change="set('queenSeen', $event.target.checked)"> <span x-text="book.page.queenSeen ? 'Queen seen' : 'Queen not seen'"></span></label>
      <select name="temper" :value="book.page.temper" @change="set('temper', $event.target.value)"><option>calm</option><option>nervous</option><option>angry</option></select>
      <p>The bees are <span x-text="book.page.temper"></span>.</p>
      <footer><i x-text="book.status"></i> <button type="button" class="now" :hidden="!book.status.startsWith('Not saved')" @click="saveNow()">Save now</button></footer>
    </section>
  </main>`;
Alpine.start();
page().load();
