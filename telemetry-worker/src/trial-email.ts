// The reminder before a free trial turns paid (src/stripe.ts trialReminder, on Stripe's
// customer.subscription.trial_will_end, three days before the trial ends): the day, what is charged then, and where to
// cancel. A billing notice, so it goes whatever the account's report settings say; one per Stripe event (the webhook
// records the event's id). Plain words, summary first, as the other account emails (src/move.ts).
//
// - Nothing here reads the database or Stripe: the caller passes what the subscription says.
// - Nobody knows the reader's time zone, and a trial that ends at 01:00 UTC ends the evening before in North America. So
//   the end is written with its time and "UTC", and the day to cancel before is one that starts before the trial ends
//   wherever the reader is: whoever goes by the date alone is never late.
// - The amount is what the subscription's price charges (its unit amount times its quantity, in its currency), never a
//   price from plans.json, so a country price or an older price reads as Stripe will charge it.
import { esc } from "./escape.js";

/** The sender of every GenClass account email (the only address the EMAIL binding allows). */
export const FROM = { email: "report@genclass.dev", name: "GenClass" };

/** "$25", "CA$34", "€20.50": an amount in a currency's smallest unit, whole amounts without cents. */
export function amountText(minor: number, currency: string): string {
  const cur = currency.toUpperCase();
  const whole = minor % 100 === 0;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: cur, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(whole ? 0 : 2)} ${cur}`;
  }
}

/** "December 23, 2026" (UTC). */
export const dayText = (d: Date): string => d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

const HOUR = 3_600_000;

/**
 * The day to cancel before: the date it is when the trial ends in the last time zone to reach it (UTC-12), so it starts
 * before that moment everywhere. Null once that day has started somewhere (UTC+14), when a late reminder would tell a
 * reader who can still cancel that it is too late.
 */
function lastDay(ends: Date, now: Date): Date | null {
  const day = new Date(ends.getTime() - 12 * HOUR);
  day.setUTCHours(0, 0, 0, 0);
  return now.getTime() < day.getTime() - 14 * HOUR ? day : null;
}

/**
 * The reminder: `charge` is what is charged when the trial ends and how often ("$25 a month"), null when the
 * subscription did not say (then the plan's name stands for it); `url` is the plan page where the trial is cancelled.
 */
export function trialEndingEmail(o: { plan: string; ends: Date; now: Date; charge: string | null; discount: boolean; url: string }): { subject: string; text: string; html: string } {
  const before = lastDay(o.ends, o.now);
  const then = o.charge ? `${o.charge}${o.discount ? " before your discount" : ""}` : `the ${o.plan} plan's price`;
  const lead = `Your free trial of ${o.plan} ends on ${dayText(o.ends)} at ${o.ends.toISOString().slice(11, 16)} UTC. Then your card is charged ${then}.`;
  const cancel = `To stop it, cancel on your billing page before ${before ? dayText(before) : "then"}. Nothing is charged.`;
  const text = [lead, "", `${cancel} ${o.url}`, "", "To keep it, do nothing."].join("\n");
  const html =
    `<div style="font:15px/1.55 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;max-width:560px">` +
    `<p style="margin:0 0 16px">${esc(lead)}</p>` +
    `<p style="margin:0 0 20px"><a href="${esc(o.url)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:10px 16px">Cancel or keep it</a></p>` +
    `<p style="margin:0 0 12px;color:#444">${esc(cancel)}</p>` +
    `<p style="margin:0;color:#666">To keep it, do nothing.</p></div>`;
  return { subject: "Your GenClass trial ends soon", text, html };
}
