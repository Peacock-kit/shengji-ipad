/* Loaded after app.js. Keep its seek, event labels and subtitle preview. */
(() => {
  'use strict';
  const down = axis.onpointerdown, move = axis.onpointermove;
  const end = axis.onpointerup, leave = axis.onpointerleave;
  let contact, hideTimer;

  axis.onpointerdown = event => {
    if (contact || !event.isPrimary) return;
    clearTimeout(hideTimer);
    if (!s.map || mode() === 'idle') return;
    if (event.pointerType !== 'mouse') {
      contact = { id: event.pointerId, session: s, map: s.map };
    }
    down(event);
  };

  axis.onpointermove = event => {
    if (!contact) {
      if (event.pointerType === 'mouse') {
        clearTimeout(hideTimer);
        move(event);
      }
      return;
    }
    if (event.pointerId !== contact.id || contact.session !== s) return;
    // The timeline redraws around the new playback time after every seek.
    // Keep one coordinate system until lift to avoid accelerating under a finger.
    const current = s.map;
    s.map = contact.map;
    try { move(event) } finally { s.map = current }
  };

  axis.onpointerup = event => {
    if (contact && event.pointerId !== contact.id) return;
    end();
    if (contact) {
      contact = null;
      hideTimer = setTimeout(leave, 1300);
    }
  };
  axis.onpointerleave = event => {
    if (!contact && event.pointerType === 'mouse') leave();
  };

  function cancel() {
    clearTimeout(hideTimer);
    contact = null;
    end();
    leave();
  }
  axis.onpointercancel = axis.onlostpointercapture = event => {
    if (event.pointerId === contact?.id || (drag && event.pointerType === 'mouse')) cancel();
  };
  window.addEventListener('resize', cancel);
  window.addEventListener('pagehide', cancel);

  const page = document.documentElement;
  if (!page.requestFullscreen) {
    if (!page.webkitRequestFullscreen || !document.webkitExitFullscreen) {
      $('full').hidden = true;
    } else {
      $('full').onclick = async () => {
        try {
          if (document.webkitFullscreenElement) await document.webkitExitFullscreen();
          else await page.webkitRequestFullscreen();
        } catch { note('瀏覽器未能切換全螢幕。') }
      };
    }
  }
})();
