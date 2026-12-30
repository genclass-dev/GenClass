// Opens every example in Chromium, without GenClass and with it, and checks that each page does what the README says.
// Run by .github/workflows/examples.yml; by hand: `npm i --no-save playwright@1.63.0`, `npx playwright install chromium`,
// `node examples/check.mjs`. With ALL=1 it prints what every mode does and checks nothing.
import { spawn } from "node:child_process";
import { chromium } from "playwright";

const PORT = 4399;
const BASE = `http://localhost:${PORT}`;
const cdn = await fetch("https://cdn.jsdelivr.net/npm/@genclass/runtime@" + (await version()));
if (!cdn.ok) {
  console.log(`The version the pages load is not on the CDN yet (HTTP ${cdn.status}), so there is nothing to check.`);
  process.exit(0);
}

const browser = await chromium.launch({ args: ["--mute-audio"] });
const server = spawn(process.execPath, [new URL("serve.mjs", import.meta.url).pathname], { env: { ...process.env, PORT }, stdio: ["ignore", "pipe", "inherit"] });
await new Promise((up) => server.stdout.once("data", up));

/** Opens a page as a first visit (empty cache) on a 4G line, does something, and gives back what the page says and what GenClass logged. */
async function visit(path, mode, act = async () => {}, settle = 1500) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 60, downloadThroughput: 9e6 / 8, uploadThroughput: 4e6 / 8 });
  const logs = [];
  page.on("console", (m) => /GenClass/.test(m.text()) && logs.push(m.text().replace(/%c|\s+/g, " ").trim().slice(0, 240)));
  page.on("pageerror", (e) => logs.push(`page error: ${e.message}`));
  await page.goto(`${BASE}${path}?genclass=${mode}`);
  await page.waitForTimeout(settle);
  await act(page);
  const says = (await page.textContent("#status")).trim();
  await context.close();
  return { says, logs };
}

const doubleClick = (gap) => async (page) => {
  const box = await page.locator("#pay").boundingBox();
  await page.mouse.move(box.x + 8, box.y + 8);
  for (const wait of [gap, 3500]) {
    await page.mouse.down();
    await page.waitForTimeout(20);
    await page.mouse.up();
    await page.waitForTimeout(wait);
  }
};

const RUNS = [
  ["/charged-twice", doubleClick(90), { off: /charged you 2 times/, observe: /charged you 2 times/, guard: /charged you once/ }],
  ["/gave-up", (page) => page.waitForTimeout(3500), { off: /something went wrong/, observe: /something went wrong/, heal: /6 teas/ }],
];

let failed = 0;
for (const [path, act, expected] of RUNS)
  for (const mode of process.env.ALL ? ["off", "observe", "guard", "heal"] : Object.keys(expected))
    for (let run = 1; run <= Number(process.env.RUNS ?? 2); run++) {
      const { says, logs } = await visit(path, mode, act);
      // observe changes nothing, but it has to say what it saw
      const ok = expected[mode]?.test(says) && (mode !== "observe" || logs.some((l) => /Flagged a (duplicate press|transient request failure)/.test(l)));
      if (ok === false) failed++;
      console.log(`${ok === undefined ? "    " : ok ? "ok  " : "FAIL"} ${path} ${mode} #${run}: ${says}`);
      if (process.env.ALL || ok === false) for (const l of logs) console.log(`       ${l}`);
    }

await browser.close();
server.kill();
process.exit(failed && !process.env.ALL ? 1 : 0);

async function version() {
  const { readFile } = await import("node:fs/promises");
  return /runtime@([^"]+)"/.exec(await readFile(new URL("charged-twice/index.html", import.meta.url), "utf8"))[1];
}
