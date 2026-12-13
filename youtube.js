// YouTube-specific handling: hide ad slots and auto-skip video ads.
chrome.storage.local.get(["enabled", "whitelist"]).then(({ enabled = true, whitelist = [] }) => {
  if (!enabled) return;
  const host = location.hostname;
  if (whitelist.some((d) => host === d || host.endsWith("." + d))) return;

  // 1) Hide ad containers (display ads, promoted tiles, player overlays).
  const style = document.createElement("style");
  style.textContent = `
    #masthead-ad, #player-ads, .ytp-ad-overlay-container, .ytp-ad-image-overlay,
    ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-display-ad-renderer,
    ytd-promoted-sparkles-web-renderer, ytd-promoted-video-renderer,
    ytd-banner-promo-renderer, ytd-statement-banner-renderer,
    ytd-companion-slot-renderer, ytd-action-companion-ad-renderer,
    ytd-rich-item-renderer:has(ytd-ad-slot-renderer) {
      display: none !important;
    }
  `;
  document.documentElement.appendChild(style);

  // 2) Skip video ads. Nothing runs while you watch normally: a MutationObserver wakes up only
  //    when the player's class list changes (YouTube adds "ad-showing" when an ad starts).
  //    While an ad is on screen, a short timer waits for the Skip button to appear.
  let player = null;
  let adActive = false;
  let adTimer = null;
  let wasMuted = false;

  function handleAds() {
    if (!player) return;
    const video = player.querySelector("video");
    const showingAd = player.classList.contains("ad-showing");

    if (showingAd && video) {
      if (!adActive) {
        adActive = true;
        wasMuted = video.muted;
        adTimer = setInterval(handleAds, 250);
      }
      video.muted = true;
      if (isFinite(video.duration) && video.duration > 0) video.currentTime = video.duration;
      const skip = document.querySelector(
        ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button"
      );
      if (skip) skip.click();
    } else if (adActive) {
      adActive = false;
      clearInterval(adTimer);
      adTimer = null;
      if (video) video.muted = wasMuted;   // restore the user's own mute setting
    }
  }

  const classWatcher = new MutationObserver(handleAds);

  // Find the current player and watch it. Called at startup, after YouTube's in-page
  // navigation, and as a cheap safety check in case the player element gets replaced.
  function attach() {
    const found = document.querySelector(".html5-video-player");
    if (!found || found === player) return;
    player = found;
    classWatcher.disconnect();
    classWatcher.observe(player, { attributes: true, attributeFilter: ["class"] });
    handleAds();
  }

  attach();
  document.addEventListener("yt-navigate-finish", attach);
  document.addEventListener("DOMContentLoaded", attach);
  setInterval(() => { if (!document.hidden) attach(); }, 5000);
});
