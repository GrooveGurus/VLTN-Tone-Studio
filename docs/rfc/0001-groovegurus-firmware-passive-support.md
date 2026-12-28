# RFC-0001: GrooveGurus firmware: presets from a modded pedal, read safely

- **Status:** Draft
- **Created:** 2026-11-20 · **Updated:** 2026-11-20
- **Depends on:** gp-200-re RFC-0012 (scenes), RFC-0021 (PRE 2), RFC-0027 (guest effects)
- **ADRs:** —
- **Issues:** —

## Summary

Make Tone Studio read, show and write presets on a GP-200 that runs the GrooveGurus firmware (the `cenas` mod from
gp-200-re) without new protocol: guest effects get their real name instead of "Unknown model", and library actions
that would separate a preset from its scenes say so before they write. This is the floor the live mod client
(RFC-0002) builds on, and it also helps users of the mod who never get the newer app features.

## Context

**What the mod changes that the editor can see over the stock protocol:**

- **Guest effects [confirmed in the firmware code, gp-200-re RFC-0027 and `research/relatorio.md`]:** an effect of
  one module can sit in another module's list (a DST drive in MOD, shown as "DST Green OD"). The preset stores the
  **origin effect's own 32-bit id** in the destination block. A stock pedal can't find that id in the destination's
  list and loads effect 0 of the module. The firmware RFC already notes that the editor "can show an unknown effect".
- **Tone Studio today [confirmed, `app/src/renderer/src/state/preset-codec.ts`]:** an fxid missing from the block's
  catalog list leaves the block without a `model`, shown as "Unknown model", and the knobs can't be labelled.
- **Duplicates [confirmed, gp-200-re RFC-0027 decision 8]:** a guest with the same id as a native effect of the
  destination is not added, so an fxid found in the block's own list is always the native one.
- **Scenes, PRE 2 and mod settings are not in the preset [confirmed, gp-200-re ADR-0009, ADR-0023, ADR-0030]:** they
  live in record store indices 258–299, which the stock editor protocol never reads. Each scene record names the
  **record number** of the preset that owns it (the index the preset→record table points to), not the slot label.
- **Library moves on the GP-200 are full writes [confirmed, `state/driver/gp200-driver.ts`]:** the GP-200 driver
  has no in-pedal move or delete (`features` lists only `exportPreset`, `liveBpm`, `globalEq`, `modified`). Copy,
  move and swap read slots and write them back with read-back verification.

**What that means for a modded pedal [inferred]:** the scenes stay attached to the record, which the firmware keeps
at the same slot when it is overwritten. When Tone Studio moves preset `03-A` to `10-B` by writing slots, the
preset's sound arrives at `10-B` **without** its scenes, while `03-A` keeps the old scenes on top of whatever is
written there. Scenes are differences on top of the base, so they would now modify an unrelated preset. The same
happens on import, reset to init patch and restore from backup, which all overwrite slots.

**What we don't know yet:**

- How a guest effect's knobs map in the destination block: the firmware relocates the effect into the destination's
  memory window, and the parameters in the preset are the origin effect's [inferred, to check on a captured preset].
- Whether a pedal can be identified as modded over the stock protocol. The About tag ("GrooveGurus C0.6.4 V1.8.2")
  is drawn on the LCD; the identity reply (`0x2001`) carries only state and device type
  (`gp200/lib/protocol.mjs`). Without the mod service (gp-200-re RFC-0030) the only passive sign is a preset holding
  a guest effect.

## Goal

- A preset with a guest effect shows the effect as "DST Green OD" (origin module + name, like the pedal) with the
  origin effect's knobs, instead of "Unknown model".
- Writing such a preset keeps the guest fxid and its parameters byte for byte (round-trip test).
- The model picker of a block does **not** offer guest effects yet: what fits each destination depends on the mod
  version's memory table, which only the mod service can report (RFC-0002).
