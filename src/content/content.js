'use strict';

/**
 * Isolated-world content script.
 *
 * Reads the live media element (position, duration, volume, paused), merges
 * rich metadata from navigator.mediaSession (via bridge.js), and executes
 * remote commands. Commands prefer site controls, fall back to site keyboard
 * shortcuts, and use the media element directly for transport/seek/volume.
 */
(() => {
  // A page keeps the isolated-world globals and timers after the extension is
  // reloaded/updated, but its chrome.runtime is invalidated. Re-injection must
  // replace such a dead instance instead of trusting the old marker, otherwise
  // every later command on that tab is lost until a full page reload.
  let contextAlive = false;
  try {
    contextAlive = Boolean(chrome.runtime && chrome.runtime.id);
  } catch {
    contextAlive = false;
  }
  if (window.__sonaContentLoaded && contextAlive) return;
  window.__sonaContentLoaded = true;

  /* ---------------------------------------------------------------- */
  /* Site adapters                                                     */
  /* ---------------------------------------------------------------- */

  // The 2026 Next.js player renders transport in a fixed bottom bar whose
  // classes are CSS-module hashes; match the stable "PlayerBar" segment so both
  // the classic desktop bar and the current "Vibe" bar are covered. Card play
  // buttons share aria-label="Playback"/"Воспроизведение", so always scope to
  // the bar. Labels are localized, so keep both English and Russian variants.
  const YANDEX_BAR = '[class*="PlayerBar"]';

  const ADAPTERS = {
    yandex: {
      // The site's own controls drive its player/state machine, and the media
      // element may be detached and instance-patched; click them first.
      uiTransport: true,
      title: ['.track__title', '[data-test-id="track-title"]', '.player-controls__track-info .track__title'],
      artist: ['.track__artists', '[data-test-id="track-artists"]', '.player-controls__track-info .track__artists'],
      artwork: ['.player-controls__track-item .cover__image img', '.player-controls .cover__image img', '[data-test-id="track-cover"] img'],
      next: [
        `${YANDEX_BAR} button[aria-label="Next song"]`,
        `${YANDEX_BAR} button[aria-label="Следующая песня"]`,
        '[data-test-id="next-button"]',
        '.player-controls__btn_next'
      ],
      prev: [
        `${YANDEX_BAR} button[aria-label="Previous song"]`,
        `${YANDEX_BAR} button[aria-label="Предыдущая песня"]`,
        '[data-test-id="prev-button"]',
        '.player-controls__btn_prev'
      ],
      play: [
        `${YANDEX_BAR} button[aria-label="Playback"]`,
        `${YANDEX_BAR} button[aria-label="Воспроизведение"]`,
        `${YANDEX_BAR} button[aria-label="Pause"]`,
        `${YANDEX_BAR} button[aria-label="Пауза"]`,
        '.player-controls__btn_play'
      ],
      shuffle: [
        `${YANDEX_BAR} button[aria-label="Shuffle"]`,
        `${YANDEX_BAR} button[aria-label="Перемешать"]`,
        `${YANDEX_BAR} button[aria-label="Перемешивание"]`
      ],
      repeat: [`${YANDEX_BAR} button[aria-label="Repeat"]`, `${YANDEX_BAR} button[aria-label^="Повтор"]`],
      mute: [
        `${YANDEX_BAR} button[aria-label="Turn off sound"]`,
        `${YANDEX_BAR} button[aria-label="Turn on sound"]`,
        `${YANDEX_BAR} button[aria-label="Выключить звук"]`,
        `${YANDEX_BAR} button[aria-label="Включить звук"]`
      ],
      seek: [
        `${YANDEX_BAR} input[type="range"][aria-label="Manage time code"]`,
        `${YANDEX_BAR} input[type="range"][aria-label="Управление таймкодом"]`
      ],
      volume: [
        `${YANDEX_BAR} input[type="range"][aria-label="Manage volume"]`,
        `${YANDEX_BAR} input[type="range"][aria-label="Управление громкостью"]`
      ],
      keys: { next: { key: 'ArrowRight', code: 'ArrowRight', ctrlKey: true }, prev: { key: 'ArrowLeft', code: 'ArrowLeft', ctrlKey: true } }
    },
    spotify: {
      title: ['[data-testid="context-item-info-title"]', '[data-testid="now-playing-widget"] a'],
      artist: ['[data-testid="context-item-info-artist"]'],
      artwork: ['[data-testid="cover-art-image"]', 'img[data-testid="cover-art-image"]'],
      next: ['[data-testid="control-button-skip-forward"]'],
      prev: ['[data-testid="control-button-skip-back"]'],
      play: ['[data-testid="control-button-playpause"]'],
      shuffle: [
        '[data-testid="control-button-shuffle"]',
        'button[aria-label="Shuffle"]',
        'button[aria-label="Перемешивать"]'
      ],
      repeat: ['[data-testid="control-button-repeat"]', 'button[aria-label="Включить повтор"]'],
      keys: { next: { key: 'ArrowRight', code: 'ArrowRight', ctrlKey: true }, prev: { key: 'ArrowLeft', code: 'ArrowLeft', ctrlKey: true } }
    },
    youtube: {
      title: ['ytmusic-player-bar .title', 'ytmusic-player-bar [slot="title"]'],
      artist: ['ytmusic-player-bar .byline', 'ytmusic-player-bar [slot="byline"]'],
      artwork: ['ytmusic-player-bar #song-image img', 'ytmusic-player-bar img'],
      next: ['#next-button', 'tp-yt-paper-icon-button#next-button'],
      prev: ['#previous-button', 'tp-yt-paper-icon-button#previous-button'],
      play: ['#play-pause-button'],
      shuffle: ['#shuffle-button'],
      repeat: ['#repeat-mode-button', '#repeat-button'],
      keys: { next: { key: 'N', code: 'KeyN', shiftKey: true }, prev: { key: 'P', code: 'KeyP', shiftKey: true } }
    },
    youtubeMain: {
      title: ['.ytp-title-link', 'h1.title yt-formatted-string'],
      artist: ['#owner #channel-name a'],
      artwork: [],
      next: ['.ytp-next-button'],
      prev: ['.ytp-prev-button'],
      play: ['.ytp-play-button'],
      shuffle: [],
      repeat: [],
      keys: { next: { key: 'N', code: 'KeyN', shiftKey: true }, prev: { key: 'P', code: 'KeyP', shiftKey: true } }
    },
    soundcloud: {
      title: ['.playbackSoundBadge__titleLink span:last-child'],
      artist: ['.playbackSoundBadge__lightLink'],
      artwork: ['.playbackSoundBadge__avatar img'],
      next: ['.playControls__next', 'button[aria-label="Next"]'],
      prev: ['.playControls__prev', 'button[aria-label="Previous"]'],
      play: ['.playControls__play'],
      shuffle: ['.shuffleControl'],
      repeat: ['.repeatControl'],
      keys: { next: { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true }, prev: { key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true } }
    },
    apple: {
      title: ['.lcd-meta__primary', '.web-chrome-playback-lcd__song-name', '[data-testid="player-lcd-metadata"] .marquee--primary'],
      artist: ['.lcd-meta__secondary', '.web-chrome-playback-lcd__artist-name', '[data-testid="player-lcd-metadata"] .marquee--secondary'],
      artwork: [],
      next: ['.skip.next button.skip__button', '.web-chrome-playback-controls__skip--next'],
      prev: ['.skip.previous button.skip__button', '.web-chrome-playback-controls__skip--previous'],
      play: ['.playback-play__play', '.playback-play__pause', '.web-chrome-playback-controls__play'],
      shuffle: [],
      repeat: []
    },
    deezer: {
      title: ['.track-info__title'],
      artist: ['.track-info__artist'],
      artwork: ['.track-info .cover img', '.player-controls .cover img'],
      next: ['[data-testid="next_track_button"]', '.player-controls__btn-next'],
      prev: ['[data-testid="previous_track_button"]', '.player-controls__btn-prev'],
      play: ['[data-testid="play_button_pause"]', '[data-testid="play_button_play"]', '.player-controls__btn-play'],
      shuffle: ['[data-testid="shuffle_play_button_on"]', '[data-testid="shuffle_play_button_off"]', '.player-controls__btn-shuffle'],
      repeat: [
        '[data-testid="repeat_button_on"]',
        '[data-testid="repeat_button_all"]',
        '[data-testid="repeat_button_one"]',
        '[data-testid="repeat_button_off"]',
        '.player-controls__btn-repeat'
      ],
      keys: { next: { key: 'ArrowRight', code: 'ArrowRight', ctrlKey: true }, prev: { key: 'ArrowLeft', code: 'ArrowLeft', ctrlKey: true } }
    }
  };

  const HOSTS = {
    yandex: ['music.yandex.ru', 'music.yandex.com', 'music.yandex.by', 'music.yandex.kz', 'music.yandex.uz'],
    spotify: ['open.spotify.com'],
    youtube: ['music.youtube.com'],
    youtubeMain: ['www.youtube.com', 'youtube.com', 'm.youtube.com'],
    soundcloud: ['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com'],
    apple: ['music.apple.com'],
    deezer: ['www.deezer.com', 'deezer.com']
  };

  let siteId = null;
  for (const [id, hosts] of Object.entries(HOSTS)) {
    if (hosts.includes(location.hostname)) {
      siteId = id;
      break;
    }
  }
  if (!siteId) return;
  const site = ADAPTERS[siteId];
  if (!site) return;

  /* ---------------------------------------------------------------- */
  /* Helpers                                                           */
  /* ---------------------------------------------------------------- */

  let mediaSessionPayload = null;

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__sona !== 'mediaSession') return;
    mediaSessionPayload = data.payload || null;
    reportSoon(120);
  });

  function bridgedMedia() {
    const media = mediaSessionPayload && mediaSessionPayload.media;
    return media && media.hasMedia ? media : null;
  }

  function absolute(url) {
    try {
      return new URL(url, location.href).href;
    } catch {
      return '';
    }
  }

  function textFrom(selectors) {
    if (!selectors) return '';
    for (const selector of selectors) {
      let el = null;
      try {
        el = document.querySelector(selector);
      } catch {
        continue;
      }
      const text = el && el.textContent ? el.textContent.replace(/\s+/g, ' ').trim() : '';
      if (text) return text;
    }
    return '';
  }

  function imageFrom(selectors) {
    if (!selectors) return '';
    for (const selector of selectors) {
      let el = null;
      try {
        el = document.querySelector(selector);
      } catch {
        continue;
      }
      if (!el) continue;
      if (el.tagName === 'IMG' && el.currentSrc) return absolute(el.currentSrc);
      if (el.tagName === 'IMG' && el.src) return absolute(el.src);
      const bg = getComputedStyle(el).backgroundImage;
      const match = bg && /url\(["']?(.+?)["']?\)/.exec(bg);
      if (match && match[1]) return absolute(match[1]);
    }
    return '';
  }

  function deepFind(root, selector, depth = 0) {
    if (!root || depth > 8) return null;
    try {
      const direct = root.querySelector(selector);
      if (direct) return direct;
    } catch {
      return null;
    }
    let nodes;
    try {
      nodes = root.querySelectorAll('*');
    } catch {
      return null;
    }
    for (const el of nodes) {
      if (!el.shadowRoot) continue;
      const found = deepFind(el.shadowRoot, selector, depth + 1);
      if (found) return found;
    }
    return null;
  }

  function findClickable(selectors) {
    if (!selectors) return null;
    for (const selector of selectors) {
      let el = null;
      try {
        el = document.querySelector(selector);
      } catch {
        continue;
      }
      if (!el) el = deepFind(document, selector);
      if (el) return el;
    }
    return null;
  }

  function clickAny(selectors) {
    if (!selectors) return false;
    for (const selector of selectors) {
      let el = null;
      try {
        el = document.querySelector(selector);
      } catch {
        continue;
      }
      if (!el) el = deepFind(document, selector);
      if (!el) continue;
      if ('disabled' in el && el.disabled) continue;
      if (typeof el.click === 'function') {
        el.click();
        return true;
      }
    }
    return false;
  }

  // React tracks a range input's value; a plain `.value =` write is ignored.
  // Go through the native setter and fire the event React maps to onChange.
  function setRangeValue(selectors, value) {
    const input = findClickable(selectors);
    if (!input || input.tagName !== 'INPUT' || input.type !== 'range') return false;
    const max = Number(input.max);
    if (!Number.isFinite(max) || max <= 0 || !Number.isFinite(value)) return false;
    const min = Number(input.min) || 0;
    const next = clamp(Number(value), min, max);
    try {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, String(next));
    } catch {
      return false;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  function readRange(selectors) {
    const input = findClickable(selectors);
    if (!input || input.tagName !== 'INPUT' || input.type !== 'range') return null;
    const max = Number(input.max);
    if (!Number.isFinite(max) || max <= 0) return null;
    return { value: Number(input.value), max };
  }

  function isPressed(selectors) {
    const el = findClickable(selectors);
    if (!el) return false;
    if (el.getAttribute('aria-pressed') === 'true') return true;
    if (el.getAttribute('aria-checked') === 'true') return true;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (/(^|\s)(is-)?active(\s|$)/.test(cls)) return true;
    if (el.dataset && ['on', 'active', 'true', '1'].includes(el.dataset.state)) return true;
    return false;
  }

  function dispatchKey(shortcut) {
    if (!shortcut) return false;
    const init = {
      key: shortcut.key,
      code: shortcut.code || '',
      bubbles: true,
      cancelable: true,
      ctrlKey: Boolean(shortcut.ctrlKey),
      shiftKey: Boolean(shortcut.shiftKey),
      metaKey: Boolean(shortcut.metaKey),
      altKey: Boolean(shortcut.altKey)
    };
    const target = document.body || document.documentElement;
    if (!target) return false;
    try {
      target.dispatchEvent(new KeyboardEvent('keydown', init));
      target.dispatchEvent(new KeyboardEvent('keyup', init));
      return true;
    } catch {
      return false;
    }
  }

  function findMedia() {
    let best = null;
    let bestScore = -Infinity;
    for (const el of document.querySelectorAll('audio, video')) {
      let score = 0;
      if (!el.paused) score += 20;
      if (el.currentSrc) score += 4;
      if (Number.isFinite(el.duration) && el.duration > 0) score += 3;
      if (el.readyState >= 2) score += 1;
      if (!el.isConnected) score -= 50;
      if (score > bestScore) {
        best = el;
        bestScore = score;
      }
    }
    return best;
  }

  function bestArtwork(list) {
    if (!Array.isArray(list) || !list.length) return '';
    let best = null;
    let bestArea = -1;
    for (const image of list) {
      const src = image && image.src;
      if (!src) continue;
      let area = 0;
      const sizes = image.sizes || '';
      const match = /(\d+)\s*[xX]\s*(\d+)/.exec(sizes);
      if (match) area = Number(match[1]) * Number(match[2]);
      if (area > bestArea) {
        best = src;
        bestArea = area;
      }
    }
    return best ? absolute(best) : '';
  }

  function cleanDocumentTitle() {
    const raw = document.title || '';
    return raw
      .replace(/\s*[|·–—-]\s*(YouTube Music|YouTube|Spotify|SoundCloud|Apple Music|Deezer|Яндекс Музыка|Yandex Music).*$/i, '')
      .trim();
  }

  /* ---------------------------------------------------------------- */
  /* State reporting                                                   */
  /* ---------------------------------------------------------------- */

  let attachedMedia = null;
  let lastReportAt = 0;
  let pendingReport = 0;

  function localMediaState(media) {
    return {
      hasMedia: true,
      paused: Boolean(media.paused),
      position: Number.isFinite(media.currentTime) ? Math.max(0, media.currentTime) : 0,
      duration: Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0,
      positionAt: Date.now(),
      volume: Number.isFinite(media.volume) ? media.volume : 1,
      muted: Boolean(media.muted)
    };
  }

  function buildState() {
    const local = findMedia();
    const meta = mediaSessionPayload || {};
    // The MAIN-world bridge sees detached <audio> objects (new Audio()) that a
    // DOM query from this world cannot reach. Prefer it when it reports a live
    // element; fall back to the element found here.
    const info = bridgedMedia() || (local ? localMediaState(local) : null);
    const duration = info ? info.duration : 0;
    const position = info ? info.position : 0;
    const positionAt = info && Number.isFinite(info.positionAt) && info.positionAt > 0 ? info.positionAt : Date.now();
    const paused = info ? info.paused : meta.playbackState ? meta.playbackState !== 'playing' : true;
    const sessionMeta = Boolean((meta.title || '').trim() || (meta.artist || '').trim());
    const activeMedia = Boolean(info && (!paused || duration > 0 || position > 0));
    const title =
      (meta.title || '').trim() ||
      textFrom(site.title) ||
      (activeMedia ? cleanDocumentTitle() : '') ||
      (sessionMeta || activeMedia ? 'Unknown track' : '');
    const artist = (meta.artist || '').trim() || textFrom(site.artist);
    const album = (meta.album || '').trim();
    const artwork = bestArtwork(meta.artwork) || imageFrom(site.artwork);
    let volume = info ? info.volume : 1;
    let muted = info ? info.muted : false;
    // Yandex applies volume/mute inside its player state (Web Audio gain), so
    // mirror its own slider and mute button instead of the media element.
    if (site.volume) {
      const range = readRange(site.volume);
      if (range) volume = clamp(range.value / range.max, 0, 1);
    }
    if (site.mute) {
      const muteButton = findClickable(site.mute);
      const label = muteButton && muteButton.getAttribute('aria-label');
      if (label) muted = /^(Turn on sound|Включить звук)$/i.test(label);
    }

    return {
      site: siteId,
      url: location.href,
      title,
      artist,
      album,
      artwork,
      duration,
      position,
      positionAt,
      paused,
      volume,
      muted,
      hasMedia: Boolean(info),
      canNext: Boolean(site.next && site.next.length) || Boolean(site.keys && site.keys.next),
      canPrev: Boolean(site.prev && site.prev.length) || Boolean(site.keys && site.keys.prev),
      canSeek: Boolean(info),
      canShuffle: Boolean(site.shuffle && site.shuffle.length),
      canRepeat: Boolean(site.repeat && site.repeat.length),
      shuffle: Boolean(site.shuffle && site.shuffle.length) && isPressed(site.shuffle),
      repeat: Boolean(site.repeat && site.repeat.length) && isPressed(site.repeat)
    };
  }

  function report() {
    lastReportAt = Date.now();
    let state;
    try {
      state = buildState();
    } catch {
      return;
    }
    try {
      const result = chrome.runtime.sendMessage({ t: 'source:state', state });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {
      // Extension was reloaded; the next page load reconnects.
    }
  }

  function reportSoon(minGap = 350) {
    const elapsed = Date.now() - lastReportAt;
    if (elapsed >= minGap) {
      report();
      return;
    }
    if (pendingReport) return;
    pendingReport = setTimeout(() => {
      pendingReport = 0;
      report();
    }, minGap - elapsed);
  }

  function attachMedia(media) {
    if (!media || media === attachedMedia) return;
    attachedMedia = media;
    const events = ['play', 'pause', 'timeupdate', 'volumechange', 'durationchange', 'loadedmetadata', 'seeked', 'ratechange'];
    for (const name of events) {
      media.addEventListener(name, () => reportSoon(350), { passive: true });
    }
    reportSoon(0);
  }

  /* ---------------------------------------------------------------- */
  /* Commands                                                          */
  /* ---------------------------------------------------------------- */

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function sendMediaCommand(action, value) {
    try {
      window.postMessage({ __sona: 'command', action, value }, '*');
      return true;
    } catch {
      return false;
    }
  }

  function handleCommand(action, value) {
    const media = findMedia();
    // The bridge owns the element that actually plays (it may be detached).
    const viaBridge = Boolean(bridgedMedia());
    switch (action) {
      case 'playpause': {
        if (site.uiTransport && clickAny(site.play)) break;
        if (viaBridge && sendMediaCommand('playpause')) break;
        if (media) {
          if (media.paused) {
            const promise = media.play();
            if (promise && typeof promise.catch === 'function') {
              promise.catch(() => {
                if (!clickAny(site.play)) dispatchKey(site.keys && site.keys.playpause);
              });
            }
          } else {
            media.pause();
          }
        } else if (!clickAny(site.play)) {
          dispatchKey(site.keys && site.keys.playpause);
        }
        break;
      }
      case 'next':
        if (!clickAny(site.next)) dispatchKey(site.keys && site.keys.next);
        break;
      case 'prev':
        if (!clickAny(site.prev)) dispatchKey(site.keys && site.keys.prev);
        break;
      case 'seek':
        if (site.seek && setRangeValue(site.seek, value)) break;
        if (viaBridge && sendMediaCommand('seek', value)) break;
        if (media && Number.isFinite(value)) {
          const target = Number(value);
          const max = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : target;
          try {
            media.currentTime = clamp(target, 0, max);
          } catch {}
        }
        break;
      case 'volume':
        if (site.volume && setRangeValue(site.volume, value)) break;
        if (viaBridge && sendMediaCommand('volume', value)) break;
        if (media && Number.isFinite(value)) {
          const volume = clamp(Number(value), 0, 1);
          try {
            media.volume = volume;
            if (volume > 0 && media.muted) media.muted = false;
          } catch {}
        }
        break;
      case 'mute':
        if (site.mute && clickAny(site.mute)) break;
        if (viaBridge && sendMediaCommand('mute')) break;
        if (media) {
          try {
            media.muted = !media.muted;
          } catch {}
        }
        break;
      case 'shuffle':
        clickAny(site.shuffle);
        break;
      case 'repeat':
        clickAny(site.repeat);
        break;
      default:
        break;
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.t !== 'cmd') return undefined;
    try {
      handleCommand(message.action, message.value);
    } catch {}
    sendResponse({ ok: true });
    setTimeout(report, 120);
    setTimeout(report, 650);
    return undefined;
  });

  /* ---------------------------------------------------------------- */
  /* Lifecycle                                                         */
  /* ---------------------------------------------------------------- */

  attachMedia(findMedia());
  try {
    window.postMessage({ __sona: 'request-state' }, '*');
  } catch {}
  setInterval(() => {
    reportSoon(0);
    const media = findMedia();
    if (media && media !== attachedMedia) attachMedia(media);
  }, 1000);

  window.addEventListener('pagehide', () => {
    try {
      const result = chrome.runtime.sendMessage({ t: 'source:gone', site: siteId });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {}
  });

  report();
})();
