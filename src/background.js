'use strict';

/**
 * Sona background service worker.
 *
 * Responsibilities:
 *  - track every reporting music tab (the "source registry"),
 *  - pick the smart source (pinned / recently active / interaction lock),
 *  - relay commands to the owning tab's content script,
 *  - own the dock window lifecycle (open, focus, restore, close),
 *  - broadcast snapshots to every connected player surface.
 *
 * The dock window is a dedicated extension page. Document PiP is requested
 * from that visible page (a user gesture is required by the API); the PiP
 * window hosts the same player page in an iframe. Player surfaces talk to
 * this worker directly, so playback control never depends on window focus.
 */

const KEY_SOURCES = 'sources';
const KEY_PIN = 'pinned';
const PREFS_KEY = 'sona.prefs';
const BOUNDS_KEY = 'sona.bounds';

const PLAYER_URL = chrome.runtime.getURL('src/pages/player.html');

// Fixed dock window sizes. The same numbers are the content sizes the player
// requests for Document PiP (Chrome adds its own title bar to that window).
const DEFAULT_SIZES = {
  full: { width: 620, height: 420 },
  compact: { width: 560, height: 176 }
};

const SITES = [
  { id: 'yandex', hosts: ['music.yandex.ru', 'music.yandex.com', 'music.yandex.by', 'music.yandex.kz', 'music.yandex.uz'] },
  { id: 'spotify', hosts: ['open.spotify.com'] },
  { id: 'youtube', hosts: ['music.youtube.com'] },
  { id: 'youtubeMain', hosts: ['www.youtube.com', 'youtube.com', 'm.youtube.com'] },
  { id: 'soundcloud', hosts: ['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com'] },
  { id: 'apple', hosts: ['music.apple.com'] },
  { id: 'deezer', hosts: ['www.deezer.com', 'deezer.com'] }
];

const sources = new Map(); // key: "tab:<tabId>"
let pinned = null;
let lock = null; // { key, until } — freeze auto-switching while the user interacts
let appWindowId = null;
let appMode = 'full';
let appPipOpen = false;
let dockPort = null;
let dockTabId = null;

const uiPorts = new Set();
let saveTimer = 0;

const ready = (async () => {
  try {
    const [session, local] = await Promise.all([
      chrome.storage.session.get([KEY_SOURCES, KEY_PIN]),
      chrome.storage.local.get([PREFS_KEY])
    ]);
    if (Array.isArray(session[KEY_SOURCES])) {
      for (const s of session[KEY_SOURCES]) {
        if (s && typeof s.key === 'string' && Number.isFinite(s.tabId)) sources.set(s.key, s);
      }
    }
    if (typeof session[KEY_PIN] === 'string') pinned = session[KEY_PIN];
    const mode = local[PREFS_KEY] && local[PREFS_KEY].mode;
    if (mode === 'full') appMode = 'full';
    else if (mode === 'compact' || mode === 'minimal') appMode = 'compact';
  } catch (err) {
    // A fresh profile can have no session storage yet; that is fine.
  }
})();

/* ------------------------------------------------------------------ */
/* Source registry                                                     */
/* ------------------------------------------------------------------ */

function siteForUrl(url) {
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  for (const site of SITES) {
    if (site.hosts.includes(host)) return site.id;
  }
  return null;
}

