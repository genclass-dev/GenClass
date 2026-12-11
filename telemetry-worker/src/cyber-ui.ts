// Cyber Safe's view: the dashboard section (signed in, saved per project) and the public page /cyber-safe (no account,
// nothing stored). One script serves both: the section's data-cyber attribute names the endpoint. Text from the
// network is set with textContent only.
import { esc } from "./escape.js";
import { SOURCE_JS } from "./source.js";

export const CYBER_CSS = `
.cy-in{width:100%;min-height:120px;font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;padding:10px;border:1px solid var(--line,#d0d0d0);background:var(--bg2,#fff);color:inherit;box-sizing:border-box}
.cy-sum{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:14px 0}
.cy-sum div{border:1px solid var(--line,#ddd);padding:10px 12px}.cy-sum b{display:block;font-size:22px}
.cy-b0{color:#b00020;font-weight:700}.cy-b1{color:#b45000;font-weight:700}.cy-b2{color:#7a6400;font-weight:600}
.cy-k{font-size:11px;border:1px solid currentColor;padding:0 5px;margin-left:4px}.cy-steps{margin:6px 0 0 16px;padding:0}
.cy-row td{vertical-align:top}.cy-msg{margin-left:10px}`;

/** The section; `api` is the endpoint (the project's, or /api/cyber/check on the public page). */
export function cyberSection(api: string, opts: { public?: boolean } = {}): string {
  return `<section class="blk" id="cyber" data-v="cyber" data-cyber="${esc(api)}"${opts.public ? ' data-public="1"' : ""} aria-labelledby="cy-h">
  <div class="blk-h"><h2 id="cy-h">Cyber Safe</h2><span class="aside">Your stack's patch window</span></div>
  <p class="poss-note">A security fix shows attackers where the bug is, and AI tools now turn a fix into a working exploit in hours. Paste a package.json, a package-lock.json, a CycloneDX SBOM, or one product per line (for example <code>Fortinet FortiOS 7.4.6</code> or <code>pypi:django@4.2.1</code>). Cyber Safe checks it against OSV and CISA's list of exploited flaws and says what to fix first.</p>
  <textarea class="cy-in" id="cy-stack" spellcheck="false" aria-label="Your stack" placeholder="Paste package.json, a lockfile, an SBOM, or one product per line"></textarea>
  <div class="row mt-s"><button class="btn" type="button" data-cycheck>${opts.public ? "Check" : "Check and save"}</button><label class="btn ghost">Upload a file<input type="file" id="cy-file" hidden accept=".json,.txt,.csv,.lock"></label><span class="cy-msg quiet" id="cy-msg" role="status"></span></div>
  <div class="cy-sum hidden" id="cy-sum"></div>
  <div class="tablewrap hidden" id="cy-tw"><table class="dt"><thead><tr><th>Priority</th><th>Package or product</th><th>Issue</th><th>Window</th><th>Do this</th></tr></thead><tbody id="cy-rows"></tbody></table></div>
  <p class="quiet hidden" id="cy-0">Nothing in your stack is on a known list. Check again after each release.</p>
</section>`;
}

