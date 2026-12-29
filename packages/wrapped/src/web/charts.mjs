// The story's charts, as SVG strings, drawn only from measured data (WrappedData and its signals). An empty series
// draws an honest empty state, never a made-up shape. Colours come from CSS custom properties so each chapter can
// recolour them.

import { esc } from "./dom.mjs";
import { fmtHour, fmtNum, fmtTokens } from "../core/format.mjs";
import { providerInfo, modelName } from "../core/providers.mjs";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A year calendar: one square per day, shaded by activity, weeks as columns (like a contribution graph). */
export function calendar(data, { metric = "auto" } = {}) {
  const year = data.year;
  const prompts = data.daily?.prompts ?? [];
  const tokens = data.daily?.tokens ?? [];
  const usePrompts = metric === "prompts" || (metric === "auto" && prompts.some((v) => v > 0));
  const series = usePrompts ? prompts : tokens;
  const days = data.days ?? 365;
  const jan1 = new Date(year, 0, 1).getDay();
  const max = Math.max(1, ...series.slice(0, days));
  // a log-ish scale so one marathon day does not wash out the rest
  const level = (v) => (v > 0 ? 1 + Math.min(3, Math.floor((Math.log1p(v) / Math.log1p(max)) * 4 - 0.0001)) : 0);
  const cell = 13;
  const gap = 3;
  const cols = Math.ceil((days + jan1) / 7);
  const W = 30 + cols * (cell + gap);
  const H = 22 + 7 * (cell + gap);
  let s = "";
  for (let d = 0; d < days; d++) {
    const i = d + jan1;
    const x = 30 + Math.floor(i / 7) * (cell + gap);
    const y = 20 + (i % 7) * (cell + gap);
    const v = series[d] ?? 0;
    const date = new Date(year, 0, 1 + d);
    const label = `${date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}: ${v ? (usePrompts ? `${fmtNum(v)} messages` : `${fmtTokens(v)} tokens`) : "nothing"}`;
    s += `<rect class="cal l${level(v)}" x="${x}" y="${y}" width="${cell}" height="${cell}" rx="3"><title>${esc(label)}</title></rect>`;
  }
  for (let m = 0; m < 12; m++) {
    const d = Math.round((new Date(year, m, 1) - new Date(year, 0, 1)) / 864e5);
    const x = 30 + Math.floor((d + jan1) / 7) * (cell + gap);
    s += `<text class="axis" x="${x}" y="12">${MONTHS[m]}</text>`;
  }
  for (const [i, n] of [[1, "Mon"], [3, "Wed"], [5, "Fri"]]) s += `<text class="axis" x="0" y="${20 + i * (cell + gap) + 10}">${n}</text>`;
  return `<svg class="chart calendar" viewBox="0 0 ${W} ${H}" role="img" aria-label="Activity by day in ${year}, by ${usePrompts ? "messages" : "tokens"}">${s}</svg>`;
}

/** A 24-hour clock: one bar per hour, midnight at the top, the peak hour highlighted. */
export function hourClock(hours, peak) {
  const max = Math.max(1, ...hours);
  const R0 = 70;
  const R1 = 150;
  const cx = 170;
  const cy = 170;
  let s = `<circle cx="${cx}" cy="${cy}" r="${R0 - 6}" class="clock-face"/>`;
  for (let hgt = 0; hgt < 24; hgt++) {
    const a0 = ((hgt - 6) / 24) * Math.PI * 2 + 0.03;
    const a1 = ((hgt + 1 - 6) / 24) * Math.PI * 2 - 0.03;
    const r = R0 + ((R1 - R0) * hours[hgt]) / max;
    const p = (a, rr) => `${(cx + rr * Math.cos(a)).toFixed(1)} ${(cy + rr * Math.sin(a)).toFixed(1)}`;
    const night = hgt >= 22 || hgt < 5;
    s += `<path class="hour${hgt === peak ? " peak" : night ? " night" : ""}" d="M${p(a0, R0)}L${p(a0, r)}A${r} ${r} 0 0 1 ${p(a1, r)}L${p(a1, R0)}A${R0} ${R0} 0 0 0 ${p(a0, R0)}Z"><title>${fmtHour(hgt)}: ${fmtNum(hours[hgt])}</title></path>`;
  }
  for (const [hgt, t] of [[0, "12 AM"], [6, "6 AM"], [12, "12 PM"], [18, "6 PM"]]) {
    const a = ((hgt - 6) / 24) * Math.PI * 2;
    s += `<text class="axis" text-anchor="middle" x="${(cx + (R1 + 16) * Math.cos(a)).toFixed(1)}" y="${(cy + (R1 + 16) * Math.sin(a) + 4).toFixed(1)}">${t}</text>`;
  }
  if (peak !== null && peak !== undefined) s += `<text class="clock-peak" text-anchor="middle" x="${cx}" y="${cy + 2}">${fmtHour(peak)}</text><text class="axis" text-anchor="middle" x="${cx}" y="${cy + 22}">peak</text>`;
  return `<svg class="chart clock" viewBox="-34 -8 408 356" role="img" aria-label="Activity by hour of day${peak !== null ? `, peak at ${fmtHour(peak)}` : ""}">${s}</svg>`;
}

