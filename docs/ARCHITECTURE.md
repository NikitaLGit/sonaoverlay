# Sona architecture, limits, and desktop companion evaluation

## Problem shape

The product requirement is a music player that stays visible above other
applications, controls playback in browser sources, and never closes because the
user clicked elsewhere or switched windows. The only always-on-top surface
available to a Chrome extension is the Document Picture-in-Picture (Document
PiP) window. Everything else is designed around that fact:

1. Document PiP requires a user gesture.
2. A PiP window cannot outlive its opener document.
3. PiP position is not settable through the web API; size is requested at open
   time and can be clamped.
4. The PiP document is a fresh same-origin document, not an extension page.
5. An extension popup is explicitly not a persistent player: it closes on focus
   loss and would take the PiP window with it.

Decision: make the **toolbar popup the default surface** (`default_popup`), so a
click on the extension icon opens the player anchored under the icon, like a
normal extension panel. The popup is transient: it closes on focus loss and
therefore cannot host Document PiP. A header button moves the same page into a
**detached 620×540 window**, which is persistent and hosts Document PiP; the
reverse button in that window reopens the anchored popup with
`chrome.action.openPopup()` and closes the window. From PiP the same button
collapses the floating window, closes the detached window and brings the popup
back under the icon. Because the iframe URL is `chrome-extension://…`, the
floating player keeps full extension API access and its own unthrottled timers,
and talks to the service worker directly.

## Topology

```mermaid
flowchart LR
  subgraph Browser
    SW["Service worker<br/>source registry · smart source · surfaces"]
    POP["Toolbar popup (default)<br/>default_popup · 620×540 panel"]
    WIN["Detached window<br/>same page · fixed size · persistent"]
    PIP["Document PiP window<br/>about:blank"]
    IF["Player iframe<br/>chrome-extension page"]
    SRC["Music tab<br/>content script + MAIN bridge"]
  end
  ICON["Toolbar icon / commands"] --> POP
  ICON --> SW
  SW -->|open / focus| WIN
  POP -->|surface button| WIN
  WIN -->|surface button| POP
  WIN -->|requestWindow + iframe| PIP
  PIP --> IF
  IF <-->|port "sona-ui"| SW
  POP <-->|port "sona-ui"| SW
  WIN <-->|port "sona-ui"| SW
  SRC <-->|runtime messages| SW
  SW -->|tabs.sendMessage cmd| SRC
```

Playback is never rerouted through the player surfaces. The music tab owns the
audio; the service worker relays commands. Window focus is irrelevant.

## Components

### Service worker (`src/background.js`)

- Source registry keyed by tab (`tab:<id>`). Each state contains site, URL,
  title, artist, album, artwork, duration, position, paused, volume, muted,
  capability flags, shuffle/repeat state, `lastActiveAt`, `updatedAt`.
- Smart-source selection and per-source manual pin.
- Command relay to the owning tab, with content-script re-injection and stale
  source cleanup.
- Surface lifecycle: open/focus the toolbar popup (`chrome.action.openPopup`),
  create/focus the detached window, switch between them, restore, minimize,
  close, fixed sizes and a position per layout for the detached window.
- Persistence in `chrome.storage.session` (sources/pin, survives worker
  restarts and dies with the browser session) and `chrome.storage.local`
  (preferences, detached window positions).
- `default_popup` and three `chrome.commands` handlers.

### Content scripts

`src/content/bridge.js` (MAIN world):

- mirrors `navigator.mediaSession.metadata` and `playbackState` into the isolated world every 750 ms and on visibility changes;
- keeps a registry of the page's real media elements, including detached `new Audio()` objects that players such as Yandex Music and Spotify never attach to the DOM (a DOM query from the isolated world cannot see them). It hooks `HTMLMediaElement.play`/`load` and the `Audio` constructor at `document_start`, and scans the document plus same-origin frames;
- reports that element's `paused`/position/duration/volume state and executes `playpause`/`seek`/`volume`/`mute` on it, so transport works even when the audio element is not in the DOM.

`src/content/content.js` (isolated world):

- identifies the site from `location.hostname`;
- finds the active `<audio>`/`<video>` by a playing/currentSrc/duration score;
- merges MediaSession metadata with per-site DOM selectors;
- reports state on media events and a 1 s heartbeat;
- executes `playpause`/`next`/`prev`/`seek`/`volume`/`mute`/`shuffle`/`repeat`.
  Buttons first (including shadow-DOM traversal), synthetic site shortcuts
  second, media element for transport/seek/volume.

### Player surface (`src/pages/player.*`)

One page used in three roles, selected by `?surface=` (the toolbar popup is the
default because the manifest points `default_popup` at the page):

