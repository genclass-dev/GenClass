// The government rule's refused/passed table: the hosts GenClass refuses as a government's, and the ones it must keep
// checking like any site. Run against packages/runtime/bin/lib/safeguards.mjs isGovernmentHost
// (test/install/safeguards.test.ts) and against the MCP server's generated copy (packages/mcp/test/government.test.ts).
//
// The twin of this table is in the private genclass-site repository, scan-worker/test/government.test.ts, run against
// scan-worker/src/government.ts governmentHost (the hosted page check and the site check). Keep the two tables
// identical: a host added to one is added to the other in the same change. Host names only (no addresses), so both
// rules read them the same way.

/** Refused: a government's site. */
export const REFUSED: readonly string[] = [
  // the cases the rule was written for
  "canada.ca", "cyber.gc.ca", "www.ontario.ca", "foo.gov", "bar.gov.uk", "x.gouv.qc.ca", "y.gov.bc.ca", "toronto.ca",
  // government top-level domains
  "nasa.gov", "army.mil", "who.int", "a.b.c.gov", "FOO.GOV.",
  // gov, gouv, gob, govt or mil before a two-letter country code
  "gov.uk", "www.gouv.fr", "sat.gob.mx", "ird.govt.nz", "presidencia.gov.co", "ejercito.mil.co", "nsw.gov.au", "india.gov.in", "mod.mil.za",
  // go before jp, kr, th, id, ke, tz, ug, cr, ci; gv before at, ao; gc before ca
  "mofa.go.jp", "www.go.kr", "x.go.th", "x.go.id", "x.go.ke", "x.go.tz", "x.go.ug", "x.go.cr", "x.go.ci", "bmi.gv.at", "x.gv.ao", "x.gc.ca", "gc.ca",
  // Canadian provincial and territorial namespaces, every province and territory (Yukon: yk and yt)
  "www.gov.ab.ca", "www.gov.bc.ca", "www.gov.mb.ca", "www.gov.nb.ca", "www.gov.nl.ca", "www.gov.ns.ca", "www.gov.nt.ca",
  "www.gov.nu.ca", "www.gov.on.ca", "www.gov.pe.ca", "www.gov.qc.ca", "www.gov.sk.ca", "www.gov.yk.ca", "www.gov.yt.ca",
  "gov.yt.ca", "gouv.qc.ca", "www.mern.gouv.qc.ca",
  // US localities under <label>.<state>.us, and anything under fed.us
  "state.tx.us", "www.ci.seattle.wa.us", "co.fairfax.va.us", "ci.boston.ma.us", "lib.dc.us", "fed.us", "fs.fed.us", "www.nps.fed.us",
  // the Scottish and Welsh governments
  "gov.scot", "www.gov.scot", "gov.wales", "www.gov.wales",
  // the curated list, and a name under one of them
  "elections.ca", "parl.ca", "www.canada.ca", "assnat.qc.ca", "ville.montreal.qc.ca", "spvm.qc.ca", "tps.ca",
  "london.ca", "www.markham.ca", "vaughan.ca", "burnaby.ca", "richmond.ca", "oakville.ca", "www.citywindsor.ca", "longueuil.quebec",
  "europa.eu", "ec.europa.eu", "www.nhs.uk", "police.uk", "bund.de", "admin.ch", "x.nic.in",
  // an international name in its Unicode form under a government namespace
  "bücher.gov.uk",
];

/** Passed: checked like any other site. */
export const PASSED: readonly string[] = [
  // ordinary .ca and .com names, whatever words they hold
  "shopify.ca", "cbc.ca", "rbc.com", "example.ca", "gov-tech.com", "government.ca", "govern.ca", "gov.com", "my.gov.com", "gouv.com",
  "notcanada.ca", "mytoronto.ca", "polarparts.ca", "shop.on.ca", "bakery.qc.ca", "québec.ca",
  // look-alikes that only contain a government name
  "gc.ca.example.com", "ontario.ca.com", "toronto.ca.example.com", "canada.ca.evil.com", "gov.example.com", "nhs-jobs.com",
  // the short labels before an open country domain, or before a generic one
  "shop.go.co", "go.io", "gc.ai", "x.gc.ai", "app.gv.me", "links.go.ai", "gc.co", "gv.tv", "go.com", "go.dev", "gob.org", "gc.com",
  // .us names that are not a locality, and .scot or .wales names that are not the government's
  "ma.us", "example.us", "nyc.us", "xx.zz.us", "shop.scot", "visit.wales",
  // not a host name at all
  "8.8.8.8", "[2606:4700::1111]", "", "not a host",
];
