// Scenes of the GrooveGurus mod (gp-200-re RFC-0012, RFC-0016, RFC-0021, RFC-0034): a scene is the saved preset (the
// base) plus differences. These functions mirror the firmware's `captura` (live sound -> scene) and `compoe` (base + scene -> what
// plays) in mods/gp-snap/src/cenas.c, so the app builds the same scene the pedal would save with PARA.
import { CTRL_MOMENTARY, CTRL_PRE2, SCENE_COUNT, SCENE_CTRLS, SCENE_NAME, bitsToFloat, defaultSceneName, floatToBits, sweepCurve, sweepIsOn, type CtrlSweep, type Scene, type SceneRecord } from "@/gp200/lib/mod-service.mjs";
import type { DeviceKey } from "@shared/devices";
import type { PresetEdits, PresetState } from "./device-types";
import { guestsOf } from "@/gp200/app/guest-store";
import { editPrst, modelsFor, toPresetState } from "./preset-codec";
import { diffPresets, formatParamValue, type ChangeRow } from "./unsaved-diff";
import { t } from "@lingui/core/macro";

export const SCENE_LETTERS = ["A", "B", "C", "D"] as const;

/** The colour of each scene on the pedal's screen and LEDs (cenas.c COR_CENA): cyan, magenta, yellow, green. */
export const SCENE_COLORS = ["#19d3f0", "#e040d0", "#ffc400", "#26e05a"] as const;

/** Blocks that can play another effect in a scene (the reserve): PRE, AMP, CAB. */
export const RESERVE_BLOCKS: readonly number[] = [0, 3, 5];
/** On/off bits of the 11 blocks in the scene mask (the firmware's MASCARA_MODULOS). */
const BLOCK_MASK = 0x7ff;
const PARAMS = 15;

/** What CTRL 1-4 are in scene mode (cenas 0.8.3+, gp-200-re RFC-0034): the top row of footswitches. CTRL 4 is TAP
 * only with the mod's Tap Tempo set to Disabled. The GP-200LT names three of them differently. */
export const sceneCtrlSwitches = (device: DeviceKey): readonly string[] => (device === "gp200lt" ? ["PATCH−", "PATCH+", "CTRL", "TAP"] : ["BANK−", "BANK+", "CTRL 1", "TAP"]);

const maskOfBlocks = (blocks: readonly number[] | undefined): number => (blocks ?? []).reduce((m, b) => m | (1 << b), 0) & BLOCK_MASK;
/** Blocks of CTRL 1-4 of a preset, as 11-bit masks (the firmware's `mascaras_ctrl`). */
export const ctrlMasks = (p: PresetState): number[] => Array.from({ length: SCENE_CTRLS }, (_, n) => maskOfBlocks(p.footswitches[n]));

/** What a CTRL has that the preset can't say, one bit per CTRL 1-4 (GP-Snap 1.1): it switches the PRE 2, it is momentary;
 * and per CTRL, the parameter that moves while it is held. */
export interface CtrlExtras {
  pre2: number;
  momentary: number;
  sweeps?: readonly (CtrlSweep | null)[];
}
const NO_EXTRAS: CtrlExtras = { pre2: 0, momentary: 0 };

/** The extras of the base (`scene` null) or of a scene, which has its own when it has its own CTRLs. */
export function ctrlExtras(record: SceneRecord | null, scene: Scene | null = null): CtrlExtras {
  if (!scene?.ctrl) return { pre2: (record?.pre2?.ctrl ?? 0) & ((1 << SCENE_CTRLS) - 1), momentary: record?.momentary ?? 0, ...(record?.sweeps ? { sweeps: record.sweeps } : {}) };
  const bits = (flag: number) => scene.ctrl!.reduce((m, c, n) => (c & flag ? m | (1 << n) : m), 0);
  return { pre2: bits(CTRL_PRE2), momentary: bits(CTRL_MOMENTARY), ...(scene.sweeps ? { sweeps: scene.sweeps } : {}) };
}

/** CTRL 1-4 as a scene stores them: the blocks plus the extras' bits. */
const fullMasks = (p: PresetState, x: CtrlExtras): number[] =>
  ctrlMasks(p).map((m, n) => m | ((x.pre2 >> n) & 1 ? CTRL_PRE2 : 0) | ((x.momentary >> n) & 1 ? CTRL_MOMENTARY : 0));
