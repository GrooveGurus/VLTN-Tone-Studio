# RFC-0002: Mod service client: scenes, PRE 2 and mod settings live

- **Status:** In progress
- **Created:** 2026-11-20 · **Updated:** 2026-11-21
- **Depends on:** RFC-0001, gp-200-re RFC-0030 (the mod's SysEx service: owns the wire format)
- **ADRs:** —
- **Issues:** —

## Summary

Talk to the GrooveGurus firmware through the SysEx service it will answer (gp-200-re RFC-0030): know which mod and
version the pedal runs, then see, name, edit, copy and delete the four scenes of each preset, the PRE 2 and the
mod's global settings from Tone Studio, live, without reflashing. Library moves carry a preset's scenes with it.

## Context

- **Channel [confirmed, `app/src/renderer/src/gp200/lib/protocol.mjs`]:** Tone Studio already speaks the GP-200
  editor protocol in normal mode: `F0 21 25 7E 47 50 2D 32`, `0x11` query / `0x12` set, total and offset in 2×7
  bits, TLV records inside. The mod service rides on the same frames, so `Reassembler`, pacing and the send queue
  are reused as they are.
- **Precedent [third-party, gp-200-re `research/relatorio.md`, Goaltoday Custom]:** Goaltoday's custom firmware
  answers its own TLV request ("MXE1": magic, service, op, nonce, version, status, length, ≤1024 B payload) for its
  NAM loader in the browser. It proves a mod can receive data live from a host over this channel.
- **What the firmware stores [confirmed, gp-200-re ADR-0009, ADR-0023, ADR-0030, `docs/guides/cenas-armazenamento.md`]:**
  scenes as differences on top of the saved preset (the base), one record per preset in indices 258–299, owned by
  the preset's **record number**; PRE 2 in the same record (format v3); the mod's global settings (tuner style, tap
  tempo mode, output balance) in one record found from index 299 down. At most 42 presets with scenes.
- **The firmware side [confirmed in the firmware code and the emulator, gp-200-re SPK-023, 2026-11-20]:** the
  firmware dispatches editor records by type through three handler tables; empty entries are skipped silently. The
  mod service is record **`0x200C`** (an empty entry in V1.8.2), with a 12-byte header (`u16 0x4747`, version, op,
  seq, status, `u32 arg`) and replies sent as cmd `0x12`. HELLO and the **read ops** are implemented in the mod
  (cenas, branch `rfc-0030-servico-sysex-do-mod`, tested in the emulator): `0x10` scene list (12 B per scene record:
  record number, preset position, store index, format version, A–D mask, size), `0x11` scene record as stored
  (by preset position or by store index, chunked by offset, up to 1020 B per reply), `0x20` settings record, `0x30`
  guests per destination module (the origin's fxid, origin module and position, slice KB). HELLO's feature bits
  today: `0b1011111`. **Writes** too: `0x12` scene record write (chunked, checked by the firmware's own reader and
  the owner before touching flash), `0x13` delete (the whole record, PRE 2 included), `0x21` settings write. Writing
  the **active** preset returns the pedal to the base on the next tick and the new scenes apply on the next scene
  change; until then another write answers "busy" (3). **NOTIFY** (`0x40`): after a HELLO on the open port, the
  pedal sends unsolicited replies with its own seq when the mode, the active scene, the saved scenes or the preset
  change, when a scene record is written or deleted (on the pedal or by the app), and when the settings change; one
  notify per 100 ms tick, events as bits. The Valeton editor never gets one (no HELLO). **This RFC must
  not invent the format**: `mods/cenas/src/servico.h` in gp-200-re is the living spec.

## Goal

- At connect, Tone Studio asks the pedal for the mod service. A pedal that answers shows "GrooveGurus C0.6.4 ·
  V1.8.2" (from the reply) on the device chip and in Diagnostics; a stock pedal stays silent, the request times out
  once, and nothing else changes.
- A **Scenes** panel on the Rig screen for the active preset: A–D, each with its name, empty or saved, and what it
  changes from the base (blocks on/off, parameters, volume, BPM, Reserve effect, PRE 2), shown as a diff like the
  existing unsaved-changes list (`state/unsaved-diff.ts`).
- Edit a scene in the app (toggle blocks, turn knobs, rename, delete) and write it to the pedal; the pedal applies it
  the next time it is selected, and Tone Studio follows the active scene when the pedal reports a change.
- The Library shows which slots have scenes (a mark on the slot row) and the free-record count (`n / 42`).
- Copy, move and swap carry the scene record with the preset; overwriting or resetting a slot with scenes asks
  first ("Delete its scenes too?"). This replaces RFC-0001's generic warning on pedals that answer.
- Backups include the scene records and the settings record; restoring a backup to a modded pedal restores them.
- *Device › GrooveGurus* lists the mod's global settings with their values and writes them.
- The model picker offers guest effects that fit each module, from the list the pedal reports.

### Out of scope

- Firmware flashing (RFC-0003).
- Editing the firmware's scene format or limits (gp-200-re).
- Scenes on other models (GP-5, GP-150 families) or other firmwares (Goaltoday Custom): the service is ours only.

## Proposal

**What we ask gp-200-re RFC-0030 for** (the shape; the firmware RFC decides the bytes):

| Op | Direction | What |
|---|---|---|
| HELLO | host → pedal → host | mod name, letter, version, base firmware tag, service version, feature bits (scenes, names, PRE 2, guests, settings), limits (scene records used/total, max record size) |
| SCENE_LIST | ↔ | per preset with scenes: slot, record number, which of A–D are saved, names |
| SCENE_READ / SCENE_WRITE / SCENE_DELETE | ↔ | the scene record of one slot, as stored (versioned, with checksum), chunked by offset |
| SETTINGS_READ / SETTINGS_WRITE | ↔ | the settings record |
| GUESTS | ↔ | per destination module, the guest fxids that fit |
| NOTIFY | pedal → host | active scene changed, scene saved or deleted on the pedal, settings changed |

Every reply carries a status (ok, bad version, no space, busy, checksum) so the app can say what went wrong.
Records travel **as stored** so the firmware stays small; the app decodes them with the format version the HELLO
reports and refuses versions it doesn't know (read-only view, no writes).

**In Tone Studio:**

1. `gp200/lib/mod-service.mjs`: encoder/decoder of the service records, decoder of the scene record (v3) and the
   settings record, with test vectors taken from the firmware project's tests.
2. `Gp200Session`: `modHello()`, `readScenes(slot)`, `writeScenes(slot, record)`, `deleteScenes(slot)`,
   `readModSettings()`, `writeModSettings()`, `modGuests()`, and the NOTIFY events.
3. `Gp200Driver`: new `DeviceFeature`s (`modScenes`, `modSettings`, `modGuests`) set from the HELLO's feature bits.
   No feature → no panel, so a stock pedal looks exactly as today.
4. `MockGp200`: a "modded" option that answers the service from an in-memory store, so every screen works with
   `?mock=gp200mod` and in tests before the firmware side exists. The simulator follows the firmware RFC's spec,
   and its tests use the firmware project's vectors.
5. Screens: Scenes panel (Rig), slot marks and record count (Library), *Device › GrooveGurus* (settings), guest
   effects in the model picker.
6. Library and backups: scenes travel with the preset; backup folders gain `scenes/<slot>.bin` and `settings.bin`.

## Alternatives considered

- **Read the record store through stock records:** no stock record reaches indices 258–299 [confirmed: none in
  `protocol.mjs`].
- **Decode scenes in the firmware and send a friendly format:** less work in the app, more code and RAM in the
  firmware, which runs from XIP with little room (gp-200-re ADR-0008). Raw records keep the firmware side small.
- **Edit scenes only on the pedal and show them read-only here:** a first step (plan items 1–3), not the goal.

## How to validate

- Unit tests of the encoder/decoder against the firmware project's vectors; driver tests against the modded mock.
- `?mock=gp200mod`: every screen of the Goal, end to end.
- Emulator (RFC-0004): the same flows against the real firmware code with the mod, before the pedal.
- Pedal: HELLO, read the scenes saved on the pedal, rename one in the app, select it on the pedal, see the new name;
  move a preset with scenes in the Library and play the scenes at the new slot.

## Risks

- **Corrupting a scene record** would make the firmware ignore it (it never deletes a bad record, gp-200-re
  ADR-0009) and the preset loses its scenes. Mitigation: the firmware validates magic, owner, version and checksum
  before writing; the app reads back after every write.
- **Writing while the pedal saves a scene** (holding PARA): the firmware answers "busy" and the app retries.
- **Version skew:** an app older than the mod sees an unknown record version → read-only.
- **Goaltoday Custom and other mods:** they don't answer our service (wrong magic or record), so they look stock.

## Open questions

1. ~~Do scenes apply live when written for the active preset?~~ No: the pedal returns to the base and the new scenes
   apply on the next selection (gp-200-re RFC-0030, decision 8). The app says so.
2. Can a scene be auditioned from the app (select scene A–D remotely)? Useful; needs an op of its own.
3. Do library moves need an atomic "move scenes" op, or are read + write + delete enough? A power loss between write
   and delete would leave two copies owned by different records, both valid; acceptable if the app shows it.

## Plan

1. ~~`mod-service.mjs` + modded mock + HELLO in the driver (device chip, Diagnostics).~~ Done (branch `feat/mod-service-client`): Device header and session log, `?mock=gp200mod`.
2. ~~Scenes panel, read-only.~~ Done: *Scenes* in the Rig header (A–D chips, side sheet with each scene's changes).
3. ~~Scene writing (edit, rename, delete) with read-back.~~ Done: play a scene on the Rig and edit it (edit bar: Save
   scene / Back to the base), save the Rig's sound into a scene, rename, delete; the Rig follows the pedal's NOTIFY.
4. Library: marks, record count, scenes travel with copy/move/swap; overwrite asks.
5. Backups and restore.
6. *Device › GrooveGurus* settings.
7. Guest effects in the model picker.

Items 1–2 can start now: the read side of the wire format is fixed and tested in gp-200-re (RFC-0030, 2026-11-21).

## Log

- 2026-11-20: RFC created.
- 2026-11-20: gp-200-re SPK-023 found the firmware's record dispatcher; the service is record `0x200C`, HELLO done on
  the firmware side.
- 2026-11-21: gp-200-re fixed and implemented the read ops (scene list, scene record, settings, guests); plan items
  1–2 are unblocked.
- 2026-11-21: gp-200-re implemented the write ops (scene write and delete, settings write); plan item 3 is unblocked.
- 2026-11-21: gp-200-re implemented NOTIFY; the whole wire format of the service is fixed and tested in the emulator.
- 2026-11-21: plan item 1 done on `feat/mod-service-client`: `lib/mod-service.mjs` (envelope, payloads, scene and
  settings record codecs, byte-identical to the firmware project's serializer), session methods, `MockGp200 { mod }`,
  HELLO at the end of the driver's sync (one timeout on a stock pedal), mod features, "Firmware GrooveGurus C0.7.0 ·
  V1.8.2" on the Device header, `?mock=gp200mod`. Vectors captured from the firmware in the gp-200-re emulator.
- 2026-11-21: plan items 2–3 on `feat/mod-service-client` (uncommitted): `state/scenes-model.ts` mirrors the firmware's
  `captura`/`compoe` (mask, volume, BPM, param bits, reserve on PRE/AMP/CAB; other model changes, order, CTRL and patch
  fields stay out and are reported), `state/scenes.ts` store, driver `readSceneList`/`readScenes`/`writeScenes` (busy
  retried, empty record → delete op), feature `modScenesWrite`, NOTIFY → resync of the Rig. While a scene is edited,
  Save/Rename of the preset are off (they would store the scene as the base). The modded mock now plays scenes into
  its edit buffer and reloads the base after a write of the active slot.