- Before a library action overwrites a slot of a modded pedal, the confirmation says that scenes stay with the slot
  and don't travel with the preset. With no sign of the mod, nothing changes.
- A preset with a guest effect moved to a stock GP-200 (or the LT/JR) is flagged in the existing "what changes"
  list: "MOD: DST Green OD becomes the module's first effect on a pedal without the mod".

### Out of scope

- Reading or writing scenes, PRE 2 or mod settings (RFC-0002).
- Offering guest effects in the model picker (RFC-0002, once the pedal reports what fits).
- Moving scenes along with a preset (needs the mod service).

## Proposal

1. **Guest lookup in the catalog adapter** (`gp200/app/catalog-adapter.ts`): when an fxid is not in the block's
   list, look it up in the other modules' lists. Found → a model marked `guest: { from: "DST" }`, titled
   `"DST " + title`. The built-in catalog and an imported `algorithm.xml` both work, since the id is the origin's.
2. **Preset codec** (`state/preset-codec.ts`): keep the guest model; the knob table is the origin effect's. The
   `.prst` image is unchanged (no new field).
3. **"Modded pedal" sign in the device store**: set once a preset read from the pedal holds a guest effect (or,
   later, when RFC-0002's hello answers). Shown in *Device › Diagnostics* as "GrooveGurus firmware detected (from a
   preset with a guest effect)".
4. **Library confirmations**: with the sign set, copy/move/swap/import/reset/restore add one line: "Scenes saved on
   the pedal stay with their slot. They don't move with the preset." Wording to agree with the firmware project's
   microcopy (gp-200-re RFC-0028).
5. **Cross-pedal list**: `prepareForDevice` already lists what a preset loses on another model; add the guest case.
6. **Simulator**: `MockGp200` gets an option to hold a preset with a guest effect, for tests and `?mock=gp200`.

## Alternatives considered

- **Show guests as "Unknown model" and do nothing:** safe for the bytes, but the user can't edit the knobs and a
  library move silently breaks scenes.
- **Detect the mod by scanning all 256 slots at connect time:** the app already reads every slot for the library;
  the sign comes for free from that read, no extra traffic.
- **Block library actions on a modded pedal:** too strong; most presets have no scenes. A warning now, and the real
  fix (move the scenes too) in RFC-0002.

## How to validate

- Unit tests: catalog lookup (native wins over guest, guest found across modules, absent id stays unknown);
  `.prst` round trip of a preset with a guest effect.
- Simulator: `?mock=gp200` with a guest preset shows "DST Green OD", its knobs, the Diagnostics line and the library
  warning.
- Pedal: a preset with a guest effect, saved on a GP-200 running cenas 0.6.x, read by Tone Studio, shown, written
  back to another slot, and plays the same.

## Risks

- **Wrong knob mapping for a guest** would send wrong values live. Mitigation: until a captured preset confirms the
  layout, guest blocks open read-only ("Edit on the pedal") and live edits stay off.
- **False sign of the mod:** a preset imported from someone else's modded pedal could carry a guest effect onto a
  stock pedal. Then the stock pedal already plays effect 0 there; the warning is only extra text.

## Open questions

1. Are a guest effect's 15 parameters stored exactly as in the origin module? Hypothesis: yes (gp-200-re: the
   relocated plugin gets the same `set_params` call). Check with a preset saved on the pedal.
2. Does the firmware send the editor anything different when the guest is selected on the pedal (the `0x0016` model
   notify with the origin id)? Hypothesis: same record, origin id. Check with the MIDI monitor.
3. Should the warning name the slots that actually have scenes? Not possible without RFC-0002; this RFC warns
   whenever the pedal is modded.

## Plan

1. Guest lookup in the catalog adapter + tests.
2. Codec and `.prst` round trip + tests; simulator option.
3. Modded-pedal sign, Diagnostics line.
4. Library warning and cross-pedal list entry.
5. Check on the pedal (open questions 1 and 2), then decide whether guest blocks become editable.

## Log

- 2026-11-20: RFC created.
