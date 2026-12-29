// GenClass for Shopify: recordings and visitor analytics wait for the shopper's consent.
//
// The runtime (the script before this one, also deferred, so it has run) starts with both off. This turns on what the
// store chose once Shopify's Customer Privacy API says analytics are allowed, and turns them off again if the shopper
// withdraws it. A store with no Customer Privacy API at all has no consent banner, so it starts as any GenClass
// install does; an API that fails to load starts nothing. GenClass's collector also refuses recordings from the EU,
// the EEA, the UK, Switzerland and Quebec.
(function () {
  var me = document.currentScript;
  if (!me) return;
  var want = { watch: me.getAttribute("data-watch") === "on", analytics: me.getAttribute("data-analytics") === "on", mask: me.getAttribute("data-mask") === "on" };
  if (!want.watch && !want.analytics) return;
  function rt() {
    return window.GenClass && window.GenClass.runtime;
  }
  if (!rt()) return; // the runtime did not load (blocked, or an old browser): nothing to start
  var on = false;
  function start() {
    var r = rt();
    if (!r || on) return;
    on = true;
    if (want.mask && document.body) document.body.setAttribute("data-genclass-mask", "");
    try {
      if (want.analytics && r.analytics) r.analytics.start();
    } catch (e) {}
    try {
      if (want.watch && r.watch) r.watch.start();
    } catch (e) {}
  }
  function stop() {
    var r = rt();
    if (!r || !on) return;
    on = false;
    try {
      if (r.analytics) r.analytics.stop();
    } catch (e) {}
    try {
      if (r.watch) r.watch.stop();
    } catch (e) {}
  }
  function decide() {
    var cp = window.Shopify && window.Shopify.customerPrivacy;
    if (!cp || typeof cp.analyticsProcessingAllowed !== "function") return;
    if (cp.analyticsProcessingAllowed()) start();
    else stop();
  }
  document.addEventListener("visitorConsentCollected", function (e) {
    var d = e && e.detail;
    if (!d) return;
    if (d.analyticsAllowed) start();
    else stop();
  });
  var S = window.Shopify;
  if (!S || typeof S.loadFeatures !== "function") {
    if (!(S && S.customerPrivacy)) start();
    else decide();
    return;
  }
  S.loadFeatures([{ name: "consent-tracking-api", version: "1.0" }], function (err) {
    if (!err) decide();
  });
})();