/** The sweeps of the CTRLs that are momentary: the others' don't count (and aren't stored). */
const liveSweeps = (x: CtrlExtras): (CtrlSweep | null)[] => Array.from({ length: SCENE_CTRLS }, (_, n) => ((x.momentary >> n) & 1 ? (x.sweeps?.[n] ?? null) : null));
const sweepKey = (s: CtrlSweep | null): string => (s ? [s.block, s.slot, s.time, s.effect, s.bits].join() : "");
const blockMaskOf = (mask: number): number[] => Array.from({ length: 11 }, (_, i) => i).filter((i) => mask & (1 << i));

/** Blocks that CTRL `from` + 1 to 8 of a preset switch. */
const ctrlUse = (p: PresetState, from = 0): number => p.footswitches.slice(from).reduce((m, l) => m | maskOfBlocks(l), 0);

/** bit i = block i on. */
export const enabledMask = (p: PresetState): number => p.blocks.reduce((m, b, i) => (b.enabled ? m | (1 << i) : m), 0);

/** The four scenes of a record (null = not saved), whatever the record holds. */
export const scenesOf = (record: SceneRecord | null): (Scene | null)[] => Array.from({ length: SCENE_COUNT }, (_, k) => record?.scenes[k] ?? null);

/** Bits saved in a record: bit k = scene A+k. */
export const savedMask = (record: SceneRecord | null): number => scenesOf(record).reduce((m, s, k) => (s ? m | (1 << k) : m), 0);

/** A scene name the pedal can show: printable ASCII, at most 16 characters; empty = the default ("CENA B"). */
export function sceneName(name: string, k: number): string {
  const clean = Array.from(name.normalize("NFKD"))
    .filter((c) => c >= " " && c <= "~")
    .join("")
    .trim()
    .slice(0, SCENE_NAME);
  return clean || defaultSceneName(k);
}

/** Why a name can't be used as typed (it is cleaned when saved), or null. */
export function sceneNameError(name: string): string | null {
  if (name.length > SCENE_NAME) return t`At most ${SCENE_NAME} characters`;
  if (Array.from(name).some((c) => c < " " || c > "~")) return t`Letters without accents, digits and basic symbols only`;
  return null;
}

/** The edits that turn the base into `scene` as the pedal plays it (`compoe`). */
export function sceneEdits(base: PresetState, scene: Scene): PresetEdits {
  const blocks: NonNullable<PresetEdits["blocks"]> = {};
  const block = (i: number) => (blocks[i] ??= {});
  if (scene.mask !== null)
    base.blocks.forEach((b, i) => {
      const on = (scene.mask! & (1 << i)) !== 0;
      if (on !== b.enabled) block(i).enabled = on;
    });
  for (const p of scene.params) {
    if (scene.reserve[p.block] || p.block >= base.blocks.length || p.slot >= PARAMS) continue; // the reserve's params win
    (block(p.block).params ??= {})[p.slot] = bitsToFloat(p.bits);
  }
  for (const [b, r] of Object.entries(scene.reserve)) {
    const i = Number(b);
    block(i).fxid = r.fxid;
    block(i).params = Object.fromEntries(r.params.map((bits, j) => [j, bitsToFloat(bits)]));
  }
  const footswitches = scene.ctrl ? base.footswitches.map((list, n) => (n < SCENE_CTRLS ? blockMaskOf(scene.ctrl![n]) : list)) : null;
  return {
    ...(Object.keys(blocks).length ? { blocks } : {}),
    ...(footswitches ? { footswitches } : {}),
    ...(scene.volume !== null ? { volume: scene.volume } : {}),
    ...(scene.bpm !== null ? { bpm: scene.bpm } : {}),
  };
}

/** The base with `scene` applied: what the pedal plays when the scene is selected (`compoe`); the base without one. */
export function applyScene(base: PresetState, scene: Scene | null): PresetState {
  return scene ? toPresetState(base.slot, editPrst(base.prst, sceneEdits(base, scene)), base.device) : base;
}

/**
 * What a CTRL footswitch shows, like the pedal's scene screen (cenas 0.8.4): the effect that plays in its block when it
 * has one block, "CTRL n" with more, null without blocks. `pre2`: the CTRL switches the PRE 2 too.
 */
export function ctrlLabel(p: PresetState, n: number, pre2 = false): string | null {
  const blocks = blockMaskOf(ctrlMasks(p)[n] ?? 0);
  if (pre2) return blocks.length ? `CTRL ${n + 1}` : "PRE 2";
  if (!blocks.length) return null;
  if (blocks.length > 1) return `CTRL ${n + 1}`;
  const b = p.blocks[blocks[0]];
  return b?.model?.name ?? b?.code ?? `CTRL ${n + 1}`;
}