- **popup**: the anchored 620×540 toolbar panel. Full extension APIs, always the
  full layout; no window resize control and no pin (the popup cannot outlive
  focus). The surface button opens the detached window.
- **window**: a dedicated popup with fixed full/compact sizes; the surface button
  reopens the toolbar popup and closes the window.
- **PiP iframe** (`?surface=pip` or framed): same APIs, separate document and
  timers; the surface button closes PiP, closes the detached window and brings
  the popup back under the icon.

All connect to the worker with `chrome.runtime.connect({name:"sona-ui"})`,
receive snapshots, and send commands. The UI includes:

- two fixed layout modes driven by `body[data-mode]` (full and compact); the
  popup forces full and the compact layout (560×150 content) also absorbs
  Chrome-clamped PiP sizes down to 420×213;
- progress interpolation between snapshots, optimistic controls, and a 15 s
  guard against auto source switching during interaction;
- artwork palette extraction (fetch → `createImageBitmap` → 40×40 OffscreenCanvas
  → saturation-weighted buckets → 3 colors), with an `<img>` fallback decoder and
  a brand-neutral fallback palette;
- settings, source pills, and shortcut discovery via `chrome.commands.getAll()`.

### PiP hosting

```mermaid
sequenceDiagram
  participant U as User
  participant D as Detached window
  participant B as Service worker
  participant P as PiP window
  participant I as Player iframe
  U->>D: click pin (user gesture)
  D->>P: documentPictureInPicture.requestWindow(width,height)
  D->>P: append iframe(src=player.html?surface=pip)
  D->>B: port ui:pip {open:true}
  D->>B: port ui:minimize
  B->>D: windows.update(state=minimized)
  I->>B: port ui:init {surface:pip}
  B-->>I: snapshot
  U->>I: play/pause, seek, source select
  I->>B: ui:command / ui:select
  B->>Music tab: tabs.sendMessage cmd
  U->>I: return to popup
  I->>B: ui:surface {surface:"popup"}
  B->>D: close-pip
  B->>B: focus browser window + action.openPopup()
  B->>D: remove the detached window (popup stays)
  U->>I: close
  I->>P: postMessage {type:"close"}
  P->>D: message
  D->>P: window.close()
  P-->>D: pagehide
  D->>B: runtime pip:closed
  B->>D: remove minimized window (session ends)
```

Close semantics:

- Closing the detached window closes exactly one tab — the verified
  `player.html?surface=window` tab that asked. No code path calls
  `chrome.windows.remove`, so a close can never take the user's browser window
  (or its unrelated tabs) with it. The window closes because its only tab is
  removed.
- The toolbar popup closes itself with `window.close()`; it is a transient
  browser view with no tab. The worker never applies window operations to it.
- PiP is opened from the **detached window**, never from the popup: an action
  popup disappears on focus loss and would take PiP with it. Closing PiP via its
  X closes the minimized detached window (the session ends, as before).
- Switching popup → window creates/focuses the window and acknowledges the
  requesting popup, which then closes itself. Switching window → popup closes
  PiP first, focuses a normal browser window, calls `chrome.action.openPopup()`,
  then removes the window. A `switching` flag keeps the PiP close handler from
  ending the session mid-switch.
- The PiP surface button is the same "return" path: close PiP, reopen the
  anchored popup, drop the detached window.
- If `chrome.action.openPopup()` is unavailable or rejected, the reverse button
  keeps the detached window open (restoring it from PiP) and shows a toast to
  click the toolbar icon.

## Message protocol

Content → worker (`chrome.runtime.sendMessage`):

| Message | Payload | Purpose |
| --- | --- | --- |
| `source:state` | normalized player state | add/update a source |
| `source:gone` | `site` | tab unloaded |
| `pip:closed` | — | PiP pagehide, end minimized session |

Player port (`sona-ui`):

| Direction | Message | Purpose |
| --- | --- | --- |
| player → worker | `ui:init` | surface (`popup`/`window`/`pip`), mode, PiP state |
| player → worker | `ui:command` | playpause/next/prev/seek/volume/mute/shuffle/repeat |
| player → worker | `ui:select` | pin a source (`null` = auto) |
| player → worker | `ui:mode` | layout change (resizes the detached window) |
| player → worker | `ui:surface` | popup → window, or window/PiP → popup |
| player → worker | `ui:pip` | floating window opened/closed |
| player → worker | `ui:restore` | bring the detached window back |
| player → worker | `ui:minimize` | minimize the detached window |
| player → worker | `ui:close-dock` | close the detached window |
| player → worker | `ui:open-shortcuts` | open `chrome://extensions/shortcuts` |
| player → worker | `ui:inject` | scan open tabs and inject content scripts |
| worker → player | `snapshot` | full registry, groups, active source |
| worker → player | `focus` | focus request (toolbar/command) |
| worker → player | `surface-opened` | popup may close itself after the window opens |
| worker → player | `toast` | user-visible error |

