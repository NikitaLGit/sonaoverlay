'use strict';

/**
 * MAIN-world bridge (runs in the page's own JS world).
 *
 * Two jobs:
 *  1. Mirror `navigator.mediaSession` metadata into the isolated content
 *     script. Isolated worlds share the DOM but not the page's JS objects.
 *  2. Track the page's real media elements and execute transport commands on
 *     them. Many players (Yandex Music, Spotify, ...) keep their <audio> in a
 *     detached `new Audio()` object that `document.querySelectorAll` can never
 *     see from the isolated world. Patching the media prototypes at
 *     document_start lets this script remember them and report/control the
 *     element that actually plays.
 */
(() => {
  if (window.__sonaBridgeLoaded) return;
  window.__sonaBridgeLoaded = true;

  const MEDIA_EVENTS = [
    'play',
    'pause',
    'playing',
    'waiting',
    'timeupdate',
    'durationchange',
    'volumechange',
    'seeking',
    'seeked',
    'emptied',
    'loadedmetadata',
    'ratechange',
    'ended'
  ];

  const registry = new Map(); // HTMLMediaElement -> last activity timestamp
  let primary = null; // the element that most recently started playing
  let lastPayload = '';
  let lastSentAt = 0;
  let sendTimer = 0;

  // Cross-realm safe: elements inside same-origin iframes fail `instanceof
  // HTMLMediaElement` against this window's constructor.
  function isMediaElement(el) {
    return Boolean(el) && typeof el.play === 'function' && typeof el.pause === 'function' && 'paused' in el;
  }

  function remember(el) {
    if (!isMediaElement(el) || registry.has(el)) return;
    registry.set(el, Date.now());
    for (const name of MEDIA_EVENTS) {
      try {
        el.addEventListener(name, onMediaEvent, { passive: true });
      } catch {}
    }
  }

  function touch(el) {
    if (!isMediaElement(el)) return;
    registry.set(el, Date.now());
    scheduleSend(80);
  }

  function onMediaEvent(event) {
    const el = event.currentTarget;
    touch(el);
    if ((event.type === 'play' || event.type === 'playing') && !el.paused) primary = el;
    if (event.type === 'ended' && primary === el) primary = null;
    if (event.type === 'emptied' && primary === el) primary = null;
  }

  function collect(doc, depth) {
    if (!doc || depth > 3) return;
    let nodes;
    try {
      nodes = doc.querySelectorAll('audio, video');
    } catch {
      return;
    }
    for (const el of nodes) remember(el);
    let frames;
    try {
      frames = doc.defaultView ? doc.defaultView.frames : null;
    } catch {
      frames = null;
    }
    if (!frames) return;
    const count = Number(frames.length) || 0;
    for (let i = 0; i < count; i++) {
      try {
        collect(frames[i].document, depth + 1);
      } catch {
        // Cross-origin frame: its media is out of reach by design.
      }
    }
  }

  function best() {
    collect(document, 0);
    const now = Date.now();
    const scored = [];
    for (const [el, seen] of registry) {
      if (!el.isConnected && !el.currentSrc && !el.src && el.paused) {
        if (el.readyState === 0 || now - seen > 120000) {
          registry.delete(el);
          continue;
        }
      }
      let score = 0;
      if (!el.paused) {
        const duration = Number.isFinite(el.duration) ? Math.min(el.duration, 3600) : 0;
        // Prefer the longer of two playing elements: UI sounds, ads and
        // previews must not steal the track's state.
        score += 1000 + duration * 0.5;
      }
      if (el.currentSrc || el.src) score += 30;
      if (Number.isFinite(el.duration) && el.duration > 0) score += 20;
      if (el.readyState >= 2) score += 10;
      if (el.isConnected) score += 4;
      score += Math.max(0, 120 - (now - seen) / 1000);
      scored.push({ el, score });
    }
    if (!scored.length) return null;
    scored.sort((a, b) => b.score - a.score);
    // Hysteresis: keep the element that is already playing unless another one
    // is clearly better, so metadata events cannot flip the reported track.
    if (primary && registry.has(primary) && !primary.ended) {
      const current = scored.find((entry) => entry.el === primary);
      if (current && current.score >= scored[0].score - 150) return primary;
    }
    return scored[0].el;
  }

  function mediaState() {
    const el = best();
    if (!el) {
      return { hasMedia: false, paused: true, position: 0, duration: 0, positionAt: 0, volume: 1, muted: false };
    }
    return {
      hasMedia: true,
      paused: Boolean(el.paused),
      position: Number.isFinite(el.currentTime) ? Math.max(0, el.currentTime) : 0,
      duration: Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0,
      positionAt: Date.now(),
      volume: Number.isFinite(el.volume) ? el.volume : 1,
      muted: Boolean(el.muted)
    };
  }

  function read() {
    const session = navigator.mediaSession;
    let metaPayload;
    if (!session) {
      metaPayload = { title: '', artist: '', album: '', artwork: [], playbackState: 'none' };
    } else {
      const meta = session.metadata;
      if (!meta) {
        metaPayload = { title: '', artist: '', album: '', artwork: [], playbackState: session.playbackState || 'none' };
      } else {
        const artwork = Array.isArray(meta.artwork)
          ? meta.artwork
              .map((image) => ({
                src: image && typeof image.src === 'string' ? image.src : '',
                sizes: image && typeof image.sizes === 'string' ? image.sizes : '',
                type: image && typeof image.type === 'string' ? image.type : ''
              }))
              .filter((image) => image.src)
          : [];
        metaPayload = {
          title: typeof meta.title === 'string' ? meta.title : '',
          artist: typeof meta.artist === 'string' ? meta.artist : '',
          album: typeof meta.album === 'string' ? meta.album : '',
          artwork,
          playbackState: session.playbackState || 'none'
        };
      }
    }
    metaPayload.media = mediaState();
    return metaPayload;
  }

  function send() {
    sendTimer = 0;
    lastSentAt = Date.now();
    let payload;
    try {
      payload = read();
    } catch {
      return;
    }
    let serialized;
    try {
      serialized = JSON.stringify(payload);
    } catch {
      return;
    }
    if (serialized === lastPayload) return;
    lastPayload = serialized;
    try {
      window.postMessage({ __sona: 'mediaSession', payload }, '*');
    } catch {
      // A page can freeze navigator.mediaSession; polling will retry.
    }
  }

  function scheduleSend(delay = 250) {
    if (sendTimer) return;
    const wait = Math.max(0, lastSentAt + delay - Date.now());
    sendTimer = setTimeout(send, wait);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function applyCommand(action, value) {
    const el = best();
    if (!el) return false;
    switch (action) {
      case 'playpause': {
        if (el.paused) {
          try {
            const promise = el.play();
            if (promise && typeof promise.catch === 'function') promise.catch(() => {});
          } catch {
            return false;
          }
        } else {
          el.pause();
        }
        break;
      }
      case 'seek': {
        if (!Number.isFinite(value)) return false;
        const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : Number(value);
        try {
          el.currentTime = clamp(Number(value), 0, duration);
        } catch {
          return false;
        }
        break;
      }
      case 'volume': {
        if (!Number.isFinite(value)) return false;
        const volume = clamp(Number(value), 0, 1);
        try {
          el.volume = volume;
          if (volume > 0) el.muted = false;
        } catch {
          return false;
        }
        break;
      }
      case 'mute': {
        try {
          el.muted = !el.muted;
        } catch {
          return false;
        }
        break;
      }
      default:
        return false;
    }
    touch(el);
    return true;
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__sona !== 'command') return;
    try {
      applyCommand(data.action, data.value);
    } catch {}
  });

  // The isolated content script attaches at document_idle, after this bridge's
  // first payload; it asks for a fresh copy because unchanged payloads are
  // deduplicated.
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__sona !== 'request-state') return;
    lastPayload = '';
    scheduleSend(0);
  });

  // Capture elements the page creates/plays later. Both hooks are installed at
  // document_start, before page scripts run.
  try {
    const proto = HTMLMediaElement.prototype;
    if (!proto.__sonaMediaPatched) {
      const nativePlay = proto.play;
      const nativeLoad = proto.load;
      proto.play = function (...args) {
        remember(this);
        touch(this);
        return nativePlay.apply(this, args);
      };
      proto.load = function (...args) {
        remember(this);
        return nativeLoad.apply(this, args);
      };
      Object.defineProperty(proto, '__sonaMediaPatched', { value: true, configurable: true });
    }
  } catch {}

  try {
    const NativeAudio = window.Audio;
    if (NativeAudio && !NativeAudio.__sonaMediaWrapped) {
      const Wrapped = function (...args) {
        const el = new NativeAudio(...args);
        remember(el);
        return el;
      };
      Wrapped.prototype = NativeAudio.prototype;
      Object.defineProperty(Wrapped, '__sonaMediaWrapped', { value: true });
      window.Audio = Wrapped;
    }
  } catch {}

  // Players such as Yandex Music create a detached <audio> through
  // document.createElement() and may replace play() on the instance, so the
  // prototype hook above never sees it. Remember media at creation time.
  try {
    const proto = Document.prototype;
    if (!proto.__sonaCreatePatched) {
      const nativeCreate = proto.createElement;
      proto.createElement = function (tag, options) {
        const el = nativeCreate.call(this, tag, options);
        if (tag === 'audio' || tag === 'video' || tag === 'AUDIO' || tag === 'VIDEO') remember(el);
        return el;
      };
      Object.defineProperty(proto, '__sonaCreatePatched', { value: true, configurable: true });
    }
  } catch {}

  collect(document, 0);
  send();
  setInterval(() => {
    collect(document, 0);
    scheduleSend(0);
  }, 750);
  document.addEventListener('visibilitychange', () => scheduleSend(0));
})();
