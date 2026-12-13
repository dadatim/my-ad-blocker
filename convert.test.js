// Unit tests for convert.js. Run with:  npm test   (or: node --test)
// Uses Node's built-in test runner, so there is nothing to install.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const {
  convertNetworkRule, convertCosmeticRule, scoreRule, selectorCost, convertList, EXCEPTION_ID_BASE
} = require("./convert.js");

// ---------------------------------------------------------------- network rules

test("whole-domain filter becomes a plain block rule", () => {
  assert.deepEqual(convertNetworkRule("||doubleclick.net^"), {
    priority: 1,
    action: { type: "block" },
    condition: { urlFilter: "||doubleclick.net^" }
  });
});

test("@@ prefix makes an allow rule with higher priority than block", () => {
  const rule = convertNetworkRule("@@||example.com/ads/ok.js");
  assert.equal(rule.action.type, "allow");
  assert.equal(rule.priority, 2);
  assert.equal(rule.condition.urlFilter, "||example.com/ads/ok.js");
});

test("$third-party and $~third-party map to domainType", () => {
  assert.equal(convertNetworkRule("||a.com^$third-party").condition.domainType, "thirdParty");
  assert.equal(convertNetworkRule("||a.com^$3p").condition.domainType, "thirdParty");
  assert.equal(convertNetworkRule("||a.com^$~third-party").condition.domainType, "firstParty");
  assert.equal(convertNetworkRule("||a.com^$first-party").condition.domainType, "firstParty");
});

test("resource type options map to DNR names", () => {
  const rule = convertNetworkRule("||a.com^$script,image,subdocument,xhr");
  assert.deepEqual(rule.condition.resourceTypes, ["script", "image", "sub_frame", "xmlhttprequest"]);
});

test("duplicate resource types are removed", () => {
  const rule = convertNetworkRule("||a.com^$xhr,xmlhttprequest");
  assert.deepEqual(rule.condition.resourceTypes, ["xmlhttprequest"]);
});

test("negated types become excludedResourceTypes", () => {
  const rule = convertNetworkRule("||a.com^$~script,~image");
  assert.deepEqual(rule.condition.excludedResourceTypes, ["script", "image"]);
  assert.equal(rule.condition.resourceTypes, undefined);
});

test("positive types win over negated ones (DNR rule never has both)", () => {
  const rule = convertNetworkRule("||a.com^$script,~image");
  assert.deepEqual(rule.condition.resourceTypes, ["script"]);
  assert.equal(rule.condition.excludedResourceTypes, undefined);
});

test("$domain= splits into included and excluded initiator domains", () => {
  const rule = convertNetworkRule("||a.com^$domain=Foo.com|~bar.com|baz.org");
  assert.deepEqual(rule.condition.initiatorDomains, ["foo.com", "baz.org"]);
  assert.deepEqual(rule.condition.excludedInitiatorDomains, ["bar.com"]);
});

test("$domain= with wildcards or paths is skipped", () => {
  const skipped = {};
  assert.equal(convertNetworkRule("||a.com^$domain=*.foo.com", skipped), null);
  assert.equal(convertNetworkRule("||a.com^$domain=foo.com/path", skipped), null);
  assert.equal(skipped["unsupported domain= value"], 2);
});

test("$match-case makes the filter case sensitive", () => {
  assert.equal(convertNetworkRule("||a.com/Ad$match-case").condition.isUrlFilterCaseSensitive, true);
});

test("$important raises block priority but not exception priority", () => {
  assert.equal(convertNetworkRule("||a.com^$important").priority, 3);
  assert.equal(convertNetworkRule("@@||a.com^$important").priority, 2);
});

test("exception with $document becomes allowAllRequests on frames", () => {
  const rule = convertNetworkRule("@@||news.example.org^$document");
  assert.equal(rule.action.type, "allowAllRequests");
  assert.deepEqual(rule.condition.resourceTypes, ["main_frame", "sub_frame"]);
});

test("block rules with $document are skipped", () => {
  const skipped = {};
  assert.equal(convertNetworkRule("||a.com^$document", skipped), null);
  assert.equal(skipped["$document block rule"], 1);
});

