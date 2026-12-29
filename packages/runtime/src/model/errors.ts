// Typed errors of the model host (the classes: error-types.ts). They cross the worker boundary as plain objects
// (serializeError / deserializeError) and come back as the same classes, so callers can branch on `instanceof` or `code`.

import {
  GenClassModelError,
  ModelNotReadyError,
  MaxTokensExceededError,
  ModelInputError,
  ModelUnsupportedError,
  ModelTimeoutError,
  ModelAbortedError,
  ModelBusyError,
  ModelDisposedError,
  ModelLoadError,
  ModelIntegrityError,
  ModelInferenceError,
  type LoadAttempt,
  type ModelErrorCode,
} from "./error-types.js";

export {
  GenClassModelError,
  ModelNotReadyError,
  MaxTokensExceededError,
  ModelInputError,
  ModelUnsupportedError,
  ModelTimeoutError,
  ModelAbortedError,
  ModelBusyError,
  ModelDisposedError,
  ModelLoadError,
  ModelIntegrityError,
  ModelInferenceError,
} from "./error-types.js";
export type { LoadAttempt, ModelErrorCode } from "./error-types.js";

// ------------------------------------------------------------------------------------------- wire format

export interface SerializedError {
  name: string;
  message: string;
  code?: ModelErrorCode;
  detail?: Record<string, unknown>;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message || e.name;
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e) ?? String(e);
  } catch {
    return String(e);
  }
}

export function serializeError(e: unknown): SerializedError {
  if (e instanceof GenClassModelError) {
    const out: SerializedError = { name: e.name, message: e.message, code: e.code };
    if (e.detail !== undefined) out.detail = jsonSafe(e.detail);
    return out;
  }
  if (e instanceof Error) return { name: e.name || "Error", message: e.message };
  return { name: "Error", message: errorMessage(e) };
}

export function deserializeError(s: SerializedError): Error {
  const d = s.detail ?? {};
  let e: Error;
  switch (s.code) {
    case "not_ready":
      e = new ModelNotReadyError(s.message, s.detail);
      break;
    case "max_tokens_exceeded":
      e = new MaxTokensExceededError(Number(d.tokens ?? 0), Number(d.total ?? 0), Number(d.max_tokens ?? 0), d.max_total === undefined ? undefined : Number(d.max_total));
      break;
    case "bad_request":
      e = new ModelInputError(s.message, s.detail);
      break;
    case "unsupported":
      e = new ModelUnsupportedError(s.message, s.detail);
      break;
    case "timeout":
      e = new ModelTimeoutError(Number(d.timeoutMs ?? 0));
      break;
    case "aborted":
      e = new ModelAbortedError(s.message);
      break;
    case "busy":
      e = new ModelBusyError(Number(d.queued ?? 0));
      break;
    case "disposed":
      e = new ModelDisposedError();
      break;
    case "load_failed":
      e = new ModelLoadError(s.message, Array.isArray(d.attempts) ? (d.attempts as LoadAttempt[]) : []);
      break;
    case "integrity":
      e = new ModelIntegrityError(s.message, s.detail);
      break;
    case "inference_failed":
      e = new ModelInferenceError(s.message, s.detail);
      break;
    default: {
      e = new Error(s.message);
      e.name = s.name || "Error";
    }
  }
  if (e.message !== s.message) e.message = s.message;
  return e;
}

function jsonSafe(v: Record<string, unknown>): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
  } catch {
    return {};
  }
}
