// Everything the Reflex chunk senses with, as one value: the runtime installs it (`useSenses`), and so do the simulator
// and the real-library apps when they record what Reflex is trained on.

import { Late } from "./late.js";
import { Press } from "./press.js";
import { Second } from "./second.js";
import { Writes } from "./writes.js";
import { Visit } from "../visit/index.js";
import { situationCode } from "../situation/index.js";

/** `Visit`: checks that no model is asked about (src/visit/index.ts). `situation`: what writes a moment down, which is not in an app's first load (src/situation/index.ts). */
export const SENSES = { Late, Press, Second, Writes, Visit, situation: situationCode };
export type Senses = typeof SENSES;
