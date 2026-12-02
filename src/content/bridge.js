'use strict';

/**
 * MAIN-world bridge (runs in the page's own JS world).
 *
 * `navigator.mediaSession` metadata is only visible in the page world, so this
 * script mirrors it into the isolated content script via window.postMessage.
 * Isolated worlds see the same DOM but not the page's JS objects.
 */
(() => {
  if (window.__sonaBridgeLoaded) return;
  window.__sonaBridgeLoaded = true;

  let lastPayload = '';

  function read() {
    const session = navigator.mediaSession;
    if (!session) return null;
    const meta = session.metadata;
    if (!meta) {
      return { title: '', artist: '', album: '', artwork: [], playbackState: session.playbackState || 'none' };
    }
    const artwork = Array.isArray(meta.artwork)
      ? meta.artwork
          .map((image) => ({
            src: image && typeof image.src === 'string' ? image.src : '',
            sizes: image && typeof image.sizes === 'string' ? image.sizes : '',
            type: image && typeof image.type === 'string' ? image.type : ''
          }))
          .filter((image) => image.src)
      : [];
    return {
      title: typeof meta.title === 'string' ? meta.title : '',
      artist: typeof meta.artist === 'string' ? meta.artist : '',
      album: typeof meta.album === 'string' ? meta.album : '',
      artwork,
      playbackState: session.playbackState || 'none'
    };
  }

  function send() {
    try {
      const payload = read();
      const serialized = JSON.stringify(payload);
      if (serialized === lastPayload) return;
      lastPayload = serialized;
      window.postMessage({ __sona: 'mediaSession', payload }, '*');
    } catch {
      // A page can freeze navigator.mediaSession; polling will retry.
    }
  }

  send();
  setInterval(send, 750);

  document.addEventListener('visibilitychange', send);
})();
