// Cyber Safe's view: the dashboard section (checks the project by itself on open: its linked repository and its
// public site) and the public page /cyber-safe (type a website, press Check; nothing stored). One script serves both:
// the section's data-cyber attribute names the endpoint. Text from the network is set with textContent only.
import { esc } from "./escape.js";
import { markSvg } from "./mark.js";
import { MODE_CSS, MODE_HEAD_JS, MODE_JS, modeSwitch } from "./mode.js";
import { SOURCE_JS } from "./source.js";
import { STUDIO_FONTS, THEME_COLOR_METAS, THEME_HEAD_JS, THEME_JS, themeButton } from "./studio.js";

export const CYBER_CSS = `
.cy-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:4px 0 14px}.cy-verdict{font-size:22px;font-weight:700}
.cy-ok{color:var(--ok,#1a7f37)}.cy-bad{color:#c62828}.cy-src{flex:1 1 260px}
.cy-item{display:grid;grid-template-columns:96px 1fr;gap:4px 14px;padding:12px 0;border-top:1px solid var(--line,#e5e5e5)}
.cy-item:first-child{border-top:0}.cy-act{font-weight:600}.cy-why{font-size:13px;opacity:.75}
.cy-b{font-size:12px;font-weight:700;align-self:start;padding:2px 0}.cy-b0{color:#d32f2f}.cy-b1{color:#e65100}.cy-b2{color:#9a7b00}.cy-b3{opacity:.6}
.cy-item details{grid-column:2;font-size:13px}.cy-item ol{margin:6px 0 0 18px;padding:0}
.cy-more{margin-top:16px}.cy-more summary{cursor:pointer;font-size:14px}.cy-more textarea{margin-top:8px;font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;min-height:110px}
.cy-found{columns:2 240px;font-size:13px;margin:8px 0 0;padding-left:18px}`;

const CORE = `<div class="cy-head"><span class="cy-verdict" id="cy-verdict" role="status">Checking your app...</span><span class="cy-src quiet" id="cy-src"></span><button class="btn sm ghost hidden" type="button" data-cyagain>Check again</button></div>
  <div id="cy-list"></div>
  <details class="cy-more hidden" id="cy-seen"><summary id="cy-seen-s">What we checked</summary><ul class="cy-found" id="cy-found"></ul></details>`;

/** The dashboard section; `api` is the project's endpoint. */
export function cyberSection(api: string): string {
  return `<section class="blk" id="cyber" data-v="cyber" data-cyber="${esc(api)}" aria-labelledby="cy-h">
  <div class="blk-h"><h2 id="cy-h">Cyber Safe</h2><span class="aside" id="cy-when"></span></div>
  ${CORE}
  <details class="cy-more" id="cy-add"><summary>Add something we missed</summary>
    <p class="quiet">A package.json, a lockfile, an SBOM, or one product per line, like <code>Fortinet FortiOS 7.4.6</code>.</p>
    <textarea id="cy-stack" spellcheck="false" aria-label="More to check"></textarea>
    <div class="row mt-s"><button class="btn" type="button" data-cysave>Save and check</button></div>
  </details>
</section>`;
}