function str(value, max = 400) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function num(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeState(raw, tab) {
  const site = siteForUrl(tab.url || raw.url || '') || str(raw.site, 32);
  if (!site) return null;
  const duration = Math.max(0, num(raw.duration));
  return {
    key: `tab:${tab.id}`,
    tabId: tab.id,
    site,
    url: str(raw.url || tab.url, 2048),
    title: str(raw.title) || 'Unknown track',
    artist: str(raw.artist),
    album: str(raw.album),
    artwork: str(raw.artwork, 2048),
    duration,
    position: duration ? clamp(num(raw.position), 0, duration) : Math.max(0, num(raw.position)),
    paused: Boolean(raw.paused),
    volume: clamp(num(raw.volume, 1), 0, 1),
    muted: Boolean(raw.muted),
    canNext: Boolean(raw.canNext),
    canPrev: Boolean(raw.canPrev),
    canSeek: Boolean(raw.canSeek),
    canShuffle: Boolean(raw.canShuffle),
    canRepeat: Boolean(raw.canRepeat),
    shuffle: Boolean(raw.shuffle),
    repeat: Boolean(raw.repeat),
    hasMedia: Boolean(raw.hasMedia),
    lastActiveAt: 0,
    updatedAt: Date.now()
  };
}

function handleSourceState(message, sender) {
  if (!sender.tab || typeof sender.tab.id !== 'number') return;
  const state = normalizeState(message.state || {}, sender.tab);
  if (!state) return;

  const prev = sources.get(state.key);
  state.lastActiveAt = prev ? prev.lastActiveAt || 0 : Date.now();

  const startedPlaying = !state.paused && (!prev || prev.paused);
  const changedTrack = prev && !state.paused && !prev.paused && prev.title !== state.title;
  if (startedPlaying || changedTrack) state.lastActiveAt = Date.now();

  // Keep the interaction lock stable only while its source still exists.
  if (lock && lock.key !== state.key && Date.now() >= lock.until) lock = null;

  sources.set(state.key, state);
  persistSoon();
  broadcast();
}

function removeSource(tabId, site) {
  const key = `tab:${tabId}`;
  const existing = sources.get(key);
  if (!existing) return;
  if (site && existing.site !== site) return;
  sources.delete(key);
  if (pinned === key) pinned = null;
  if (lock && lock.key === key) lock = null;
  persistSoon();
  broadcast();
}

function activeSource() {
  if (!sources.size) return null;

  if (pinned) {
    const p = sources.get(pinned);
    if (p) return p;
    pinned = null;
    persistSoon();
  }

  if (lock && Date.now() < lock.until) {
    const held = sources.get(lock.key);
    if (held) return held;
  }

  const all = [...sources.values()];
  const playing = all.filter((s) => !s.paused);
  const pool = playing.length ? playing : all;
  return pool.reduce((best, s) => ((s.lastActiveAt || 0) > (best.lastActiveAt || 0) ? s : best));
}

function publicSource(s) {
  return {
    key: s.key,
    site: s.site,
    url: s.url,
    title: s.title,
    artist: s.artist,
    album: s.album,
    artwork: s.artwork,
    duration: s.duration,
    position: s.position,
    paused: s.paused,
    volume: s.volume,
    muted: s.muted,
    canNext: s.canNext,
    canPrev: s.canPrev,
    canSeek: s.canSeek,
    canShuffle: s.canShuffle,
    canRepeat: s.canRepeat,
    shuffle: s.shuffle,
    repeat: s.repeat,
    hasMedia: s.hasMedia,
    lastActiveAt: s.lastActiveAt,
    updatedAt: s.updatedAt
  };
}

function groupsFor(active) {
  const bySite = new Map();
  for (const s of sources.values()) {
    let group = bySite.get(s.site);
    if (!group) {
      group = { site: s.site, members: [], playing: 0 };
      bySite.set(s.site, group);
    }
    group.members.push(s);
    if (!s.paused) group.playing += 1;
  }
  const groups = [];
  for (const group of bySite.values()) {
    const rep =
      group.members.find((s) => active && s.key === active.key) ||
      group.members.filter((s) => !s.paused).sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0] ||
      group.members.slice().sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
    groups.push({
      site: group.site,
      key: rep.key,
      playing: group.playing,
      count: group.members.length,
      title: rep.title
    });
  }
  // Keep a stable, product-defined order (Yandex, Spotify, YouTube, ...).
  const order = SITES.map((s) => s.id);
  groups.sort((a, b) => order.indexOf(a.site) - order.indexOf(b.site));
  return groups;
}

