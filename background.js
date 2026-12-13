// Show the number of blocked requests for the current tab on the toolbar icon.
// Chrome keeps this count itself (per tab, reset on navigation), and it also works
// in a published extension, unlike the debug listener below.
function setupBadge() {
  chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: true });
  chrome.action.setBadgeBackgroundColor({ color: "#e53935" });
}
setupBadge();

// Set defaults on install, but never overwrite saved settings when the extension is reloaded.
chrome.runtime.onInstalled.addListener(async () => {
  const { enabled, blockedCount } = await chrome.storage.local.get(["enabled", "blockedCount"]);
  await chrome.storage.local.set({ enabled: enabled ?? true, blockedCount: blockedCount ?? 0 });
  setupBadge();
});

// ---------- Running total shown in the popup ----------
// onRuleMatchedDebug fires for EVERY matched rule, including "allow" rules. convert.js gives
// exception rules ids above this number, so they can be recognised without loading the rules file.
// (Keep this in sync with EXCEPTION_ID_BASE in convert.js.)
const EXCEPTION_ID_BASE = 100000;
const DYNAMIC_ID = chrome.declarativeNetRequest.DYNAMIC_RULESET_ID || "_dynamic";
const FLUSH_DELAY_MS = 1000;

// Counts are collected in memory and written to storage in one batch, instead of one
// storage read and write for every blocked request.
let pending = 0;
let flushTimer = null;
let queue = Promise.resolve();   // flushes run one at a time

async function flush() {
  if (!pending) return;
  const add = pending;
  pending = 0;
  const { blockedCount = 0 } = await chrome.storage.local.get("blockedCount");
  await chrome.storage.local.set({ blockedCount: blockedCount + add });
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    queue = queue.then(flush);
  }, FLUSH_DELAY_MS);
}

// onRuleMatchedDebug only exists for unpacked extensions, so it is guarded with ?. here.
chrome.declarativeNetRequest.onRuleMatchedDebug?.addListener((info) => {
  const { rulesetId, ruleId } = info.rule;
  if (rulesetId === DYNAMIC_ID) return;                                // whitelist rules never block
  if (rulesetId === "ruleset_1" && ruleId > EXCEPTION_ID_BASE) return; // EasyList exception rules
  pending++;
  scheduleFlush();
});

// "Reset count" in the popup sets the total to 0; drop anything still waiting to be saved.
chrome.storage.onChanged.addListener((changes) => {
  if (changes.blockedCount && changes.blockedCount.newValue === 0) pending = 0;
});

// Save what's left if Chrome is about to stop the worker.
chrome.runtime.onSuspend?.addListener(() => { queue = queue.then(flush); });