/** The client: load the saved stack, check on click, render. Lockfiles are cut to name@version lines before sending. */
export const CYBER_JS = `
(function(){var s=document.getElementById('cyber');if(!s)return;var api=s.getAttribute('data-cyber'),pub=s.getAttribute('data-public')==='1';
var ta=document.getElementById('cy-stack'),msg=document.getElementById('cy-msg'),sum=document.getElementById('cy-sum'),tw=document.getElementById('cy-tw'),rows=document.getElementById('cy-rows'),none=document.getElementById('cy-0');
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e;}
function compact(t){try{var d=JSON.parse(t);if(d&&d.packages&&typeof d.packages==='object'){var out=[];for(var k in d.packages){var v=d.packages[k];if(k&&v&&v.version)out.push('npm:'+k.slice(k.lastIndexOf('node_modules/')+13)+'@'+v.version);}return out.join('\\n');}}catch(e){}return t;}
var BC={'Act now':'cy-b0','Today':'cy-b1','This week':'cy-b2'};
function show(d){if(!d||!d.ok){msg.textContent=(d&&d.error)||'Could not check right now.';return;}
if(typeof d.stack==='string'&&!ta.value)ta.value=d.stack;rows.textContent='';sum.textContent='';
if(!d.components){sum.classList.add('hidden');tw.classList.add('hidden');none.classList.add('hidden');return;}
var b=d.bands||{},cards=[['Act now',b['Act now']||0],['Today',b['Today']||0],['Exploited in the wild',d.findings.filter(function(f){return f.kind==='exploited';}).length],['Checked',d.components]];
cards.forEach(function(c){var x=el('div');x.appendChild(el('b',null,String(c[1])));x.appendChild(document.createTextNode(c[0]));sum.appendChild(x);});
sum.classList.remove('hidden');none.classList.toggle('hidden',d.findings.length>0);tw.classList.toggle('hidden',!d.findings.length);
d.findings.slice(0,200).forEach(function(f){var tr=el('tr','cy-row');var p=el('td');p.appendChild(el('span',BC[f.band]||'',f.band));p.appendChild(el('div','quiet',String(f.score)));tr.appendChild(p);
var c=el('td');c.appendChild(el('b',null,f.component));c.appendChild(el('div','quiet',(f.version||'')+(f.eco?' · '+f.eco:'')));tr.appendChild(c);
var i=el('td');var a=el('a',null,f.cves[0]||f.id);a.href=f.link;a.target='_blank';a.rel='noopener';i.appendChild(a);i.appendChild(el('span','cy-k',f.kind));i.appendChild(el('div','quiet',f.title));tr.appendChild(i);
tr.appendChild(el('td',null,f.window));var st=el('td');var ol=el('ol','cy-steps');f.steps.forEach(function(x){ol.appendChild(el('li',null,x));});st.appendChild(ol);tr.appendChild(st);rows.appendChild(tr);});
var miss=[];if(d.sources&&!d.sources.osv)miss.push('OSV');if(d.sources&&!d.sources.kev)miss.push('CISA');
msg.textContent='Checked '+new Date(d.checked).toLocaleString()+(miss.length?' · could not reach '+miss.join(' and ')+', try again soon':'');}
function go(method,body){msg.textContent='Checking...';return fetch(api,{method:method,credentials:'same-origin',headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined}).then(function(r){return r.json();}).then(show).catch(function(){msg.textContent='Could not check right now.';});}
s.querySelector('[data-cycheck]').addEventListener('click',function(){var t=compact(ta.value.trim());if(!t){msg.textContent='Paste your stack first.';return;}go(pub?'POST':'PUT',{stack:t});});
document.getElementById('cy-file').addEventListener('change',function(e){var f=e.target.files&&e.target.files[0];if(!f)return;f.text().then(function(t){ta.value=compact(t);});});
if(!pub)go('GET');})();`;

/**
 * The public page at /cyber-safe: the checker with no account, for anyone. Its script starts with SOURCE_JS
 * (src/source.ts), so a visitor who lands here through a tagged link or from another site keeps that for the tab.
 */
export function cyberPublicPage(nonce: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cyber Safe: check your stack's patch window | GenClass</title>
<meta name="description" content="Free check: paste a package.json, lockfile, SBOM or product list and see which flaws attackers can exploit now, ranked by CISA's exploited list and fresh fixes.">
<link rel="canonical" href="https://genclass.dev/cyber-safe">
<style nonce="${nonce}">body{font:15px/1.55 -apple-system,Segoe UI,Roboto,sans-serif;margin:0;color:#111;background:#fafaf8}main{max-width:1040px;margin:0 auto;padding:36px 20px}
h1{font-size:30px;margin:0 0 6px}.lead{color:#444;margin:0 0 22px;max-width:720px}a{color:#1a4fb5}.blk-h h2{display:none}.aside{display:none}
.btn{font:inherit;padding:8px 14px;border:1px solid #111;background:#111;color:#fff;cursor:pointer}.btn.ghost{background:#fff;color:#111}.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.mt-s{margin-top:10px}
.hidden{display:none!important}.quiet{color:#666;font-size:13px}.dt{width:100%;border-collapse:collapse;background:#fff;border:1px solid #ddd}.dt th,.dt td{text-align:left;padding:8px 10px;border-bottom:1px solid #eee;font-size:14px}
.poss-note{color:#333}${CYBER_CSS}</style></head><body><main>
<p><a href="https://genclass.dev">GenClass</a></p>
<h1>Is your stack inside the patch window?</h1>
<p class="lead">AI tools now turn a published security fix into a working exploit in hours, and most teams take weeks to deploy it. Cyber Safe shows which of your packages and products have a fix out that you have not applied, which are already exploited, and what to do first. Nothing you paste is stored.</p>
${cyberSection("/api/cyber/check", { public: true })}
<p class="quiet">Sources: <a href="https://osv.dev">OSV</a> and <a href="https://www.cisa.gov/known-exploited-vulnerabilities-catalog">CISA Known Exploited Vulnerabilities</a>. Up to ${60} items per check here; the GenClass dashboard checks your whole stack and keeps it.</p>
</main><script nonce="${nonce}">${SOURCE_JS}${CYBER_JS}</script></body></html>`;
}
