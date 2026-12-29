// The browser refuses to send a form, and nobody can see why: a field that is not drawn is required, or holds what its type
// does not allow. The browser would show its message at that field; with nowhere to show it, it writes a line to the
// console ("An invalid form control ... is not focusable") and the button does nothing.
//
// A field that is only out of sight (opacity 0 over its picture, one pixel for screen readers) can take the focus: the
// browser shows its message there, and all is well.

import type { Check } from "./notes.js";
import { drawn } from "./see.js";

export const formRefused: Check = {
  kinds: ["form-refused"],
  start(s) {
    const { notes } = s;
    /** Something opened on top of the page (a popover changes nothing else). */
    let opened = -1;
    s.listen("beforetoggle", () => (opened = s.now));
    s.listen("invalid", (e) => {
      const el = e.target as HTMLInputElement;
      const { form } = el;
      const p = notes.presses.at(-1);
      const b = p?.el as HTMLButtonElement | null | undefined;
      const press = p?.event;
      // Only a press on the form's own button makes the browser look, at once; checkValidity() of the app's tells the same event.
      if (!form || !b || !press || p.kind !== "click" || b.form !== form || !/^(submit|image)$/.test(b.type) || b.formNoValidate || form.noValidate) return;
      // (one message is shown, at the first field that can have it)
      if ((Array.from(form.elements) as HTMLInputElement[]).some((x) => x.willValidate && !x.validity.valid && drawn(x))) return;
      const t = s.now;
      // the app may say it itself: with a text, a class, a popover, or by taking the message over
      s.during(600, (c) => {
        if (c.many || press.defaultPrevented || e.defaultPrevented || opened >= t || p.op.children || c.recs.some((r) => r.type !== "attributes" || !b.contains(r.target)) || drawn(el) || el.validity?.valid !== false) return;
        const name = el.name || el.id || el.type;
        const why = el.validity.valueMissing ? "is required and empty" : "holds a value it does not allow";
        s.tell({
          kind: "form-refused",
          el,
          key: name,
          text: `${p.name || "The form"} did nothing: the browser refused to send the form because the field "${name}" ${why}, and that field is hidden, so the visitor sees no message.`,
          fix: `take "required" (and the other limits) off the field while it is hidden, or disable it`,
          measured: { field: name, hidden: true, missing: !!el.validity.valueMissing },
          threshold: { value: 0, unit: "hidden fields that keep a form from being sent", source: "HTML: interactively validate the constraints" },
        });
      });
    });
  },
};
