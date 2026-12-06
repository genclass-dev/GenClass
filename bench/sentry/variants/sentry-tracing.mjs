// @sentry/node 11 with tracing at the sample rate the bench sets (BENCH_SAMPLE, default 1).
import * as Sentry from "@sentry/node";

Sentry.init({ dsn: process.env.BENCH_SENTRY_DSN, tracesSampleRate: Number(process.env.BENCH_SAMPLE ?? "1") });
globalThis.__benchCapture = (e) => Sentry.captureException(e);
