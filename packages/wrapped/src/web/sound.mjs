// Optional sound: a few original effects synthesised with WebAudio (no audio files). Off until the person turns it
// on; the choice is remembered on this device only.

let ctx = null;
let on = false;
try {
  on = localStorage.getItem("gw-sound") === "1";
} catch {}

export const soundOn = () => on;

/** Turn sound on or off (must be called from a click so the browser allows audio). */
export function setSound(v) {
  on = !!v;
  try {
    localStorage.setItem("gw-sound", on ? "1" : "0");
  } catch {}
  if (on) ensure();
}

function ensure() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

function tone(freq, dur, { type = "sine", gain = 0.12, slide = 0, delay = 0 } = {}) {
  const c = ensure();
  if (!c) return;
  const t = c.currentTime + delay;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + dur + 0.05);
}

function noise(dur, { gain = 0.08, delay = 0, hp = 800 } = {}) {
  const c = ensure();
  if (!c) return;
  const t = c.currentTime + delay;
  const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
  const d = buf.getChannelData(0);
  let x = 12345;
  for (let i = 0; i < d.length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    d[i] = (x / 0x3fffffff - 1) * (1 - i / d.length);
  }
  const src = c.createBufferSource();
  src.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = "highpass";
  f.frequency.value = hp;
  const g = c.createGain();
  g.gain.value = gain;
  src.connect(f).connect(g).connect(c.destination);
  src.start(t);
}

/** Named effects. */
export function sfx(name) {
  if (!on) return;
  if (name === "swipe") noise(0.18, { gain: 0.05, hp: 2500 });
  else if (name === "pop") tone(660, 0.12, { type: "triangle", gain: 0.1, slide: 300 });
  else if (name === "stamp") {
    tone(90, 0.35, { type: "square", gain: 0.12, slide: -40 });
    noise(0.12, { gain: 0.12, hp: 300 });
  } else if (name === "drumroll") for (let i = 0; i < 18; i++) noise(0.05, { gain: 0.04 + i * 0.004, delay: i * 0.07, hp: 400 });
  else if (name === "reveal") [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.5, { type: "triangle", gain: 0.09, delay: 1.3 + i * 0.09 }));
  else if (name === "tick") tone(1200, 0.03, { type: "square", gain: 0.03 });
  else if (name === "fanfare") [392, 523, 659, 784].forEach((f, i) => tone(f, 0.35, { type: "sawtooth", gain: 0.05, delay: i * 0.12 }));
}