function snapshot() {
  const active = activeSource();
  return {
    type: 'snapshot',
    now: Date.now(),
    pinned,
    activeKey: active ? active.key : null,
    active: active ? publicSource(active) : null,
    sources: [...sources.values()].map(publicSource),
    groups: groupsFor(active)
  };
}

function broadcast() {
  const payload = snapshot();
  for (const port of uiPorts) {
    try {
      port.postMessage(payload);
    } catch {
      uiPorts.delete(port);
    }
  }
  if (dockPort) {
    try {
      dockPort.postMessage(payload);
    } catch {
      dockPort = null;
    }
  }
}

function persistSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    chrome.storage.session
      .set({ [KEY_SOURCES]: [...sources.values()], [KEY_PIN]: pinned })
      .catch(() => {});
  }, 350);
}

/* ------------------------------------------------------------------ */
/* Commands to source tabs                                             */
/* ------------------------------------------------------------------ */

const COMMANDS = new Set(['playpause', 'next', 'prev', 'seek', 'volume', 'mute', 'shuffle', 'repeat']);

async function injectTab(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['src/content/bridge.js'],
      world: 'MAIN'
    });
  } catch {
    // Some pages refuse injection; the isolated script below still tries.
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content/content.js'] });
    return true;
  } catch {
    return false;
  }
}

async function sendToSource(source, action, value) {
  if (!source) return false;
  if (!COMMANDS.has(action)) return false;

  lock = { key: source.key, until: Date.now() + 15000 };
  const current = sources.get(source.key);
  if (current) current.lastActiveAt = Date.now();

  const message = { t: 'cmd', action, value };
  try {
    await chrome.tabs.sendMessage(source.tabId, message);
  } catch {
    const injected = await injectTab(source.tabId);
    if (injected) {
      try {
        await chrome.tabs.sendMessage(source.tabId, message);
      } catch {
        removeSource(source.tabId);
      }
    } else {
      removeSource(source.tabId);
    }
  }
  broadcast();
  return true;
}

async function runCommand(action, value) {
  await ready;
  return sendToSource(activeSource(), action, value);
}

async function cycleSource() {
  await ready;
  const list = [...sources.values()].sort((a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0));
  if (!list.length) return;
  const current = activeSource();
  const index = current ? list.findIndex((s) => s.key === current.key) : -1;
  const next = list[(index + 1) % list.length];
  pinned = next.key;
  persistSoon();
  broadcast();
}

/* ------------------------------------------------------------------ */
/* Dock window lifecycle                                               */
/* ------------------------------------------------------------------ */

async function getModeAndBounds() {
  const local = await chrome.storage.local.get([PREFS_KEY, BOUNDS_KEY]);
  const mode = local[PREFS_KEY] && local[PREFS_KEY].mode;
  if (mode === 'full') appMode = 'full';
  else if (mode === 'compact' || mode === 'minimal') appMode = 'compact';
  const bounds = (local[BOUNDS_KEY] && local[BOUNDS_KEY][appMode]) || null;
  const size = DEFAULT_SIZES[appMode] || DEFAULT_SIZES.full;
  return {
    width: size.width,
    height: size.height,
    left: bounds && Number.isFinite(bounds.left) ? bounds.left : undefined,
    top: bounds && Number.isFinite(bounds.top) ? bounds.top : undefined
  };
}

async function findDockWindow() {
  try {
    const wins = await chrome.windows.getAll({ populate: true });
    for (const win of wins) {
      // Only the dedicated popup window is safe to minimize/restore/close.
      // A player opened in a regular tab shares the user's browser window and
      // must never drag that window's lifecycle into Sona's.
      if (win.type !== 'popup') continue;
      for (const tab of win.tabs || []) {
        if (tab.url && tab.url.startsWith(PLAYER_URL)) return win.id;
      }
    }
  } catch {
    // Ignore; a new window will be created.
  }
  return null;
}

