// Stack strings as frames (src/platform/stack.ts): the forms each engine writes, files with awkward names, the
// limits, and the time the worst lines take.
import { describe, expect, it } from "vitest";
import { cleanFrames } from "../src/platform/model.js";
import { parseStack, STACK_CHARS_MAX, STACK_LINE_MAX, STACK_LINES_MAX } from "../src/platform/stack.js";

/** The frames of one line (a header is added so a single V8 line is read as V8). */
const one = (line: string) => parseStack(`Error: x\n${line}`);

describe("platform stack: V8 (Chrome, Edge, Node)", () => {
  it("reads a whole stack, the caller first", () => {
    const stack = [
      "TypeError: Cannot read properties of undefined (reading 'id')",
      "    at renderRow (https://shop.example.com/assets/index-4f3a2b1c.js:12:3456)",
      "    at Array.map (<anonymous>)",
      "    at Object.render [as draw] (https://shop.example.com/assets/index-4f3a2b1c.js:12:1200)",
      "    at async Promise.all (index 0)",
      "    at async load (https://shop.example.com/assets/vendor-99aa.js:1:77)",
      "    at https://shop.example.com/assets/index-4f3a2b1c.js:1:5",
    ].join("\n");
    expect(parseStack(stack)).toEqual([
      { file: "https://shop.example.com/assets/index-4f3a2b1c.js", line: 1, col: 5 },
      { fn: "load", file: "https://shop.example.com/assets/vendor-99aa.js", line: 1, col: 77 },
      { fn: "Promise.all" },
      { fn: "Object.render", file: "https://shop.example.com/assets/index-4f3a2b1c.js", line: 12, col: 1200 },
      { fn: "Array.map" },
      { fn: "renderRow", file: "https://shop.example.com/assets/index-4f3a2b1c.js", line: 12, col: 3456 },
    ]);
  });

  it("reads each frame form", () => {
    expect(one("    at fn (/app/src/a.js:10:5)")).toEqual([{ fn: "fn", file: "/app/src/a.js", line: 10, col: 5 }]);
    expect(one("    at /app/src/a.js:10:5")).toEqual([{ file: "/app/src/a.js", line: 10, col: 5 }]);
    expect(one("    at async fn (/app/src/a.js:10:5)")).toEqual([{ fn: "fn", file: "/app/src/a.js", line: 10, col: 5 }]);
    expect(one("    at async /app/src/a.mjs:3:1")).toEqual([{ file: "/app/src/a.mjs", line: 3, col: 1 }]);
    expect(one("    at new Foo (/app/src/a.js:10:5)")).toEqual([{ fn: "new Foo", file: "/app/src/a.js", line: 10, col: 5 }]);
    expect(one("    at Object.<anonymous> (/app/src/a.js:1:2)")).toEqual([{ fn: "Object.<anonymous>", file: "/app/src/a.js", line: 1, col: 2 }]);
    expect(one("    at <anonymous> (/app/src/a.js:1:2)")).toEqual([{ file: "/app/src/a.js", line: 1, col: 2 }]);
    expect(one("    at Foo.bar [as baz] (/app/src/a.js:1:2)")).toEqual([{ fn: "Foo.bar", file: "/app/src/a.js", line: 1, col: 2 }]);
    expect(one("    at fn (native)")).toEqual([{ fn: "fn" }]);
    expect(one("    at Generator.next (<anonymous>)")).toEqual([{ fn: "Generator.next" }]);
    expect(one("    at get value (/app/src/a.js:7:9)")).toEqual([{ fn: "get value", file: "/app/src/a.js", line: 7, col: 9 }]);
  });

  it("reads Node's own files and module addresses", () => {
    expect(one("    at Module._compile (node:internal/modules/cjs/loader:1105:14)")).toEqual([{ fn: "Module._compile", file: "node:internal/modules/cjs/loader", line: 1105, col: 14 }]);
    expect(one("    at node:internal/main/run_main_module:23:47")).toEqual([{ file: "node:internal/main/run_main_module", line: 23, col: 47 }]);
    expect(one("    at file:///home/app/server.mjs:4:9")).toEqual([{ file: "file:///home/app/server.mjs", line: 4, col: 9 }]);
    expect(one("    at processTicksAndRejections (node:internal/process/task_queues:96:5)")).toEqual([{ fn: "processTicksAndRejections", file: "node:internal/process/task_queues", line: 96, col: 5 }]);
  });

  it("gives an eval frame the place in the real file that called eval", () => {
    expect(one("    at eval (eval at run (https://x.example/a.js:10:20), <anonymous>:1:2)")).toEqual([{ fn: "eval", file: "https://x.example/a.js", line: 10, col: 20 }]);
    expect(one("    at Object.eval (eval at <anonymous> (eval at run (/app/a.js:3:4)), <anonymous>:1:1)")).toEqual([{ fn: "Object.eval", file: "/app/a.js", line: 3, col: 4 }]);
    expect(one("    at eval (eval at run (C:\\Program Files (x86)\\app\\a.js:3:4), <anonymous>:1:1)")).toEqual([{ fn: "eval", file: "C:\\Program Files (x86)\\app\\a.js", line: 3, col: 4 }]);
    // an eval with no place: the function alone
    expect(one("    at eval (eval at run, <anonymous>:1:1)")).toEqual([{ fn: "eval" }]);
    // evals nested deeper than is followed: no file is made up
    const deep = `    at eval (${"eval at f (".repeat(12)}/app/a.js:1:2${")".repeat(12)}, <anonymous>:1:1)`;
    expect(one(deep)).toEqual([{ fn: "eval" }]);
  });

  it("reads files whose names hold brackets, spaces, an @ or colons", () => {
    expect(one("    at fn (C:\\Program Files (x86)\\My App\\main.js:10:5)")).toEqual([{ fn: "fn", file: "C:\\Program Files (x86)\\My App\\main.js", line: 10, col: 5 }]);
    expect(one("    at C:\\Program Files (x86)\\My App\\main.js:10:5")).toEqual([{ file: "C:\\Program Files (x86)\\My App\\main.js", line: 10, col: 5 }]);
    expect(one("    at fn (/srv/my app (copy)/x(1).js:1:2)")).toEqual([{ fn: "fn", file: "/srv/my app (copy)/x(1).js", line: 1, col: 2 }]);
    expect(one("    at /srv/my app (copy)/x(1).js:1:2")).toEqual([{ file: "/srv/my app (copy)/x(1).js", line: 1, col: 2 }]);
    expect(one("    at fn (https://cdn.example.com/npm/pkg@4.1.0/dist/x.js:1:2)")).toEqual([{ fn: "fn", file: "https://cdn.example.com/npm/pkg@4.1.0/dist/x.js", line: 1, col: 2 }]);
    expect(one("    at fn (http://[::1]:3000/app.js:10:5)")).toEqual([{ fn: "fn", file: "http://[::1]:3000/app.js", line: 10, col: 5 }]);
    expect(one("    at http://[2001:db8::1]:8080/app.js:10:5")).toEqual([{ file: "http://[2001:db8::1]:8080/app.js", line: 10, col: 5 }]);
    expect(one("    at fn (blob:https://app.example.com/0b1c2d3e-aaaa-bbbb-cccc-0123456789ab:1:99)")).toEqual([{ fn: "fn", file: "blob:https://app.example.com/0b1c2d3e-aaaa-bbbb-cccc-0123456789ab", line: 1, col: 99 }]);
    expect(one("    at fn (webpack-internal:///./src/index.js:10:5)")).toEqual([{ fn: "fn", file: "webpack-internal:///./src/index.js", line: 10, col: 5 }]);
    expect(one("    at fn (file:///C:/Users/me/app/x.js:1:2)")).toEqual([{ fn: "fn", file: "file:///C:/Users/me/app/x.js", line: 1, col: 2 }]);
    expect(one("    at D:\\work\\x.js:7")).toEqual([{ file: "D:\\work\\x.js", line: 7 }]);
  });

  it("reads extension, data, React Native and Node module addresses", () => {
    expect(one("    at chrome-extension://abcdef/content.js:1:2")).toEqual([{ file: "chrome-extension://abcdef/content.js", line: 1, col: 2 }]);
    expect(one("    at x (data:text/javascript,foo:1:2)")).toEqual([{ fn: "x", file: "data:text/javascript,foo", line: 1, col: 2 }]);
    expect(one("    at fn (index.bundle?platform=ios&dev=true:1:2)")).toEqual([{ fn: "fn", file: "index.bundle?platform=ios&dev=true", line: 1, col: 2 }]);
    expect(one("    at Object.<anonymous> (file:///C:/x.js:1:2)")).toEqual([{ fn: "Object.<anonymous>", file: "file:///C:/x.js", line: 1, col: 2 }]);
    expect(one("    at new Promise (<anonymous>)")).toEqual([{ fn: "new Promise" }]);
    expect(one("    at fn (file.js)")).toEqual([{ fn: "fn", file: "file.js" }]);
    expect(one("    at Object.eval [as foo] (eval at <anonymous> (/x.js:3:4), <anonymous>:1:1)")).toEqual([{ fn: "Object.eval", file: "/x.js", line: 3, col: 4 }]);
  });

  it("reads WebAssembly and Hermes frames", () => {
    expect(one("    at add (https://x.example/m.wasm:wasm-function[12]:0x1a2b)")).toEqual([{ fn: "add", file: "https://x.example/m.wasm" }]);
    expect(one("    at wasm://wasm/9f8e7d6c:wasm-function[3]:0x44")).toEqual([{ file: "wasm://wasm/9f8e7d6c" }]);
    expect(one("    at render (address at index.android.bundle:1:23456)")).toEqual([{ fn: "render", file: "index.android.bundle", line: 1, col: 23456 }]);
  });

  it("does not read a message's lines as frames", () => {
    const stack = ["Error: could not mail jo@example.com:25", "at least one address is needed", "    details: none", "    at send (/app/mail.js:5:9)"].join("\n");
    expect(parseStack(stack)).toEqual([{ fn: "send", file: "/app/mail.js", line: 5, col: 9 }]);
    expect(parseStack("Error: nothing here\n    at <anonymous>")).toEqual([]);
  });

  it("keeps a line number only when it is 1 or more", () => {
    expect(one("    at fn (/app/a.js:0:0)")).toEqual([{ fn: "fn", file: "/app/a.js" }]);
    expect(one("    at fn (/app/a.js:3:0)")).toEqual([{ fn: "fn", file: "/app/a.js", line: 3 }]);
    // a number longer than nine digits is not a position
    expect(one("    at fn (/app/a.js:12345678901:5)")).toEqual([{ fn: "fn", file: "/app/a.js:12345678901", line: 5 }]);
  });
});