/** Twelve monthly bars; `values` is 12 numbers. */
export function monthBars(values, peak, { unit = "tokens" } = {}) {
  const max = Math.max(1, ...values);
  const W = 600;
  const H = 200;
  const bw = W / 12;
  let s = "";
  values.forEach((v, i) => {
    const hgt = Math.round(((H - 40) * v) / max);
    s += `<rect class="bar${i === peak ? " peak" : ""}" x="${i * bw + 6}" y="${H - 22 - hgt}" width="${bw - 12}" height="${Math.max(hgt, v > 0 ? 2 : 0)}" rx="6"><title>${MONTHS[i]}: ${unit === "tokens" ? fmtTokens(v) : fmtNum(v)} ${unit}</title></rect>`;
    s += `<text class="axis" text-anchor="middle" x="${i * bw + bw / 2}" y="${H - 4}">${MONTHS[i]}</text>`;
  });
  return `<svg class="chart months" viewBox="0 0 ${W} ${H}" role="img" aria-label="${unit} by month">${s}</svg>`;
}

/** Providers as one stacked bar plus a legend list: share of tokens (or of messages when no tokens). */
export function providerShare(data) {
  const ps = (data.providers ?? []).filter((p) => p.tokens.total > 0 || p.prompts > 0 || p.replies > 0);
  const byTokens = ps.some((p) => p.tokens.total > 0);
  const val = (p) => (byTokens ? p.tokens.total : p.prompts + p.replies);
  const total = ps.reduce((s, p) => s + val(p), 0) || 1;
  const sorted = [...ps].sort((a, b) => val(b) - val(a));
  let x = 0;
  let bar = "";
  for (const p of sorted) {
    const w = (val(p) / total) * 1000;
    if (w < 0.5) continue;
    bar += `<rect x="${x.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="40" fill="${providerInfo(p.id).color}"><title>${esc(providerInfo(p.id).name)}: ${Math.round((val(p) / total) * 100)}%</title></rect>`;
    x += w;
  }
  const legend = sorted.slice(0, 8).map((p) => ({ id: p.id, name: providerInfo(p.id).name, color: providerInfo(p.id).color, share: val(p) / total, tokens: p.tokens.total, prompts: p.prompts, models: (p.models ?? []).slice(0, 3).map(modelName) }));
  return { svg: `<svg class="chart pbar" viewBox="0 0 1000 40" preserveAspectRatio="none" role="img" aria-label="Share of use by AI tool">${bar}</svg>`, legend, byTokens };
}

/** Token kinds as one stacked bar with labels: input, cache writes, cache reads, output, reasoning. */
export function tokenKinds(s) {
  const parts = [
    ["Fresh input", s.input, "var(--k1)"],
    ["Cache writes", s.cacheWrite, "var(--k2)"],
    ["Cache reads", s.cacheRead, "var(--k3)"],
    ["Written by AI", s.output, "var(--k4)"],
    ["Reasoning", s.reasoning, "var(--k5)"],
  ].filter(([, v]) => v > 0);
  const total = parts.reduce((a, [, v]) => a + v, 0) || 1;
  let x = 0;
  let bar = "";
  for (const [label, v, c] of parts) {
    const w = (v / total) * 1000;
    bar += `<rect x="${x.toFixed(1)}" y="0" width="${Math.max(w, 1).toFixed(1)}" height="28" fill="${c}"><title>${label}: ${fmtTokens(v)}</title></rect>`;
    x += w;
  }
  return { svg: `<svg class="chart kbar" viewBox="0 0 1000 28" preserveAspectRatio="none" role="img" aria-label="Tokens by kind">${bar}</svg>`, parts: parts.map(([label, v, c]) => ({ label, v, c, share: v / total })) };
}

/** A small horizontal meter (0..100) with its label; null shows the stat's sealed text. */
export function meter(label, value, display) {
  if (value === null || value === undefined) return `<div class="meter sealed"><span>${esc(label)}</span><b>${esc(display ?? "Unknown")}</b></div>`;
  return `<div class="meter"><span>${esc(label)}</span><i style="--v:${Math.round(value)}%"></i><b>${Math.round(value)}</b></div>`;
}
