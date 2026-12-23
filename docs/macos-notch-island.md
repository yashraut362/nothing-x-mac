# macOS notch island

Notes for reviewing the `ui/first-pass` branch. They cover what changed, why, how
it was built and measured, and what's still open.

<p align="center">
  <img src="media/notch-island/island-morph.gif" width="810" alt="The island opening from the notch into the glance and closing again">
</p>

## TL;DR

- On a Mac with a notch, the app can now live in the notch as one black shape
  that springs open into a **glance**, then into the **full** panel. The first
  launch asks whether to use it or stay in the menu bar.
- When nothing is happening, the app does no work. That holds even while the
  pointer moves across the top of the screen. CPU at rest measured 0.01%.
- Macs without a notch keep a tray-anchored panel. Windows behaves as before.
- Added: a picker for multiple paired devices, Smart Dial controls for the
  CMF Buds Pro 2, and device art for two more models.
- Fixed nine problems that were already on `main`. Some were reliability issues
  with the Bluetooth helper, and one meant a write could reach the wrong device.
  See [Fixes to existing behaviour](#fixes-to-existing-behaviour).
- No new network access, no new permissions and no new runtime dependencies
  other than `block2`, which is already part of the `objc2` family Tauri uses.

The screenshots below were rendered from this branch's UI code with simulated
device data (CMF Buds Pro 2, L 86%, R 79%, case 64%). For the old menu bar
popover, see the [existing demo](media/demo.gif).

---

## The three states

| Compact | Glance | Full |
|---|---|---|
| ![Compact](media/notch-island/compact.png) | ![Glance](media/notch-island/glance.png) | ![Full](media/notch-island/full.png) |
| Sits around the notch. The buds are on the left. A battery ring is on the right. | One click on the notch. Shows battery for each bud and the case. | A second click, or the menu bar icon. Everything: ANC, bass, devices, settings. |

**Compact**

- The battery ring shows the **lowest** earbud level. It turns red at 20% or less.
- A small dot next to the art shows the noise mode:
  - red with a soft glow for ANC
  - white for transparency
  - nothing when it's off
- The gap between the content and the notch is the same on both sides, so it
  reads as part of the hardware.

**Glance**

- The device row, nothing else.
- It closes on its own about 160 ms after the pointer leaves, so peeking costs
  nothing.

**Full**

- The full panel. It stays open until you click outside it, press Esc, switch
  apps or click the notch again.
- Losing focus while the pointer is on the island doesn't close it. Over a
  full-screen app, macOS brings that app forward to reveal its menu bar when the
  pointer nears the top edge, which is where the island's toolbar sits.

## Island or menu bar

| First launch | Menu bar | Quick Settings |
|---|---|---|
| ![First-launch question](media/notch-island/welcome.png) | ![Panel under the menu bar](media/notch-island/menubar.png) | ![Quick Settings with the choice](media/notch-island/settings.png) |

- The first launch on a notched Mac asks where the app should live. It waits for
  the Bluetooth prompt to be answered first, because the island would cover it.
- **Island** is everything described here. **Menu bar** leaves the notch alone
  and opens the same panel under the menu bar icon.
- Esc or a click elsewhere puts the question off until the island next opens.
- The choice is saved in the app's data folder and can be changed in Quick
  Settings, which opens even with no earbuds connected.
- Macs without a notch never see either.

## Interaction model

Opening needs a click. Hovering does nothing on purpose: the top edge of the
screen is a busy area (menu bar, tab strips, Mission Control), and a hover
trigger kept firing when the user didn't mean it.

```mermaid
stateDiagram-v2
    [*] --> Compact
    Compact --> Glance: click notch
    Glance --> Full: click
    Glance --> Compact: pointer leaves (160 ms)
    Full --> Compact: click notch · Esc · click outside · focus lost with pointer away
    Compact --> Full: menu bar icon
```

- The menu bar icon still works. It goes straight to Full.
- Hit-testing follows the shape, not the window. While compact, the window is
  click-through everywhere except the island itself. Tabs, menus and buttons
  under the (transparent) window keep working.

## Features

### My devices

![Device picker](media/notch-island/devices.png)

- The helper now publishes the list of connected Nothing/CMF devices. The full
  panel lists them, and you can switch the device you're controlling.
- Selection is validated in Rust against the published list. The web layer
  can't ask the helper to open a random address.

### CMF Buds Pro 2: Smart Dial

![Smart Dial controls](media/notch-island/smart-dial.png)

- Case dial actions for press, double press, triple press, press and hold, and
  rotate, plus the call buttons.
- Bass is labelled **Ultra Bass** for this model, as in the phone app.

### Unchanged screens, restyled

| Equalizer | Settings | Earbud controls |
|---|---|---|
| ![Equalizer](media/notch-island/equalizer.png) | ![Settings](media/notch-island/settings.png) | ![Controls](media/notch-island/controls.png) |

- Same features and protocol code as `main`. They're laid out for the wider
  island panel (464 pt), and the controls follow macOS focus and contrast
  conventions.
- The earbud controls shortcut moved into the toolbar on macOS. The author
  credit moved to Quick Settings.

### Icons

- The macOS panel uses icons redrawn after Nothing's phone app: solid, dotted
  and slashed arcs for the noise modes, dot patterns for gestures, dotted
  chevrons, and red level ticks for bass.
- They're original SVG paths in `web/ui/nothing-icons.js`, not files taken from
  the app. The module overrides SF Symbols by key, so anything it doesn't draw
  (Low Latency, equalizer presets, the buds) still uses the system symbol.
- Models with a Smart Dial show a square case with a dial. Others keep the
  generic case.
- Windows keeps its Fluent icons.

### Smaller additions

- Device art for **CMF Buds Pro 2** and **Nothing Ear (a)**.
- A disconnected state: "Connect your earbuds" with an **Open Bluetooth
  Settings** button, in place of an empty panel.

---

## Architecture

### Files

| Area | File | What it does |
|---|---|---|
| Window and idle logic | `src-tauri/src/island.rs` | Island modes, window sizing, hit rect, event monitors, display changes |
| AppKit glue | `src-tauri/src/platform/macos.rs` | Notch geometry and the hover sensor panel |
| Commands | `src-tauri/src/commands.rs` | `set_island_mode`, `set_island_hit`, `placement`, `set_placement`, `bridge_devices`, `bridge_select_device`, `open_bluetooth_settings` |
| Popover | `src-tauri/src/popover.rs` | Stores both glance and full heights; hands off to the island on notched Macs |
| Shape and motion | `web/ui/island.js`, `web/ui/spring.js` | Spring-driven shape, shared-element morph, click model |
| Island or menu bar | `web/ui/placement.js` | First-launch question and the Quick Settings row |
| Icons | `web/ui/nothing-icons.js` | macOS icon set, layered over the system symbols |
| Styles | `web/styles.notch.css` | Everything visual for the island and the no-notch panel |
| Devices | `web/ui/devices.js`, `web/platform/bluetooth-bridge.js` | Device list and selection |
| Helper | `native/mac/NXBridge.swift`, `ProBluetooth.swift` | Device list, address-bound writes, scan scheduling, clean exit |

### Window model

- There's one transparent, borderless window, centred on the notch.
- **While anything is animating, the window frame doesn't change.** Only the
  black shape inside it moves. Resizing an `NSWindow` every frame stutters and
  shows the window server's own interpolation, so the frame is set once before
  the animation and left alone.
- When the island opens, the window first grows to the panel's full size
  (e.g. 32 → 736 pt), then the shape animates inside it.
- After the island has been closed for 1.5 s, the window shrinks back to a
  **resting strip**: full width, header height only. A generation counter
  (`REST_TICKET`) cancels a pending shrink if the user opens it again first.

### Motion

- Springs are closed-form damped harmonic motion (`web/ui/spring.js`).
  Parameters use the same response/damping terms as SwiftUI, so they're easy
  to tune.

  | Transition | Response | Damping | Feel |
  |---|---|---|---|
  | Open (compact → glance) | 0.42 s | 0.80 | Slight overshoot |
  | Close (→ compact) | 0.45 s | 1.00 | Critically damped, no bounce |
  | Resize (glance ↔ full) | 0.36 s | 0.86 | Quick, nearly settled |

- Interrupting a spring keeps its velocity. Clicking mid-animation redirects
  the motion without snapping.
- The buds art and the battery ring are **shared elements**. They move from
  their compact positions to their glance positions and don't cross-fade.
- The concave "shoulders" where the island meets the menu bar are two small
  elements with a radial-gradient mask. They grow with the shape, so the
  island looks cut from the bezel at every size.

### Staying idle

This took the most iteration. The goal: when the island is closed, the app
should not run at all, including while the pointer moves near the notch.

- A tiny invisible `NSPanel` (the **hover sensor**) sits over the compact
  island. It has one `NSTrackingArea`, so the system tells it when the pointer
  enters or leaves. When nothing is happening, it costs nothing.
- Global and local `NSEvent` monitors run **only** while the island is open or
  the pointer is over it. They're removed otherwise.
- The resting strip handles one more case. The window server sends
  mouse-moved events to the app that owns any window under the pointer, even
  when that window ignores mouse events. A full-height transparent window
  woke the app on every pointer move across most of the top of the screen.
  Shrinking the window when idle fixed it.

---

## Performance

All numbers are from a MacBook Air M4, release build, universal binary.

| Scenario | Before | After |
|---|---|---|
| Idle, pointer still | — | **0.01% CPU**, ~0.1 wakeups/s per process |
| Pointer moving across the top of the screen, 15 s | 270 ms CPU (full-height window) | **0 ms** |
| Pointer moving and crossing the notch, 20 s | — | 70 ms CPU (0.35%) |
| WebContent memory, 120 open/close cycles | grew ~16 MB per open (725 MB seen) | **plateaus at 48 MB**, JS heap 44 → 36 MB |

"Before" here means earlier versions of this branch. `main` has no island, so
there's nothing to compare against directly.

Resident footprint with the island closed: app 19 MB, WebContent 48 MB,
GPU 17 MB, Networking 5.8 MB, helper 2.6 MB.

Installer size: 8.76 MiB (universal).

---

## Fixes to existing behaviour

These were already on `main`. Each one was reproduced or confirmed in code
before it was changed.

| # | Problem on `main` | Impact | Fix |
|---|---|---|---|
| 1 | The helper handled quit signals and stdin EOF on the main queue. IOBluetooth blocks that queue while the Bluetooth permission prompt is up. | Quitting during the prompt left `nx-bridge` running as an orphan. I found two orphans on my machine. | Signals and EOF move to a separate lifecycle queue. Shutdown is attempted on main, with a hard `_exit(0)` after 2 s. Measured exit: ~2.1 s when blocked, 1.2 s on EOF, 0.4 s on SIGTERM. |
| 2 | The helper rescanned every 3 s, forever, on a repeating `Timer`. | Constant background wakeups, even with the buds connected and stable. | It now reacts to connect notifications. Once a connection is stable, it drops to a 12 s idle scan. |
| 3 | `bridge_write` took bytes but no device address. | With two devices, or after a switch, a command could be sent to a different device than the one shown in the UI. | Writes carry the target address. Rust and Swift both drop writes whose address doesn't match the active connection. The gesture menu re-checks the device after its popup closes. |
| 4 | `rfcommChannelData` forwarded bytes from any channel and didn't check which one. | Late data from a closed channel could be parsed as the current device's state. | Data is accepted only from the active channel. |
| 5 | The JS bridge ignored a second `connected` event (`if (this.#connected) return`). | Switching devices left the UI showing the old one. | A `connected` event with a different address replaces the current device. |
| 6 | Data frames could arrive before `connected`. | Parsed against no device, or the wrong one. | Frames that arrive before a connection is announced are dropped. |
| 7 | Model lookup only matched full names. "Buds Pro 2" and "Ear (a)" fell back to the generic profile. | People who rename their buds, or firmware that reports a short name, lost Ultra Bass, gestures, dual connection and spatial audio. | Added explicit aliases for both models. Covered by `test/cmf-buds-pro-2.test.mjs`. |
| 8 | `set_height` accepted any `f64`. | A `NaN` or `Infinity` from the page went straight to `set_size`. | Non-finite heights are rejected. The glance height is clamped to the full height. |
| 9 | `Cargo.lock` pinned versions with open advisories: `cookie` (RUSTSEC-2026-0594), `serde_json` (RUSTSEC-2026-0649, -0650, -0659), `url` (RUSTSEC-2026-0592), plus yanked `serde` and `pin-project-lite`. | Mostly low real-world risk here, but they show up in any audit. | `cargo update`. `cargo audit` now reports 0 vulnerabilities. |

---

## Engineering notes

Things that weren't obvious. They're written down here so nobody has to
rediscover them.

- **WebKit and per-frame CSS custom properties.** Animating `--open` on every
  frame made WebKit keep style data for each distinct value: about 16 MB per
  open, never released. Setting plain properties (`width`, `border-radius`,
  `box-shadow`) per frame doesn't leak. I bisected this in a standalone
  WKWebView bench; a reset rule at the animation boundary only partly helped.
  **Don't drive animations through custom properties in this app.**
- **Click-through windows still receive mouse moves.** Neither
  `ignoresMouseEvents`, `acceptsMouseMovedEvents = false` nor parking the
  tracking area changes this. The only reliable fix is to make the window
  smaller.
- **The sensor has its own window level, one below the island.** On a shared
  level macOS could reorder the two, and a sensor on top swallowed every click.
  If a click still lands on it, it opens the glance.
- **The sensor sits below the island window.** It sees the pointer enter, but
  once the island is open the island window covers it, so it can't see the
  pointer leave. That's why event monitors take over while the island is open.
- **No filter or transform on the main view.** The toolbar is positioned against
  the panel. A `filter` or `scale` on `#view-main` makes that view its
  containing block instead, which shifted the buttons for the length of the back
  animation. The view only fades; its rows carry the blur.
- **Bluetooth permission is tied to the code signature.** Releases are signed
  ad hoc, so every new build has a different signature and macOS asks for
  Bluetooth access again. Relaunching the same build doesn't ask. See
  [Known limitations](#known-limitations).

---

## Security review

The scope was every new IPC command, every changed helper message, and anything
that renders device-supplied strings.

| Area | Finding | Status |
|---|---|---|
| New IPC commands | `set_island_mode` maps to a closed enum; unknown strings are ignored. `set_island_hit` and `set_height` take numbers only, and non-finite values are rejected. | OK |
| Device selection | `bridge_select_device` only accepts an address from the list the helper published. | OK |
| Writes | Bound to the active address in Rust and again in Swift (fix #3). | Fixed |
| Rendering | Device names and model strings are set with `textContent`. No new `innerHTML`, `eval` or dynamic script. | OK |
| CSP | Unchanged: `default-src 'self'`, no remote origins. | OK |
| URLs opened | Only a fixed `x-apple.systempreferences:` URL was added. No user-controlled URLs. | OK |
| Network | No new network access. | OK |
| Dependencies | 0 vulnerabilities. Six informational warnings remain (`chrono`, `proc-macro-error`, `zbus_names`, `zvariant`, `zvariant_derive`, `glib`). `cargo tree -i` shows all six are in the Linux-only graph and don't ship on macOS or Windows. | OK |
| Helper lifecycle | No orphaned process after quit (fix #1). Verified with `kill -9` on the helper: it restarts within ~3 s and reconnects. | Fixed |
| Logs | The debug log records Bluetooth addresses. This is pre-existing and local-only, but worth knowing. | Noted |
| Secrets | Scanned the full diff. No keys, tokens or personal data. | OK |

---

## Testing

### Automated

| Suite | Result |
|---|---|
| `npm test` | 30 pass, including new `spring`, `island`, `bluetooth-bridge` and `cmf-buds-pro-2` tests |
| `cargo test` | 3 pass |
| `cargo clippy` (aarch64) | Clean, apart from one pre-existing `manual_is_multiple_of` in `bridge/mod.rs` |
| `cargo audit` | 0 vulnerabilities |
| `codesign --verify --deep --strict` | OK |

### Manual, MacBook Air M4 with CMF Buds Pro 2

| Check | Result |
|---|---|
| Hover over the notch | Nothing happens (by design) |
| Click → glance → click → full | ✓ |
| Leave the glance | Closes in ~160 ms; window shrinks after 1.5 s |
| Full stays open when the pointer leaves | ✓ |
| Esc, click outside, switch app | All close the island |
| Click on apps beside and below the island | Reaches the app underneath |
| Kill the helper | Restarts and reconnects in ~3 s |
| Quit while the Bluetooth prompt is open | Helper exits within ~2 s |
| 120 open/close cycles | Memory flat |

### Not tested

- **Windows.** The shared web files and `bridge/winsock.rs` changed (the
  `write` signature now includes the address). GitHub Actions is off on the
  fork, so the Windows CI build hasn't run yet, and I haven't run it on a
  Windows machine either. It needs a build before merging.
- **Intel Macs** and **Macs without a notch**. The no-notch panel and the
  tray click path haven't been tested on real hardware.
- **External displays** as the main screen, and moving the island between
  displays.
- Models other than CMF Buds Pro 2. The protocol code for them didn't change,
  but the new layout hasn't been seen with their capability sets.

---

## Known limitations

- **Bluetooth prompt after every update.** Ad-hoc signing changes the code
  identity on every build. A Developer ID certificate plus notarization would
  keep the grant across updates. This is the single biggest improvement to
  the user experience still on the table.
- **Device art** exists only for CMF Buds Pro 2 and Nothing Ear (a). Other
  models fall back to the generic art.
- **Phone-only features** (ear tip fit test, firmware updates) aren't here,
  same as `main`. LDAC doesn't apply on macOS.
- **The no-notch panel** is now a solid black panel to match the island,
  instead of the old menu vibrancy material. That was intentional, but it's a
  visible change for those users.

## Merging

- Based on `main` at `7d7462e`. No upstream commits since.
- Open PR **#13** (CMF Buds 2a disconnects on Windows) already conflicts with
  `main` in five files. Against this branch it adds one more conflict, in
  `src-tauri/src/bridge/mod.rs`. Both change `write`. Whichever lands second
  needs a small rebase there.
