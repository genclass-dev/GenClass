import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import type { EmailMessage } from "../src/report.js";
import { call, confirmMailbox, createApp, resetClock, setup, signedIn } from "./account-helpers.js";

// Moving a project to another account (src/move.ts, test/move.test.ts) on billing/plans.json version 9
// (test/fixtures/plans-v9.json), where Free covers one app: the receiving account's warning in the singular.
vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
});

function world(over: Record<string, unknown> = {}) {
  const sent: EmailMessage[] = [];
  const w = setup({ EMAIL: { async send(m: EmailMessage) { sent.push(m); return { messageId: `m${sent.length}` }; } }, ...over });
  return { ...w, sent };
}
/** Two accounts, the first with an app. */
async function two(w: ReturnType<typeof world>) {
  const a = await signedIn(w.env, "ada@example.com");
  const b = await signedIn(w.env, "bea@daybot.ca");
  for (const x of [a, b]) confirmMailbox(w.sql, x.account.id);
  const app = await createApp(w.env, a.cookie, "Polar Parts");
  return { a, b, app };
}
const ask = (w: ReturnType<typeof world>, cookie: string, id: string, to: unknown, o: { origin?: string | null } = {}) =>
  call(w.env, "POST", `/api/account/projects/${id}/move`, { body: { to }, cookie, ...o });
const codeOf = (m: EmailMessage): string => /\/account\/move\/([A-Za-z0-9]{32})/.exec(String(m.text))![1]!;

describe("on version 9's plans (Free covers one app): moving a project to another account (src/move.ts)", () => {
  it("the receiving account is told when its plan would lock the project, and the move still happens", async () => {
    const w = world();
    const { a, b, app } = await two(w);
    await createApp(w.env, b.cookie, "Bea's own");
    await ask(w, a.cookie, app.id, b.account.id);
    const code = codeOf(w.sent[0]!);
    expect(await (await call(w.env, "GET", `/account/move/${code}`, { cookie: b.cookie })).text()).toContain("Your plan covers 1 project, and you have that many already. Polar Parts would be locked");
    expect((await call(w.env, "POST", "/api/account/moves/accept", { body: { code }, cookie: b.cookie })).status).toBe(200);
  });
});
