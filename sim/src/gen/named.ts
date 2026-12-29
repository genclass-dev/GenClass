// The decisions a generator is asked to label (both generators: `--triggers`).

/** Whether a decision is one that `--triggers` names: "failure", "delivery/again" (that action is offered), "delivery:u."
 * (its numbers include one that starts so: what one sense says), "press:k.gap>5.7" (that number is larger). */
export function named(d: { trigger: string; actions: string[]; features?: Record<string, number> }, names: string[]): boolean {
  return names.some((n) => {
    const [head, number] = n.split(":") as [string, string | undefined];
    const [prefix, least] = (number?.split(">") ?? []) as [string | undefined, string | undefined];
    const [trigger, action] = head.split("/") as [string, string | undefined];
    return d.trigger === trigger && (!action || d.actions.includes(action)) && (!prefix || (least !== undefined ? d.features?.[prefix]! > Number(least) : Object.keys(d.features ?? {}).some((k) => k.startsWith(prefix))));
  });
}
