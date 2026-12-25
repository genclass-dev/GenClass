// Vibe Coder's look on the pages of an account (src/mode.ts): Apps, New app, Get started, Settings, Plan, Email reports,
// GitHub. An app's own dashboard has one look and no switch (src/studio.ts noMode; the owner, 2026-12-23).

/** One link of the simple top bar. */
export interface SimpleLink { label: string; href: string; current?: boolean }

/** The simple top bar (src/studio.ts puts it in the header; Dev never shows it). */
export function simpleNav(links: SimpleLink[], esc: (s: string) => string): string {
  return `<nav class="vb-nav" data-vibe aria-label="Main">${links
    .map((l) => `<a href="${esc(l.href)}"${l.current ? ' aria-current="page"' : ""}>${esc(l.label)}</a>`)
    .join("")}</nav>`;
}

/** Under every page: the way to the whole thing. */
export const VIBE_FOOT = '<p class="vb-foot" data-vibe><button type="button" data-mode-set="dev">Show me everything</button></p>';

/** The simple look: one centred column, big sans type, one ink button and one outline; every rule only in Vibe Coder. */
export const VIBE_CSS = `
.vb-nav{display:flex;align-items:stretch;gap:2px;margin:0 auto}
.vb-nav a{display:inline-flex;align-items:center;gap:7px;padding:0 14px;height:100%;min-height:44px;font:500 15.5px var(--sans);color:var(--ink2);text-decoration:none;white-space:nowrap;box-shadow:inset 0 -2px 0 transparent}
.vb-nav a:hover{color:var(--ink)}
.vb-nav a[aria-current=page],.vb-nav a[aria-current=true]{color:var(--ink);box-shadow:inset 0 -2px 0 var(--ink)}
.sb-top .mode-t{display:none}
.sb-side .mode-t{margin:0 12px 10px}
@media (min-width:1240px){.sb-top .mode-t{display:inline-flex}.sb-side .mode-t{display:none}}
:root[data-mode="vibe"] .sb-rail,:root[data-mode="vibe"] .sb-menu,:root[data-mode="vibe"] .sb-mid,:root[data-mode="vibe"] .sb-ib.sb-burger,:root[data-mode="vibe"] .sb-right>span:empty,
:root[data-mode="vibe"] .sb-help,:root[data-mode="vibe"] .phead,:root[data-mode="vibe"] #mc [data-v]:not([data-vibe]):not([data-both]){display:none}
:root[data-mode="vibe"] .sb-th{display:none}
:root[data-mode="vibe"] .sb-top{height:auto;min-height:64px;flex-wrap:wrap;gap:0 8px;padding:0 24px;border-bottom-color:#E9E9E7}
:root[data-mode="vibe"] .sb-home{display:flex;justify-content:flex-start;height:62px}
:root[data-mode="vibe"] .sb-home svg,:root[data-mode="vibe"] .sb-home img{width:26px;height:26px}
:root[data-mode="vibe"] .sb-top .mode-t{display:inline-flex}
:root[data-mode="vibe"] .vb-nav{align-self:stretch}
:root[data-mode="vibe"] .sb-cr{font-size:15.5px}
:root[data-mode="vibe"] .sb-page{max-width:1120px;padding:clamp(40px,6.5vw,92px) 24px 96px}
.vb-foot{text-align:center;margin-top:clamp(56px,7vw,96px)}
.vb-foot button{all:unset;cursor:pointer;font-size:16px;color:var(--ink2);text-decoration:underline;text-underline-offset:4px;padding:10px}
.vb-foot button:hover{color:var(--ink)}.vb-foot button:focus-visible{outline:2px solid var(--accent)}
/* the Dev views this mode keeps: their own headings are quieter, and their labels go */
:root[data-mode="vibe"] #mc :is(.blk,.pnl,.wz:not(.gl),.pcard){border-color:#DEDEDA;border-radius:0}
:root[data-mode="vibe"] #settings{max-width:820px;margin-inline:auto}
:root[data-mode="vibe"] #settings .blk-h h2{font-size:22px;letter-spacing:-.025em}
:root[data-mode="vibe"] #mc .btn:not(.sm):not(.ico){min-height:46px;padding:0 20px;font-size:15.5px;font-weight:600}
/* the account's pages: Apps, New app, Settings, Plan, Email reports, GitHub */
:root[data-mode="vibe"] .sb-ph{display:block;text-align:center;margin-bottom:clamp(30px,4vw,56px)}
:root[data-mode="vibe"] .sb-ph>div{margin:0 auto}
:root[data-mode="vibe"] :is(.sb-ph,.newp .pnl-h,.pnl-h) h1{font-family:var(--sans);font-weight:600;font-size:clamp(38px,5.8vw,76px);line-height:1;letter-spacing:-.045em;text-wrap:balance}
:root[data-mode="vibe"] .sb-ph p{margin:16px auto 0;font-size:19px;color:var(--ink2);max-width:44ch;text-wrap:balance}
:root[data-mode="vibe"] #mc .pgrid{gap:20px}
:root[data-mode="vibe"] #mc :is(.pcard,.pnew,.empty-p){border-radius:0;min-height:190px;padding:26px}
:root[data-mode="vibe"] #mc .pcard h2{font-size:27px;letter-spacing:-.03em;font-weight:600}
:root[data-mode="vibe"] #mc .pcard .meta{font-size:16px;color:var(--ink2);gap:10px}
:root[data-mode="vibe"] #mc .pcard .acts{font-size:15px}
:root[data-mode="vibe"] #mc .pcard .bdg{all:unset;font:600 16px var(--sans);color:var(--ink)}
:root[data-mode="vibe"] #mc .pcard .bdg i{display:none}
:root[data-mode="vibe"] #mc .pnew{font-size:18px;border-style:solid;border-color:#DEDEDA}
:root[data-mode="vibe"] #mc .psearch:has(~*){display:none}
:root[data-mode="vibe"] #mc .ptool{display:none}
:root[data-mode="vibe"] #mc .newp{border:0;background:none;text-align:center}
:root[data-mode="vibe"] #mc .newp .pnl-h{border:0;padding-bottom:26px;background:none}
:root[data-mode="vibe"] #mc .newp .frow{display:block;border:0;padding:0 24px}
:root[data-mode="vibe"] #mc .newp .frow label{display:none}
:root[data-mode="vibe"] #mc .newp input{min-height:62px;font-size:20px;text-align:center}
:root[data-mode="vibe"] #mc .newp .pnl-f{display:block;border:0;background:none;padding:18px 24px}
:root[data-mode="vibe"] #mc .newp .pnl-f .row{justify-content:center}
:root[data-mode="vibe"] #mc :is(#security,#sessions,#delete,#manage){max-width:820px;margin-inline:auto}
:root[data-mode="vibe"] #mc :is(.blk-h,.pnl-h) h2{font-size:24px;letter-spacing:-.03em;font-weight:600;font-family:var(--sans)}
:root[data-mode="vibe"] #mc :is(p.intro,.rp-note,.gh-note){font-size:16.5px;color:var(--ink2)}
:root[data-mode="vibe"] #mc table.cmp tbody{display:none}
:root[data-mode="vibe"] #mc :is(.cmp-n,.cmp-pr){font-family:var(--sans)}
:root[data-mode="vibe"] #mc .cmp-n{font-size:22px;letter-spacing:-.03em}
:root[data-mode="vibe"] #mc table.cmp thead th:first-child{width:0;padding:0}
:root[data-mode="vibe"] #mc table.cmp col.k{width:0}
@media (max-width:760px){:root[data-mode="vibe"] #mc :is(table.cmp,table.cmp thead,table.cmp tr,table.cmp thead th:not(:first-child)){display:block;width:100%;min-width:0}:root[data-mode="vibe"] #mc table.cmp :is(colgroup,thead th:first-child){display:none}:root[data-mode="vibe"] #mc table.cmp thead th{padding:22px 18px}}
.vb-cmp{margin:18px 0 6px}
:root[data-mode="vibe"] :is(#settings,#projects){scroll-margin-top:140px}
:root[data-mode="vibe"] .planpage #plan{gap:20px}
:root[data-mode="vibe"] .planpage #plan .plan{width:100%;max-width:480px;border-radius:0;background:var(--panel);border:1px solid #DEDEDA;padding:28px}
:root[data-mode="vibe"] .planpage #plan .plan :is(h3){font-size:28px;letter-spacing:-.035em}
:root[data-mode="vibe"] .planpage #plan .plan .price{font-family:var(--sans);font-size:17px}
:root[data-mode="vibe"] .planpage #plan .plan li{font-size:15.5px}
:root[data-mode="vibe"] .planpage #plan .plan .act .btn{width:100%;justify-content:center;min-height:52px;font-size:16px}
/* adding GenClass: the prompt for an AI, and the other ways behind one press */
:root[data-mode="vibe"] .wz{text-align:center}
:root[data-mode="vibe"] .wz:not(.gl){border:0;padding:0;background:none}
:root[data-mode="vibe"] .wz h2{font-size:clamp(34px,5vw,64px);line-height:1.02;letter-spacing:-.045em;font-weight:600}
:root[data-mode="vibe"] .wz-sub,:root[data-mode="vibe"] .wz-panel>p{font-size:19px;max-width:34ch;margin-inline:auto;text-wrap:balance}
:root[data-mode="vibe"] .wz:not(.all) .wz-ways{display:none}
:root[data-mode="vibe"] .wz-ways{text-align:left}
:root[data-mode="vibe"] :is(.wz-mode,.wz-rec){margin-inline:auto}
:root[data-mode="vibe"] .wz.all .vb-ways{display:none}
:root[data-mode="vibe"] .wz-code{text-align:left;font:16px/1.55 var(--sans);padding:22px 24px;background:#F4F4F2;border:0;max-height:220px}
:root[data-mode="vibe"] .wz-go{background:var(--ink);color:var(--paper);min-height:58px;font-size:18px;font-weight:600;padding:0 34px}
:root[data-mode="vibe"] .wz-line,:root[data-mode="vibe"] .shp{text-align:left}
.vb-ways{all:unset;cursor:pointer;display:block;margin:18px auto 0;font-size:16px;color:var(--ink2);text-decoration:underline;text-underline-offset:4px;text-align:center}
.vb-ways:hover{color:var(--ink)}.vb-ways:focus-visible{outline:2px solid var(--accent);outline-offset:4px}
:root[data-mode="vibe"] .wz+.wz:not(.gl){margin-top:44px}
:root[data-mode="vibe"] .wz-wait{display:flex;justify-content:center;align-items:flex-start;text-align:left}
:root[data-mode="vibe"] .wz-wait:not(.gl){border-top:1px solid #DEDEDA;padding-top:32px}
:root[data-mode="vibe"] .wz-wait h2{font-size:22px;letter-spacing:-.025em;line-height:1.2}
:root[data-mode="vibe"] .nd-also{display:none}
@media (max-width:1023px){
  :root[data-mode="vibe"] .vb-nav{order:9;flex:1 0 100%;margin:0 -12px;border-top:1px solid #E9E9E7;overflow-x:auto;scrollbar-width:none}
  :root[data-mode="vibe"] .vb-nav a{flex:1;justify-content:center;min-height:48px;padding:0 10px}
  :root[data-mode="vibe"] .sb-right{margin-left:auto}
  :root[data-mode="vibe"] .sb-top{padding:0 12px}
}
@media (min-width:1024px){:root[data-mode="vibe"] .sb-top{flex-wrap:nowrap}}
@media (max-width:560px){
  :root[data-mode="vibe"] .sb-home{width:32px}
  :root[data-mode="vibe"] .sb-cr .nm{max-width:86px}
  :root[data-mode="vibe"] .vb-nav a{padding:0 6px;font-size:14.5px;gap:5px}
  :root[data-mode="vibe"] .sb-page{padding-inline:16px}
  :root[data-mode="vibe"] .sb-top .mode-t button{padding:0 7px;font-size:12px}
}
`;