describe("platform stack: SpiderMonkey and JavaScriptCore (Firefox, Safari)", () => {
  it("reads a Firefox stack", () => {
    const stack = ["boom@https://x.example/assets/app.js:4:11", "run/<@https://x.example/assets/app.js:9:5", "async*load@https://x.example/assets/app.js:20:3", "@https://x.example/assets/app.js:30:1", ""].join("\n");
    expect(parseStack(stack)).toEqual([
      { file: "https://x.example/assets/app.js", line: 30, col: 1 },
      { fn: "load", file: "https://x.example/assets/app.js", line: 20, col: 3 },
      { fn: "run/<", file: "https://x.example/assets/app.js", line: 9, col: 5 },
      { fn: "boom", file: "https://x.example/assets/app.js", line: 4, col: 11 },
    ]);
  });

  it("reads a Safari stack", () => {
    const stack = ["https://x.example/app.js:48:22", "foo@https://x.example/app.js:52:15", "forEach@[native code]", "[native code]", "global code@https://x.example/app.js:108:107", "eval code@"].join("\n");
    expect(parseStack(stack)).toEqual([
      { fn: "eval code" },
      { fn: "global code", file: "https://x.example/app.js", line: 108, col: 107 },
      { fn: "forEach" },
      { fn: "foo", file: "https://x.example/app.js", line: 52, col: 15 },
      { file: "https://x.example/app.js", line: 48, col: 22 },
    ]);
  });

  it("reads Safari's module code and native frames, and Firefox's own and extension addresses", () => {
    expect(parseStack("module code@https://x.example/app.js:1:2\npromiseReactionJob@[native code]")).toEqual([{ fn: "promiseReactionJob" }, { fn: "module code", file: "https://x.example/app.js", line: 1, col: 2 }]);
    expect(parseStack("fn@resource://gre/modules/x.sys.mjs:10:5")).toEqual([{ fn: "fn", file: "resource://gre/modules/x.sys.mjs", line: 10, col: 5 }]);
    expect(parseStack("@moz-extension://abc/x.js:1:2")).toEqual([{ file: "moz-extension://abc/x.js", line: 1, col: 2 }]);
    expect(parseStack("foo@\nbar@https://x.example/a.js:5:6")).toEqual([{ fn: "bar", file: "https://x.example/a.js", line: 5, col: 6 }, { fn: "foo" }]);
  });

  it("gives a Firefox eval frame the real file and the line that called eval", () => {
    expect(parseStack("@https://x.example/a.js line 3 > eval:1:1")).toEqual([{ file: "https://x.example/a.js", line: 3 }]);
    expect(parseStack("anonymous@https://x.example/a.js line 7 > Function:1:8")).toEqual([{ fn: "anonymous", file: "https://x.example/a.js", line: 7 }]);
    expect(parseStack("f@https://x.example/a.js line 3 > eval line 1 > eval:1:1")).toEqual([{ fn: "f", file: "https://x.example/a.js", line: 3 }]);
  });

  it("reads files whose names hold an @, brackets, spaces or colons", () => {
    expect(parseStack("fn@https://x.example/node_modules/@scope/pkg/x.js:1:2")).toEqual([{ fn: "fn", file: "https://x.example/node_modules/@scope/pkg/x.js", line: 1, col: 2 }]);
    expect(parseStack("@https://x.example/node_modules/@scope/pkg/x.js:1:2")).toEqual([{ file: "https://x.example/node_modules/@scope/pkg/x.js", line: 1, col: 2 }]);
    expect(parseStack("https://x.example/node_modules/@scope/pkg/x.js:1:2")).toEqual([{ file: "https://x.example/node_modules/@scope/pkg/x.js", line: 1, col: 2 }]);
    expect(parseStack("fn@file:///C:/Program Files (x86)/My App/x.js:1:2")).toEqual([{ fn: "fn", file: "file:///C:/Program Files (x86)/My App/x.js", line: 1, col: 2 }]);
    expect(parseStack("fn@http://[::1]:3000/app.js:10:5")).toEqual([{ fn: "fn", file: "http://[::1]:3000/app.js", line: 10, col: 5 }]);
    expect(parseStack("fn@blob:https://app.example.com/0b1c2d3e:1:99")).toEqual([{ fn: "fn", file: "blob:https://app.example.com/0b1c2d3e", line: 1, col: 99 }]);
    expect(parseStack("blob:https://app.example.com/0b1c2d3e:1:99")).toEqual([{ file: "blob:https://app.example.com/0b1c2d3e", line: 1, col: 99 }]);
    expect(parseStack("fn@webpack-internal:///./src/index.js:10:5")).toEqual([{ fn: "fn", file: "webpack-internal:///./src/index.js", line: 10, col: 5 }]);
    expect(parseStack("@http://path/to/file.js:48")).toEqual([{ file: "http://path/to/file.js", line: 48 }]);
  });

  it("does not read a message's lines as frames", () => {
    expect(parseStack("TypeError: undefined is not an object (evaluating 'a.b')\nfoo@https://x.example/app.js:1:2")).toEqual([{ fn: "foo", file: "https://x.example/app.js", line: 1, col: 2 }]);
    expect(parseStack("Error: write to jo@example.com failed")).toEqual([]);
    expect(parseStack("Error: status 404")).toEqual([]);
  });
});

