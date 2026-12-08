# Sona — floating music player for Chrome

An always-on-top music controller for the browser. Sona reads what is playing in
Yandex Music, Spotify, YouTube Music, YouTube, SoundCloud, Apple Music or Deezer,
and keeps working while you live in another application.

![Sona design reference](sona_ui_showcase.png)

## What it does

- **Three ways to show the player**: a toolbar popup anchored under the
  extension icon (the default), a dedicated 620×540 window, and an always-on-top
  window via the Document Picture-in-Picture API (Chrome/Edge 116+). The surface
  button in the header moves the player from the popup into the window, and back
  to the popup under the icon.
- **Two fixed-size layouts** for the detached window: full (large artwork,
  progress, transport, volume, source selector) and compact (small artwork,
  title, transport, volume). Switch with the chevron, `1`/`2`, or Settings.
  Sizes are not stored: the window opens and switches at the fixed size for the
  mode. The toolbar popup always uses the full 620×540 layout; its small size
  leaves no room for a window resize control.
- **Smart source selection**: follows the source that is playing; if several are
  playing, the most recently activated wins. Manually selecting a source pins it.
  Commands freeze auto-switching for 15 seconds so the player never jumps while
  you are interacting.
- **Dynamic background**: extracts a palette from the current artwork, animates
  the ambient glow between tracks, and can be disabled in Settings.
- **Playback control while unfocused**: commands travel player → service worker
  → source tab, so the player does not need focus to work.
- **Persistence**: layout, dynamic-background setting and the detached window
  position per layout. The toolbar popup is positioned by the browser under the
  extension icon and needs no stored coordinates.
- **Runtime capability handling**: without Document PiP the popup and window
  still work and Settings explains exactly what is unavailable.

## Install

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. **Load unpacked** and select this directory.
4. Open tabs are re-attached automatically (install/update triggers a scan, and
   a failed command re-injects the content script). Reload an already-playing
   tab only if its player created a detached audio element before the extension
   was installed.

No build step and no npm dependencies.

## Use

- Click the Sona toolbar icon. A 620×540 popup opens **anchored under the icon**,
  like a regular extension panel, and immediately shows what is playing. Click
  outside it to dismiss it; clicking the icon again reopens it.
- Click the **surface** button in the header (the square with an arrow) to move
  the player into the dedicated 620×540 window. The popup closes itself once the
  window is ready.
- In the detached window the same button becomes a panel icon: it closes the
  window and reopens the popup in its usual place under the extension icon.
- Click the **pin** button in the detached window to open the always-on-top
  window. Chrome requires this click because Document Picture-in-Picture needs a
  user gesture in the opener page. The popup cannot host PiP (it disappears when
  it loses focus), so the pin lives in the detached window.
- Close the floating window with its **X** (or `Esc`). Closing PiP ends the
  detached window session as before; reopen the popup from the toolbar icon.
- The surface button inside PiP collapses the floating window, closes the
  detached window and brings the popup back under the icon.
- `Alt+Shift+P` opens the same popup via `chrome.action.openPopup()`; on
  browsers without that API it focuses or creates the detached window.

### Keyboard

Chrome commands (rebind at `chrome://extensions/shortcuts`):

| Shortcut | Action |
| --- | --- |
| `Alt+Shift+P` | Open or restore the player |
| `Alt+Shift+Space` | Play / pause the active source |
| `Alt+Shift+N` | Switch to the next detected source |

While the player has focus: `Space` play/pause, `←`/`→` seek 5 s, `↑`/`↓`
volume, `M` mute, `1`/`2` layouts, `Esc` close settings or the floating
window. Global media keys are not exposed by `chrome.commands`; a desktop
companion would be needed for true media-key capture outside Chrome.

## Supported sources

| Site | Metadata | Play/pause | Next/prev | Seek | Volume |
| --- | --- | --- | --- | --- | --- |
| Yandex Music | MediaSession + DOM | media element | site button / `Ctrl+→` `Ctrl+←` | yes | media element |
| Spotify Web | MediaSession + DOM | media element | site button / `Ctrl+→` `Ctrl+←` | yes | media element |
| YouTube Music | MediaSession + DOM | media element | `#next-button` / `Shift+N` `Shift+P` | yes | media element |
| YouTube | MediaSession + DOM | media element | player button / `Shift+N` `Shift+P` | yes | media element |
| SoundCloud | MediaSession + DOM | media element | site button / `Shift+→` `Shift+←` | yes | media element |
| Apple Music | MediaSession + DOM | media element | site button / `⌘/Ctrl+→` | yes | media element |
| Deezer | MediaSession + DOM | media element | site button / `Ctrl+→` `Ctrl+←` | yes | media element |

Artist, title and artwork prefer `navigator.mediaSession.metadata` (read through
a MAIN-world bridge) and fall back to per-site DOM selectors. Transport uses the
site's own buttons where possible, synthetic site shortcuts next, and the actual
HTMLMediaElement for play/pause, seek and volume. The bridge keeps a registry of
the page's media elements, including detached `new Audio()` objects that are not
in the DOM, so transport and progress work on those players too.

## Architecture in one paragraph

