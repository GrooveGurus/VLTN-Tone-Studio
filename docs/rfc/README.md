# RFCs

An RFC is a **proposal discussed before it becomes code**: what we want to find out or build, why, how, and what we
don't know yet. This is where Tone Studio's next steps are planned when they span more than one session, have real
alternatives, or depend on facts nobody has checked.

The process mirrors the one in the GP-200 firmware project (gp-200-re, `docs/rfc/README.md`), so a front that
touches both repositories reads the same on both sides.

## RFC, ADR, issue: which one

| Document | When | Where |
|---|---|---|
| **RFC** | Before work that takes more than one session, has real alternatives or open questions | `docs/rfc/NNNN-slug.md` |
| **ADR** | After a decision is made **and** it is hard to reverse, surprises a newcomer and came out of a real trade-off | `docs/adr/NNNN-slug.md` |
| **Issue** | One slice of an accepted RFC that fits in one session | `.scratch/<rfc-slug>/issues/NN-slug.md` |

An RFC usually **produces** issues while it is implemented and ADRs when it ends. Protocol facts (record ids,
layouts, captures) go into the code and its comments under `app/src/renderer/src/<family>/`, which stay the source of
truth, and into the family's `NOTICE.md` when they come from someone else's work.

## Which repository

- A change to **Tone Studio** (screens, drivers, protocol code, the simulator) gets its RFC **here**.
- A change to the **firmware, its mods or the emulator** gets its RFC in **gp-200-re** (`docs/rfc/`, in pt-BR).
- A front that needs both has one RFC on each side. Each one cites the other in *Depends on* as
  `gp-200-re RFC-NNNN` / `Tone Studio RFC-NNNN`, and neither repeats the other's design: the firmware RFC owns the
  wire format and the firmware behaviour, the Tone Studio RFC owns how the app uses them.

## Lifecycle

```
Draft ──► In discussion ──► Accepted ──► In progress ──► Implemented
               │
               ├──► Rejected            (stays in the index, with the reason)
               └──► Superseded by RFC-NNNN
```

1. **Draft:** copy `0000-template.md` to the next free number and fill in at least *Context*, *Goal* and
   *Open questions*.
2. **In discussion:** the open questions get answered; decisions that qualify become ADRs.
3. **Accepted:** the proposal and the validation criteria are settled. Break the *Plan* into issues in
   `.scratch/<rfc-slug>/issues/`.
4. **In progress → Implemented:** each resolved issue is noted in the RFC's *Log*. At the end, update the index
   below, `app/README.md` and the changelog.

An accepted RFC is not rewritten: changes of direction go into its *Log*, or into a new RFC that supersedes it.

## Conventions

- Sequential 4-digit numbers; `0000` is the template.
- Written in English, like the rest of this repository.
- Confidence tags on every fact: **[confirmed]** (seen on hardware, in a capture or in the firmware's code),
  **[inferred]** (a deduction still to check) and **[third-party]** (someone else's work, not checked by us).
- Cite evidence by path: `app/src/renderer/src/gp200/lib/protocol.mjs`, `gp-200-re: research/relatorio.md §6e`.
- Every RFC says **how to validate**: which test, simulator run, capture or pedal check proves it works.
- Anything that writes to a pedal says what happens on a pedal **without** the change (stock firmware, another
  model), and whether it can be undone.

## Index

| RFC | Title | Status | Depends on |
|---|---|---|---|
| [0001](0001-groovegurus-firmware-passive-support.md) | GrooveGurus firmware: presets from a modded pedal, read safely | Draft | gp-200-re RFC-0027 |
| [0002](0002-mod-service-client.md) | Mod service client: scenes, PRE 2 and mod settings live | Draft | 0001, gp-200-re RFC-0030 |
| [0003](0003-firmware-updater.md) | Firmware updater: flash a mod release from the app | Draft | gp-200-re RFC-0006, RFC-0014 |
| [0004](0004-emulator-as-a-pedal.md) | The gp200 emulator as a pedal | Draft | gp-200-re RFC-0031 |

### How the four fit together

```
0001 passive support ──► 0002 mod service client ◄── gp-200-re 0030 (mod SysEx service)
                                   ▲
0004 emulator as a pedal ──────────┘ (test bench) ◄── gp-200-re 0031 (USB-MIDI in the emulator)
0003 firmware updater ◄── gp-200-re 0006 (captures) + 0014 (flash gate)
```

0001 and 0003 need no new firmware. 0002 and 0004 wait on the firmware side's first spike: finding where the
firmware handles the editor's SysEx records (gp-200-re RFC-0030, step 1), which RFC-0031 reuses.