describe("platform stack: limits", () => {
  it("gives an empty list for anything that is not a stack", () => {
    for (const v of [undefined, null, 5, {}, [], "", "   ", "\n\n\n", "Error: no frames"]) expect(parseStack(v as string)).toEqual([]);
  });

  it("reads Windows line ends", () => {
    expect(parseStack("Error: x\r\n    at a (/app/a.js:1:2)\r\n    at b (/app/b.js:3:4)\r\n")).toEqual([
      { fn: "b", file: "/app/b.js", line: 3, col: 4 },
      { fn: "a", file: "/app/a.js", line: 1, col: 2 },
    ]);
  });

  it("reads at most STACK_LINES_MAX lines", () => {
    const lines = ["Error: deep"];
    for (let i = 0; i < 500; i++) lines.push(`    at f${i} (/app/a.js:${i + 1}:1)`);
    const frames = parseStack(lines.join("\n"));
    expect(frames).toHaveLength(STACK_LINES_MAX - 1);
    // the frames nearest the raise are the ones read; the caller first
    expect(frames[frames.length - 1]).toEqual({ fn: "f0", file: "/app/a.js", line: 1, col: 1 });
    expect(frames[0]!.fn).toBe(`f${STACK_LINES_MAX - 2}`);
  });

  it("reads a line's first STACK_LINE_MAX characters: a longer line gives its function only", () => {
    const long = `    at decode (data:text/javascript;base64,${"A".repeat(5000)}:1:2)`;
    expect(one(long)).toEqual([{ fn: "decode" }]);
    expect(one(`    at ${"x".repeat(5000)}`)).toEqual([]);
    expect(parseStack(`${"f".repeat(10)}@https://x.example/${"a".repeat(5000)}.js:1:2`)).toEqual([{ fn: "ffffffffff" }]);
    expect(parseStack(`https://x.example/${"a".repeat(5000)}.js:1:2`)).toEqual([]);
    const fits = `    at fn (/app/${"a".repeat(STACK_LINE_MAX - 30)}.js:1:2)`;
    expect(fits.trim().length).toBeLessThanOrEqual(STACK_LINE_MAX);
    expect(one(fits)[0]).toMatchObject({ fn: "fn", line: 1, col: 2 });
  });

  it("looks at nothing past STACK_CHARS_MAX characters", () => {
    const stack = `Error: ${"m".repeat(STACK_CHARS_MAX)}\n    at late (/app/a.js:1:2)`;
    expect(parseStack(stack)).toEqual([]);
    const near = `Error: ${"m".repeat(50_000)}\n    at near (/app/a.js:1:2)`;
    expect(parseStack(near)).toEqual([{ fn: "near", file: "/app/a.js", line: 1, col: 2 }]);
  });

  it("gives frames the model keeps as they are", () => {
    const frames = parseStack("Error: x\n    at save (https://shop.example.com/assets/index-4f3a2b1c.js:12:3456)\n    at /app/src/server.js:4:1");
    expect(cleanFrames(frames)).toEqual([
      { file: "app/src/server.js", line: 4, col: 1 },
      { fn: "save", file: "assets/index-4f3a2b1c.js", line: 12, col: 3456 },
    ]);
  });

  it("stays fast on hostile lines", () => {
    const n = STACK_LINE_MAX;
    const worst = [
      `at ${"(".repeat(n)}`,
      `at ${" (".repeat(n / 2)})`,
      `at ${" (".repeat(n / 2)}:1:2)`,
      `at ${")".repeat(n)}`,
      `at ${":1".repeat(n / 2)}`,
      `at ${"1".repeat(n)}:1:1`,
      `at ${" [as ".repeat(n / 5)}] (a:1:1)`,
      `at eval (${"eval at x (".repeat(n / 11)})`,
      `at eval (${"eval at ".repeat(n / 8)}`,
      `at ${"async ".repeat(n / 6)}`,
      `at ${"new ".repeat(n / 4)}(a.js:1:1)`,
      `at x (${":wasm-function[".repeat(n / 15)})`,
      "@".repeat(n),
      `${"a".repeat(n - 10)}@`,
      `${"*".repeat(n - 10)}@x:1:1`,
      `${" line 1 > ".repeat(n / 10)}`,
      `x@${" line ".repeat(n / 6)} > eval:1:1`,
      `x@${" > ".repeat(n / 3)}`,
      `${"a:".repeat(n / 2)}`,
      `x@${"9".repeat(n)}`,
      `http://${":".repeat(n)}`,
      `/${"/".repeat(n)}:1:1`,
      "\t".repeat(n),
      " ".repeat(n),
    ];
    for (const line of worst) {
      // 100 copies of the line, as a V8 stack and as the other kind, and one string far over every limit
      const block = Array.from({ length: STACK_LINES_MAX }, () => line).join("\n");
      for (const stack of [block, `Error: x\n    at a (/a.js:1:1)\n${block}`, line.repeat(2000), `${line}\n`.repeat(20_000)]) {
        // the quickest of three: a busy machine can hold one run up, a pattern that goes back and forth is slow each time
        let ms = Infinity;
        for (let k = 0; k < 3 && ms >= 100; k++) {
          const t0 = performance.now();
          expect(parseStack(stack).length).toBeLessThanOrEqual(STACK_LINES_MAX);
          ms = Math.min(ms, performance.now() - t0);
        }
        expect(ms, `${line.slice(0, 24)}... took ${ms.toFixed(1)} ms`).toBeLessThan(100);
      }
    }
  });
});
