// Element picker: lets the user click any element on the page to hide it.
// Hidden selectors are saved per site in chrome.storage and re-applied on every visit.
(() => {
  const HOST = location.hostname.replace(/^www\./, "");

  // ---------- Applying saved hides ----------
  const styleEl = document.createElement("style");
  styleEl.id = "__myadblock-custom-hides";
  document.documentElement.appendChild(styleEl);

  async function applySaved() {
    const { enabled = true, customHides = {} } = await chrome.storage.local.get(["enabled", "customHides"]);
    const list = enabled ? customHides[HOST] || [] : [];
    // One rule per selector, so one bad selector can't break the others.
    styleEl.textContent = list.map((s) => `${s}{display:none!important}`).join("\n");
  }
  applySaved();
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.customHides || changes.enabled) applySaved();
  });

  // ---------- Building a CSS selector for an element ----------
  const looksDynamic = (s) => /\d{4,}/.test(s);   // ids/classes like "ad-839201" change between visits

  function selectorFor(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      let part;
      if (node.id && !looksDynamic(node.id)) {
        part = "#" + CSS.escape(node.id);
        parts.unshift(part);
        if (document.querySelectorAll(parts.join(" > ")).length === 1) break;
      } else {
        part = node.tagName.toLowerCase();
        const classes = [...node.classList].filter((c) => !looksDynamic(c)).slice(0, 2);
        part += classes.map((c) => "." + CSS.escape(c)).join("");
        const parent = node.parentElement;
        if (parent) {
          const same = [...parent.children].filter((c) => c.matches(part));
          if (same.length > 1) part += `:nth-child(${[...parent.children].indexOf(node) + 1})`;
        }
        parts.unshift(part);
      }
      if (document.querySelectorAll(parts.join(" > ")).length === 1) break;
      node = node.parentElement;
    }
    return parts.join(" > ");
  }

  // ---------- Saving ----------
  async function addSelector(sel) {
    const { customHides = {} } = await chrome.storage.local.get("customHides");
    const list = customHides[HOST] || [];
    if (!list.includes(sel)) list.push(sel);
    customHides[HOST] = list;
    await chrome.storage.local.set({ customHides });
  }

  async function removeSelector(sel) {
    const { customHides = {} } = await chrome.storage.local.get("customHides");
    customHides[HOST] = (customHides[HOST] || []).filter((s) => s !== sel);
    if (!customHides[HOST].length) delete customHides[HOST];
    await chrome.storage.local.set({ customHides });
  }

  // ---------- "Hidden. Undo" toast ----------
  function showToast(sel) {
    const toast = document.createElement("div");
    toast.style.cssText =
      "position:fixed;right:16px;bottom:16px;z-index:2147483647;background:#222;color:#fff;" +
      "font:13px system-ui,sans-serif;padding:10px 14px;border-radius:6px;display:flex;gap:12px;align-items:center;";
    toast.textContent = "Element hidden";
    const undo = document.createElement("button");
    undo.textContent = "Undo";
    undo.style.cssText = "cursor:pointer;border:0;border-radius:4px;padding:4px 8px;font:inherit;";
    undo.addEventListener("click", async () => { await removeSelector(sel); toast.remove(); });
    toast.appendChild(undo);
    document.documentElement.appendChild(toast);
    setTimeout(() => toast.remove(), 6000);
  }

  // ---------- Picker mode ----------
  let active = false;

  function startPicker() {
    if (active) return;
    active = true;

    const box = document.createElement("div");
    box.style.cssText =
      "position:fixed;z-index:2147483646;pointer-events:none;display:none;" +
      "border:2px solid #e53935;background:rgba(229,57,53,.15);";
    const bar = document.createElement("div");
    bar.textContent = "Click the element you want to hide  |  Esc to cancel";
    bar.style.cssText =
      "position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;" +
      "background:#222;color:#fff;font:13px system-ui,sans-serif;padding:8px 14px;border-radius:6px;";
    document.documentElement.append(box, bar);

    const swallow = (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };

    function onOver(e) {
      const r = e.target.getBoundingClientRect();
      Object.assign(box.style, {
        display: "block", top: r.top + "px", left: r.left + "px", width: r.width + "px", height: r.height + "px"
      });
    }
    async function onClick(e) {
      swallow(e);
      const el = e.target;
      stop();
      if (el === document.body || el === document.documentElement) return;
      const sel = selectorFor(el);
      await addSelector(sel);
      showToast(sel);
    }
    function onKey(e) { if (e.key === "Escape") stop(); }

    function stop() {
      active = false;
      document.removeEventListener("mouseover", onOver, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
      for (const t of ["mousedown", "mouseup", "pointerdown", "pointerup"]) document.removeEventListener(t, swallow, true);
      box.remove();
      bar.remove();
    }

    document.addEventListener("mouseover", onOver, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    // Stop the page from reacting to presses while picking (menus, links, etc.)
    for (const t of ["mousedown", "mouseup", "pointerdown", "pointerup"]) document.addEventListener(t, swallow, true);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "START_PICKER") startPicker();
  });
})();
