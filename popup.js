const toggle = document.getElementById("toggle");
const countEl = document.getElementById("count");
const resetBtn = document.getElementById("reset");
const domainEl = document.getElementById("domain");
const siteBtn = document.getElementById("siteBtn");
const pickBtn = document.getElementById("pickBtn");
const hiddenInfo = document.getElementById("hiddenInfo");
const clearHides = document.getElementById("clearHides");
const wlCount = document.getElementById("wlCount");
const wlList = document.getElementById("wlList");
const wlInput = document.getElementById("wlInput");
const wlAdd = document.getElementById("wlAdd");
const wlMsg = document.getElementById("wlMsg");

const RULESETS = ["ruleset_1", "youtube_rules"];

let currentTab = null;
let currentDomain = null;

// ---------- Global toggle and counter ----------
chrome.storage.local.get(["enabled", "blockedCount"]).then(({ enabled = true, blockedCount = 0 }) => {
  toggle.checked = enabled;
  countEl.textContent = blockedCount;
});

toggle.addEventListener("change", async () => {
  const enabled = toggle.checked;
  await chrome.storage.local.set({ enabled });
  await chrome.declarativeNetRequest.updateEnabledRulesets(
    enabled ? { enableRulesetIds: RULESETS } : { disableRulesetIds: RULESETS }
  );
});

resetBtn.addEventListener("click", () => chrome.storage.local.set({ blockedCount: 0 }));

chrome.storage.onChanged.addListener((changes) => {
  if (changes.blockedCount) countEl.textContent = changes.blockedCount.newValue;
  if (changes.customHides) refreshHidden();
  if (changes.whitelist) renderWhitelist();
});

// ---------- Per-site whitelist ----------
// Rebuild the allow rules from the saved list. Priority 1000 beats every block rule.
async function syncWhitelistRules(list) {
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existing.map((r) => r.id),
    addRules: list.map((domain, i) => ({
      id: i + 1,
      priority: 1000,
      action: { type: "allowAllRequests" },
      condition: { requestDomains: [domain], resourceTypes: ["main_frame", "sub_frame"] }
    }))
  });
}

async function refreshSiteButton() {
  const { whitelist = [] } = await chrome.storage.local.get("whitelist");
  siteBtn.textContent = whitelist.includes(currentDomain)
    ? "Enable on this site"
    : "Disable on this site";
}

async function saveWhitelist(list) {
  await chrome.storage.local.set({ whitelist: list });
  await syncWhitelistRules(list);
}

siteBtn.addEventListener("click", async () => {
  const { whitelist = [] } = await chrome.storage.local.get("whitelist");
  const updated = whitelist.includes(currentDomain)
    ? whitelist.filter((d) => d !== currentDomain)
    : [...whitelist, currentDomain];
  await saveWhitelist(updated);
  await refreshSiteButton();
  chrome.tabs.reload(currentTab.id);
});

// ---------- Whitelist manager ----------
async function renderWhitelist() {
  const { whitelist = [] } = await chrome.storage.local.get("whitelist");
  wlCount.textContent = whitelist.length;
  wlList.replaceChildren();

  if (!whitelist.length) {
    const li = document.createElement("li");
    li.textContent = "No sites yet.";
    wlList.appendChild(li);
    return;
  }
  for (const domain of [...whitelist].sort()) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = domain;
    const btn = document.createElement("button");
    btn.textContent = "Remove";
    btn.addEventListener("click", () => removeDomain(domain));
    li.append(name, btn);
    wlList.appendChild(li);
  }
}

async function removeDomain(domain) {
  const { whitelist = [] } = await chrome.storage.local.get("whitelist");
  await saveWhitelist(whitelist.filter((d) => d !== domain));
  if (domain === currentDomain) {
    await refreshSiteButton();
    chrome.tabs.reload(currentTab.id);   // blocking is back on for this page
  }
}

// Accepts "example.com", "www.example.com" or a full URL; returns a bare domain or null.
function normalizeDomain(input) {
  try {
    const text = input.trim().toLowerCase();
    const host = new URL(text.includes("://") ? text : "https://" + text).hostname.replace(/^www\./, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

async function addDomain() {
  const domain = normalizeDomain(wlInput.value);
  if (!domain) { wlMsg.textContent = "Enter a valid domain, like example.com"; return; }
  const { whitelist = [] } = await chrome.storage.local.get("whitelist");
  if (whitelist.includes(domain)) { wlMsg.textContent = "Already in the list."; return; }
  await saveWhitelist([...whitelist, domain]);
  wlInput.value = "";
  wlMsg.textContent = "";
  if (domain === currentDomain) {
    await refreshSiteButton();
    chrome.tabs.reload(currentTab.id);
  }
}

wlAdd.addEventListener("click", addDomain);
wlInput.addEventListener("keydown", (e) => { if (e.key === "Enter") addDomain(); });

// ---------- Element picker ----------
async function refreshHidden() {
  const { customHides = {} } = await chrome.storage.local.get("customHides");
  const n = (customHides[currentDomain] || []).length;
  hiddenInfo.textContent = n ? `${n} hidden element${n === 1 ? "" : "s"} on this site` : "";
  clearHides.hidden = n === 0;
}

pickBtn.addEventListener("click", async () => {
  try {
    await chrome.tabs.sendMessage(currentTab.id, { type: "START_PICKER" });
    window.close();   // close the popup so you can click on the page
  } catch {
    hiddenInfo.textContent = "Reload the page, then try again.";
  }
});

clearHides.addEventListener("click", async () => {
  const { customHides = {} } = await chrome.storage.local.get("customHides");
  delete customHides[currentDomain];
  await chrome.storage.local.set({ customHides });
});

// ---------- Init ----------
async function initSite() {
  [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    const url = new URL(currentTab.url);
    if (!url.protocol.startsWith("http")) throw new Error("not a web page");
    currentDomain = url.hostname.replace(/^www\./, "");
    domainEl.textContent = currentDomain;
    siteBtn.disabled = false;
    pickBtn.disabled = false;
    await refreshSiteButton();
    await refreshHidden();
  } catch {
    domainEl.textContent = "Not available on this page";
  }
}

renderWhitelist();
initSite();
