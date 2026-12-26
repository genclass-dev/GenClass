// The model host's error classes, which the package exports: a file of their own (dist/model/errors.js), as the text
// model's build and the main one must use the same classes (`instanceof`). An app bundled with esbuild has this file in
// its first load even when it names none of them, so only the classes are here; errors.ts has what sends them around.

export type ModelErrorCode =
  | "not_ready"
  | "max_tokens_exceeded"
  | "bad_request"
  | "unsupported"
  | "timeout"
  | "aborted"
  | "busy"
  | "disposed"
  | "load_failed"
  | "integrity"
  | "inference_failed";

export class GenClassModelError extends Error {
  readonly code: ModelErrorCode;
  readonly detail?: Record<string, unknown>;
  constructor(code: ModelErrorCode, message: string, detail?: Record<string, unknown>) {
    super(message);
    this.name = "GenClassModelError";
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

/** evaluate() was called before the model finished loading (or after it failed). Fail open: run the passive action. */
export class ModelNotReadyError extends GenClassModelError {
  constructor(message = "the GenClass model is not loaded yet", detail?: Record<string, unknown>) {
    super("not_ready", message, detail);
    this.name = "ModelNotReadyError";
  }
}

/** The packed request needs more positions than the model supports (Jev `max_tokens_exceeded`). */
export class MaxTokensExceededError extends GenClassModelError {
  /** State tokens + the longest question branch (what the positions budget bounds). */
  readonly tokens: number;
  /** Every token of the packed sequence. */
  readonly total: number;
  readonly maxTokens: number;
  constructor(tokens: number, total: number, maxTokens: number, maxTotal?: number) {
    super("max_tokens_exceeded", `max_tokens_exceeded: the request needs ${tokens} positions (${total} tokens), the model allows ${maxTokens}`, {
      detail: "max_tokens_exceeded",
      tokens,
      total,
      max_tokens: maxTokens,
      ...(maxTotal !== undefined ? { max_total: maxTotal } : {}),
    });
    this.name = "MaxTokensExceededError";
    this.tokens = tokens;
    this.total = total;
    this.maxTokens = maxTokens;
  }
}

/** Malformed state or question (e.g. a choice with no options). */
export class ModelInputError extends GenClassModelError {
  constructor(message: string, detail?: Record<string, unknown>) {
    super("bad_request", message, detail);
    this.name = "ModelInputError";
  }
}

/** The loaded model cannot answer this kind of question, or the model files use a format this runtime does not know. */
export class ModelUnsupportedError extends GenClassModelError {
  constructor(message: string, detail?: Record<string, unknown>) {
    super("unsupported", message, detail);
    this.name = "ModelUnsupportedError";
  }
}

export class ModelTimeoutError extends GenClassModelError {
  constructor(ms: number) {
    super("timeout", `the GenClass model did not answer within ${ms} ms`, { timeoutMs: ms });
    this.name = "ModelTimeoutError";
  }
}

export class ModelAbortedError extends GenClassModelError {
  constructor(message = "the request was aborted") {
    super("aborted", message);
    this.name = "ModelAbortedError";
  }
}

/** The request queue is full and this request had the lowest priority. */
export class ModelBusyError extends GenClassModelError {
  constructor(queued: number) {
    super("busy", `the GenClass model queue is full (${queued} requests waiting)`, { queued });
    this.name = "ModelBusyError";
  }
}

export class ModelDisposedError extends GenClassModelError {
  constructor() {
    super("disposed", "the GenClass model host was disposed");
    this.name = "ModelDisposedError";
  }
}

export interface LoadAttempt {
  variant: string;
  device: string;
  error: string;
}

/** Every plan failed (or the model card / files could not be fetched). */
export class ModelLoadError extends GenClassModelError {
  readonly attempts: LoadAttempt[];
  constructor(message: string, attempts: LoadAttempt[] = []) {
    super("load_failed", message, { attempts });
    this.name = "ModelLoadError";
    this.attempts = attempts;
  }
}

/** A downloaded file did not match the sha256 (or size) in the model card. */
export class ModelIntegrityError extends GenClassModelError {
  constructor(message: string, detail?: Record<string, unknown>) {
    super("integrity", message, detail);
    this.name = "ModelIntegrityError";
  }
}

export class ModelInferenceError extends GenClassModelError {
  constructor(message: string, detail?: Record<string, unknown>) {
    super("inference_failed", message, detail);
    this.name = "ModelInferenceError";
  }
}