test("unsupported options skip the whole rule and are counted by name", () => {
  const skipped = {};
  assert.equal(convertNetworkRule("||a.com^$popup", skipped), null);
  assert.equal(convertNetworkRule("||b.com^$csp=script-src 'none'", skipped), null);
  assert.equal(convertNetworkRule("||c.com^$script,redirect=noopjs", skipped), null);
  assert.equal(skipped["unsupported option: popup"], 1);
  assert.equal(skipped["unsupported option: csp"], 1);
  assert.equal(skipped["unsupported option: redirect"], 1);
});

test("regex filters are skipped", () => {
  const skipped = {};
  assert.equal(convertNetworkRule("/banner\\d+/", skipped), null);
  assert.equal(skipped["regex filter"], 1);
});

test("patterns DNR can't accept are skipped", () => {
  const skipped = {};
  assert.equal(convertNetworkRule("*", skipped), null);                 // wildcard only
  assert.equal(convertNetworkRule("$script", skipped), null);           // empty pattern
  assert.equal(convertNetworkRule("||*ads.com^", skipped), null);       // ||* start
  assert.equal(convertNetworkRule("||caf\u00e9.com^", skipped), null);  // non-ASCII
  assert.equal(convertNetworkRule("||pi|pe.com^", skipped), null);      // | inside the pattern
  assert.equal(skipped["empty/wildcard pattern"], 2);
  assert.equal(skipped["invalid ||* start"], 1);
  assert.equal(skipped["non-ASCII pattern"], 1);
  assert.equal(skipped["pipe inside pattern"], 1);
});

test("start and end anchors are allowed", () => {
  assert.ok(convertNetworkRule("|https://x.com/ad|"));
  assert.ok(convertNetworkRule("||x.com/ad|"));
});

test("a $ inside the options is split at the last $", () => {
  const rule = convertNetworkRule("||a.com/x$y$script");
  assert.equal(rule.condition.urlFilter, "||a.com/x$y");
  assert.deepEqual(rule.condition.resourceTypes, ["script"]);
});

// ---------------------------------------------------------------- cosmetic rules

test("generic ## rules return their selector", () => {
  assert.equal(convertCosmeticRule("##.ad-banner"), ".ad-banner");
  assert.equal(convertCosmeticRule("##div[id^=\"ad_\"]"), "div[id^=\"ad_\"]");
});

test("site-specific and exception cosmetic rules are ignored", () => {
  assert.equal(convertCosmeticRule("example.com##.banner"), null);
  assert.equal(convertCosmeticRule("#@#.banner"), null);
  assert.equal(convertCosmeticRule("##"), null);
});

test("procedural and unsafe selectors are skipped and counted", () => {
  const skipped = {};
  assert.equal(convertCosmeticRule("##.x:has-text(Sponsored)", skipped), null);
  assert.equal(convertCosmeticRule("##+js(abort-on-property-read, x)", skipped), null);
  assert.equal(convertCosmeticRule("##.a{color:red}", skipped), null);
  assert.equal(skipped["procedural/unsafe cosmetic"], 3);
});

// ---------------------------------------------------------------- ranking

test("scoreRule orders tiers: whole-domain > domain+path > anchored > generic", () => {
  const score = (f, extra = {}) => scoreRule({ priority: 1, condition: { urlFilter: f, ...extra } });
  assert.equal(score("||ads.example.com^").tier, "whole-domain");
  assert.equal(score("||ads.example.com/").tier, "whole-domain");
  assert.equal(score("||example.com/ads/x.js").tier, "domain + path");
  assert.equal(score("|https://x.com/").tier, "other anchored");
  assert.equal(score("/ads/banner.js").tier, "generic pattern");

  const order = ["||a.com^", "||a.com/x.js", "|https://a.com/", "/ads/"].map((f) => score(f).score);
  assert.deepEqual(order, [...order].sort((a, b) => b - a));
});

test("scoreRule penalises site-specific rules and boosts $important", () => {
  const base = scoreRule({ priority: 1, condition: { urlFilter: "||a.com^" } }).score;
  const narrow = scoreRule({ priority: 1, condition: { urlFilter: "||a.com^", initiatorDomains: ["x.com"] } }).score;
  const important = scoreRule({ priority: 3, condition: { urlFilter: "||a.com^" } }).score;
  assert.ok(narrow < base);
  assert.ok(important > base);
});