function postToDock(payload) {
  if (!dockPort) return false;
  try {
    dockPort.postMessage(payload);
    return true;
  } catch {
    dockPort = null;
    return false;
  }
}

async function ensureAppWindow() {
  if (appWindowId != null) return appWindowId;
  const found = await findDockWindow();
  if (found != null) appWindowId = found;
  return appWindowId;
}

async function openPlayer() {
  await ready;

  // The dock page knows whether a PiP window is open; let it decide between
  // focusing the PiP window and restoring itself.
  if (postToDock({ type: 'focus' })) return;

  if (appWindowId != null) {
    try {
      await chrome.windows.update(appWindowId, { state: 'normal', focused: true });
      postToDock({ type: 'focus' });
      return;
    } catch {
      appWindowId = null;
    }
  }

  const existing = await findDockWindow();
  if (existing != null) {
    appWindowId = existing;
    try {
      await chrome.windows.update(existing, { state: 'normal', focused: true });
    } catch {}
    return;
  }

  const bounds = await getModeAndBounds();
  try {
    const win = await chrome.windows.create({
      url: PLAYER_URL,
      type: 'popup',
      width: bounds.width,
      height: bounds.height,
      left: bounds.left,
      top: bounds.top,
      focused: true
    });
    appWindowId = win.id;
    // Linux window managers may ignore width/height on creation and inherit
    // the last window size; enforce the fixed dock size immediately.
    try {
      await chrome.windows.update(win.id, { width: bounds.width, height: bounds.height });
    } catch {}
  } catch {
    // Popup creation can fail on locked-down profiles; a tab is a graceful
    // fallback (PiP still works from it, it just will not be restored as a
    // small window next time).
    await chrome.tabs.create({ url: PLAYER_URL });
  }
}

async function closeDock(port) {
  const tabId = port && port.sender && port.sender.tab ? port.sender.tab.id : null;
  if (typeof tabId === 'number') {
    try {
      await chrome.tabs.remove(tabId);
      return;
    } catch {}
  }
  const winId = await ensureAppWindow();
  if (winId == null) return;
  try {
    await chrome.windows.remove(winId);
  } catch {}
  appWindowId = null;
}

async function restoreDock() {
  const winId = await ensureAppWindow();
  if (winId != null) {
    try {
      await chrome.windows.update(winId, { state: 'normal', focused: true });
    } catch {}
    return;
  }
  // The fallback surface may be a regular tab (popup creation failed).
  if (dockTabId == null) return;
  try {
    const tab = await chrome.tabs.get(dockTabId);
    await chrome.tabs.update(dockTabId, { active: true });
    if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
  } catch {}
}

async function minimizeDock() {
  const winId = await ensureAppWindow();
  if (winId == null) return;
  try {
    await chrome.windows.update(winId, { state: 'minimized' });
  } catch {}
}

async function resizeDock(mode) {
  if (appPipOpen) return;
  const size = DEFAULT_SIZES[mode];
  if (!size) return;
  const winId = await ensureAppWindow();
  if (winId == null) return;
  try {
    const current = await chrome.windows.get(winId);
    const patch = { width: size.width, height: size.height };
    if (current.state === 'minimized') patch.state = 'normal';
    await chrome.windows.update(winId, patch);
  } catch {}
}

