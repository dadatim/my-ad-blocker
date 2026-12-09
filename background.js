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

// Running total across all tabs, shown in the popup.
// onRuleMatchedDebug only exists for unpacked extensions, so it is guarded with ?. here.
chrome.declarativeNetRequest.onRuleMatchedDebug?.addListener(async () => {
  const { blockedCount = 0 } = await chrome.storage.local.get("blockedCount");
  await chrome.storage.local.set({ blockedCount: blockedCount + 1 });
});
