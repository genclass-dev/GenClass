// Where a person gets help, in one place: the help page, Discord and the support address (the owner, 2026-12-23: the
// product felt like it had no support). Discord comes first, then the address. The frame's menus link the help page on
// every page (studio.ts, SIGNED_IN_NAV in pages.ts); helpLine() is for the few places where a person can get stuck (an
// app waiting for its first visit, billing), never for every view. Imports nothing, so any page module can use it.

export const HELP_URL = "https://genclass.dev/help";
export const DISCORD_URL = "https://discord.gg/KyKbg6HR76";
export const SUPPORT_EMAIL = "support@genclass.dev";

/** "<lead> Ask on Discord, or email support@genclass.dev." as HTML. `lead` is our own words ("Stuck?"), never a name. */
export const helpLine = (lead: string): string =>
  `${lead} <a href="${DISCORD_URL}" target="_blank" rel="noopener">Ask on Discord</a>, or email <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.`;
