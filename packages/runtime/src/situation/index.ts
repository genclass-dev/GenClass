// What turns a moment into a situation: its facts, its text, the actions that are possible and the questions about them;
// and what its answer goes through: the policy gate and the lines that say what was found or done.
// Nothing before the first decision needs it, so it is not in an app's first load: it comes with the Reflex chunk
// (src/reflex/index.ts), or as a file of its own (dist/situation/index.js) for the text model and an app's own decider.
// The package's createRuntime() has it from the start (src/index.ts); an app that does not call that ships none of it.

import { gate } from "../decide/policy.js";
import { decisionLine, detectionLine, interventionLine } from "../decide/report.js";
import { buildSituation } from "./build.js";
import { computeFacts } from "./facts.js";
import { past } from "./past.js";
import { diagnosisVocabulary } from "./questions.js";
import { stateText } from "./serialize.js";

export const situationCode = { buildSituation, computeFacts, decisionLine, detectionLine, diagnosisVocabulary, gate, interventionLine, past, stateText };
export type SituationCode = typeof situationCode;
export type SituationChunk = typeof import("./index.js");
