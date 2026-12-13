#!/usr/bin/env node
// Converts an Adblock Plus / EasyList filter list into Chrome declarativeNetRequest rules.
//
// Usage:  node convert.js easylist.txt [--out rules.json] [--max 30000]
//                                      [--cosmetic-out cosmetic-selectors.js] [--max-css 5000]
//                                      [--no-prioritize]
//
// Network rules ("||ads.example.com^$third-party") become DNR block/allow rules.
// Generic cosmetic rules ("##.ad-banner") become a list of CSS selectors for content.js.
// Anything this converter can't express safely is skipped and counted in the summary.
//
// When a list has more rules than fit under --max, the most valuable rules are kept first
// (whole-domain blocks, then domain+path, then generic patterns). --no-prioritize keeps file order.
//
// The functions are exported so they can be unit tested (see convert.test.js).

const fs = require("fs");

// Exception (allow) rules get ids above this number, block rules count up from 1.
// background.js uses it to tell the two apart without loading the whole rules file.
const EXCEPTION_ID_BASE = 100000;

const TYPE_MAP = {
  script: "script", image: "image", stylesheet: "stylesheet", object: "object",
  xmlhttprequest: "xmlhttprequest", xhr: "xmlhttprequest", subdocument: "sub_frame",
  ping: "ping", media: "media", font: "font", websocket: "websocket", other: "other"
};

// Returns a DNR rule object (without id) or null. Skip reasons are counted in `skipped`.
function convertNetworkRule(raw, skipped = {}) {
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; return null; };

  let line = raw;
  let isException = false;
  if (line.startsWith("@@")) { isException = true; line = line.slice(2); }

  let pattern = line;
  let options = "";
  const idx = line.lastIndexOf("$");
  if (idx !== -1) { pattern = line.slice(0, idx); options = line.slice(idx + 1); }

  if (pattern.length > 2 && pattern.startsWith("/") && pattern.endsWith("/")) return skip("regex filter");
  if (!pattern || pattern === "*") return skip("empty/wildcard pattern");
  if (/[^\x20-\x7e]/.test(pattern)) return skip("non-ASCII pattern");
  if (pattern.startsWith("||*")) return skip("invalid ||* start");
  const inner = pattern.replace(/^\|\|?/, "").replace(/\|$/, "");
  if (inner.includes("|")) return skip("pipe inside pattern");

  const condition = { urlFilter: pattern };
  const types = [];
  const excludedTypes = [];
  let priority = isException ? 2 : 1;
  let isDocument = false;

  for (const o of options.split(",").filter(Boolean)) {
    const neg = o.startsWith("~");
    const body = neg ? o.slice(1) : o;
    const eq = body.indexOf("=");
    const key = (eq === -1 ? body : body.slice(0, eq)).toLowerCase();
    const value = eq === -1 ? "" : body.slice(eq + 1);

    if (key === "third-party" || key === "3p") {
      condition.domainType = neg ? "firstParty" : "thirdParty";
    } else if (key === "first-party" || key === "1p") {
      condition.domainType = neg ? "thirdParty" : "firstParty";
    } else if (key === "match-case") {
      condition.isUrlFilterCaseSensitive = true;
    } else if (key === "important") {
      if (!isException) priority = 3;
    } else if (key === "document" || key === "doc") {
      isDocument = true;
    } else if (key === "domain") {
      const inc = [], exc = [];
      for (let d of value.split("|")) {
        d = d.trim().toLowerCase();
        if (!d) continue;
        const n = d.startsWith("~");
        const name = n ? d.slice(1) : d;
        if (/[*\/]/.test(name) || !/^[a-z0-9.-]+$/.test(name)) return skip("unsupported domain= value");
        (n ? exc : inc).push(name);
      }
      if (inc.length) condition.initiatorDomains = inc;
      if (exc.length) condition.excludedInitiatorDomains = exc;
    } else if (TYPE_MAP[key]) {
      (neg ? excludedTypes : types).push(TYPE_MAP[key]);
    } else {
      return skip("unsupported option: " + key);
    }
  }

  if (isException && isDocument) {
    condition.resourceTypes = ["main_frame", "sub_frame"];
    return { priority, action: { type: "allowAllRequests" }, condition };
  }
  if (isDocument) return skip("$document block rule");

  if (types.length) condition.resourceTypes = [...new Set(types)];
  else if (excludedTypes.length) condition.excludedResourceTypes = [...new Set(excludedTypes)];

  return { priority, action: { type: isException ? "allow" : "block" }, condition };
}

// Returns a CSS selector for a generic "##selector" rule, or null.
function convertCosmeticRule(line, skipped = {}) {
  if (!line.startsWith("##")) return null;
  const sel = line.slice(2).trim();
  if (!sel) return null;
  if (/:(-abp-|has-text|xpath|matches-|upward|nth-ancestor|min-text|watch-attr|remove)/.test(sel) ||
      sel.startsWith("+js(") || /[{}\\]/.test(sel)) {
    skipped["procedural/unsafe cosmetic"] = (skipped["procedural/unsafe cosmetic"] || 0) + 1;
    return null;
  }
  return sel;
}

// Ranks a block rule so the most valuable ones survive when the list is over budget.
// Whole-domain rules are cheap and precise; generic substring patterns are costly and noisy.
function scoreRule(rule) {
  const f = rule.condition.urlFilter;
  let score, tier;
  if (/^\|\|[a-z0-9.-]+(\^|\/)?$/i.test(f)) { score = 100; tier = "whole-domain"; }
  else if (f.startsWith("||"))                 { score = 70;  tier = "domain + path"; }
  else if (f.startsWith("|"))                  { score = 40;  tier = "other anchored"; }
  else                                         { score = 20;  tier = "generic pattern"; }
  if (rule.condition.initiatorDomains) score -= 15;   // only fires on specific sites
  if (rule.priority === 3) score += 5;                // $important
  return { score, tier };
}

