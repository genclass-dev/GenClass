// @genclass/node (this repository's build, packages/node/dist) with tracing at the sample rate the bench sets
// (BENCH_SAMPLE, default 1), as sentry-tracing.mjs does. Build it first: npm run build -w @genclass/node.
import { init, captureException } from "../../../packages/node/dist/index.js";

init({ tracesSampleRate: Number(process.env.BENCH_SAMPLE ?? "1") });
globalThis.__benchCapture = (e) => captureException(e);