/** The client. On the dashboard it loads when the view opens; on the public page it waits for an address. */
export const CYBER_JS = `
(function(){var s=document.getElementById('cyber');if(!s)return;var api=s.getAttribute('data-cyber'),pub=s.hasAttribute('data-public');
function $(i){return document.getElementById(i);}var V=$('cy-verdict'),SRC=$('cy-src'),L=$('cy-list'),again=s.querySelector('[data-cyagain]');
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e;}
var BC={'Act now':'cy-b0','Today':'cy-b1','This week':'cy-b2','Track':'cy-b3'};
function action(f){if(f.eco)return f.fixed?'Upgrade '+f.component+' '+f.version+' to '+f.fixed:f.component+' '+f.version+': no fixed version yet';return f.component+(f.version?' '+f.version:'')+': '+f.title;}
function show(d){if(!d||!d.ok){V.textContent=(d&&d.error)||'Could not check right now.';V.className='cy-verdict';return;}
L.textContent='';var b=d.bands||{},now=(b['Act now']||0)+(b['Today']||0),n=(d.findings||[]).length,a=d.auto||{};
var src=[];if(a.repo)src.push(a.repo);if(a.site)src.push(a.site);
if(!d.components){V.textContent=pub?'We could not find anything to check on that site':'We could not find your stack yet';V.className='cy-verdict';
SRC.textContent=pub?'Try another address, or paste a package.json below.':'Link your GitHub repository in Project Settings, or add GenClass to your site, and Cyber Safe checks it by itself.';var ad=$('cy-add');if(ad)ad.open=true;}
else{V.textContent=now?now+' to fix now':n?'Nothing urgent':'All clear';V.className='cy-verdict '+(now?'cy-bad':'cy-ok');
SRC.textContent='Checked '+d.components+(d.components===1?' thing':' things')+(src.length?' from '+src.join(' and '):'')+(n&&!now?' · '+n+' to plan for':'');}
if(d.note)SRC.textContent=(SRC.textContent?SRC.textContent+' · ':'')+d.note;
if(d.skipped)SRC.textContent=(SRC.textContent?SRC.textContent+' · ':'')+d.skipped;
(d.findings||[]).slice(0,120).forEach(function(f){var it=el('div','cy-item');it.appendChild(el('span','cy-b '+(BC[f.band]||''),f.band));var m=el('div');
m.appendChild(el('div','cy-act',action(f)));m.appendChild(el('div','cy-why',(f.cves[0]||f.id)+' · '+f.window));it.appendChild(m);
var det=el('details');det.appendChild(el('summary',null,'How to fix'));var ol=el('ol');f.steps.forEach(function(x){ol.appendChild(el('li',null,x));});
var lk=el('a',null,'Advisory');lk.href=f.link;lk.target='_blank';lk.rel='noopener';det.appendChild(ol);det.appendChild(lk);it.appendChild(det);L.appendChild(it);});
var fd=d.found||[],seen=$('cy-seen'),ul=$('cy-found');ul.textContent='';fd.slice(0,400).forEach(function(x){ul.appendChild(el('li',null,x.name+' '+x.version+' · '+x.from));});
seen.classList.toggle('hidden',!fd.length);$('cy-seen-s').textContent='What we checked ('+fd.length+')';
if(typeof d.stack==='string'&&$('cy-stack')&&!$('cy-stack').value)$('cy-stack').value=d.stack;
var w=$('cy-when');if(w&&d.checked)w.textContent='Checked '+new Date(d.checked).toLocaleString();if(again)again.classList.remove('hidden');}
function go(method,url,body){V.textContent='Checking...';V.className='cy-verdict';return fetch(url,{method:method,credentials:'same-origin',headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined}).then(function(r){return r.json();}).then(show).catch(function(){V.textContent='Could not check right now.';});}
function compact(t){try{var d=JSON.parse(t);if(d&&d.packages&&typeof d.packages==='object'){var o=[];for(var k in d.packages){var v=d.packages[k];if(k&&v&&v.version)o.push('npm:'+k.slice(k.lastIndexOf('node_modules/')+13)+'@'+v.version);}return o.join('\\n');}}catch(e){}return t;}
if(pub){var site=$('cy-site'),form=$('cy-form');form.addEventListener('submit',function(e){e.preventDefault();var t=$('cy-stack')&&$('cy-stack').value.trim();
if(site.value.trim())go('POST',api,{site:site.value.trim()});else if(t)go('POST',api,{stack:compact(t)});else{V.textContent='Type your website first.';}});
if(again)again.addEventListener('click',function(){form.requestSubmit();});var q=new URLSearchParams(location.search).get('site');if(q){site.value=q;form.requestSubmit();}else{V.textContent='';}return;}
var sv=s.querySelector('[data-cysave]');if(sv)sv.addEventListener('click',function(){go('PUT',api,{stack:compact($('cy-stack').value.trim())});});
if(again)again.addEventListener('click',function(){go('GET',api+'?refresh=1');});
var started=false;function start(){if(started)return;started=true;go('GET',api);}
if(location.hash==='#cyber')start();window.addEventListener('hashchange',function(){if(location.hash==='#cyber')start();});})();`;

/** The one address /cyber-safe is listed at: its canonical link, and the only host that serves it `index, follow`. */
export const CYBER_SAFE_ORIGIN = "https://genclass.dev";