/** The parameter a held CTRL moves (" · Gain to 80 in 1.5 s"), or "" when the pedal doesn't move it: off, or chosen on another effect. */
function sweepText(p: PresetState, s: CtrlSweep | null): string {
  const b = s ? p.blocks[s.block] : undefined;
  if (!s || !s.time || !b || !sweepIsOn(s.effect, b.fxid)) return "";
  const info = b.model?.params.find((x) => x.index === s.slot);
  const name = info?.name ?? `#${s.slot + 1}`;
  const value = formatParamValue(info, bitsToFloat(s.bits));
  const curve = sweepCurve(s.effect);
  return t` · ${b.code} ${name} to ${value} in ${s.time / 10} s` + (curve === "slow" ? t` (slow curve)` : curve === "fast" ? t` (fast curve)` : "");
}

/** What a stored CTRL switches ("DST + PRE 2 · momentary · DST Gain to 80 in 1.5 s"), or "None". */
function ctrlText(p: PresetState, mask: number, sweep: CtrlSweep | null): string {
  const names = [...blockMaskOf(mask).map((i) => p.blocks[i]?.code ?? `#${i}`), ...(mask & CTRL_PRE2 ? ["PRE 2"] : [])];
  // With more than one block (the PRE 2 counts) the CTRL only switches them; the pedal keeps the choice for later.
  return (names.join(" + ") || t`None`) + (mask & CTRL_MOMENTARY ? t` · momentary` + (names.length === 1 ? sweepText(p, sweep) : "") : "");
}

/** What a scene changes from the base, as rows of the unsaved-changes table (Block, Parameter, Base, Scene). */
export function sceneRows(base: PresetState, scene: Scene, baseExtras: CtrlExtras = NO_EXTRAS): ChangeRow[] {
  const played = applyScene(base, scene);
  const rows = diffPresets(base, played).filter((r) => r.parameter !== "CTRL assignments");
  if (scene.pre2 !== null) rows.push({ block: null, parameter: "PRE 2", saved: "", now: scene.pre2 ? "On" : "Off" });
  if (scene.ctrl) {
    const was = fullMasks(base, baseExtras);
    const wasSweeps = liveSweeps(baseExtras);
    const sweeps = liveSweeps(ctrlExtras(null, scene));
    const switches = sceneCtrlSwitches(base.device);
    scene.ctrl.forEach((m, n) => {
      if (m === was[n] && sweepKey(sweeps[n]) === sweepKey(wasSweeps[n])) return;
      rows.push({ block: null, parameter: `CTRL ${n + 1} (${switches[n]})`, saved: ctrlText(base, was[n], wasSweeps[n]), now: ctrlText(played, m, sweeps[n]) });
    });
  }
  return rows;
}

export interface CapturedScene {
  scene: Scene;
  /** Differences a scene can't hold: they stay out of it (and the pedal plays the base's value) */
  dropped: string[];
}

/**
 * The scene that makes the base sound like `now` (`captura`): blocks on/off, volume, tempo, the parameters that differ,
 * another effect in PRE, AMP or CAB, on or on a CTRL (the reserve, with its 15 parameters) and the blocks of CTRL 1-4. A CTRL switched on
 * (`ctrlOn[n]`, the footswitches on screen) is undone in the on/off mask: the scene holds the sound with every CTRL off,
 * as it starts on the pedal. `prev` keeps its name and PRE 2 state. `extras`: the PRE 2 and momentary bits and the
 * sweeps of the CTRLs now and in the base.
 */
