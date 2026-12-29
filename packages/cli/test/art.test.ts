// The welcome card and its mark (src/art.mjs, src/tui.mjs card): rows that line up, the right words for who is
// there, and never drawn where it cannot be.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canDraw, MARK, markRows } from "../src/art.mjs";
import { nearest } from "../src/cli.mjs";
import { card, firstName, folderName, masthead, nextBlock } from "../src/tui.mjs";
import { isolate, printed } from "./helpers.js";

isolate();

const plain = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, "");

describe("genclass: the welcome card (src/art.mjs header, src/tui.mjs card)", () => {
  it("the mark is the wireframe G in one ink: twenty rows of forty pixels, drawn as ten lines of twenty characters", () => {
    expect(MARK).toHaveLength(20);
    expect(new Set(MARK.map((r) => r.length))).toEqual(new Set([40]));
    expect(MARK.join("")).toMatch(/^[.#]+$/);
    const lines = markRows();
    expect(lines).toHaveLength(10);
    expect(new Set(lines.map((l) => [...l].length))).toEqual(new Set([20]));
    // the terminal's own text colour: no colour codes, so it reads on a dark and on a light window
    expect(lines.join("")).toMatch(/^[ ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█]+$/);
  });

  it("the mark is the logo the dashboard draws (telemetry-worker/src/mark.ts), pixel by pixel", () => {
    const source = readFileSync(new URL("../../../telemetry-worker/src/mark.ts", import.meta.url), "utf8");
    const path = /M4\.60 [\d. MLZ]+Z/.exec(source)?.[0] ?? "";
    const shapes = path.split("Z").filter(Boolean).map((s) => s.split(/[ML]/).filter(Boolean).map((p) => p.trim().split(" ").map(Number)));
    expect(shapes).toHaveLength(3);
    const inside = (x: number, y: number) =>
      shapes.reduce((hit, s) => s.reduce((h, [ax, ay], i) => {
        const [bx, by] = s[(i + 1) % s.length];
        return ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !h : h;
      }, hit), false);
    const [xs, ys] = [0, 1].map((k) => shapes.flat().map((p) => p[k]));
    const [left, top] = [Math.min(...xs), Math.min(...ys)];
    const [w, h] = [(Math.max(...xs) - left) / 40, (Math.max(...ys) - top) / 20];
    let differ = 0;
    MARK.forEach((row, r) => [...row].forEach((cell, col) => {
      let n = 0;
      for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) if (inside(left + (col + (i + 0.5) / 8) * w, top + (r + (j + 0.5) / 8) * h)) n++;
      if (n > 32 !== (cell === "#")) differ++;
    }));
    // a pixel or two on an edge may be tidied by hand
    expect(differ).toBeLessThanOrEqual(4);
  });

  it("is drawn only on a terminal that has the characters and the room", () => {
    const tty = process.stdout.isTTY;
    try {
      process.stdout.isTTY = false;
      expect(canDraw(120, {}, "darwin")).toBe(false);
      process.stdout.isTTY = true;
      expect(canDraw(120, {}, "darwin")).toBe(true);
      expect(canDraw(58, {}, "darwin")).toBe(true); // a narrow window still gets the card
      expect(canDraw(43, {}, "linux")).toBe(false);
      expect(canDraw(120, { TERM: "dumb" }, "linux")).toBe(false);
      expect(canDraw(120, {}, "win32")).toBe(false);
      expect(canDraw(120, { WT_SESSION: "1" }, "win32")).toBe(true);
      expect(canDraw(undefined, {}, "darwin")).toBe(false);
    } finally {
      process.stdout.isTTY = tty;
    }
  });

  it("every row of the card is as wide as the rule under the other screens, whoever is there", async () => {
    const cols = process.stdout.columns;
    try {
      for (const width of [58, 72, 120]) {
        process.stdout.columns = width;
        for (const h of [
          { app: "shop", framework: "Vite + React", account: "ada@example.com", plan: "Team", cwd: "/home/ada/shop", version: "9.9.9" },
          { app: "a-very-long-application-name-that-goes-on-and-on", framework: "Next.js 16 (App Router)", account: null, plan: null, cwd: `/x/${"deep/".repeat(30)}app`, version: "9.9.9" },
        ]) {
          const lines = plain(await printed(() => card(h))).split("\n").filter((l) => /[│╭╰]/.test(l));
          expect(lines.length).toBeGreaterThan(10);
          const want = Math.max(60, Math.min(96, width)) - 2;
          expect(new Set(lines.map((l) => [...l].length)), `${width} columns`).toEqual(new Set([want]));
        }
      }
    } finally {
      process.stdout.columns = cols;
    }
  });

  it("someone signed in is welcomed back (by their GitHub name, never by the start of an email); a new person is told what GenClass does", async () => {
    const back = plain(await printed(() => card({ app: "shop", framework: "Vite + React", account: "ada.lovelace@example.com", plan: "Team", cwd: "/home/ada/shop", version: "9.9.9" })));
    expect(back).toContain("╭─ GenClass ─");
    expect(back).toContain(" v9.9.9 ─╮");
    expect(back).toContain("Welcome back!");
    expect(back).not.toContain("Welcome back, Ada");
    expect(plain(await printed(() => card({ account: "GitHub ada-l", version: "1" })))).toContain("Welcome back, Adal!");
    expect(back).toContain("ada.lovelace@example.com • Team plan");
    expect(back).toContain("shop • Vite + React");
    expect(back).not.toContain("Finds what breaks");
    const fresh = plain(await printed(() => card({ app: "shop", framework: null, account: null, plan: null, cwd: "/home/ada/shop", version: "9.9.9" })));
    expect(fresh).toContain("Welcome to GenClass");
    expect(fresh).toContain("Finds what breaks in your web app,");
    expect(fresh).toContain("not signed in");
    // a server's or a project's text cannot draw on the card
    const odd = plain(await printed(() => card({ app: "shop\u001b[2J\u0007", account: "x@example.com", version: "1" })));
    expect(odd).not.toMatch(/\u0007|\u001b/);
    // a test host is said under the card
    expect(plain(await printed(() => card({ account: null, host: "http://localhost:8797", version: "1" })))).toContain("talking to http://localhost:8797");
  });

  it("the home opens on the mark too, with the app, the account, its plan and the folder beside it, inside any window", async () => {
    const cols = process.stdout.columns;
    try {
      for (const width of [58, 72, 120]) {
        process.stdout.columns = width;
        for (const h of [
          { app: "shop", framework: "Vite + React", account: "ada@example.com", plan: "Solo Dev", cwd: "/home/ada/shop", version: "9.9.9" },
          { app: "a-very-long-application-name-that-goes-on-and-on", framework: "Next.js 16 (App Router)", account: `${"long".repeat(12)}@example.com`, plan: "Solo Dev", cwd: `/x/${"deep/".repeat(30)}app`, version: "9.9.9" },
          { account: null, version: "9.9.9" },
        ]) {
          const lines = plain(await printed(() => masthead(h))).split("\n");
          for (const l of lines) expect([...l].length, l).toBeLessThanOrEqual(Math.max(60, Math.min(96, width)) - 2);
          // every line of the mark, whole and in order, with the words to its right
          expect(lines.slice(1, 11).map((l) => l.slice(2, 22).trimEnd())).toEqual(markRows().map((l) => l.trimEnd()));
          expect(lines.join("\n")).toContain("GenClass v9.9.9");
        }
      }
      process.stdout.columns = 58;
      const said = plain(await printed(() => masthead({ app: "shop", framework: "Vite + React", account: "ada@example.com", plan: "Solo Dev", cwd: "/home/ada/shop", version: "1" })));
      for (const words of ["shop • Vite + React", "ada@example.com • Solo Dev plan", "/home/ada/shop"]) expect(said).toContain(words);
      expect(plain(await printed(() => masthead({ account: null, version: "1" })))).toContain("not signed in");
      expect(plain(await printed(() => masthead({ account: null, host: "http://localhost:8797", version: "1" })))).toContain("talking to http://localhost:8797");
      // a server's or a project's text cannot draw on it
      expect(plain(await printed(() => masthead({ app: "shop\u001b[2J\u0007", account: "x@example.com", version: "1" })))).not.toMatch(/\u0007|\u001b/);
    } finally {
      process.stdout.columns = cols;
    }
  });

  it("names: a GitHub name, capitalised; nothing for an email address (walk58@... is not a name) or no name at all", () => {
    expect(firstName("mehar@genclass.dev")).toBeNull();
    expect(firstName("walk58@example.com")).toBeNull();
    expect(firstName("GitHub octo-cat")).toBe("Octocat");
    expect(firstName("account acct0000000000000000001")).toBeNull();
    expect(firstName("")).toBeNull();
    expect(firstName("\u001b[31m@example.com")).toBeNull();
  });

  it("folders: the home folder is ~, and a long path keeps its end", () => {
    expect(folderName("/Users/ada/code/shop", 48, "/Users/ada")).toBe("~/code/shop");
    expect(folderName("/Users/ada", 48, "/Users/ada")).toBe("~");
    expect(folderName("/Users/adam/shop", 48, "/Users/ada")).toBe("/Users/adam/shop");
    const long = folderName(`/srv/${"deep/".repeat(20)}shop`, 30, "/Users/ada");
    expect([...long]).toHaveLength(30);
    expect(long.startsWith("…")).toBe(true);
    expect(long.endsWith("deep/shop")).toBe(true);
  });

  it("what comes next stands beside a bar, title on the first line", async () => {
    const said = plain(await printed(() => nextBlock("Sign in", "Opens genclass.dev in your browser.")));
    const lines = said.split("\n").filter(Boolean);
    expect(lines[0]).toMatch(/^ {2}[▎|] Next {2}Sign in$/);
    expect(lines[1]).toMatch(/^ {2}[▎|] Opens genclass\.dev in your browser\.$/);
  });
});

describe("genclass: a mistyped command (src/cli.mjs nearest)", () => {
  it("names the command two edits away at most, and nothing for a word that is none of them", () => {
    expect(nearest("dashbord")).toBe("dashboard");
    expect(nearest("sugest")).toBe("suggest");
    expect(nearest("STATUS")).toBe("status");
    expect(nearest("logn")).toBe("login");
    expect(nearest("frobnicate")).toBeNull();
    expect(nearest("")).toBeNull();
  });
});