Worker → content script: `{ t: "cmd", action, value }`.

PiP iframe → player page (`window.postMessage`): `{__sona:true,type:"close"}` and
`{__sona:true,type:"resize",width,height}`.

## Smart source

1. A manually selected source (`pinned`) wins while it exists. If it disappears,
   the pin is cleared.
2. A command or explicit selection freezes auto-selection for 15 seconds
   (`lock`), so incoming states from other tabs cannot steal the player while the
   user is interacting.
3. Otherwise, among sources where `paused === false`, choose the highest
   `lastActiveAt`; if nothing plays, choose the highest `lastActiveAt` overall.
4. `lastActiveAt` updates when a source starts playing, changes track while
   playing, or receives a command.

The source strip groups tabs by site and shows the representative tab, playing
count and title. Selecting a group pins that tab's source.

## Persistence

| Key | Store | Contents |
| --- | --- | --- |
| `sona.prefs` | local | `mode`, `dynamicBackground` |
| `sona.bounds` | local | detached window position per layout |
| `sources`, `pinned` | session | live registry and pin, survive worker restarts |

The detached window position is captured from `chrome.windows.onBoundsChanged`
while that window is normal. Sizes are fixed (full 620×540, compact 560×150
content) and are applied at creation and on every mode switch; saved sizes are
ignored. The toolbar popup is positioned by the browser under the extension icon
and has no stored coordinates.

`requestWindow({width,height})` receives the fixed content size for the active
layout; Chrome may clamp it. PiP placement is Chrome's responsibility; there is
no API to read or set x/y. Preferences and window positions survive browser
restarts; a PiP window cannot, so the next toolbar click reopens the popup and
the saved state is applied.

## Extension-only capability matrix

| Requirement | Extension + Document PiP | Notes |
| --- | --- | --- |
| Opened from extension icon | Yes | anchored toolbar popup opens instantly; PiP needs one explicit pin click in the detached window |
| Visible across browser tabs | Yes | PiP is a separate top-level window |
| Visible over other applications | Yes | always-on-top PiP |
| Survives focus loss / outside click | Yes | the popup dismisses (normal for a panel); PiP and the detached window do not |
| Playback controls while unfocused | Yes | commands relayed by the worker; verified |
| Two fixed layouts without closing | Yes | CSS layouts; the detached window resizes; PiP reflows; the popup uses full |
| Detach into a separate window | Yes | surface button; the reverse button reopens the anchored popup |
| Drag to a screen position | Yes, by the user | Chrome owns the PiP frame; no web API |
| Remember window position | Detached window yes; PiP/popup no | PiP x/y not exposed; the popup is anchored by Chrome |
| Fixed window size | Yes at open/switch | The detached window and PiP are resized to the mode size; manual OS resize is not persisted |
| Close and reopen, keep preferences | Yes | local storage |
| Arbitrary HTML/CSS/JS in the floating window | Yes | real extension page in an iframe |
| PiP ↔ background communication | Yes | direct port from the iframe |
| Runtime capability handling | Yes | popup/window fallback + Settings explanation |
| One click from icon to always-on-top | No | The popup opens in one click; Document PiP requires opening the window and clicking the pin |
| Works outside Chromium | No | API availability is checked at runtime |

## What a desktop companion would add

If a future requirement needs native window placement, one-click always-on-top,
OS media-key capture, or non-Chromium browsers, a companion app is the correct
next step. The extension cannot satisfy those while remaining extension-only.

### Evaluation

| Criterion | Tauri | Electron |
| --- | --- | --- |
| Binary size / memory | Small; uses the OS webview | Large; bundles Chromium |
| UI consistency | Platform webview differences (WebView2, WKWebView, WebKitGTK) | Same Chromium everywhere |
| Always-on-top, frameless, position, size | Native APIs, exact | Native APIs, exact |
| Global shortcuts / media keys | Native plugins | Native modules |
| Tray, startup, autostart | Native | Native |
| Development cost | Rust toolchain + per-platform packaging | JavaScript + electron-builder; fastest path |
| Security surface | Small native surface + webview | Larger Chromium surface |
| Media control | Same browser IPC bridge | Same browser IPC bridge |

Recommendation: **Tauri** if the companion is pursued, for footprint and native
window control; Electron only if a single Chromium renderer and minimal
platform-specific testing outweigh distribution size.

### Companion architecture (not implemented in this repository)

