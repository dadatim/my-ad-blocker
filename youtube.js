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

  // 2) Skip video ads: when the player is in "ad mode", mute, jump to the end, click Skip.
  let adActive = false;
  let wasMuted = false;

  function handleAds() {
    const player = document.querySelector(".html5-video-player");
    const video = player && player.querySelector("video");
    const showingAd = !!player && player.classList.contains("ad-showing");

    if (showingAd && video) {
      if (!adActive) { adActive = true; wasMuted = video.muted; }
      video.muted = true;
      if (isFinite(video.duration) && video.duration > 0) video.currentTime = video.duration;
      const skip = document.querySelector(
        ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button"
      );
      if (skip) skip.click();
    } else if (adActive && video) {
      adActive = false;
      video.muted = wasMuted;   // restore the user's own mute setting
    }
  }

  setInterval(handleAds, 300);
});