export function captureScene(base: PresetState, now: PresetState, k: number, prev: Scene | null = null, ctrlOn: readonly boolean[] = [], extras = { now: NO_EXTRAS, base: NO_EXTRAS }): CapturedScene {
  const dropped: string[] = [];
  const scene: Scene = { name: prev?.name ?? defaultSceneName(k), mask: null, volume: null, bpm: null, params: [], reserve: {}, pre2: prev?.pre2 ?? null, ctrl: null };
  const whole = new Set<number>(); // blocks whose params aren't diffed (the reserve holds them, or the block is off)
  const used = enabledMask(now) | ctrlUse(now);
  now.blocks.forEach((b, i) => {
    const was = base.blocks[i];
    if (!was || b.fxid === was.fxid) return;
    if (!RESERVE_BLOCKS.includes(i)) return void dropped.push(t`${b.code} model (this scene doesn't use the block, and the preset or another scene does)`);
    if (!(used & (1 << i))) return void dropped.push(t`${b.code} model (the block is off in this scene)`);
    scene.reserve[i] = { fxid: b.fxid, params: Array.from({ length: PARAMS }, (_, j) => floatToBits(b.params[j] ?? 0)) };
  });
  // A model a scene can't hold keeps the base's model, so its params would mean something else: leave them out.
  now.blocks.forEach((b, i) => {
    if (base.blocks[i] && b.fxid !== base.blocks[i].fxid) whole.add(i);
  });
  const ctrl = fullMasks(now, extras.now);
  const sweeps = liveSweeps(extras.now);
  if (ctrl.join() !== fullMasks(base, extras.base).join() || sweeps.map(sweepKey).join(";") !== liveSweeps(extras.base).map(sweepKey).join(";")) {
    scene.ctrl = ctrl;
    if (sweeps.some(Boolean)) scene.sweeps = sweeps;
  }
  let mask = enabledMask(now);
  ctrlOn.forEach((on, n) => {
    if (on && n < SCENE_CTRLS) mask ^= ctrl[n];
  });
  mask &= BLOCK_MASK;
  if (mask !== (enabledMask(base) & BLOCK_MASK)) scene.mask = mask;
  if (now.volume !== base.volume) scene.volume = now.volume;
  if (now.bpm !== base.bpm) scene.bpm = now.bpm;
  now.blocks.forEach((b, i) => {
    const was = base.blocks[i];
    if (!was || whole.has(i)) return;
    for (let slot = 0; slot < PARAMS; slot++) {
      const bits = floatToBits(b.params[slot] ?? 0);
      if (bits !== floatToBits(was.params[slot] ?? 0)) scene.params.push({ block: i, slot, bits });
    }
  });
  if (now.order.join() !== base.order.join()) dropped.push("Chain order");
  if (now.footswitches.some((l, i) => i >= SCENE_CTRLS && l.join() !== base.footswitches[i]?.join())) dropped.push(t`CTRL 5-8 assignments (a scene holds CTRL 1-4)`);
  if (now.name !== base.name) dropped.push("Preset name");
  if (JSON.stringify(now.gp200) !== JSON.stringify(base.gp200)) dropped.push("Patch settings");
  return { scene, dropped };
}

/** A scene that changes nothing: saving it removes the scene, like the pedal does. */
export const sceneIsEmpty = (s: Scene): boolean =>
  s.mask === null && s.volume === null && s.bpm === null && s.params.length === 0 && Object.keys(s.reserve).length === 0 && s.pre2 === null && s.ctrl == null;

/** The record's scenes with scene `k` replaced (null removes it); an empty scene is removed. */
export function withScene(record: SceneRecord | null, k: number, scene: Scene | null): (Scene | null)[] {
  return scenesOf(record).map((s, i) => (i === k ? (scene && !sceneIsEmpty(scene) ? scene : null) : s));
}

/** Fxid family of the SnapTones, which the reserve can't play. */
const SNAPTONE = 0x0f;
/** Where a guest is suggested, in the pedal's order: MOD, EQ, DST, PRE, DLY, RVB, WAH. */
const FREE_BLOCKS: readonly number[] = [7, 6, 2, 0, 8, 9, 1];

/** Blocks the EXP 1 toggle switches (WAH and VOL only). */
const exp1Use = (p: PresetState): number =>
  (p.gp200?.exp ?? []).slice(0, 6).reduce((m, e) => (e.block === 1 || e.block === 10 ? m | (1 << e.block) : m), 0);
/** Blocks a preset uses: on, on a CTRL, or on the EXP 1 toggle. */
const presetUse = (p: PresetState): number => enabledMask(p) | ctrlUse(p) | exp1Use(p);
/** Blocks scene `s` of `base` uses. */
function sceneUse(base: PresetState, s: Scene): number {
  const ctrl = s.ctrl ? s.ctrl.reduce((m, c) => m | (c & BLOCK_MASK), 0) | ctrlUse(base, SCENE_CTRLS) : ctrlUse(base);
  return ((s.mask ?? enabledMask(base)) & BLOCK_MASK) | ctrl | exp1Use(base);
}

/** A scene can hold this effect itself: PRE, AMP or CAB, not a SnapTone, not a guest that needs the block's slice. */
const fitsReserve = (block: number, fxid: number): boolean =>
  RESERVE_BLOCKS.includes(block) && fxid >>> 24 !== SNAPTONE && !(block !== 5 && guestsOf(block).some((g) => g.fxid === fxid && g.sliceKb > 0));

