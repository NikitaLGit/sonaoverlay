# Sona — floating music player for Chrome

An always-on-top music controller for the browser. Sona reads what is playing in
Yandex Music, Spotify, YouTube Music, YouTube, SoundCloud, Apple Music or Deezer,
and keeps working while you live in another application.

![Sona design reference](sona_ui_showcase.png)

## What it does

- **Always-on-top player** via the Document Picture-in-Picture API (Chrome/Edge
  116+). The PiP window floats above normal application windows, survives tab and
  application switches, and never closes on focus loss or outside clicks.
- **Two fixed-size layouts**: full (large artwork, progress, transport, volume,
  source selector) and compact (small artwork, title, transport, volume).
  Switch with the chevron, `1`/`2`, or Settings. Sizes are not stored: the
  window opens and switches at the fixed size for the mode.
- **Smart source selection**: follows the source that is playing; if several are
  playing, the most recently activated wins. Manually selecting a source pins it.
  Commands freeze auto-switching for 15 seconds so the player never jumps while
  you are interacting.
- **Dynamic background**: extracts a palette from the current artwork, animates
  the ambient glow between tracks, and can be disabled in Settings.
- **Playback control while unfocused**: commands travel player → service worker
  → source tab, so the player does not need focus to work.
- **Persistence**: layout, dynamic-background setting and the dock window
  position per layout. Window sizes are fixed and intentionally not restored.
- **Runtime capability handling**: without Document PiP the dock window still
  works and Settings explains exactly what is unavailable.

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

- Click the Sona toolbar icon. A small dock window opens (the player is usable
  immediately, but a normal window does not float).
- Click the **pin** button in the dock to open the always-on-top window.
  Chrome requires this click because Document Picture-in-Picture needs a user
  gesture in the opener page. This is the only extra click compared with a
  native player.
- Close the floating window with its **X** (or `Esc`). Closing the floating
  window ends the session, because the dock window is kept minimized as the
  PiP opener. Reopen from the toolbar icon.
- The toolbar icon focuses an existing player or PiP window instead of creating
  duplicates.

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

A Manifest V3 service worker owns the source registry and window lifecycle.
Content scripts (plus a MAIN-world MediaSession bridge) report each music tab's
state and execute commands. The dock is a dedicated extension page. Clicking the
pin opens Document PiP and hosts a real `chrome-extension://` player page inside
an iframe, so the floating player has full extension APIs, its own timers and
direct access to the worker. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for
the message protocol, lifecycle, capability matrix, and the Tauri/Electron
evaluation.

## Limitations (extension-only)

- Document PiP exists in Chromium browsers; check at runtime. Chrome 116+ is the
  supported floor. Safari/Firefox do not provide the same API surface today.
- A PiP window cannot outlive its opener document and cannot be positioned via
  the web API. Sona keeps a minimized dock page as the opener and lets Chrome
  own PiP placement (Chrome remembers it per origin in practice). The dock
  window position is persisted; its size is fixed.
- PiP requires a user gesture; the toolbar icon opens the dock, the pin opens the
  floating window.
- The PiP window is clamped to browser-defined sizes in some environments. The
  compact layout also covers clamped PiP sizes down to 420×213 content.
- Site DOMs change. Metadata is resilient through MediaSession; next/prev may
  need selector maintenance. Volume relies on the media element and may not
  match sites that mix audio through Web Audio.
- Window sizes are fixed: the dock and PiP are sized at open and on every mode
  switch (full 620×420 content, compact 560×176 content). Chrome has no
  `resizable: false` for extension windows, so a manual edge drag is still
  possible; it is not persisted and the next mode switch restores the fixed
  size. Only the dock position is stored.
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
  (560×176, or 620×420 for full). The demo also accepts `?dynamic=off`.
- `tools/make_icons.py` regenerates the toolbar PNGs (pure Python, no Pillow).
- Static checks: load the extension from `chrome://extensions`; manifest and
  script syntax are plain browser code.

## Verification performed

End-to-end in Chromium-Gost 132 (Astra Linux, Xvfb + fly-wm, extension loaded
unpacked):

- service worker registration, dock open and focus path without duplicates;
- dock full 620×420, compact 560×176; every mode switch applies the fixed size;
- Document PiP opened from a trusted click: content 620×420, window 630×464;
  switching inside the PiP to compact gives content 560×176, window 570×220;
  switching back restores 630×464. A manual edge drag is possible; it is not
  persisted and the next switch restores the fixed size;
- a stored legacy `mode:"minimal"` migrates to compact 560×176; Settings shows
  two layouts; no source badge exists under the title;
- playback/source relay was verified in earlier Chromium 157 headless runs
  (metadata, play/pause, next, seek, volume, PiP control).

The visual layouts were rendered from `dev/preview.html` at 620×420 and 560×176
with a demo track; the source badge is absent.

## Layout

```
manifest.json
src/
  background.js          MV3 service worker: sources, windows, commands
  content/
    bridge.js            MAIN-world MediaSession mirror
    content.js           isolated controller for supported sites
  pages/
    player.html/.css/.js the dock and PiP player surface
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
