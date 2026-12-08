'use strict';

/**
 * Sona player surface.
 *
 * The same page runs in three places:
 *  - the toolbar popup (default_popup), anchored under the extension icon;
 *  - a detached popup window (surface=window), created by the service worker;
 *  - an iframe inside the Document Picture-in-Picture window (surface=pip),
 *    which the detached window opens after a user gesture.
 *
 * All surfaces talk to the service worker through one port, so no window
 * focus is required for playback control and every surface stays in sync.
 */
(() => {
  const HAS_EXTENSION_API =
    typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.connect === 'function';

  if (!HAS_EXTENSION_API) {
    document.body.textContent = 'Sona must be loaded as the browser extension.';
    return;
  }

  const PREFS_KEY = 'sona.prefs';
  const MODES = ['full', 'compact'];
  const MODE_CONTENT = {
    full: { width: 620, height: 540 },
    compact: { width: 560, height: 150 }
  };
  const DEFAULT_PREFS = { mode: 'full', dynamicBackground: true };
  const DEFAULT_PALETTE = ['#9c8cff', '#6f8cff', '#ff9bc8'];
  const APP_VERSION = (() => {
    try {
      return chrome.runtime.getManifest().version;
    } catch {
      return '1.0.1';
    }
  })();

  // The toolbar popup is the default surface (`default_popup` in the manifest),
  // the detached window and the PiP iframe set their own query parameter.
  let surface = 'popup';
  try {
    const param = new URLSearchParams(location.search).get('surface');
    if (param === 'pip') surface = 'pip';
    else if (window.top !== window) surface = 'pip';
    else if (param === 'window') surface = 'window';
    else if (param === 'popup') surface = 'popup';
  } catch {
    if (window.top !== window) surface = 'pip';
  }
  // Development harness hook: dev/preview.html mocks the toolbar popup or the
  // detached window without the real manifest URL.
  try {
    if (window.__SONA_SURFACE === 'popup' || window.__SONA_SURFACE === 'window') {
      surface = window.__SONA_SURFACE;
    }
  } catch {}
  const IS_PIP = surface === 'pip';
  const IS_POPUP = surface === 'popup';
  const IS_WINDOW = surface === 'window';
  /* ---------------------------------------------------------------- */
  /* Icons                                                             */
  /* ---------------------------------------------------------------- */

  const ICONS = {
    logo: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="2.4" y="9.6" width="2.2" height="4.8" rx="1.1"/><rect x="6.6" y="6" width="2.2" height="12" rx="1.1"/><rect x="10.8" y="3" width="2.2" height="18" rx="1.1"/><rect x="15" y="6.8" width="2.2" height="10.4" rx="1.1"/><rect x="19.2" y="9.2" width="2.2" height="5.6" rx="1.1"/></svg>`,
    play: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.6c0-.76.83-1.22 1.47-.81l9.8 6.4a.96.96 0 0 1 0 1.62l-9.8 6.4A.96.96 0 0 1 8 18.4V5.6Z"/></svg>`,
    pause: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6.2" y="4" width="4.1" height="16" rx="1.7"/><rect x="13.7" y="4" width="4.1" height="16" rx="1.7"/></svg>`,
    prev: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.6 5.7c0-.74-.82-1.18-1.43-.77l-9.2 6.3a.92.92 0 0 0 0 1.54l9.2 6.3c.61.41 1.43-.03 1.43-.77V5.7Z"/><rect x="3.2" y="4.6" width="2" height="14.8" rx="1"/></svg>`,
    next: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4.4 5.7c0-.74.82-1.18 1.43-.77l9.2 6.3a.92.92 0 0 1 0 1.54l-9.2 6.3c-.61.41-1.43-.03-1.43-.77V5.7Z"/><rect x="18.8" y="4.6" width="2" height="14.8" rx="1"/></svg>`,
    shuffle: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h3.4c1.6 0 3 .8 3.9 2.1l4.4 5.8c.9 1.3 2.3 2.1 3.9 2.1H21"/><path d="M3 17h3.4c1.6 0 3-.8 3.9-2.1l4.4-5.8c.9-1.3 2.3-2.1 3.9-2.1H21"/><path d="m18.3 4.5 2.7 2.5-2.7 2.5"/><path d="m18.3 14.5 2.7 2.5-2.7 2.5"/></svg>`,
    repeat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a6 6 0 0 1 6-6h7"/><path d="m14.5 3.5 3 2.5-3 2.5"/><path d="M20 12a6 6 0 0 1-6 6H7"/><path d="m9.5 20.5-3-2.5 3-2.5"/></svg>`,
    volumeHigh: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5a1 1 0 0 0 1 1h2.6L12 19V5L7.6 8.5H5a1 1 0 0 0-1 1Z" fill="currentColor" stroke="none"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6"/><path d="M18.2 6.6a7.5 7.5 0 0 1 0 10.8"/></svg>`,
    volumeLow: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5a1 1 0 0 0 1 1h2.6L12 19V5L7.6 8.5H5a1 1 0 0 0-1 1Z" fill="currentColor" stroke="none"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6"/></svg>`,
    volumeOff: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5a1 1 0 0 0 1 1h2.6L12 19V5L7.6 8.5H5a1 1 0 0 0-1 1Z" fill="currentColor" stroke="none"/><path d="m16 9.5 5 5"/><path d="m21 9.5-5 5"/></svg>`,
    gear: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>`,
    close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/></svg>`,
    chevron: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6.5 9.5 5.5 5.5 5.5-5.5"/></svg>`,
    minus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M5.5 12h13"/></svg>`,
    pin: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`,
    external: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14.5V19a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 19V8.5A1.5 1.5 0 0 1 5.5 7H10"/></svg>`,
    browser: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M3 9h18"/><path d="M6.4 6.8h.01"/><path d="M9.4 6.8h.01"/></svg>`,
    note: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/></svg>`
  };

  const LOGOS = {
    yandex: `<svg viewBox="0 0 144 144" aria-hidden="true"><rect width="144" height="144" rx="41" fill="#110503"/><path fill="#FFEE00" d="m130.863 57.739-.468-2.327-19.788-3.457 11.498-15.557-1.337-1.462-16.913 8.11 2.139-21.54-1.738-.997-10.295 17.418L82.395 12H80.39l2.74 25.064-29.08-23.269-2.474.732 22.396 28.122-44.323-14.76-2.006 2.261L67.22 52.686l-54.618 4.521-.602 3.39 56.757 6.184-47.33 39.157 2.005 2.726 56.356-30.648-11.164 53.983h3.41l21.592-50.792 13.17 39.756 2.34-1.795-5.415-40.42 20.524 23.268 1.337-2.128-15.711-28.853 21.928 8.111.201-2.46-19.655-14.493 18.518-4.454Z"/></svg>`,
    spotify: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#1DB954"/><path d="M6.3 9.3c3.9-1.15 8.2-.75 11.5 1.2M7 12.35c3.2-.95 6.8-.6 9.7 1.05M7.7 15.4c2.6-.75 5.5-.45 7.9.9" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/></svg>`,
    youtube: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="5" width="21" height="14" rx="4.4" fill="#FF0033"/><path d="M10 9.2v5.6l5-2.8-5-2.8Z" fill="#fff"/></svg>`,
    youtubeMain: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="5" width="21" height="14" rx="4.4" fill="#FF0033"/><path d="M10 9.2v5.6l5-2.8-5-2.8Z" fill="#fff"/></svg>`,
    apple: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#FA586A"/><path d="M15.3 5.5v9a2.4 2.4 0 1 1-1.3-2.1V8l-4 .85v5.9a2.4 2.4 0 1 1-1.3-2.1V7.3l6.6-1.8Z" fill="#fff"/></svg>`,
    soundcloud: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#FF5500"/><g fill="#fff"><rect x="5.4" y="11" width="1.5" height="5" rx="0.75"/><rect x="7.7" y="9.6" width="1.5" height="6.4" rx="0.75"/><rect x="10" y="10.6" width="1.5" height="5.4" rx="0.75"/><path d="M12.4 10.2c.4-.3 1-.5 1.6-.5 1.6 0 2.9 1.3 2.9 2.9s-1.3 2.9-2.9 2.9h-1.6v-5.3Z"/></g></svg>`,
    deezer: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#A238FF"/><g fill="#fff"><rect x="5.4" y="11" width="4" height="2" rx="1"/><rect x="10" y="11" width="4" height="2" rx="1"/><rect x="14.6" y="11" width="4" height="2" rx="1"/><rect x="10" y="8" width="4" height="2" rx="1"/><rect x="14.6" y="8" width="4" height="2" rx="1"/></g></svg>`
  };

  const SITE_META = {
    yandex: { name: 'Yandex Music', logo: LOGOS.yandex },
    spotify: { name: 'Spotify', logo: LOGOS.spotify },
    youtube: { name: 'YouTube Music', logo: LOGOS.youtube },
    youtubeMain: { name: 'YouTube', logo: LOGOS.youtubeMain },
    apple: { name: 'Apple Music', logo: LOGOS.apple },
    soundcloud: { name: 'SoundCloud', logo: LOGOS.soundcloud },
    deezer: { name: 'Deezer', logo: LOGOS.deezer }
  };

  const GHOST_SITES = ['yandex', 'spotify', 'youtube', 'apple', 'soundcloud', 'deezer'];

  /* ---------------------------------------------------------------- */
  /* DOM                                                               */
  /* ---------------------------------------------------------------- */

  document.body.innerHTML = `
    <div class="ambient" aria-hidden="true">
      <div class="ambient-art" id="ambientArt"></div>
      <div class="ambient-veil"></div>
    </div>
    <div class="frame">
      <header class="topbar">
        <div class="brand" aria-hidden="true">${ICONS.logo}</div>
        <div class="sources" id="sources" role="group" aria-label="Media sources"></div>
        <div class="winctl">
          <button class="icon-btn surface-btn" type="button" data-act="surface" title="Open in a separate window" aria-label="Open in a separate window">${ICONS.external}</button>
          <button class="icon-btn mode-btn" type="button" data-act="mode" title="Collapse to compact" aria-label="Collapse to compact">${ICONS.minus}</button>
          <button class="icon-btn close-btn" type="button" data-act="close" title="Close" aria-label="Close player">${ICONS.close}</button>
        </div>
      </header>
      <main class="stage">
        <div class="art-wrap">
          <div class="art-glow" id="artGlow" aria-hidden="true"></div>
          <img class="art" id="art" alt="" />
          <div class="art-fallback" id="artFallback" aria-hidden="true">${ICONS.note}</div>
        </div>
        <section class="info">
          <div class="meta">
            <h1 class="title" id="title">Nothing playing</h1>
            <p class="artist" id="artist">Start playback in a music tab</p>
            <div class="hint" id="hint" hidden>
              <span>Open a supported music site, then scan open tabs.</span>
              <button type="button" data-set="scan">Scan tabs</button>
            </div>
          </div>
        </section>
      </main>
      <div class="controls">
        <div class="progress">
          <input class="range seek" id="seek" type="range" min="0" max="1000" value="0" step="1" aria-label="Seek" />
          <div class="times"><span id="elapsed">0:00</span><span id="duration">--:--</span></div>
        </div>
        <div class="transport">
          <button class="icon-btn shuffle" type="button" data-act="shuffle" title="Shuffle" aria-label="Shuffle">${ICONS.shuffle}</button>
          <button class="icon-btn prev" type="button" data-act="prev" title="Previous" aria-label="Previous">${ICONS.prev}</button>
          <button class="play-btn" type="button" data-act="playpause" title="Play" aria-label="Play">${ICONS.play}</button>
          <button class="icon-btn next" type="button" data-act="next" title="Next" aria-label="Next">${ICONS.next}</button>
          <button class="icon-btn repeat" type="button" data-act="repeat" title="Repeat" aria-label="Repeat">${ICONS.repeat}</button>
        </div>
        <div class="bottom-row">
          <button class="icon-btn settings-btn" type="button" data-act="settings" title="Settings" aria-label="Settings">${ICONS.gear}</button>
          <div class="volume">
            <input class="range vol" id="vol" type="range" min="0" max="100" value="100" step="1" aria-label="Volume" />
            <button class="icon-btn" type="button" id="mute" data-act="mute" title="Mute" aria-label="Mute">${ICONS.volumeHigh}</button>
          </div>
          <button class="icon-btn float-btn" type="button" data-act="float" title="Float above other windows" aria-label="Float above other windows">${ICONS.pin}</button>
        </div>
      </div>
      <div class="settings" id="settings" hidden role="dialog" aria-label="Settings">
        <div class="settings-head">
          <h2>Settings</h2>
          <button class="icon-btn" type="button" data-set="close" title="Close settings" aria-label="Close settings">${ICONS.close}</button>
        </div>
        <div class="setting-group" id="layoutGroup">
          <span class="setting-label">Layout</span>
          <div class="segmented" role="group" aria-label="Layout">
            <button type="button" data-mode="full">Full</button>
            <button type="button" data-mode="compact">Compact</button>
          </div>
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-title">Dynamic background</div>
            <p class="setting-desc">Derive the ambient colors from the artwork.</p>
          </div>
          <button class="switch" type="button" id="dynamicToggle" data-toggle="dynamic" role="switch" aria-checked="true" aria-label="Dynamic background"></button>
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-title">Follow the playing source</div>
            <p class="setting-desc">Pick the most recently active source automatically.</p>
          </div>
          <button class="switch" type="button" id="autoToggle" data-toggle="auto" role="switch" aria-checked="true" aria-label="Follow the playing source"></button>
        </div>
        <div class="setting-group">
          <span class="setting-title">Keyboard shortcuts</span>
          <div class="shortcuts" id="shortcuts"></div>
          <button class="ghost-btn" type="button" data-set="shortcuts">Change in Chrome</button>
        </div>
        <div class="setting-group" id="floatGroup">
          <span class="setting-title">Always on top</span>
          <p class="setting-desc" id="floatStatus"></p>
          <button class="ghost-btn" type="button" id="floatNow" data-set="float">Float above other windows</button>
        </div>
        <div class="settings-foot">
          <span>Sona ${APP_VERSION}</span>
          <button class="ghost-btn danger" type="button" data-set="reset">Reset preferences</button>
        </div>
      </div>
      <div class="toast" id="toast" role="status" aria-live="polite"></div>
    </div>
  `;

  const $ = (id) => document.getElementById(id);

  const els = {
    sources: $('sources'),
    art: $('art'),
    artGlow: $('artGlow'),
    artFallback: $('artFallback'),
    ambientArt: $('ambientArt'),
    title: $('title'),
    artist: $('artist'),
    surface: document.querySelector('[data-act="surface"]'),
    mode: document.querySelector('[data-act="mode"]'),
    hint: $('hint'),
    seek: $('seek'),
    elapsed: $('elapsed'),
    duration: $('duration'),
    play: document.querySelector('[data-act="playpause"]'),
    prev: document.querySelector('[data-act="prev"]'),
    next: document.querySelector('[data-act="next"]'),
    shuffle: document.querySelector('[data-act="shuffle"]'),
    repeat: document.querySelector('[data-act="repeat"]'),
    mute: $('mute'),
    vol: $('vol'),
    settings: $('settings'),
    dynamicToggle: $('dynamicToggle'),
    autoToggle: $('autoToggle'),
    shortcuts: $('shortcuts'),
    floatStatus: $('floatStatus'),
    floatNow: $('floatNow'),
    floatGroup: $('floatGroup'),
    toast: $('toast')
  };

  /* ---------------------------------------------------------------- */
  /* State                                                             */
  /* ---------------------------------------------------------------- */

  let prefs = { ...DEFAULT_PREFS };
  let state = {
    type: 'snapshot',
    now: 0,
    pinned: null,
    activeKey: null,
    active: null,
    sources: [],
    groups: []
  };

  let port = null;
  let offline = false;
  let reconnectTimer = 0;
  let receivedAt = performance.now();
  let seeking = false;
  let volumeDragging = false;
  let volumeTimer = 0;
  let toastTimer = 0;
  let shortcuts = null;
  let shortcutsLoaded = false;
  let settingsOpen = false;
  let lastGroupsKey = '';

  const optimistic = {
    paused: null,
    volume: null,
    muted: null,
    shuffle: null,
    repeat: null,
    position: null,
    until: 0
  };
  let selectionGuard = { key: null, until: 0 };

  let pipWin = null;

  let currentArtUrl = '';
  let artToken = 0;
  let paletteToken = 0;
  const paletteCache = new Map();

  /* ---------------------------------------------------------------- */
  /* Small utilities                                                   */
  /* ---------------------------------------------------------------- */

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    return `${minutes}:${String(secs).padStart(2, '0')}`;
  }

  function setFill(input, percent) {
    input.style.setProperty('--fill', `${clamp(percent, 0, 100).toFixed(2)}%`);
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 3400);
  }

  function post(type, payload = {}) {
    if (!port) return false;
    try {
      port.postMessage({ t: type, ...payload });
      return true;
    } catch {
      return false;
    }
  }

  function supportsPip() {
    return (
      !IS_PIP &&
      typeof window.documentPictureInPicture !== 'undefined' &&
      window.documentPictureInPicture &&
      typeof window.documentPictureInPicture.requestWindow === 'function'
    );
  }

  function metaFor(site) {
    return SITE_META[site] || { name: site || 'Source', logo: '' };
  }

  /* ---------------------------------------------------------------- */
  /* Preferences + mode                                                */
  /* ---------------------------------------------------------------- */

  async function loadPrefs() {
    try {
      const stored = await chrome.storage.local.get(PREFS_KEY);
      const value = stored && stored[PREFS_KEY];
      if (value && typeof value === 'object') {
        prefs = { ...DEFAULT_PREFS, ...value };
      }
      if (!MODES.includes(prefs.mode)) prefs.mode = prefs.mode === 'minimal' ? 'compact' : 'full';
      prefs.dynamicBackground = prefs.dynamicBackground !== false;
    } catch {
      prefs = { ...DEFAULT_PREFS };
    }
  }

  function savePrefs() {
    try {
      const result = chrome.storage.local.set({ [PREFS_KEY]: { ...prefs } });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {}
  }

  function applyMode(mode) {
    if (!MODES.includes(mode)) mode = 'full';
    prefs.mode = mode;
    // The toolbar popup is a fixed 620×540 panel; the compact capsule is a
    // window layout only, so the popup always shows the full player.
    document.body.dataset.mode = IS_POPUP ? 'full' : mode;
    const compact = mode === 'compact';
    if (els.mode) {
      els.mode.innerHTML = compact ? ICONS.chevron : ICONS.minus;
      const label = compact ? 'Expand to full player' : 'Collapse to compact';
      els.mode.title = label;
      els.mode.setAttribute('aria-label', label);
    }
    for (const button of els.settings.querySelectorAll('[data-mode]')) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    }
    if (compact && settingsOpen) closeSettings();
  }

  function applySurface() {
    document.body.dataset.surface = surface;
    document.body.classList.toggle('is-popup', IS_POPUP);
    document.body.classList.toggle('is-window', IS_WINDOW);
    const layoutGroup = $('layoutGroup');
    if (layoutGroup) layoutGroup.hidden = IS_POPUP;
    const floatGroup = $('floatGroup');
    if (floatGroup) floatGroup.hidden = IS_POPUP;
    updateSurfaceButton();
    applyMode(prefs.mode);
  }

  function surfaceTarget() {
    if (IS_PIP || IS_WINDOW) return 'popup';
    return 'window';
  }

  function updateSurfaceButton() {
    const button = els.surface;
    if (!button) return;
    const target = surfaceTarget();
    const label = target === 'window' ? 'Open in a separate window' : 'Return to the toolbar popup';
    button.innerHTML = target === 'window' ? ICONS.external : ICONS.browser;
    button.title = label;
    button.setAttribute('aria-label', label);
  }

  function setMode(mode) {
    if (!MODES.includes(mode)) return;
    const changed = prefs.mode !== mode;
    applyMode(mode);
    if (!changed) return;
    savePrefs();
    post('ui:mode', { mode, surface });
    if (IS_PIP) requestPipResize(mode);
    if (settingsOpen) renderSettings();
  }

  function cycleMode() {
    const index = MODES.indexOf(prefs.mode);
    setMode(MODES[(index + 1) % MODES.length]);
  }

  /* ---------------------------------------------------------------- */
  /* Snapshot rendering                                                */
  /* ---------------------------------------------------------------- */

  function applySnapshot(next) {
    if (!next || next.type !== 'snapshot') return;
    const now = performance.now();

    if (selectionGuard.key && now < selectionGuard.until && next.activeKey !== selectionGuard.key) {
      next = { ...next, activeKey: state.activeKey, active: state.active };
    } else if (selectionGuard.key && next.activeKey === selectionGuard.key) {
      selectionGuard = { key: null, until: 0 };
    }

    if (now < optimistic.until && next.active) {
      const active = { ...next.active };
      for (const key of ['paused', 'volume', 'muted', 'shuffle', 'repeat', 'position']) {
        if (optimistic[key] !== null) active[key] = optimistic[key];
      }
      if (optimistic.position !== null) active.positionAt = Date.now();
      next = { ...next, active };
    } else if (now >= optimistic.until) {
      for (const key of ['paused', 'volume', 'muted', 'shuffle', 'repeat', 'position']) optimistic[key] = null;
    }

    if (next.active) {
      if (optimistic.paused !== null && next.active.paused === optimistic.paused) optimistic.paused = null;
      if (optimistic.volume !== null && Math.abs(next.active.volume - optimistic.volume) < 0.02) optimistic.volume = null;
      if (optimistic.muted !== null && next.active.muted === optimistic.muted) optimistic.muted = null;
      if (optimistic.shuffle !== null && next.active.shuffle === optimistic.shuffle) optimistic.shuffle = null;
      if (optimistic.repeat !== null && next.active.repeat === optimistic.repeat) optimistic.repeat = null;
      if (optimistic.position !== null && Math.abs(next.active.position - optimistic.position) < 2) optimistic.position = null;
    }

    state = next;
    receivedAt = performance.now();
    updateSurfaceButton();
    renderSources();
    renderTrack();
    renderControls();
    if (settingsOpen) renderSettings();
  }

  function renderSources() {
    const signature =
      JSON.stringify(state.groups.map((group) => [group.site, group.key, group.playing, group.count])) +
      '|' +
      (state.activeKey || '') +
      '|' +
      (state.active ? state.active.site : '');
    if (signature === lastGroupsKey) return;
    lastGroupsKey = signature;

    els.sources.replaceChildren();
    if (!state.groups.length) {
      for (const id of GHOST_SITES) {
        const meta = SITE_META[id];
        if (!meta) continue;
        const item = document.createElement('span');
        item.className = 'source ghost';
        item.title = `${meta.name} — supported source`;
        item.innerHTML = meta.logo;
        els.sources.append(item);
      }
      return;
    }

    for (const group of state.groups) {
      const meta = metaFor(group.site);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'source';
      button.dataset.key = group.key;
      button.dataset.site = group.site;
      const active = Boolean(state.active && group.key === state.activeKey);
      if (active) button.classList.add('active');
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.title = `${meta.name}${group.count > 1 ? ` · ${group.count} tabs` : ''}`;
      button.innerHTML = `<span class="logo">${meta.logo}</span><span class="name"></span>${group.playing ? '<span class="pulse" aria-label="Playing"></span>' : ''}`;
      button.querySelector('.name').textContent = meta.name;
      button.addEventListener('click', () => selectSource(group.key));
      els.sources.append(button);
    }
  }

  function forceSourcesRender() {
    lastGroupsKey = '';
    renderSources();
  }

  function selectSource(key) {
    if (!key) return;
    if (state.activeKey === key && state.pinned === key) return;
    const source = state.sources.find((item) => item.key === key);
    state.pinned = key;
    if (source) {
      state.active = { ...source };
      state.activeKey = key;
    }
    receivedAt = performance.now();
    for (const field of ['paused', 'volume', 'muted', 'shuffle', 'repeat', 'position']) optimistic[field] = null;
    optimistic.until = 0;
    selectionGuard = { key, until: performance.now() + 900 };
    post('ui:select', { key });
    forceSourcesRender();
    renderTrack();
    renderControls();
    if (settingsOpen) renderSettings();
  }

  function renderTrack() {
    const active = state.active;
    const hasTrack = Boolean(active && active.title);
    els.title.textContent = hasTrack ? active.title : 'Nothing playing';
    els.artist.textContent = hasTrack ? active.artist || active.album || '' : 'Start playback in a music tab';
    els.hint.hidden = state.groups.length > 0;
    els.seek.disabled = !hasTrack || !active.canSeek;
    document.body.classList.toggle('has-track', hasTrack);
    setArtwork(hasTrack ? active.artwork : '');
  }

  function renderControls() {
    const active = state.active;
    const hasTrack = Boolean(active && active.title);
    const playing = Boolean(hasTrack && !active.paused);

    els.play.innerHTML = playing ? ICONS.pause : ICONS.play;
    els.play.disabled = !hasTrack;
    els.play.title = playing ? 'Pause' : 'Play';
    els.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');

    els.prev.disabled = !hasTrack || !active.canPrev;
    els.next.disabled = !hasTrack || !active.canNext;
    els.shuffle.disabled = !hasTrack || !active.canShuffle;
    els.repeat.disabled = !hasTrack || !active.canRepeat;
    els.shuffle.classList.toggle('is-on', Boolean(hasTrack && active.shuffle));
    els.repeat.classList.toggle('is-on', Boolean(hasTrack && active.repeat));

    const volume = hasTrack ? (active.muted ? 0 : active.volume) : 0;
    if (!volumeDragging) {
      els.vol.value = String(Math.round(volume * 100));
      setFill(els.vol, volume * 100);
    }
    els.vol.disabled = !hasTrack;
    els.mute.disabled = !hasTrack;
    els.mute.innerHTML = hasTrack && active.muted ? ICONS.volumeOff : volume < 0.5 ? ICONS.volumeLow : ICONS.volumeHigh;
    els.mute.title = hasTrack && active.muted ? 'Unmute' : 'Mute';
    els.mute.setAttribute('aria-label', els.mute.title);

    document.body.classList.toggle('no-active', !hasTrack);
  }

  /* ---------------------------------------------------------------- */
  /* Progress + volume input                                           */
  /* ---------------------------------------------------------------- */

  function currentPosition() {
    const active = state.active;
    if (!active) return 0;
    const since =
      Number.isFinite(active.positionAt) && active.positionAt > 0
        ? Math.max(0, (Date.now() - active.positionAt) / 1000)
        : Math.max(0, (performance.now() - receivedAt) / 1000);
    const elapsed = active.paused ? 0 : since;
    const position = active.position + elapsed;
    return active.duration > 0 ? Math.min(active.duration, position) : position;
  }

  function updateProgressFrame() {
    if (seeking || !state.active) return;
    const active = state.active;
    const duration = active.duration || 0;
    const position = currentPosition();
    if (duration > 0) {
      const ratio = clamp(position / duration, 0, 1);
      els.seek.value = String(Math.round(ratio * 1000));
      setFill(els.seek, ratio * 100);
      els.elapsed.textContent = formatTime(position);
      els.duration.textContent = formatTime(duration);
    } else {
      els.seek.value = '0';
      setFill(els.seek, 0);
      els.elapsed.textContent = formatTime(active.position);
      els.duration.textContent = '--:--';
    }
  }

  function bindRangeInputs() {
    els.seek.addEventListener('pointerdown', () => {
      seeking = true;
    });
    const releaseSeek = () => {
      setTimeout(() => {
        if (seeking) {
          seeking = false;
          updateProgressFrame();
        }
      }, 80);
    };
    els.seek.addEventListener('pointerup', releaseSeek);
    els.seek.addEventListener('pointercancel', releaseSeek);
    els.seek.addEventListener('input', () => {
      seeking = true;
      const active = state.active;
      if (!active || !active.duration) return;
      const ratio = Number(els.seek.value) / 1000;
      setFill(els.seek, ratio * 100);
      els.elapsed.textContent = formatTime(ratio * active.duration);
    });
    els.seek.addEventListener('change', () => {
      seeking = false;
      const active = state.active;
      if (!active || !active.canSeek || !active.duration) return;
      const position = clamp((Number(els.seek.value) / 1000) * active.duration, 0, active.duration);
      active.position = position;
      receivedAt = performance.now();
      optimistic.position = position;
      optimistic.until = performance.now() + 1100;
      post('ui:command', { action: 'seek', value: position });
    });

    els.vol.addEventListener('input', () => {
      volumeDragging = true;
      const value = Number(els.vol.value);
      const volume = value / 100;
      setFill(els.vol, value);
      if (state.active) {
        state.active.volume = volume;
        if (volume > 0) state.active.muted = false;
      }
      optimistic.volume = volume;
      optimistic.muted = volume > 0 ? false : state.active ? state.active.muted : null;
      optimistic.until = performance.now() + 1400;
      renderControls();
      clearTimeout(volumeTimer);
      volumeTimer = setTimeout(() => {
        volumeDragging = false;
        post('ui:command', { action: 'volume', value: volume });
      }, 70);
    });
  }

  /* ---------------------------------------------------------------- */
  /* Artwork + dynamic palette                                          */
  /* ---------------------------------------------------------------- */

  function setArtwork(url) {
    if (url === currentArtUrl) return;
    currentArtUrl = url;
    const token = ++artToken;

    if (!url) {
      els.art.classList.remove('loaded');
      els.art.removeAttribute('src');
      els.artFallback.hidden = false;
      els.artGlow.style.backgroundImage = 'none';
      els.ambientArt.style.backgroundImage = 'none';
      updatePalette('');
      return;
    }

    const safeUrl = url.replace(/"/g, '%22');
    els.artGlow.style.backgroundImage = `url("${safeUrl}")`;
    els.ambientArt.style.backgroundImage = `url("${safeUrl}")`;
    els.artFallback.hidden = false;

    const probe = new Image();
    probe.decoding = 'async';
    probe.onload = () => {
      if (token !== artToken) return;
      els.art.src = url;
      els.artFallback.hidden = true;
      requestAnimationFrame(() => {
        if (token === artToken) els.art.classList.add('loaded');
      });
    };
    probe.onerror = () => {
      if (token !== artToken) return;
      els.art.classList.remove('loaded');
      els.artFallback.hidden = false;
    };
    probe.src = url;

    updatePalette(url);
  }

  function setPalette(colors) {
    const safe = colors && colors.length ? colors : DEFAULT_PALETTE;
    const root = document.documentElement.style;
    root.setProperty('--c1', safe[0]);
    root.setProperty('--c2', safe[1] || safe[0]);
    root.setProperty('--c3', safe[2] || safe[1] || safe[0]);
  }

  function applyBackgroundMode() {
    document.body.classList.toggle('no-dynamic', !prefs.dynamicBackground);
    if (!prefs.dynamicBackground) {
      setPalette(DEFAULT_PALETTE);
      return;
    }
    updatePalette(currentArtUrl);
  }

  async function updatePalette(url) {
    if (!prefs.dynamicBackground) {
      setPalette(DEFAULT_PALETTE);
      return;
    }
    const token = ++paletteToken;
    if (!url) {
      setPalette(DEFAULT_PALETTE);
      return;
    }
    const cached = paletteCache.get(url);
    if (cached) {
      setPalette(cached);
      return;
    }
    let colors = null;
    try {
      colors = await extractPalette(url);
    } catch {
      colors = null;
    }
    if (token !== paletteToken) return;
    if (colors) {
      paletteCache.set(url, colors);
      setPalette(colors);
    } else {
      setPalette(DEFAULT_PALETTE);
    }
  }

  function loadImageElement(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Image decode failed'));
      image.src = url;
    });
  }

  async function extractPalette(url) {
    if (typeof OffscreenCanvas === 'undefined') return null;
    const response = await fetch(url, { credentials: 'omit', cache: 'force-cache' });
    if (!response.ok) return null;
    const blob = await response.blob();
    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      // Chrome decodes SVG artwork with createImageBitmap; other engines
      // (and a few image formats) need the element path.
      bitmap = await loadImageElement(url);
    }
    try {
      const canvas = new OffscreenCanvas(40, 40);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return null;
      context.drawImage(bitmap, 0, 0, 40, 40);
      const { data } = context.getImageData(0, 0, 40, 40);
      const buckets = new Map();
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 160) continue;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (lum < 26 || lum > 238) continue;
        const saturation = max ? (max - min) / max : 0;
        if (saturation < 0.12) continue;
        const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
        const bucket = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0, saturation: 0 };
        bucket.count += 1;
        bucket.r += r;
        bucket.g += g;
        bucket.b += b;
        bucket.saturation += saturation;
        buckets.set(key, bucket);
      }
      const scored = [...buckets.values()]
        .map((bucket) => ({
          r: bucket.r / bucket.count,
          g: bucket.g / bucket.count,
          b: bucket.b / bucket.count,
          score: bucket.count * (0.15 + Math.pow(bucket.saturation / bucket.count, 2.2) * 5)
        }))
        .sort((a, b) => b.score - a.score);
      const chosen = [];
      for (const color of scored) {
        if (chosen.every((other) => colorDistance(other, color) > 62)) chosen.push(color);
        if (chosen.length >= 3) break;
      }
      if (!chosen.length) return null;
      while (chosen.length < 3) {
        const base = rgbToHsl(chosen[chosen.length === 1 ? 0 : 1]);
        const hue = (base.h + (chosen.length === 1 ? 34 : 320)) % 360;
        chosen.push(hslToRgb({ h: hue, s: clamp(base.s, 0.35, 0.85), l: clamp(base.l + 0.12, 0.5, 0.7) }));
      }
      return chosen.map((color) => normalizePaletteColor(color));
    } finally {
      if (typeof bitmap.close === 'function') bitmap.close();
    }
  }

  function normalizePaletteColor(color) {
    const hsl = rgbToHsl(color);
    return hslToHex(hsl.h, clamp(hsl.s, 0.5, 0.95), clamp(hsl.l, 0.5, 0.7));
  }

  function colorDistance(a, b) {
    const dr = a.r - b.r;
    const dg = a.g - b.g;
    const db = a.b - b.b;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }

  function rgbToHsl(color) {
    const r = color.r / 255;
    const g = color.g / 255;
    const b = color.b / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    let h = 0;
    if (delta !== 0) {
      if (max === r) h = ((g - b) / delta) % 6;
      else if (max === g) h = (b - r) / delta + 2;
      else h = (r - g) / delta + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    const l = (max + min) / 2;
    const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
    return { h, s, l };
  }

  function hslToRgb(hsl) {
    const h = ((hsl.h % 360) + 360) % 360;
    const s = clamp(hsl.s, 0, 1);
    const l = clamp(hsl.l, 0, 1);
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0;
    let g = 0;
    let b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
  }

  function hslToHex(h, s, l) {
    const rgb = hslToRgb({ h, s, l });
    return rgbToHex(rgb);
  }

  function rgbToHex(color) {
    const part = (value) => clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0');
    return `#${part(color.r)}${part(color.g)}${part(color.b)}`;
  }

  /* ---------------------------------------------------------------- */
  /* Settings                                                          */
  /* ---------------------------------------------------------------- */

  function openSettings() {
    settingsOpen = true;
    els.settings.hidden = false;
    renderSettings();
    if (!shortcutsLoaded) loadShortcuts();
  }

  function closeSettings() {
    settingsOpen = false;
    els.settings.hidden = true;
  }

  function renderSettings() {
    const layoutGroup = $('layoutGroup');
    if (layoutGroup) layoutGroup.hidden = IS_POPUP;
    const floatGroup = $('floatGroup');
    if (floatGroup) floatGroup.hidden = IS_POPUP;
    for (const button of els.settings.querySelectorAll('[data-mode]')) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === prefs.mode));
    }
    els.dynamicToggle.setAttribute('aria-checked', String(Boolean(prefs.dynamicBackground)));
    els.autoToggle.setAttribute('aria-checked', String(state.pinned == null));
    els.autoToggle.disabled = !state.sources.length;

    if (IS_PIP) {
      els.floatStatus.textContent = 'This player is floating above other windows. Close it with the X button.';
      els.floatNow.hidden = true;
    } else if (!supportsPip()) {
      els.floatStatus.textContent =
        'Document Picture-in-Picture is not available in this browser. Update Chrome to 116 or newer. This window is a normal window and will not stay above other applications.';
      els.floatNow.hidden = true;
    } else if (pipWin) {
      els.floatStatus.textContent = 'Floating above other windows. The player window stays hidden underneath.';
      els.floatNow.hidden = false;
      els.floatNow.textContent = 'Focus floating window';
      els.floatNow.disabled = false;
    } else {
      els.floatStatus.textContent =
        'Open Sona in an always-on-top window. Chrome requires this click because the floating window needs a user gesture.';
      els.floatNow.hidden = false;
      els.floatNow.textContent = 'Float above other windows';
      els.floatNow.disabled = false;
    }
  }

  async function loadShortcuts() {
    shortcutsLoaded = true;
    try {
      shortcuts = await chrome.commands.getAll();
    } catch {
      shortcuts = [];
    }
    renderShortcuts();
  }

  function renderShortcuts() {
    const labels = {
      'toggle-player': 'Open or restore player',
      'toggle-playback': 'Play / pause',
      'next-source': 'Next source'
    };
    const list = Array.isArray(shortcuts) && shortcuts.length
      ? shortcuts.filter((command) => labels[command.name])
      : Object.keys(labels).map((name) => ({ name, shortcut: '' }));

    els.shortcuts.replaceChildren();
    for (const command of list) {
      const row = document.createElement('div');
      row.className = 'shortcut';
      const label = document.createElement('span');
      label.textContent = labels[command.name];
      const key = document.createElement('kbd');
      key.textContent = command.shortcut || 'Not set';
      row.append(label, key);
      els.shortcuts.append(row);
    }
  }

  function handleSetting(name) {
    switch (name) {
      case 'close':
        closeSettings();
        break;
      case 'scan':
        post('ui:inject');
        showToast('Scanning open tabs…');
        break;
      case 'shortcuts':
        post('ui:open-shortcuts');
        break;
      case 'float':
        openFloat();
        break;
      case 'reset':
        resetPreferences();
        break;
      default:
        break;
    }
  }

  function handleToggle(name) {
    if (name === 'dynamic') {
      prefs.dynamicBackground = !prefs.dynamicBackground;
      savePrefs();
      applyBackgroundMode();
      renderSettings();
      return;
    }
    if (name === 'auto') {
      if (state.pinned == null) {
        if (state.activeKey) {
          const key = state.activeKey;
          state.pinned = key;
          selectionGuard = { key, until: performance.now() + 900 };
          post('ui:select', { key });
        }
      } else {
        state.pinned = null;
        post('ui:select', { key: null });
      }
      renderSettings();
      forceSourcesRender();
    }
  }

  async function resetPreferences() {
    prefs = { ...DEFAULT_PREFS };
    try {
      const result = chrome.storage.local.remove([PREFS_KEY, 'sona.bounds']);
      if (result && typeof result.then === 'function') await result;
    } catch {}
    applyMode(prefs.mode);
    applyBackgroundMode();
    post('ui:select', { key: null });
    post('ui:mode', { mode: prefs.mode, surface });
    if (IS_PIP) requestPipResize(prefs.mode);
    renderSettings();
    showToast('Preferences reset.');
  }

  /* ---------------------------------------------------------------- */
  /* Actions                                                           */
  /* ---------------------------------------------------------------- */

  function optimisticPause(paused) {
    if (!state.active) return;
    state.active.paused = paused;
    receivedAt = performance.now();
    optimistic.paused = paused;
    optimistic.until = performance.now() + 1100;
  }

  function handleAction(action) {
    switch (action) {
      case 'playpause': {
        if (!state.active) return;
        optimisticPause(!state.active.paused);
        renderControls();
        updateProgressFrame();
        post('ui:command', { action: 'playpause' });
        break;
      }
      case 'next':
        if (state.active) post('ui:command', { action: 'next' });
        break;
      case 'prev':
        if (state.active) post('ui:command', { action: 'prev' });
        break;
      case 'mute': {
        if (!state.active) return;
        state.active.muted = !state.active.muted;
        optimistic.muted = state.active.muted;
        optimistic.until = performance.now() + 1100;
        renderControls();
        post('ui:command', { action: 'mute' });
        break;
      }
      case 'shuffle': {
        if (!state.active) return;
        state.active.shuffle = !state.active.shuffle;
        optimistic.shuffle = state.active.shuffle;
        optimistic.until = performance.now() + 1100;
        renderControls();
        post('ui:command', { action: 'shuffle' });
        break;
      }
      case 'repeat': {
        if (!state.active) return;
        state.active.repeat = !state.active.repeat;
        optimistic.repeat = state.active.repeat;
        optimistic.until = performance.now() + 1100;
        renderControls();
        post('ui:command', { action: 'repeat' });
        break;
      }
      case 'mode':
        cycleMode();
        break;
      case 'surface':
        post('ui:surface', { surface: surfaceTarget() });
        break;
      case 'float':
        openFloat();
        break;
      case 'settings':
        if (settingsOpen) closeSettings();
        else openSettings();
        break;
      case 'close':
        closeSurface();
        break;
      default:
        break;
    }
  }

  function bindEvents() {
    document.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const act = target.closest('[data-act]');
      if (act) {
        handleAction(act.dataset.act);
        return;
      }
      const setting = target.closest('[data-set]');
      if (setting) {
        handleSetting(setting.dataset.set);
        return;
      }
      const toggle = target.closest('[data-toggle]');
      if (toggle) {
        handleToggle(toggle.dataset.toggle);
        return;
      }
      const mode = target.closest('[data-mode]');
      if (mode) {
        setMode(mode.dataset.mode);
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        if (settingsOpen) {
          closeSettings();
          event.preventDefault();
          return;
        }
        if (IS_PIP) {
          closeSurface();
          return;
        }
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (settingsOpen) return;

      const target = event.target;
      if (target instanceof Element && target.closest('button, input, textarea, select, a, [contenteditable="true"]')) {
        return;
      }

      switch (event.key) {
        case ' ':
          event.preventDefault();
          handleAction('playpause');
          break;
        case 'ArrowRight':
          event.preventDefault();
          nudgePosition(5);
          break;
        case 'ArrowLeft':
          event.preventDefault();
          nudgePosition(-5);
          break;
        case 'ArrowUp':
          event.preventDefault();
          nudgeVolume(0.05);
          break;
        case 'ArrowDown':
          event.preventDefault();
          nudgeVolume(-0.05);
          break;
        case 'm':
        case 'M':
          handleAction('mute');
          break;
        case '1':
          setMode('full');
          break;
        case '2':
          setMode('compact');
          break;
        default:
          break;
      }
    });

    bindRangeInputs();
  }

  function nudgePosition(delta) {
    const active = state.active;
    if (!active || !active.canSeek || !active.duration) return;
    const position = clamp(currentPosition() + delta, 0, active.duration);
    active.position = position;
    receivedAt = performance.now();
    optimistic.position = position;
    optimistic.until = performance.now() + 1100;
    updateProgressFrame();
    post('ui:command', { action: 'seek', value: position });
  }

  function nudgeVolume(delta) {
    const active = state.active;
    if (!active) return;
    const volume = clamp((active.muted ? 0 : active.volume) + delta, 0, 1);
    active.volume = volume;
    active.muted = false;
    optimistic.volume = volume;
    optimistic.muted = false;
    optimistic.until = performance.now() + 1100;
    renderControls();
    post('ui:command', { action: 'volume', value: volume });
  }

  /* ---------------------------------------------------------------- */
  /* Port + lifecycle                                                  */
  /* ---------------------------------------------------------------- */

  function connect() {
    if (port) return;
    try {
      port = chrome.runtime.connect({ name: 'sona-ui' });
    } catch {
      scheduleReconnect();
      return;
    }
    port.onMessage.addListener(onPortMessage);
    port.onDisconnect.addListener(onPortDisconnect);
    post('ui:init', { surface, mode: prefs.mode, pip: Boolean(pipWin) });
    if (offline) {
      offline = false;
      showToast('Reconnected.');
    }
    renderPipState();
  }

  function onPortDisconnect() {
    port = null;
    if (!offline) {
      offline = true;
      showToast('Sona is reconnecting…');
    }
    scheduleReconnect();
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = 0;
      connect();
    }, 1200);
  }

  function onPortMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'snapshot') {
      applySnapshot(message);
      return;
    }
    if (message.type === 'focus') {
      if (pipWin && !pipWin.closed) {
        try {
          pipWin.focus();
        } catch {}
      } else {
        post('ui:restore');
      }
      return;
    }
    if (message.type === 'close-pip') {
      closeFloat();
      return;
    }
    if (message.type === 'surface-opened') {
      if (message.ok && IS_POPUP && message.surface === 'window') {
        // The action popup cannot stay open next to the window; close this
        // transient view once the window is ready.
        setTimeout(() => {
          try {
            window.close();
          } catch {}
        }, 40);
      } else if (!message.ok) {
        showToast('Could not open the player window.');
      }
      return;
    }
    if (message.type === 'toast' && message.message) {
      showToast(message.message);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Document PiP (detached window only)                               */
  /* ---------------------------------------------------------------- */

  async function openFloat() {
    if (IS_PIP || IS_POPUP) return;
    if (pipWin && !pipWin.closed) {
      try {
        pipWin.focus();
      } catch {}
      return;
    }
    if (!supportsPip()) {
      showToast('Always-on-top needs Chrome 116+ (Document Picture-in-Picture).');
      return;
    }

    const size = MODE_CONTENT[prefs.mode] || MODE_CONTENT.full;
    let pip;
    try {
      pip = await window.documentPictureInPicture.requestWindow({
        width: size.width,
        height: size.height,
        disallowReturnToOpener: false,
        preferInitialWindowPlacement: false
      });
    } catch (error) {
      const name = error && error.name;
      if (name === 'NotAllowedError') {
        showToast('Click the float button directly to open the always-on-top window.');
      } else {
        showToast('Could not open the floating window.');
      }
      return;
    }
    attachPip(pip);
    // Chrome may inherit the opener's window size instead of the requested
    // content size. The opening click's activation lets the opener correct it;
    // if not, the next mode switch still applies the fixed size.
    try {
      const chromeW = pip.outerWidth - pip.innerWidth;
      const chromeH = pip.outerHeight - pip.innerHeight;
      pip.resizeTo(size.width + chromeW, size.height + chromeH);
    } catch {}
  }

  function attachPip(pip) {
    pipWin = pip;
    const doc = pip.document;
    doc.title = 'Sona';
    doc.documentElement.style.cssText = 'height:100%;background:#0b0714';
    doc.body.style.cssText = 'margin:0;height:100%;overflow:hidden;background:#0b0714';

    const fallback = doc.createElement('div');
    fallback.textContent = 'Starting the floating player…';
    fallback.style.cssText =
      'position:fixed;inset:0;display:grid;place-items:center;padding:24px;text-align:center;background:#0b0714;color:rgba(255,255,255,.7);font:13px/1.5 system-ui,sans-serif;';
    doc.body.append(fallback);

    const frame = doc.createElement('iframe');
    frame.title = 'Sona floating player';
    frame.allow = 'autoplay';
    frame.src = chrome.runtime.getURL('src/pages/player.html') + '?surface=pip';
    frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;background:#0b0714';
    doc.body.append(frame);

    pip.addEventListener('message', (event) => {
      if (event.source !== frame.contentWindow) return;
      const data = event.data;
      if (!data || data.__sona !== true) return;
      if (data.type === 'close') {
        closeFloat();
      } else if (data.type === 'resize' && Number.isFinite(data.width) && Number.isFinite(data.height)) {
        try {
          pip.resizeTo(data.width, data.height);
        } catch {}
      }
    });

    pip.addEventListener('pagehide', onPipClosed, { once: true });

    document.body.classList.add('pip-active');
    post('ui:pip', { open: true });
    renderPipState();
    if (settingsOpen) renderSettings();

    setTimeout(() => {
      if (pipWin === pip && !pip.closed) post('ui:minimize');
    }, 500);
  }

  function closeFloat() {
    if (!pipWin) return;
    try {
      pipWin.close();
    } catch {}
  }

  function onPipClosed() {
    pipWin = null;
    document.body.classList.remove('pip-active');
    post('ui:pip', { open: false });
    try {
      const result = chrome.runtime.sendMessage({ t: 'pip:closed' });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {}
    renderPipState();
    if (settingsOpen) renderSettings();
  }

  function fitPipWindow() {
    if (!IS_PIP) return;
    const content = MODE_CONTENT[prefs.mode] || MODE_CONTENT.full;
    const win = window.top;
    const chromeW = Math.max(0, win.outerWidth - win.innerWidth);
    const chromeH = Math.max(0, win.outerHeight - win.innerHeight);
    const width = content.width + chromeW;
    const height = content.height + chromeH;
    if (Math.abs(win.outerWidth - width) <= 6 && Math.abs(win.outerHeight - height) <= 6) return;
    // Brave opens the PiP at the opener's size; the first click provides the
    // activation resizeTo() needs inside the floating window.
    try {
      win.resizeTo(width, height);
    } catch {}
  }

  function requestPipResize(mode) {
    if (!IS_PIP) return;
    const content = MODE_CONTENT[mode];
    if (!content) return;
    const chromeW = Math.max(0, window.outerWidth - window.innerWidth);
    const chromeH = Math.max(0, window.outerHeight - window.innerHeight);
    const width = content.width + chromeW;
    const height = content.height + chromeH;
    // resizeTo() needs transient activation from the click that switched the
    // mode. The opener gets the same size as a fallback.
    try {
      window.top.resizeTo(width, height);
    } catch {}
    try {
      window.parent.postMessage({ __sona: true, type: 'resize', width, height }, '*');
    } catch {}
  }

  function renderPipState() {
    const active = Boolean(pipWin && !pipWin.closed);
    document.body.classList.toggle('pip-active', active);
    document.body.classList.toggle('is-pip', IS_PIP);
    document.body.classList.toggle('no-pip', !IS_PIP && !supportsPip());

    for (const button of document.querySelectorAll('[data-act="float"]')) {
      if (IS_PIP) continue;
      const supported = supportsPip();
      button.disabled = !supported;
      const title = !supported
        ? 'Always-on-top needs Chrome 116+'
        : active
          ? 'Floating above other windows'
          : 'Float above other windows';
      button.title = title;
      button.setAttribute('aria-label', title);
    }
  }

  function closeSurface() {
    if (IS_PIP) {
      try {
        window.parent.postMessage({ __sona: true, type: 'close' }, '*');
      } catch {}
      setTimeout(() => {
        try {
          window.close();
        } catch {}
      }, 250);
      return;
    }
    if (IS_POPUP) {
      // The action popup belongs to the browser; close only its own view.
      try {
        window.close();
      } catch {}
      return;
    }
    if (!post('ui:close-dock')) {
      // Only the player page's own window/tab can be closed here; the worker is
      // unreachable, and window.close() cannot affect any other browsing context.
      try {
        window.close();
      } catch {}
    }
  }

  /* ---------------------------------------------------------------- */
  /* Storage sync                                                      */
  /* ---------------------------------------------------------------- */

  function onStorageChanged(changes, area) {
    if (area !== 'local' || !changes[PREFS_KEY]) return;
    const value = changes[PREFS_KEY].newValue;
    if (!value || typeof value !== 'object') return;
    const next = { ...DEFAULT_PREFS, ...value };
    if (!MODES.includes(next.mode)) next.mode = next.mode === 'minimal' ? 'compact' : 'full';
    next.dynamicBackground = next.dynamicBackground !== false;
    const modeChanged = next.mode !== prefs.mode;
    const dynamicChanged = next.dynamicBackground !== prefs.dynamicBackground;
    prefs = next;
    if (modeChanged) {
      applyMode(prefs.mode);
      if (IS_PIP) requestPipResize(prefs.mode);
    }
    if (dynamicChanged) applyBackgroundMode();
    if (settingsOpen) renderSettings();
  }

  /* ---------------------------------------------------------------- */
  /* Start                                                             */
  /* ---------------------------------------------------------------- */

  async function start() {
    document.body.classList.toggle('is-pip', IS_PIP);
    document.body.dataset.surface = surface;
    bindEvents();
    await loadPrefs();
    applySurface();
    applyBackgroundMode();
    renderSources();
    renderTrack();
    renderControls();
    renderPipState();
    connect();

    // Brave ignores the width/height passed to requestWindow and may open the
    // PiP at the opener's size. The first click inside the floating window
    // carries activation, so snap it to the fixed layout size once.
    if (IS_PIP) {
      const fitOnce = () => {
        fitPipWindow();
        window.removeEventListener('pointerdown', fitOnce, true);
      };
      window.addEventListener('pointerdown', fitOnce, true);
    }

    setInterval(updateProgressFrame, 250);
    setInterval(() => {
      if (!port) scheduleReconnect();
    }, 5000);

    try {
      chrome.storage.onChanged.addListener(onStorageChanged);
    } catch {}

    const reveal = () => {
      document.body.classList.add('ready');
      updateProgressFrame();
    };
    requestAnimationFrame(reveal);
    // rAF can be suspended in hidden/background documents; never leave the
    // player invisible because the first frame did not run.
    setTimeout(reveal, 250);
  }

  start();
})();
