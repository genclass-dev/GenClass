// @genclass/node (this repository's build, packages/node/dist), errors only: init with the key and endpoint the bench
// sets and tracesSampleRate 0 (a trace with an error is still sent, as the SDK documents), every other option at its
// default. Build it first: npm run build -w @genclass/node.
import { init, captureException } from "../../../packages/node/dist/index.js";

init({ tracesSampleRate: 0 });
globalThis.__benchCapture = (e) => captureException(e);
