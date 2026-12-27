// Why there is no text model on this page, in full sentences with the fix: the device floor (model.loadIf), a download
// the browser blocked, a worker that could not start. Most pages never print one, so the sentences are a lazy chunk of
// their own, loaded by the runtime when there is something to say (src/runtime.ts `sayWhy`, which has a short line for
// when even this file cannot load). Text only: nothing waits for it, and no decision depends on it.

import type { DeviceEnv, ModelStatus } from "../types.js";
import { blockedMessage } from "./blocked.js";

/**
 * The one line for this status (state "error", or "skipped"). `floorGB`: the memory floor in force. `reflex`: Reflex is
 * deciding, and only what the app asks in its own words has no answer.
 */
export function why(s: ModelStatus, env: DeviceEnv, floorGB: number | undefined, reflex?: boolean): string {
  const rest = "GenClass 1 keeps deciding; questions of your own (rt.ask, standing questions) get no answer";
  if (s.blocked) return blockedMessage(s.blocked, reflex ? `${rest}.` : undefined);
  if (s.state === "error") return `The text model could not load (${s.error ?? "unknown"}). ${rest}.`;
  // the worker could not start and the app said never to run the model on the main thread (model.inlineFallback: false)
  if (s.reason === "worker-unavailable")
    return (
      `The model worker could not start (${s.workerError ?? "unknown"}) and model.inlineFallback is false, so the model is not loaded; ${reflex ? rest : "GenClass keeps observing without it"}. ` +
      `If a Content-Security-Policy blocks the worker, allow worker-src 'self' (blob: for the script tag) or self-host (npx @genclass/runtime fetch-model).`
    );
  const reason =
    s.reason === "device-memory"
      ? `this device reports ${typeof env.deviceMemoryGB === "number" ? `${env.deviceMemoryGB} GB` : "less"} of memory and model.loadIf asks for at least ${floorGB} GB`
      : s.reason === "save-data"
        ? "the browser asks to save data (Save-Data)"
        : s.reason === "loadIf"
          ? "model.loadIf returned false"
          : `${s.reason ?? "skipped"}`;
  return `${reflex ? "Text model" : "Model"} not loaded: ${reason}. ${reflex ? rest : "GenClass keeps observing (status, devtools) but detects and prevents nothing on this device"}. To load it anyway: GenClass.init({ model: { loadIf: () => true } }).`;
}
