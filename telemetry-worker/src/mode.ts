// Dev and Vibe Coder: the one switch the pages this worker serves have, the same as genclass.dev's (genclass-site
// site/vibe.py). Dev is the default and is the page as it always was; Vibe Coder shows the same facts with fewer
// words, bigger type and one thing to do.
//
// Invariants:
// - One stored choice for every genclass.dev page (localStorage "gc-mode", the key the site uses): picking Vibe Coder on
//   the site is picking it here. ?mode=vibe and ?mode=dev set it too, so a link can.
// - <html data-mode> is set in <head> before anything paints, so no page flashes the other mode.
// - The mode only chooses what is shown. Nothing is asked for, counted or allowed differently, and nothing that costs
//   money, deletes something or limits a plan is left out of Vibe Coder: it says it in fewer words.
// - An app's dashboard has no switch and one look, whatever was picked elsewhere (src/studio.ts noMode; the owner,
//   2026-12-23: the simple dashboard "just looks ugly").
// - Markup: [data-dev] is hidden in Vibe Coder, [data-vibe] is hidden in Dev, [data-both] stays where a page hides whole
//   views (src/vibe-ui.ts). Every rule is behind :root[data-mode="vibe"], so Dev's CSS is as it was.
// - Vibe Coder is always light. Dev keeps the reader's light or dark (src/studio.ts THEME_KEY), dark when they never chose.

export const MODE_KEY = "gc-mode";

/** Runs in <head> right after THEME_HEAD_JS: the address's ?mode=, else the saved choice, else Dev. */
export const MODE_HEAD_JS = `(function(){var d=document.documentElement,V="vibe",m="dev";try{var q=new URLSearchParams(location.search).get("mode");if(q===V||q==="dev"){m=q;localStorage.setItem("${MODE_KEY}",q)}else if(localStorage.getItem("${MODE_KEY}")===V)m=V}catch(e){}d.setAttribute("data-mode",m);if(m===V)d.setAttribute("data-theme","light")})();`;

/** The switch. `cls` says where it sits (the header, the sidebar), for the page's CSS. */
export function modeSwitch(cls = ""): string {
  return `<div class="mode-t${cls ? ` ${cls}` : ""}" role="group" aria-label="How this page explains things"><button type="button" data-mode-set="dev" aria-pressed="true">Dev</button><button type="button" data-mode-set="vibe" aria-pressed="false">Vibe Coder</button></div>`;
}

/**
 * The switch's behaviour: a press on any [data-mode-set] sets the mode, keeps it, puts the reader's own light or dark
 * back in Dev, and says "gc-mode" on the document so a page can draw again (a chart hidden until now has no width).
 */
export const MODE_JS = `
(function(){
  var d = document.documentElement;
  function said(){ var m = d.getAttribute("data-mode") || "dev"; [].slice.call(document.querySelectorAll("[data-mode-set]")).forEach(function(b){ if (b.hasAttribute("aria-pressed")) b.setAttribute("aria-pressed", String(b.getAttribute("data-mode-set") === m)); }); }
  document.addEventListener("click", function(e){
    var b = e.target && e.target.closest ? e.target.closest("[data-mode-set]") : null; if (!b) return;
    var m = b.getAttribute("data-mode-set") === "vibe" ? "vibe" : "dev", t = "light";
    if (m === (d.getAttribute("data-mode") || "dev")) return;
    try { localStorage.setItem("${MODE_KEY}", m); } catch (x) {}
    if (m === "dev") { t = null; try { t = localStorage.getItem("gc-theme"); } catch (x) {} if (t !== "light") t = "dark"; }
    d.setAttribute("data-mode", m); d.setAttribute("data-theme", t);
    if (document.body) document.body.classList.remove("sb-open");
    said();
    try { document.dispatchEvent(new CustomEvent("gc-mode", { detail: m })); } catch (x) {}
    try { window.scrollTo(0, 0); } catch (x) {}
  });
  said();
})();
`;

/**
 * The switch's look and what the mode changes on every page: white, ink, big sans type, square corners. Colours are the
 * light theme's own (Vibe Coder is always light), but for the white ground.
 */
export const MODE_CSS = `
.mode-t{display:inline-flex;flex:none;border:1px solid var(--rule2);background:var(--panel);padding:2px}
.mode-t button{all:unset;box-sizing:border-box;cursor:pointer;flex:1;height:28px;padding:0 10px;font:600 13px/28px var(--sans);color:var(--ink2);white-space:nowrap;text-align:center}
.mode-t button:hover{color:var(--ink)}
.mode-t button[aria-pressed="true"]{background:var(--ink);color:var(--paper)}
.mode-t button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
html:not(.js) .mode-t{display:none}
.mode-t.corner{position:absolute;top:18px;right:18px;z-index:5}
@media (pointer:coarse){.mode-t button{height:36px;line-height:36px}}
:root:not([data-mode="vibe"]) [data-vibe]{display:none!important}
:root[data-mode="vibe"] [data-dev]{display:none!important}
:root[data-mode="vibe"][data-theme]{--paper:#FFFFFF;--head:#FFFFFF;--panel:#FFFFFF;--display:var(--sans);--num:var(--sans);--hw:600;--htrack:-.04em}
:root[data-mode="vibe"] [data-theme-toggle]{display:none}
`;
