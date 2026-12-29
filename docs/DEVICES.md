# Supported devices

What Tone Studio does on each pedal. The short list is in the [README](../README.md#devices); this page is the detail behind it. A mark means the feature exists in the app, not that it has been proven on every unit: see the hardware notes in the [Performance guide](PERFORMANCE.md#hardware-results) and the [product plan](PRODUCT-PLAN.md).

| | GP-5 | GP-50 | GP-150 | GP-180 | GP-200 · 200R · 200X | GP-200LT | GP-200JR |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| Recognised over USB | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Live editing | ✅ | ✅ | ✅ | ✅ | ✅¹ | ✅¹ | ✅¹ |
| Preset library | ✅ 100 slots | ✅ 100 slots | ✅ 200 slots | ✅ 200 slots | ✅ 256 slots | ✅ 256 slots | ✅ 255 slots |
| Backups | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Restore a backup | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `.prst` export | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `.prst` import | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Pedal settings | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Global EQ | — | — | ✅ | ✅ | ✅² | ✅² | ✅² |
| Footswitches and chain order | ✅ FS1–2 | ✅³ FS1–2 | ✅ FS A–B | ✅ FS A–C | ✅ CTRL 1–8 | ✅ | ✅ |
| Tempo and tap tempo | ✅ | ✅³ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Expression pedal and patch settings | — | ✅³ | ✖️ | ✖️ | ✅ | ✅ | ✅ |
| SnapTones (NAM) over USB | ✅ 30 user slots | ✅ 30 user slots | ✅ 50 user slots | ✅ 50 user slots | ✅ 10 slots | ❔ | ❔ |
| Cab IR inside a SnapTone | ✅ | ✅ | — | — | — | — | — |
| User IRs over USB | ✅ 20 × 512 | ✅ 20 × 512 | ✅ 20 slots | ✅ 20 slots | ✅ 20 × 1024 | ✅ 20 × 1024 | ✅ 20 × 1024 |
| Tone Match | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| [Simulated pedal](#build-it-yourself) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

<sub>✅ works &nbsp;·&nbsp; ✖️ not in Tone Studio &nbsp;·&nbsp; ❔ not known yet whether the pedal has it &nbsp;·&nbsp; — the pedal doesn't have it or doesn't need it</sub>

<br>

¹ **GP-200 knobs come from the built-in [effect list](../README.md#the-gp-200-family)**, or from Valeton's editor if you import its list.<br>
² **The Global EQ write** is known only from Valeton's GP-200 editor, so it's behind *Settings › Experimental pedal commands*.<br>
³ **Some GP-50 commands sit behind Settings › Experimental pedal commands**: live footswitch, order and tempo changes, expression pedal settings, reading a slot without selecting it, and the pedal's own delete, copy and move. With the switch off, footswitches, order and tempo reach the pedal when you save. The simulator always has them.

## GP-Snap (the GrooveGurus mod)

GP-Snap is unofficial firmware for the GP-200 and the GP-200LT. When the connected pedal runs it, Tone Studio adds:

- **Scenes** on the Rig: play, edit, name, save and delete the four scenes of each preset. On GP-Snap 1.1 (Prism) and GP-Snap LT 0.1.7 or newer, the clock button beside a CTRL makes it momentary in the scene you edit: its blocks switch only while you hold the footswitch. CTRL 3 can't be momentary with the GP-Snap footswitch layout, as on the pedal. The parameter a momentary CTRL moves while you hold it (Param, Value, Time and Curve) shows among the scene's changes and is kept; with more than one block on the CTRL it isn't shown, because the pedal only switches the blocks. The PRE 2 stays where you put it in the chain.
- **Another effect in a scene**, by the pedal's rule. PRE, AMP and CAB can have their own in a scene, the same one in every scene that has one. In the other blocks, and for SnapTones, the effect changes in the preset and in every scene when you save. If the preset or another scene uses the block, the save says so first and, when a free block takes the effect, suggests it. The preset is backed up to *Replaced presets* before it is written. An effect in a block that is off in this scene and used elsewhere stays out.
- **Effects of other blocks** at the end of a block's model list, WAH included from GP-Snap 1.1 and GP-Snap LT 0.2 on, and the mod's own Cloud reverb. On a pedal without the mod, a preset that uses one of them doesn't load that effect.
- **The mod's settings** on *Device*: tap tempo, and on the newer versions scene footswitches, hold time, tuner style and output balance. *CTRL + MIDI*, for scenes played from a MIDI controller, is on GP-Snap LT 0.5 or newer.

What stays on the pedal:

- Param, Value, Time and Curve of a momentary CTRL are chosen on the pedal (*Patch Settings › CTRL*).
- The PRE 2, and its place in the chain, are set on the pedal.
- The Global EQ presets (your own five included), the display and the language are set on the pedal.
- An early 1.1 alpha doesn't have every setting and can't say so. Tone Studio reads each change back and tells you when the pedal didn't keep it.

This was tested on the simulators (`?mock=gp200prism` and `?mock=gp200ltprism`), not yet on a pedal running Prism.
