# RFC-0004: The gp200 emulator as a pedal

- **Status:** Draft
- **Created:** 2026-11-20 · **Updated:** 2026-11-20
- **Depends on:** gp-200-re RFC-0031 (editor SysEx in and out of the emulated firmware), RFC-0030 step 1
- **ADRs:** —
- **Issues:** —

## Summary

Let Tone Studio connect to the gp-200-re emulator, which runs the real GP-200 firmware (stock or with the
GrooveGurus mods), as if it were a pedal on USB. The app's GP-200 code then gets tested against the firmware's own
answers instead of our simulator's guesses, and the mod service (RFC-0002) can be built and checked before anything
goes to a pedal.

## Context

- **The emulator [confirmed, gp-200-re `README.md`, `src/gp200/emu/`]:** boots V1.8.2 (and mod releases) on Unicorn
  to the main screen, takes snapshots, drives the panel (`gp200 emu ui`), renders the LCD live (`gp200 emu live`)
  and plays audio through the DSP. It does **not** exercise USB or MIDI (gp-200-re `research/relatorio.md`, open
  points; RFC index, "ideas without an RFC": emulate MIDI).
- **Tone Studio's simulator [confirmed, `renderer/src/gp200/lib/mock-device.mjs`]:** an in-memory model of what the
  editor RE and captures show; "unknown requests stay silent". It is our best guess, not the firmware.
- **Transport seam [confirmed, `gp200/lib/session.mjs`]:** `Gp200Session` takes a `Gp200Transport` (send bytes,
  receive bytes); Web MIDI is one implementation (`gp5/lib/transport-webmidi.mjs`), the simulator another. A third
  one costs nothing to the rest of the app.
- **Port names [confirmed]:** the app looks for `/GP-?200/` in port names (`GP200_PORT_RE`) and learns the exact
  model from the identity reply (`0x2001`).
- **Where the user runs things [confirmed]:** the firmware project runs in WSL2; Tone Studio may run in a Windows
  browser or in Electron. A Windows browser doesn't see ALSA ports created inside WSL.

## Goal

- *Device › Simulate › Connect to the emulator…* (desktop and `?emu=ws://localhost:PORT` on the web) connects to a
  running `gp200 emu` and the app behaves as with a pedal: identity, library read, live edits, select, save.
- What the app sends changes the emulated pedal (its LCD in the `emu live` window shows it), and what is done on the
  emulated panel (keys, knobs) reaches the app as the pedal's notifications.
- With a mod release loaded in the emulator, the mod service (RFC-0002) answers, and the Scenes panel works end to end.
- A test mode replays a recorded session (frames in and out) against the emulator, so protocol tests can run in CI
  of the firmware project without a browser.

### Out of scope

- Audio over USB (the emulator plays audio through its own player).
- Firmware update mode in the emulator (RFC-0003 tests with its own simulated updater).
- Changes to the emulator itself: gp-200-re RFC-0031.

## Proposal

1. **Bridge protocol (agreed with gp-200-re RFC-0031)**: a WebSocket on `localhost`, one binary message per complete
   SysEx message in each direction, plus a JSON hello (`{"emu":"gp200","firmware":"V182","mod":"cenas 0.6.4"}`).
   Simple, works from a Windows browser to WSL2 (localhost is forwarded), and no MIDI layer splits large frames.
2. **`gp200/lib/transport-ws.mjs`**: a `Gp200Transport` over that WebSocket, with timeouts tuned for the emulator
   (slower than a pedal: the firmware runs on an instruction emulator).
3. **Connect entry**: *Device › Simulate* gets "GP-200 emulator (gp-200-re)" with host/port; the web build reads
   `?emu=`. The device chip names it "GP-200 (emulator)".
4. **Timing profile**: `Gp200Timing` gets an emulator profile (longer reply timeouts, no pacing assumptions), since
   the emulator may run slower than real time.
5. **Optional virtual MIDI port**: if gp-200-re also exposes an ALSA virtual port named "GP-200 (emulator)", the
   app already finds it on Linux with no change. Documented, not required.

## Alternatives considered

- **Only a virtual MIDI port**: no app change on Linux, but invisible to a Windows browser talking to WSL2, and the
  ALSA sequencer splits large SysEx (gp-200-re `research/relatorio.md` §2b), which the IR/SnapTone uploads hit.
- **Port the emulator to the browser**: Unicorn has a WASM build, but the emulator is Python with numpy and a
  soft-FPU; far beyond the value here.
- **Make our simulator better instead**: still a guess; the emulator answers with the firmware's own code.

## How to validate

- Unit tests of `transport-ws.mjs` against a fake server (message framing, reconnect, timeout).
- With the emulator on stock V1.8.2: connect, read all 256 slot names, read one preset, turn a knob, see the value on
  the emulated LCD; press a footswitch in `emu live`, see the app follow.
- Compare the simulator with the emulator: the same scripted session against both, frame by frame; every difference
  is either a simulator fix or a new protocol fact (tagged [confirmed in the emulator]).

## Risks

- **Speed**: if the emulated firmware answers too slowly, the session's timeouts fire. The emulator profile and the
  emulator's idle skip (gp-200-re ADR-0005) are the levers.
- **Fidelity**: the emulator stubs some hardware (factory block, gp-200-re ADR-0002); flows that depend on it may
  differ from the pedal.

## Open questions

1. Real time or as fast as possible? The app doesn't need real time; audio isn't involved. Hypothesis: as fast as
   possible, with the emulator profile's timeouts.
2. One WebSocket client at a time, or several (app + test runner)? Hypothesis: one, like a Windows MIDI port.

## Plan

1. `transport-ws.mjs` + fake-server tests.
2. Connect entry (desktop and `?emu=`), emulator timing profile.
3. First session against the emulator (needs gp-200-re RFC-0031's bridge); fix what differs.
4. Scripted comparison simulator vs emulator.

## Log

- 2026-11-20: RFC created.