/** The public page's own look: genclass.dev's palette and type, dark by default as on the site (src/studio.ts). */
const CYBER_PAGE_CSS = `:root{color-scheme:dark;--paper:#0C0E12;--panel:#14171D;--ink:#E9EBF1;--ink2:#AEB4C2;--ink3:#8B92A2;--rule2:#2C323D;--line:#2C323D;--ok:#3DDC97;--accent:#3DDC97;--ctl:#101318;--ctl-b:#5E6576;--display:"Geist Mono",ui-monospace,Menlo,monospace;--sans:"Geist",ui-sans-serif,system-ui,sans-serif;--mono:"Geist Mono",ui-monospace,Menlo,monospace}
:root[data-theme="light"]{color-scheme:light;--paper:#FAF8F4;--panel:#FFFFFF;--ink:#15171F;--ink2:#4A4E5C;--ink3:#5F6473;--rule2:#DCD7CC;--line:#E6E2D9;--ok:#0A6A49;--accent:#0A6A49;--ctl:#FFFFFF;--ctl-b:#8A8D99;--display:"Newsreader","Iowan Old Style",Georgia,serif}
body{font:16px/1.55 var(--sans);margin:0;background:var(--paper);color:var(--ink);-webkit-font-smoothing:antialiased}
.cp-top{display:flex;align-items:center;justify-content:space-between;max-width:1120px;margin:0 auto;padding:14px 20px}
.cp-top .logo{display:inline-flex;align-items:center;gap:9px;font-weight:600;color:var(--ink);text-decoration:none}.cp-top span{display:inline-flex;gap:10px;align-items:center}
.thm{display:inline-grid;place-items:center;width:36px;height:36px;padding:0;border:1px solid var(--rule2);background:var(--panel);color:var(--ink);cursor:pointer}.thm span{display:grid;place-items:center}:root[data-theme="light"] .thm .th-sun,:root:not([data-theme="light"]) .thm .th-moon{display:none}.thm svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round}
main{max-width:860px;margin:0 auto;padding:clamp(40px,8vh,96px) 20px 80px}h1{font:600 clamp(34px,5vw,56px)/1.06 var(--display);letter-spacing:-.035em;margin:0 0 14px;text-wrap:balance}.lead{color:var(--ink2);font-size:18px;margin:0 0 30px;max-width:640px}a{color:var(--ink)}
form{display:flex;gap:10px;flex-wrap:wrap}input,textarea{font:inherit;padding:0 16px;border:1px solid var(--ctl-b);background:var(--ctl);color:var(--ink);box-sizing:border-box;border-radius:0}input{flex:1 1 320px;font-size:18px;min-height:54px}input:focus-visible,textarea:focus-visible{outline:2px solid var(--accent);outline-offset:0}
textarea{width:100%;padding:12px 14px;font:13px/1.45 var(--mono);min-height:110px}.btn{font:600 16px var(--sans);padding:0 26px;min-height:54px;border:1px solid var(--ink);background:var(--ink);color:var(--paper);cursor:pointer}.btn.sm{padding:0 14px;min-height:36px;font-size:14px}.btn.ghost{background:transparent;color:inherit}
.hidden{display:none!important}.quiet{color:var(--ink3);font-size:14px}#cyber{margin-top:28px}.foot{margin-top:36px}
${MODE_CSS}
:root[data-mode="vibe"] main{text-align:center}:root[data-mode="vibe"] h1{font-size:clamp(44px,7vw,92px);line-height:.99;letter-spacing:-.05em}:root[data-mode="vibe"] .lead{font-size:22px;margin:20px auto 36px}:root[data-mode="vibe"] #cyber{text-align:left}:root[data-mode="vibe"] .quiet{font-size:16.5px}:root[data-mode="vibe"] input{min-height:64px;font-size:21px}:root[data-mode="vibe"] form .btn{min-height:64px;font-size:18px;padding:0 36px}
@media (max-width:560px){form .btn{width:100%}}
`;

/** The public page at /cyber-safe: type a website, press Check. */
export function cyberPublicPage(nonce: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cyber Safe: is your website safe from known attacks? | GenClass</title>
<meta name="description" content="Free check: type your website and see which of its software has a known security flaw, which ones attackers are using right now, and what to fix first.">
<link rel="canonical" href="${CYBER_SAFE_ORIGIN}/cyber-safe">
${THEME_COLOR_METAS("#0C0E12", "#FAF8F4")}
<script nonce="${nonce}">${THEME_HEAD_JS}${MODE_HEAD_JS}</script>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${STUDIO_FONTS}">
<style nonce="${nonce}">${CYBER_PAGE_CSS}
${CYBER_CSS}</style></head><body><header class="cp-top"><a class="logo" href="https://genclass.dev">${markSvg(24)}GenClass</a><span>${modeSwitch()}${themeButton("thm")}</span></header>
<main>
<h1>Is your website safe from known attacks?</h1>
<p class="lead" data-vibe>Type your website. We tell you what to fix first.</p>
<p class="lead" data-dev>Type your website. Cyber Safe reads its public files, finds the software it runs, and tells you what has a known flaw and what to fix first. Nothing is stored.</p>
<form id="cy-form"><input id="cy-site" type="text" inputmode="url" autocomplete="url" placeholder="yourwebsite.com" aria-label="Your website"><button class="btn" type="submit">Check</button></form>
<details class="cy-more" data-dev><summary class="quiet">Or paste a package.json, a lockfile or an SBOM</summary><textarea id="cy-stack" spellcheck="false" aria-label="Your stack"></textarea></details>
<section id="cyber" data-cyber="/api/cyber/check" data-public>${CORE}</section>
<p class="quiet foot" data-vibe>Free. Nothing is stored.</p>
<p class="quiet foot" data-dev>Sources: <a href="https://osv.dev">OSV</a> and <a href="https://www.cisa.gov/known-exploited-vulnerabilities-catalog">CISA's list of exploited flaws</a>. On <a href="https://genclass.dev">GenClass</a>, Cyber Safe also reads your code's lockfiles and checks again by itself.</p>
</main><script nonce="${nonce}">${SOURCE_JS}${THEME_JS}${MODE_JS}${CYBER_JS}</script></body></html>`;
}
