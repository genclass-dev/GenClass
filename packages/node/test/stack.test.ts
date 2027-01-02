// Errors as the protocol wants them (PROTOCOL.md 2.1): type, message, frames from V8's stack text.

import { describe, expect, it } from "vitest";
import { FRAMES_MAX, MESSAGE_MAX, describe as describeError, parseStack } from "../src/stack.js";

const cwd = process.cwd();

function thrower(): never {
  throw new TypeError("bad input");
}

describe("PROTOCOL 2.1 frames from err.stack", () => {
  it("reads a real error: caller first, the raising frame last, app files relative to cwd", () => {
    let err: unknown;
    try {
      thrower();
    } catch (e) {
      err = e;
    }
    const d = describeError(err, cwd);
    expect(d.type).toBe("TypeError");
    expect(d.message).toBe("bad input");
    const last = d.frames[d.frames.length - 1]!;
    expect(last.fn).toBe("thrower");
    expect(last.file).toBe("test/stack.test.ts");
    expect(last.app).toBe(true);
    expect(last.line).toBeGreaterThan(0);
    expect(last.col).toBeGreaterThan(0);
    // the test runner's own frames are a library's, not the app's
    const lib = d.frames.find((f) => f.file?.includes("node_modules"));
    if (lib) expect(lib.app).toBeUndefined();
  });

  it("parses every V8 frame form and keeps no file for (index 0), native and <anonymous>", () => {
    const stack = [
      "Error: boom",
      "    at inner (/srv/app/src/a.js:10:5)",
      "    at async Server.handle (file:///srv/app/src/server.mjs:3:9)",
      "    at /srv/app/node_modules/express/lib/router.js:7:1",
      "    at new Thing (/srv/app/src/thing.js:2:3)",
      "    at Array.map (<anonymous>)",
      "    at Promise.all (index 0)",
      "    at JSON.parse (native)",
      "    at node:internal/process/task_queues:95:5",
      "    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
      "    at eval (eval at run (/srv/app/src/e.js:4:2), <anonymous>:1:1)",
      "    at C:\\app\\win.js:1:2",
    ].join("\n");
    const frames = parseStack(stack, "/srv/app", "Error: boom");
    expect(frames.reverse()).toEqual([
      { fn: "inner", file: "src/a.js", line: 10, col: 5, app: true },
      { fn: "Server.handle", file: "src/server.mjs", line: 3, col: 9, app: true },
      { file: "node_modules/express/lib/router.js", line: 7, col: 1 },
      { fn: "new Thing", file: "src/thing.js", line: 2, col: 3, app: true },
      { fn: "Array.map" },
      { fn: "Promise.all" },
      { fn: "JSON.parse" },
      { file: "node:internal/process/task_queues", line: 95, col: 5 },
      { fn: "process.processTicksAndRejections", file: "node:internal/process/task_queues", line: 105, col: 5 },
      { fn: "eval", file: "src/e.js", line: 4, col: 2, app: true },
      { file: "C:\\app\\win.js", line: 1, col: 2, app: true },
    ]);
  });

  it("reads an anonymous async function's frame ('at async <place>'): its file, not 'async ...'", () => {
    const stack = [
      "Error: x",
      "    at file:///srv/app/src/handler.mjs:1:56",
      "    at async file:///srv/app/src/server.mjs:4:11",
      "    at async /srv/app/src/b.js:2:3",
      "    at async node:internal/modules/esm/loader:9:2",
      "    at async /srv/app/node_modules/lib/x.js:5:6",
    ].join("\n");
    expect(parseStack(stack, "/srv/app", "Error: x").reverse()).toEqual([
      { file: "src/handler.mjs", line: 1, col: 56, app: true },
      { file: "src/server.mjs", line: 4, col: 11, app: true },
      { file: "src/b.js", line: 2, col: 3, app: true },
      { file: "node:internal/modules/esm/loader", line: 9, col: 2 },
      { file: "node_modules/lib/x.js", line: 5, col: 6 },
    ]);
  });

  it("a real error thrown in an anonymous async function after an await", async () => {
    let err: unknown;
    await (async () => {
      await null;
      try {
        throw new RangeError("late");
      } catch (e) {
        err = e;
      }
    })();
    const d = describeError(err, cwd);
    expect(d.frames.every((f) => !f.file?.startsWith("async "))).toBe(true);
    expect(d.frames[d.frames.length - 1]).toMatchObject({ file: "test/stack.test.ts", app: true });
  });

  it("an error whose message is longer than the stack text read still has its frames", () => {
    const d = describeError(new Error("v".repeat(40_000)), cwd);
    expect(d.frames.length).toBeGreaterThan(0);
    expect(d.frames[d.frames.length - 1]!.file).toBe("test/stack.test.ts");
    expect(d.message).toHaveLength(MESSAGE_MAX);
  });

  it("reads a stack of long blank 'at' lines in linear time", () => {
    const line = `    at ${" ".repeat(990)}x`;
    const stack = Array(40).fill(line).join("\n");
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) parseStack(stack, "/srv/app");
    expect(performance.now() - t0).toBeLessThan(100);
  });

  it("a message line that starts with 'at' is not read as a frame", () => {
    const err = new Error("first line\n    at fake (/evil/x.js:1:1)");
    const d = describeError(err, cwd);
    expect(d.frames.some((f) => f.file === "/evil/x.js")).toBe(false);
    expect(d.frames[d.frames.length - 1]!.file).toBe("test/stack.test.ts");
  });

  it("keeps the FRAMES_MAX frames nearest to where it was raised", () => {
    const lines = ["Error: deep"];
    for (let i = 0; i < 80; i++) lines.push(`    at f${i} (/srv/app/x.js:${i + 1}:1)`);
    const frames = parseStack(lines.join("\n"), "/srv/app", "Error: deep");
    expect(frames).toHaveLength(FRAMES_MAX);
    expect(frames[frames.length - 1]!.fn).toBe("f0");
    expect(frames[0]!.fn).toBe(`f${FRAMES_MAX - 1}`);
  });

  it("follows the cause chain: the outermost error is reported, the causes' types are in the message", () => {
    const err = new Error("could not save order", { cause: new TypeError("socket closed", { cause: new RangeError("deep") }) });
    const d = describeError(err, cwd);
    expect(d.type).toBe("Error");
    expect(d.message).toBe("could not save order [cause: TypeError: socket closed] [cause: RangeError: deep]");
  });

  it("a cause that points back to its error is read once", () => {
    const a = new Error("a");
    const b = new Error("b", { cause: a });
    (a as { cause?: unknown }).cause = b;
    expect(describeError(b, cwd).message).toBe("b [cause: Error: a]");
  });

  it("cuts the message to 300 characters", () => {
    const d = describeError(new Error("x".repeat(1000)), cwd);
    expect(d.message).toHaveLength(MESSAGE_MAX);
  });

  it("names a subclass by its constructor and an AggregateError's inner types", () => {
    class PaymentDeclined extends Error {}
    expect(describeError(new PaymentDeclined("no"), cwd).type).toBe("PaymentDeclined");
    const agg = new AggregateError([new TypeError("a"), new RangeError("b")], "two failed");
    expect(describeError(agg, cwd)).toMatchObject({ type: "AggregateError", message: "two failed [errors: TypeError, RangeError]" });
  });

  it("a value that is not an error, and one whose fields throw, never throw", () => {
    expect(describeError("plain text", cwd)).toEqual({ type: "Error", message: "plain text", frames: [] });
    expect(describeError(42, cwd)).toEqual({ type: "Error", message: "42", frames: [] });
    expect(describeError(undefined, cwd)).toEqual({ type: "Error", message: "", frames: [] });
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error("trap");
        },
      },
    );
    expect(() => describeError(hostile, cwd)).not.toThrow();
  });
});