async function handlePipClosed() {
  appPipOpen = false;
  let winId = appWindowId;
  if (winId == null) winId = await findDockWindow();
  if (winId == null) return;
  try {
    const win = await chrome.windows.get(winId);
    if (win.type === 'popup' && win.state === 'minimized') {
      // PiP was the only visible surface; closing it ends the session.
      await chrome.windows.remove(winId);
      appWindowId = null;
    }
  } catch {
    appWindowId = null;
  }
}

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;

  if (message.t === 'source:state') {
    ready.then(() => {
      handleSourceState(message, sender);
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message.t === 'source:gone') {
    ready.then(() => {
      if (sender.tab && typeof sender.tab.id === 'number') removeSource(sender.tab.id, message.site);
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message.t === 'pip:closed') {
    ready.then(async () => {
      await handlePipClosed();
      sendResponse({ ok: true });
    });
    return true;
  }

  return undefined;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sona-ui') return;

  uiPorts.add(port);
  port.onDisconnect.addListener(() => {
    uiPorts.delete(port);
    if (port === dockPort) {
      dockPort = null;
      appPipOpen = false;
    }
  });

  port.onMessage.addListener((message) => {
    if (!message || typeof message !== 'object') return;
    ready.then(() => handleUiMessage(message, port));
  });

  ready.then(() => {
    try {
      port.postMessage(snapshot());
    } catch {}
  });
});

function handleUiMessage(message, port) {
  switch (message.t) {
    case 'ui:init': {
      if (message.surface === 'dock') {
        dockPort = port;
        const tab = port && port.sender && port.sender.tab;
        if (tab && typeof tab.id === 'number') dockTabId = tab.id;
        appPipOpen = Boolean(message.pip);
        if (message.mode) appMode = message.mode;
      }
      break;
    }
    case 'ui:command': {
      runCommand(message.action, message.value);
      break;
    }
    case 'ui:select': {
      if (typeof message.key === 'string' && sources.has(message.key)) {
        pinned = message.key;
      } else {
        pinned = null;
      }
      persistSoon();
      broadcast();
      break;
    }
    case 'ui:mode': {
      if (message.surface === 'dock' && message.mode) {
        appMode = message.mode;
        resizeDock(message.mode);
      }
      break;
    }
    case 'ui:pip': {
      if (message.open) appPipOpen = true;
      else appPipOpen = false;
      break;
    }
    case 'ui:restore': {
      restoreDock();
      break;
    }
    case 'ui:minimize': {
      minimizeDock();
      break;
    }
    case 'ui:close-dock': {
      closeDock(port);
      break;
    }
    case 'ui:open-shortcuts': {
      chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }).catch(() => {
        postToDock({ type: 'toast', message: 'Open chrome://extensions/shortcuts to edit shortcuts.' });
      });
      break;
    }
    case 'ui:inject': {
      injectOpenTabs();
      break;
    }
    default:
      break;
  }
}

chrome.action.onClicked.addListener(() => {
  injectOpenTabs();
  openPlayer();
});

chrome.commands.onCommand.addListener((command) => {
  if (command === 'toggle-player') {
    injectOpenTabs();
    openPlayer();
  } else if (command === 'toggle-playback') {
    runCommand('playpause');
  } else if (command === 'next-source') {
    cycleSource();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  ready.then(() => removeSource(tabId));
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // Same-document navigation (SPA route changes) must not flicker the source;
  // a real page load is cleaned up here and the fresh content script reports
  // again as soon as it is ready.
  if (changeInfo.status === 'loading') {
    ready.then(() => removeSource(tabId));
  }
});

chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId === appWindowId) {
    appWindowId = null;
    appPipOpen = false;
  }
});

chrome.windows.onBoundsChanged.addListener(async (win) => {
  await ready;
  if (win.id !== appWindowId) return;
  if (win.state !== 'normal') return;
  const bounds = { left: win.left, top: win.top };
  try {
    const local = await chrome.storage.local.get([BOUNDS_KEY]);
    const all = local[BOUNDS_KEY] || {};
    all[appMode] = bounds;
    await chrome.storage.local.set({ [BOUNDS_KEY]: all });
  } catch {}
});

chrome.runtime.onInstalled.addListener(() => {
  injectOpenTabs();
});

async function injectOpenTabs() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }
  for (const tab of tabs) {
    if (typeof tab.id !== 'number' || !tab.url) continue;
    if (!siteForUrl(tab.url)) continue;
    injectTab(tab.id);
  }
}

