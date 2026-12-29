export interface Route {
  id: string;
  name: string;
  minutes: number;
}
export interface Sailing {
  id: number;
  route: string;
  date: string;
  departs: string;
  boat: string;
  cars: number;
}

/** The published season: two weeks from this Monday. */
export const FIRST_DAY = "2026-07-06";
export const LAST_DAY = "2026-07-19";

const DAY = 86_400_000;
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const inSeason = (date: string) => date >= FIRST_DAY && date <= LAST_DAY;
export const label = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]} ${d.getUTCDate()}`;
};
export function weekOf(date: string): string[] {
  const offset = Math.floor((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${FIRST_DAY}T00:00:00Z`)) / DAY / 7) * 7;
  return Array.from({ length: 7 }, (_, i) => addDays(FIRST_DAY, offset + i));
}

export class TimetableError extends Error {}

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, { signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new TimetableError("You seem to be offline.");
  }
  if (!res.ok) throw new TimetableError(`The timetable is unavailable (${res.status}).`);
  return res.json() as Promise<T>;
}

export async function holdSpace(sailing: number, name: string): Promise<void> {
  const res = await fetch("/api/holds", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sailing, name }) });
  if (!res.ok) throw new TimetableError(`No space was held (${res.status}). Try again.`);
}