test("selectorCost prefers simple selectors", () => {
  assert.equal(selectorCost(".adbox"), 0);
  assert.equal(selectorCost("#banner"), 0);
  assert.equal(selectorCost("div > .x"), 1);
  assert.equal(selectorCost(".a .b"), 1);
});

// ---------------------------------------------------------------- whole-list conversion

const SAMPLE = [
  "[Adblock Plus 2.0]",
  "! Title: sample",
  "",
  "||doubleclick.net^",
  "||doubleclick.net^",                 // duplicate
  "||ads.example.com^$third-party,script",
  "@@||example.com/ads/ok.js$script,domain=foo.com",
  "||bad.com^$popup",
  "##.ad-banner",
  "site.com##.only-here"
].join("\n");

test("convertList ignores comments, headers and blanks, and removes duplicates", () => {
  const { rules } = convertList(SAMPLE);
  assert.equal(rules.filter((r) => r.condition.urlFilter === "||doubleclick.net^").length, 1);
  assert.equal(rules.length, 3);   // 2 blocks + 1 allow
});

test("block rules get ids 1, 2, 3... and exception rules get ids above the base", () => {
  const { rules } = convertList(SAMPLE);
  assert.deepEqual(rules.map((r) => r.id), [1, 2, EXCEPTION_ID_BASE + 1]);
  assert.deepEqual(rules.map((r) => r.action.type), ["block", "block", "allow"]);
});

test("only exception rules have ids above the base (background.js relies on this)", () => {
  const text = [...Array.from({ length: 20 }, (_, i) => `||ad${i}.com^`),
                ...Array.from({ length: 5 }, (_, i) => `@@||ok${i}.com^`),
                "@@||page.example.org^$document"].join("\n");
  const { rules } = convertList(text);
  for (const r of rules) assert.equal(r.id > EXCEPTION_ID_BASE, r.action.type !== "block");
  assert.equal(new Set(rules.map((r) => r.id)).size, rules.length);
});

test("convertList collects generic selectors and counts skipped lines", () => {
  const { selectors, skipped } = convertList(SAMPLE);
  assert.deepEqual(selectors, [".ad-banner"]);
  assert.equal(skipped["unsupported option: popup"], 1);
  assert.equal(skipped["domain-specific or exception cosmetic"], 1);
});

test("convertList handles Windows (CRLF) line endings", () => {
  const { rules } = convertList("||a.com^\r\n||b.com^\r\n");
  assert.equal(rules.length, 2);
});

function bigList() {
  const lines = [];
  for (let i = 0; i < 6; i++) lines.push(`/ads/banner${i}.js`);                  // generic, first in the file
  for (let i = 0; i < 4; i++) lines.push(`||site${i}.com/ads/script.js`);         // domain + path
  for (let i = 0; i < 3; i++) lines.push(`||narrow${i}.com^$domain=only${i}.com`); // whole-domain, site-specific
  for (let i = 0; i < 5; i++) lines.push(`||adserver${i}.net^$third-party`);      // whole-domain, global
  for (let i = 0; i < 2; i++) lines.push(`@@||ok${i}.com^$script`);               // exceptions
  return lines.join("\n");
}

test("the rule cap is respected and exceptions get up to 20% of it", () => {
  const { rules, stats } = convertList(bigList(), { max: 10 });
  assert.equal(rules.length, 10);
  assert.equal(stats.exceptionsKept, 2);
  assert.equal(stats.blocksKept, 8);
});

test("exceptions never take more than 20% of the cap", () => {
  const exceptions = Array.from({ length: 50 }, (_, i) => `@@||ok${i}.com^`);
  const blocks = Array.from({ length: 50 }, (_, i) => `||ad${i}.com^`);
  const { stats } = convertList([...exceptions, ...blocks].join("\n"), { max: 10 });
  assert.equal(stats.exceptionsKept, 2);
});

