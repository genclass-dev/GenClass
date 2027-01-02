// @sentry/node 11, errors only: Sentry.init with a DSN and nothing else (its default integrations).
import * as Sentry from "@sentry/node";

Sentry.init({ dsn: process.env.BENCH_SENTRY_DSN });
globalThis.__benchCapture = (e) => Sentry.captureException(e);
