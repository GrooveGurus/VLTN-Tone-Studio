# RFC-0003: Firmware updater: flash a mod release from the app

- **Status:** Draft
- **Created:** 2026-11-20 · **Updated:** 2026-11-20
- **Depends on:** gp-200-re RFC-0006 (USB captures of the official updater), RFC-0014 (flash gate, release manifest)
- **ADRs:** —
- **Issues:** —

## Summary

A *Device › Firmware* screen that flashes a GP-200 update package the user already has (a GrooveGurus release or
Valeton's original) through the pedal's resident updater, in firmware update mode, with the same checks the
firmware project runs before it lets a package near a pedal. It turns "install the mod" and "go back to stock"
into one screen, on Windows, macOS and Linux, without Valeton's editor.

## Context

- **Update mode [confirmed in Tone Studio, `app/README.md`, `shared/devices.ts`]:** the GP-200 shows up as PID
  `0x002B` in update mode (`0x002A` normal). Today the app recognises it and **sends nothing at all** once the pedal
  reports update mode. This RFC is the first place that lifts that rule, and only on this screen.
- **Updater protocol [third-party: GP-200 Reverse Engineering blog and gp200-linux, summarised in gp-200-re
  `research/relatorio.md` §2b]:** frames `F0 7E 48 <cmd> <payload in nibbles> F7`; reply `F0 7E 48 03 <7F ACK |
  7E NAK> F7`. Identity `F0 7E 48 01 F7` (block size in bytes 36–37; 180 is the usual value). Per section: announce
  `0B 01 "V182"` (the **version tag goes in the announcement**), request `7F <selector>`, describe `02` + size and
  block count; then N × `04` (block + check byte = sum of the block's nibbles & 0xFF), block index mod 128, last block
  padded with `FF`. Order S0 (selector 0), S2 (1), S3 (2), S1 (16); end of section `05 7B`; status `07`; end `09`.
  V1.8.2 is about 35,851 blocks.
- **Nothing of this was captured by us yet [confirmed]:** gp-200-re RFC-0006 plans USBPcap captures of Valeton's
  app flashing the original and two mods; the payloads of some commands are known only from gp200-linux.
- **A NAK locks the session until a power cycle [blog].** The resident bootloader (below `0x20000`) is never written,
  so a bad package can be fixed by flashing the original again in forced update mode [blog].
- **Linux [confirmed in gp-200-re]:** the ALSA sequencer fragments large SysEx (366 B), which is why gp-200-re writes
  to the rawmidi node. Chrome's Web MIDI on Linux goes through the sequencer [inferred], so 180-byte blocks in
  nibbles (~370 B per frame) may need the desktop app's own path.
- **Packages [confirmed, gp-200-re]:** FRMW header with a four-section table; byte `0x0E` = `sum(file[0x30:]) &
  0xFF`. A GrooveGurus release comes with a manifest (`<mod>-<version>-base-V182.json`) holding mod, version, tag,
  base and package sha256, sizes per section and the flash gate result (`verificacao`). The package tag is always
  the base's (gp-200-re ADR-0013).
- **Firmware is never redistributed [gp-200-re ADR-0007]:** the app never downloads or bundles a package; the user
  picks a file they have.

## Goal

- The screen opens a `.bin` (and its `.json` manifest if beside it) and shows: model, base version, mod and version
  (from the manifest), section sizes, and each check passed or failed.
- It refuses a file that fails a check: bad magic, wrong model, wrong checksum byte, section table out of the flash
  partitions, a manifest whose sha256 doesn't match, or a manifest whose flash gate didn't pass.
- It walks the user into update mode (button combination, with a picture) and waits for PID `0x002B`.
- It flashes with a progress bar per section, stops at the first NAK with the exact block and what to do next, and
  never sends a frame after a NAK.
- It writes a log of every frame header (not the payload) to the session log, for bug reports.
- "Back to stock": the same flow with Valeton's original package, with an extra confirmation.
- Off by default behind *Settings › Experimental pedal commands* until a full flash has been checked on a pedal.

### Out of scope

- Building or patching packages (gp-200-re `gp200 mod release`).
- Other models' updaters (GP-5, GP-150 families): different protocols.
- Downloading packages from anywhere.

## Proposal

1. **`gp200/lib/updater.mjs`** (pure, no I/O): package parser and checks, section → selector/partition table, frame
   builders for every updater command, check byte, ACK/NAK decoder, and a step machine (`identity → per section
   announce/request/describe/blocks/end → status → end`) that the session drives one frame at a time.
2. **Test vectors from captures**: once gp-200-re RFC-0006 has its captures, its capture reader exports the header of
   every frame (and a few full frames of the original package) as vectors; `updater.mjs` must rebuild them byte for
   byte from the same `.bin`. Until then, vectors from gp200-linux, tagged [third-party].
3. **Transport**: Web MIDI where it carries the frames whole; in the desktop app on Linux, a main-process path
   writing to the rawmidi node if the sequencer splits the frames (decided by open question 1).
4. **Simulated updater**: `MockGp200Updater` in update mode that ACKs, NAKs on a bad check byte and on command
   order mistakes, and can be told to NAK at block N. Every screen state is reachable with `?mock=gp200update`.
5. **Screen**: *Device › Firmware*, with file picker, checks, guide into update mode, progress, result.
6. **Gate**: the screen exists only when the experimental switch is on; the first release can show the checks and
   the plan of frames without sending ("dry run"), before the send button is enabled.

## Alternatives considered

- **Call gp-200-re's own sender:** it doesn't exist yet (RFC-0006 phase 2), it is Python, and the users of Tone
  Studio don't have the toolchain.
- **Keep Valeton's app for flashing:** works on Windows only, refuses some modified packages silently (gp-200-re
  `research/relatorio.md`), and gives no log.

## How to validate

- Unit tests: checks against good and broken packages (built from synthetic sections, never Valeton's bytes in the
  repo), frame builders against the vectors, the step machine against the simulated updater (ACK path, NAK at block
  N, unexpected reply, timeout).
- Dry run on a real package: the frame plan's block count equals the firmware project's slicing (35,851 for V1.8.2).
- Pedal, in this order: recovery rehearsal with Valeton's app first; then the original V1.8.2 from Tone Studio; then
  a mod release; each with a USB capture compared with the vectors.

## Risks

- **Bricking is the main risk.** Mitigations: the resident bootloader is never addressed (no selector reaches it);
  the original package can always be flashed again in forced update mode; the screen insists on having the
  original package at hand before it flashes a mod.
- **Windows 11 USB driver**: the forum case of a failed flash on Windows 11 (gp-200-re RFC-0006). Diagnostics already
  checks the driver; the screen runs it first.
- **Wrong protocol detail** (announce payload, padding, order): a NAK, then a power cycle and a retry with the
  original. That's why the vectors must come from our own captures before the switch leaves "experimental".
- **Another app holds the port**: the existing Diagnostics checks.

## Open questions

1. Does Chrome/Electron Web MIDI on Linux deliver a ~370-byte SysEx frame whole to the pedal? Hypothesis: no
   (sequencer). Test with the simulated updater on a virtual port, then with the pedal in update mode (identity only).
2. Is the announce tag checked against the package's own tag? Hypothesis: yes, which may explain the hang with
   another tag (gp-200-re ADR-0013). Our releases keep the base tag, so it doesn't bite us.
3. Pacing: does the updater need a delay between blocks, or does it ACK each one? Captures decide.

## Plan

1. `updater.mjs`: package parser and checks + tests (synthetic packages).
2. Frame builders, step machine, simulated updater + tests.
3. Screen with checks and dry run (no send).
4. Vectors from gp-200-re RFC-0006 captures; Linux transport decision.
5. Send path behind the experimental switch; pedal checks in the order above.

## Log

- 2026-11-20: RFC created.