```mermaid
flowchart LR
  EXT["Chrome extension<br/>source registry + commands"]
  HOST["Native messaging host<br/>(Tauri sidecar)"]
  APP["Tauri app<br/>always-on-top player window"]
  HOST <-->|stdin/stdout JSON lines| APP
  EXT <-->|chrome.runtime.connectNative| HOST
```

- Register a native messaging host per platform. The extension connects with
  `chrome.runtime.connectNative(hostName)`; messages are newline-delimited JSON.
- Messages: `hello` (protocol version), `state` (track, artwork, playing,
  capabilities), `command` (allowlisted action + value), `prefs` (layout,
  dynamic background), `ping`/`pong`.
- The native app owns the always-on-top frameless window, position/size
  persistence, tray, autostart and global/media-key shortcuts. It receives
  artwork URLs and can fetch/cache them natively, avoiding CORS.
- The extension remains the source of truth for source state and control; the
  native window never executes arbitrary input. Allowlist the same command set
  the PiP UI uses (`playpause`, `next`, `prev`, `seek`, `volume`, `mute`,
  `shuffle`, `repeat`, `select`).
- Use native messaging rather than a listening localhost socket. If a socket is
  unavoidable, bind `127.0.0.1` only, require a per-launch token, validate the
  `Origin`, and never expose command execution beyond the allowlist.
- Reuse the player's HTML/CSS/JS with a transport shim: the current `player.js`
  talks only through the `sona-ui` port; a native adapter can expose the same
  snapshot/command protocol over the bridge.

This companion was **not** implemented: Document PiP satisfies the acceptance
criteria on current Chromium, and a signed native host adds packaging,
distribution and update costs. The evaluation above is the decision record for
the alternative path.

## Failure handling

- No Document PiP: the toolbar popup and detached window are still functional
  players; float controls are hidden, and Settings states that this window will
  not stay above other apps.
- `requestWindow` rejected (no activation / window limit): a toast instructs the
  user to click the pin directly; no partial window is left behind.
- `chrome.action.openPopup()` rejected: the reverse button keeps the detached
  window open and tells the user to click the toolbar icon.
- Service worker restart: sources/pin are reloaded from session storage; player
  ports reconnect and resend `ui:init`. The detached window and PiP references
  are recovered from window state where possible. A closed PiP report only
  closes the tracked **detached window**, never a user window.
- Content script missing after an extension update: the worker re-injects the
  bridge and controller before retrying a command.
- Stale source tab: `tabs.sendMessage` failure removes the source and the smart
  source falls back to another playing tab.
- Artwork fetch blocked (CORS/CSP): the blurred artwork layer and the neutral
  brand palette are used; the player keeps working.
- Missing `/src/pages/player.html` iframe load: the PiP window shows a fallback
  message rather than a blank frame.

## Testing evidence and residual risk

Verified in Chromium 157 (headless, unpacked extension) with a real content
script on a locally mapped `https://music.youtube.com` page:

- source registry and metadata/state reporting from the MediaSession bridge;
- play/pause, next via synthetic site shortcut, seek and volume reaching the
  media element from the player UI;
- toolbar `default_popup` opening at 620×540, pop-out to the fixed-size detached
  window, and return to the anchored popup via `chrome.action.openPopup()`
  (verified in Chromium 158/Windows); the transient popup closes itself once the
  window is ready; reopen without duplicates, close via X;
- Document PiP opened by a trusted click, iframe APIs working (source selection
  inside PiP updated the worker; play/pause inside PiP stopped the real media
  element); PiP close from a popup ended the minimized session; two fixed modes
  (content 620×540 and 560×150, PiP windows 630×584 and 570×194), with a manual
  edge resize restored by the next mode switch;
- toolbar-open focus path and `chrome://extensions/shortcuts` navigation.

Residual risks:

- Site-specific button selectors are inherently brittle; metadata and media
  element control cover most breakage.
- Global shortcut registration on macOS may conflict with reserved combinations;
  users can rebind them in Chrome.
- Headless Chrome clamped the PiP window to 420×229; real desktop Chrome may
  honor the requested size. The responsive layouts cover both.
- Brave 158 ignores the `requestWindow` width/height and opens Document PiP at
  the opener's size (1200×800). The player snaps to the fixed layout size on the
  first click inside the floating window, using that click's activation.
- Sites that play through Web Audio without reflecting volume on the media
  element may report an unchanged volume after a slider move.
- Chrome's PiP "back to tab" affordance can restore the minimized detached window
  while PiP is open; both surfaces then work and stay in sync. Closing PiP from
  the window is explicit; the window is not auto-hidden again to avoid fighting
  the user.
