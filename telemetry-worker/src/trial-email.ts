// The reminder before a free trial turns paid (src/stripe.ts trialReminder, on Stripe's
// customer.subscription.trial_will_end, three days before the trial ends): the day, what is charged then, and where to
// cancel. A billing notice, so it goes whatever the account's report settings say; one per Stripe event (the webhook
// records the event's id). Plain words, summary first, as the other account emails (src/move.ts).
//
// - Nothing here reads the database or Stripe: the caller passes what the subscription says.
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

/**
 * The reminder: `charge` is what is charged when the trial ends and how often ("$25 a month"), null when the
 * subscription did not say (then the plan's name stands for it); `url` is the plan page where the trial is cancelled.
 */
export function trialEndingEmail(o: { plan: string; ends: Date; charge: string | null; discount: boolean; url: string }): { subject: string; text: string; html: string } {
  const day = dayText(o.ends);
  const then = o.charge ? `${o.charge}${o.discount ? " before your discount" : ""}` : `the ${o.plan} plan's price`;
  const lead = `Your free trial of ${o.plan} ends on ${day}. Then your card is charged ${then}.`;
  const cancel = `To stop it, cancel on your billing page before ${day}. Nothing is charged.`;
  const text = [lead, "", `${cancel} ${o.url}`, "", "To keep it, do nothing."].join("\n");
  const html =
    `<div style="font:15px/1.55 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;max-width:560px">` +
    `<p style="margin:0 0 16px">${esc(lead)}</p>` +
    `<p style="margin:0 0 20px"><a href="${esc(o.url)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:10px 16px">Cancel or keep it</a></p>` +
    `<p style="margin:0 0 12px;color:#444">${esc(cancel)}</p>` +
    `<p style="margin:0;color:#666">To keep it, do nothing.</p></div>`;
  return { subject: `Your GenClass trial ends on ${day}`, text, html };
}
