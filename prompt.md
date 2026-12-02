## 11. Persistent Floating Window — Always-on-Top Mode

This is a CORE PRODUCT REQUIREMENT, not an optional feature.

The application must support a persistent floating music player that remains visible above other applications and browser windows.

The user must be able to listen to music and control playback while working in completely different applications, including IDEs, terminals, games, file managers, and other desktop software.

### Always-on-Top Requirements

- The player must remain visible when the user switches between browser tabs.
- The player must remain visible when the user switches to other desktop applications.
- The player must NOT automatically close when it loses focus.
- Clicking outside the player must not close it.
- The player must remain available while the user works in other windows.
- The player must support dragging to any convenient screen position.
- Remember the last window position and size whenever technically possible.
- Provide a dedicated close button.
- Provide a minimize/collapse button.
- Support restoring the player from the browser extension icon.

### Technical Implementation

Investigate and implement Chrome/Chromium Document Picture-in-Picture API as the primary mechanism for the floating window.

Important:
- Do not use a standard Chrome extension popup as the persistent player.
- The floating player must contain arbitrary HTML, CSS, React components, and interactive controls.
- The PiP window must communicate with the background service worker and media manager.
- Playback must continue working independently of which application currently has focus.
- Handle PiP window lifecycle and reconnection correctly.

Document Picture-in-Picture has browser-specific limitations:
- The PiP window cannot outlive its opener document.
- It generally requires a user gesture to open.
- Its position cannot be directly controlled through the web API.
- Browser support must be checked at runtime.

Design the architecture so that the persistent player can be hosted by a dedicated extension page rather than a temporary popup.

### Alternative Desktop Window Architecture

If Document Picture-in-Picture cannot satisfy the full requirements, evaluate a companion desktop application using:

- Tauri
- Electron

The desktop application should provide a native always-on-top window and communicate with the browser extension through a secure messaging interface.

Do not silently substitute a normal browser popup for an always-on-top window.

Clearly document what can and cannot be achieved with an extension alone.

### Three Display Modes

Implement three visual modes:

1. Full Player:
   - Large album artwork.
   - Track title and artist.
   - Playback progress.
   - Full playback controls.
   - Volume slider.
   - Media source selector.

2. Compact Player:
   - Smaller artwork.
   - Track title and artist.
   - Play/Pause.
   - Previous/Next.
   - Volume control.

3. Minimal Player:
   - Very small floating control bar.
   - Play/Pause.
   - Previous/Next.
   - Small artwork.
   - Optional track title.

Allow switching between modes without closing the floating window.

### Additional Smart Features

**Dynamic Background**
- Extract dominant colors from the current album artwork.
- Adapt the player background and ambient glow.
- Animate color transitions smoothly when tracks change.
- Provide an option to disable this effect.

**Smart Source**
- Automatically select the currently playing source when opening the player.
- If multiple sources are playing, prioritize the most recently active source.
- Allow manual source selection.
- Do not unexpectedly switch sources while the user is interacting with the player.

**Quick Switch**
- Add configurable keyboard shortcuts.
- Open or restore the floating player.
- Switch between detected media sources.
- Play/Pause the currently selected source.

### Persistence

Save:
- Selected display mode.
- Window size where supported.
- Last known position where supported.
- User preferences.
- Dynamic background settings.
- Keyboard shortcut preferences.

The floating player should restore its previous state whenever possible after browser restarts.

### Acceptance Criteria

The feature is considered complete only when:

1. The player can be opened from the extension icon.
2. The user can switch to another application without closing the player.
3. The player remains above other normal application windows.
4. Playback controls work while another application has focus.
5. The user can change between all three display modes.
6. The player can be closed and reopened without losing preferences.
7. Unsupported browser capabilities are handled gracefully.