// Simple selectors (".adbox", "#banner") apply everywhere; long chained ones are usually site-specific.
const selectorCost = (s) => (/[\s>+~]/.test(s) ? 1 : 0);

// Converts the full text of a filter list. Pure function: no file or console access.
function convertList(text, { max = 30000, maxCss = 5000, prioritize = true } = {}) {
  const skipped = {};
  const seen = new Set();
  let blocks = [];
  const exceptions = [];
  const selectors = new Set();

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("!") || line.startsWith("[")) continue;

    if (/#[@?$%]?#/.test(line)) {                // cosmetic / scriptlet family
      const sel = convertCosmeticRule(line, skipped);
      if (sel) selectors.add(sel);
      else if (!line.startsWith("##")) {
        const why = "domain-specific or exception cosmetic";
        skipped[why] = (skipped[why] || 0) + 1;
      }
      continue;
    }

    const rule = convertNetworkRule(line, skipped);
    if (!rule) continue;
    const key = JSON.stringify(rule);
    if (seen.has(key)) continue;
    seen.add(key);
    (rule.action.type === "block" ? blocks : exceptions).push(rule);
  }

  const tierOf = new Map();
  if (prioritize) {
    const ranked = blocks.map((rule, i) => {
      const { score, tier } = scoreRule(rule);
      tierOf.set(rule, tier);
      return { rule, i, score };
    });
    ranked.sort((a, b) => b.score - a.score || a.i - b.i);   // ties keep file order
    blocks = ranked.map((r) => r.rule);
  }

  // Keep room for exceptions (up to 20% of the budget) so allow-lists still work.
  const exceptionBudget = Math.min(exceptions.length, Math.floor(max * 0.2));
  const keptBlocks = blocks.slice(0, max - exceptionBudget);
  const keptExceptions = exceptions.slice(0, exceptionBudget);
  if (keptBlocks.length > EXCEPTION_ID_BASE) {
    throw new Error(`Too many block rules (${keptBlocks.length}); the limit is ${EXCEPTION_ID_BASE}.`);
  }
  const rules = [
    ...keptBlocks.map((r, i) => ({ id: i + 1, ...r })),
    ...keptExceptions.map((r, i) => ({ id: EXCEPTION_ID_BASE + i + 1, ...r }))
  ];

  let selectorList = [...selectors];
  if (prioritize) selectorList.sort((a, b) => selectorCost(a) - selectorCost(b) || a.length - b.length);
  const keptSelectors = selectorList.slice(0, maxCss);

  let tiers = null;
  if (prioritize && blocks.length > keptBlocks.length) {
    tiers = {};
    blocks.forEach((r, i) => {
      const t = tierOf.get(r);
      tiers[t] = tiers[t] || { kept: 0, total: 0 };
      tiers[t].total++;
      if (i < keptBlocks.length) tiers[t].kept++;
    });
  }

  return {
    rules,
    selectors: keptSelectors,
    skipped,
    stats: {
      blocksKept: keptBlocks.length, blocksTotal: blocks.length,
      exceptionsKept: keptExceptions.length, exceptionsTotal: exceptions.length,
      selectorsTotal: selectors.size, tiers
    }
  };
}

function main(args) {
  const input = args[0];
  const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
  if (!input || input.startsWith("--")) {
    console.error("Usage: node convert.js <filter-list.txt> [--out rules.json] [--max 30000] [--no-prioritize]");
    process.exit(1);
  }
  const OUT = opt("--out", "rules.json");
  const COSMETIC_OUT = opt("--cosmetic-out", "cosmetic-selectors.js");
  const result = convertList(fs.readFileSync(input, "utf8"), {
    max: parseInt(opt("--max", "30000"), 10),          // Chrome guarantees 30,000 static rules
    maxCss: parseInt(opt("--max-css", "5000"), 10),
    prioritize: !args.includes("--no-prioritize")
  });
  const { rules, selectors, skipped, stats } = result;

  fs.writeFileSync(OUT, JSON.stringify(rules));
  fs.writeFileSync(
    COSMETIC_OUT,
    "// Generated by convert.js. Do not edit by hand.\nconst COSMETIC_SELECTORS = " +
      JSON.stringify(selectors) + ";\n"
  );

  console.log(`Network rules written: ${rules.length} -> ${OUT}`);
  console.log(`  block: ${stats.blocksKept} (of ${stats.blocksTotal}), allow: ${stats.exceptionsKept} (of ${stats.exceptionsTotal})`);
  console.log(`Cosmetic selectors written: ${selectors.length} (of ${stats.selectorsTotal}) -> ${COSMETIC_OUT}`);
  if (stats.tiers) {
    console.log("Kept by priority:");
    for (const t of ["whole-domain", "domain + path", "other anchored", "generic pattern"]) {
      if (stats.tiers[t]) console.log(`  ${t}: ${stats.tiers[t].kept} of ${stats.tiers[t].total}`);
    }
  }
  const reasons = Object.entries(skipped).sort((a, b) => b[1] - a[1]);
  if (reasons.length) {
    console.log("Skipped:");
    for (const [why, n] of reasons) console.log(`  ${n}  ${why}`);
  }
}

module.exports = {
  convertNetworkRule, convertCosmeticRule, scoreRule, selectorCost, convertList, EXCEPTION_ID_BASE
};

if (require.main === module) main(process.argv.slice(2));