/** `base` with the effects `now` has in `blocks`: model, parameters, and the EXP and knob targets on them (`modulo_copia`). */
function withEffects(base: PresetState, now: PresetState, blocks: readonly number[]): PresetState {
  if (!blocks.length) return base;
  const kept = (was: { block: number | null } | undefined, is: { block: number | null }) => is.block !== null && was?.block === is.block && blocks.includes(is.block);
  const exp = (now.gp200?.exp ?? []).flatMap((e, i) => (kept(base.gp200?.exp[i], e) ? [[i, { param: e.param, max: e.max, min: e.min }] as const] : []));
  const knobs = (now.gp200?.quickAccess ?? []).flatMap((q, i) => (kept(base.gp200?.quickAccess[i], q) ? [[i, { param: q.param }] as const] : []));
  const edits: PresetEdits = {
    blocks: Object.fromEntries(blocks.map((b) => [b, { fxid: now.blocks[b].fxid, params: Object.fromEntries(now.blocks[b].params.map((v, j) => [j, v])) }])),
    ...(exp.length || knobs.length ? { gp200: { exp: Object.fromEntries(exp), quickAccess: Object.fromEntries(knobs) } } : {}),
  };
  return toPresetState(base.slot, editPrst(base.prst, edits), base.device);
}

export interface SceneSavePlan extends CapturedScene {
  /** The preset the scenes are differences from: holds the effects of `everywhere`, so it is written before them */
  base: PresetState;
  /** Blocks whose new effect goes to the preset and every scene */
  everywhere: number[];
  /** Those of `everywhere` that the preset or another scene uses: their sound changes too */
  asked: number[];
  /** The other scenes as they are stored with it (scene `k` is `scene`) */
  scenes: (Scene | null)[];
  /** A block nothing uses that takes an asked effect as a guest, which changes no other sound */
  suggestion: { block: number; effect: string } | null;
}

/**
 * What saving the Rig's sound as scene `k` stores, by the pedal's rule for a changed effect (gp-200-re RFC-0043, ADR-0046:
 * `analisa` and `promove_ram` in mods/gp-snap/src/troca_teste.inc). A scene keeps its own effect in PRE, AMP and CAB, the
 * same one in every scene that has one; any other goes to the preset and every scene, or stays out when this scene
 * doesn't use the block and something else does.
 */
export function planSceneSave(base: PresetState, now: PresetState, k: number, record: SceneRecord | null, ctrlOn: readonly boolean[] = [], extras = { now: NO_EXTRAS, base: NO_EXTRAS }): SceneSavePlan {
  const scenes = scenesOf(record);
  const others = scenes.filter((s, i): s is Scene => i !== k && s !== null);
  const everywhere: number[] = [];
  const asked: number[] = [];
  now.blocks.forEach((b, i) => {
    if (!base.blocks[i] || b.fxid === base.blocks[i].fxid || scenes[k]?.reserve[i]?.fxid === b.fxid) return;
    const taken = others.find((s) => s.reserve[i])?.reserve[i].fxid;
    const fits = fitsReserve(i, b.fxid);
    if (fits && taken === b.fxid) return; // the scenes share it
    const bit = 1 << i;
    if (!(presetUse(base) & bit) && !others.some((s) => !s.reserve[i] && sceneUse(base, s) & bit)) everywhere.push(i);
    else if (presetUse(now) & bit && (!fits || taken !== undefined)) {
      everywhere.push(i);
      asked.push(i);
    }
  });

  // The old effect's parameters mean nothing to the new one. A scene with its own effect in the block keeps it, unless
  // the new one was asked for in every scene.
  const strip = (s: Scene): Scene => {
    const gone = everywhere.filter((b) => asked.includes(b) || !s.reserve[b]);
    return { ...s, params: s.params.filter((p) => !gone.includes(p.block)), reserve: Object.fromEntries(Object.entries(s.reserve).filter(([b]) => !gone.includes(Number(b)))) };
  };
  const next = withEffects(base, now, everywhere);
  const captured = captureScene(next, now, k, scenes[k], ctrlOn, extras);

  let suggestion: SceneSavePlan["suggestion"] = null;
  if (asked.length) {
    const use = scenes.reduce((m, s) => (s ? m | sceneUse(base, s) : m), presetUse(base) | presetUse(now));
    for (const b of asked) {
      const { fxid, model, code } = now.blocks[b];
      if (b === 5 || fxid >>> 24 === SNAPTONE) continue;
      const free = FREE_BLOCKS.find((d) => d !== b && !(use & (1 << d)) && now.blocks[d].fxid === base.blocks[d].fxid && modelsFor(base.device, d).some((m) => m.fxid === fxid));
      if (free === undefined) continue;
      suggestion = { block: free, effect: model?.name ?? code };
      break;
    }
  }
  const stored = scenes.map((s) => {
    const kept = s && strip(s);
    return kept && !sceneIsEmpty(kept) ? kept : null;
  });
  return { ...captured, base: next, everywhere, asked, scenes: stored, suggestion };
}