A Manifest V3 service worker owns the source registry and surface lifecycle.
Content scripts (plus a MAIN-world MediaSession bridge) report each music tab's
state and execute commands. The player is a dedicated extension page used as
`default_popup` (anchored under the toolbar icon), as a detached 620×540 window,
and inside Document PiP. The surface button moves the page between the popup and
the window; the reverse button reopens the popup through
`chrome.action.openPopup()`. Clicking the pin in the detached window opens
Document PiP and hosts a real `chrome-extension://` player page inside an iframe,
so the floating player has full extension APIs, its own timers and direct access
to the worker. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the message
protocol, lifecycle, capability matrix, and the Tauri/Electron evaluation.

## Limitations (extension-only)

- Document PiP exists in Chromium browsers; check at runtime. Chrome 116+ is the
  supported floor. Safari/Firefox do not provide the same API surface today.
- A PiP window cannot outlive its opener document and cannot be positioned via
  the web API. Sona uses the detached window as the PiP opener (the toolbar
  popup would disappear on focus loss and take PiP with it) and lets Chrome own
  PiP placement (Chrome remembers it per origin in practice). The detached
  window position is persisted; its size is fixed.
- PiP requires a user gesture; the pin in the detached window opens the floating
  window. The anchored toolbar popup intentionally has no pin.
- The toolbar popup is fixed at 620×540 because Chrome sizes an action popup from
  its content (and clamps it to 800×600). It always uses the full layout.
- The PiP window is clamped to browser-defined sizes in some environments. The
  compact layout also covers clamped PiP sizes down to 420×213 content.
- Site DOMs change. Metadata is resilient through MediaSession; next/prev may
  need selector maintenance. Volume relies on the media element and may not
  match sites that mix audio through Web Audio.
- Window sizes are fixed: the detached window and PiP are sized at open and on
  every mode switch (full 620×540 content, compact 560×150 content). Chrome has
  no `resizable: false` for extension windows, so a manual edge drag is still
  possible; it is not persisted and the next mode switch restores the fixed
  size. Only the detached window position is stored.
- `chrome.action.openPopup()` is used to return from the window to the anchored
  popup; it is available in Chrome 127+. On older Chromium the reverse button
  keeps the window open and asks the user to click the toolbar icon.
- After installing/updating the extension, existing tabs recover on the first
  command or tab scan; a page reload is only needed when a player created its
  detached audio element before the extension was installed.

The full capability matrix and the path to a native companion are in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Development

There is no build step.

- `dev/preview.html` is a development harness that mocks the extension APIs and
  renders the real player UI with demo tracks. Serve the repository root and open
  `/dev/preview.html`; use `?mode=compact` and size the viewport accordingly
  (560×150, or 620×540 for full), or `?surface=popup` for the anchored toolbar
  popup panel. The demo also accepts `?dynamic=off`.
- `tools/make_icons.py` regenerates the toolbar PNGs (pure Python, no Pillow).
- Static checks: load the extension from `chrome://extensions`; manifest and
  script syntax are plain browser code.

## Verification performed

End-to-end in Chromium-Gost 132 (Astra Linux, Xvfb + fly-wm, extension loaded
unpacked):

- service worker registration, player open and focus path without duplicates;
- detached window full 620×540, compact 560×150; every mode switch applies the fixed size;
- Document PiP opened from a trusted click: content 620×540, window 630×584;
  switching inside the PiP to compact gives content 560×150, window 570×194;
  switching back restores 630×584. A manual edge drag is possible; it is not
  persisted and the next switch restores the fixed size;
- a stored legacy `mode:"minimal"` migrates to compact 560×150; Settings shows
  two layouts; the active source is shown by the highlighted chip in the header;
- playback/source relay was verified in earlier Chromium 157 headless runs
  (metadata, play/pause, next, seek, volume, PiP control).
- Chromium 158 (Brave, Windows, unpacked) with real YouTube media: player open,
  full/compact switch and fixed sizes, play/pause, next, seek, volume, mute,
  switching between YouTube and YouTube Music source chips, Settings and close.
- Site adapters re-checked against the 2026 player DOMs: Spotify (shuffle via
  aria-label), Apple Music (Svelte player controls, MediaSession artwork) and
  Deezer (data-testid transport); SoundCloud's playbackSoundBadge/playControls
  are intact. Idle tabs no longer report their document title as a track.
- Chromium 158 (Brave, Windows, unpacked), surface switching: the toolbar
  `default_popup` opens a 620×540 panel under the extension icon; its header
  button opens the detached 620×540 window and the transient popup closes; the
  reverse button in that window reopens the anchored popup (via
  `chrome.action.openPopup()`) and closes the window. From PiP, the header button
  closes the floating window and returns to the anchored popup. `window.close()`
  in the popup closes only the popup; the detached window keeps the full/compact
  switch, volume and pin controls.

The visual layouts were rendered from `dev/preview.html` at 620×540 and 560×150
with a demo track. `new_sona_ui_showcase.png` is the design reference for the
current full player and compact capsule.

## Layout

```
manifest.json
src/
  background.js          MV3 service worker: sources, windows, commands
  content/
    bridge.js            MAIN-world MediaSession mirror
    content.js           isolated controller for supported sites
  pages/
    player.html/.css/.js the player page (toolbar popup, detached window and PiP)
  icons/                 generated toolbar icons
dev/preview.html         extension-API mock for UI development
docs/ARCHITECTURE.md     protocol, lifecycle, limits, desktop evaluation
tools/make_icons.py      icon generator
```

## Privacy

Sona has no server, analytics or remote configuration. The only network requests
are artwork fetches from the source's own CDN (covered by host permissions) and
the sites whose media you control. Preferences and source state stay in
`chrome.storage`.