test("prioritizing keeps whole-domain rules and drops generic patterns first", () => {
  const { rules, stats } = convertList(bigList(), { max: 10 });
  const blocked = rules.filter((r) => r.action.type === "block").map((r) => r.condition.urlFilter);
  assert.equal(blocked.length, 8);
  assert.ok(blocked.every((f) => /^\|\|(adserver|narrow)\d\.(net|com)\^$/.test(f)), blocked.join(", "));
  assert.ok(!blocked.some((f) => f.startsWith("/ads/")));
  assert.equal(stats.tiers["whole-domain"].kept, 8);
  assert.equal(stats.tiers["generic pattern"].kept, 0);
});

test("global rules outrank site-specific ones with the same shape", () => {
  const { rules } = convertList(bigList(), { max: 7 });   // 6 block slots: 5 global + 1 narrow
  const blocked = rules.filter((r) => r.action.type === "block").map((r) => r.condition.urlFilter);
  assert.equal(blocked.filter((f) => f.includes("adserver")).length, 5);
  assert.equal(blocked.filter((f) => f.includes("narrow")).length, 1);
});

test("prioritize: false keeps file order", () => {
  const { rules } = convertList(bigList(), { max: 10, prioritize: false });
  const blocked = rules.filter((r) => r.action.type === "block").map((r) => r.condition.urlFilter);
  assert.equal(blocked[0], "/ads/banner0.js");
  assert.equal(blocked.length, 8);
});

test("rules with equal scores keep their original file order", () => {
  const text = ["||c.com^", "||a.com^", "||b.com^"].join("\n");
  const { rules } = convertList(text, { max: 2 });
  assert.deepEqual(rules.map((r) => r.condition.urlFilter), ["||c.com^", "||a.com^"]);
});

test("no tier breakdown is reported when everything fits", () => {
  assert.equal(convertList(SAMPLE).stats.tiers, null);
});

test("cosmetic selectors are capped, simple ones first", () => {
  const text = [
    "##div.wrap > .x > a[href^='https://very-long-site-specific.example/path']",
    "##.adbox", "##.a b .c", "###banner"
  ].join("\n");
  const { selectors, stats } = convertList(text, { maxCss: 2 });
  assert.deepEqual(selectors, [".adbox", "#banner"]);   // both simple, shorter first
  assert.equal(stats.selectorsTotal, 4);
});

test("every generated rule satisfies Chrome's structural requirements", () => {
  const mixed = [
    "||a.com^$script,~image", "||b.com^$~script", "@@||c.com^$document", "@@||d.com^$domain=e.com|~f.com",
    "||g.com^$important,third-party", "|https://h.com/|", "/ads/x.js$image"
  ].join("\n");
  const { rules } = convertList(mixed);
  const ids = new Set();
  for (const r of rules) {
    assert.ok(Number.isInteger(r.id) && r.id >= 1 && !ids.has(r.id));
    ids.add(r.id);
    assert.ok(Number.isInteger(r.priority) && r.priority >= 1);
    assert.ok(["block", "allow", "allowAllRequests"].includes(r.action.type));
    assert.match(r.condition.urlFilter, /^[\x20-\x7e]+$/);
    assert.ok(!(r.condition.resourceTypes && r.condition.excludedResourceTypes));
    if (r.action.type === "allowAllRequests") assert.ok(r.condition.resourceTypes);
  }
});

// ---------------------------------------------------------------- command line

test("CLI writes rules.json and cosmetic-selectors.js and prints a summary", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "convert-test-"));
  try {
    const input = path.join(dir, "list.txt");
    const out = path.join(dir, "rules.json");
    const css = path.join(dir, "cosmetic.js");
    fs.writeFileSync(input, SAMPLE);

    const stdout = execFileSync(
      process.execPath,
      [path.join(__dirname, "convert.js"), input, "--out", out, "--cosmetic-out", css],
      { encoding: "utf8" }
    );

    const rules = JSON.parse(fs.readFileSync(out, "utf8"));
    assert.equal(rules.length, 3);
    assert.match(fs.readFileSync(css, "utf8"), /const COSMETIC_SELECTORS = \[".ad-banner"\];/);
    assert.match(stdout, /Network rules written: 3/);
    assert.match(stdout, /unsupported option: popup/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI exits with an error and usage text when no file is given", () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, "convert.js")], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage:/);
});
