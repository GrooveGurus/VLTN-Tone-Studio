// Scenes of the active preset on a pedal running the GrooveGurus mod (feature "modScenes"): read them, play one on the
// pedal to edit it on the Rig, and write it back. The device store owns the connection; this store asks its driver.
import { create } from "zustand";
import { NOTIFY, SCENE_CTRLS, encodeSceneRecord, type ModSettings, type Scene } from "@/gp200/lib/mod-service.mjs";
import { playPreset } from "@/screens/rig/edits";
import { useHistory } from "@/screens/rig/history";
import { useModGuests } from "@/gp200/app/guest-store";
import { DeviceError, getDriver, onSceneEvent, useDevice } from "./device";
import type { PresetState } from "./device-types";
import type { SceneList, SlotScenes } from "./driver/types";
import { applyScene, ctrlExtras, ctrlMasks, planSceneSave, sceneIsEmpty, sceneName, scenesOf, withScene, type CtrlExtras, type SceneSavePlan } from "./scenes-model";
import { t } from "@lingui/core/macro";

export interface ScenesState {
  /** The record of the active slot as last read; null before the first read or without the feature */
  current: SlotScenes | null;
  loading: boolean;
  /** Why the last read failed */
  error: string | null;
  /** The failure itself (a mod status, a timeout), for the pedal's notice */
  errorCause: unknown;
  /** Scene records on the pedal (used per slot, free) */
  list: SceneList | null;
  /** What the pedal reports (NOTIFY): scene mode and the scene it plays (null = the base) */
  pedal: { sceneMode: boolean; activeScene: number | null } | null;
  /** What the editor edits: the preset, or its scenes (the footswitches on screen). Follows the pedal's scene mode
   * when that changes; picked in the title bar otherwise */
  mode: "preset" | "scene";
  /** The scene the Rig plays and edits (0-3), or null: edits then go to the base preset as usual */
  editing: number | null;
  /** A scene write is on its way */
  writing: boolean;
  /** When the last scene write of this app ended (ms): the pedal's AVISO about it is an echo, not a change on the pedal */
  lastWriteAt: number;
  /** CTRL 1-4 switched on from the footswitches on screen; all off on every scene change, like the pedal */
  ctrlOn: boolean[];
  /** Momentary CTRLs changed here and not saved yet (bit n = CTRL n + 1); null: as the scene (or the base) has them */
  momentary: number | null;
  /** The mod's own settings; null until read */
  settings: ModSettings | null;

  /** Read the active slot's scenes and the record list again. */
  refresh(): Promise<void>;
  /** Play scene `k` on the pedal (the base when it isn't saved yet); Rig edits then build that scene. */
  edit(k: number): Promise<void>;
  /** Play the base again and stop editing the scene. */
  leave(): Promise<void>;
  /** What saving the Rig's sound as scene `k` would store (nothing is written), with what stays out of it. */
  capture(k: number): SceneSavePlan;
  /**
   * Save what the Rig plays now as scene `k` (its differences from the saved preset), named `name` when given (cleaned
   * for the pedal), else keeping the scene's name. Saving while another scene is edited moves the edit to `k`: the sound
   * now lives there, and the scene it came from stays as stored.
   *
   * A changed effect a scene can't hold goes to the preset and every scene (`capture(k).everywhere`): the preset is
   * written first. `approved` lists the blocks the player agreed to; any other refuses the save before a write. The
   * caller backs up the slot.
   */
  save(k: number, name?: string, approved?: readonly number[]): Promise<SceneSavePlan>;
  rename(k: number, name: string): Promise<void>;
  remove(k: number): Promise<void>;
  /** CTRL `n` (0-3) footswitch: switch its blocks on the Rig, like the pedal in scene mode. */
  toggleCtrl(n: number): void;
  /** Make CTRL `n` (0-3) momentary, or not, in the scene being edited; saving the scene stores it. */
  toggleMomentary(n: number): void;
  /** Read the mod's settings again. */
  refreshSettings(): Promise<void>;
  /** Change some of the mod's settings on the pedal, which stores them at once. */
  changeSettings(change: Partial<ModSettings>): Promise<void>;
  /** Edit the preset or its scenes; back to "preset" while a scene is edited plays the base again. */
  setMode(mode: "preset" | "scene"): Promise<void>;
}

/** The PRE 2 and momentary bits of CTRL 1-4 as the Rig plays them: the edited scene's (or the base's), with the edits. */
export function liveExtras(s: Pick<ScenesState, "current" | "editing" | "momentary">): CtrlExtras {
  const record = s.current?.record ?? null;
  const stored = ctrlExtras(record, s.editing === null ? null : scenesOf(record)[s.editing]);
  return { ...stored, momentary: s.momentary ?? stored.momentary };
}

const CTRLS_OFF = (): boolean[] => Array(SCENE_CTRLS).fill(false);

/** The scene the pedal plays in scene mode (null: scene mode off, or the base playing). */
const pedalScene = (p: ScenesState["pedal"]): number | null => (p?.sceneMode ? p.activeScene : null);

/**
 * Make the Rig play `target`: live edits for what the pedal takes live, and the CTRL assignments on the Rig (the GP-200
 * takes them with a preset write only), so saving the scene keeps its CTRLs. CTRLs start off; the undo history restarts.
 */
async function playOnRig(target: PresetState) {
  await playPreset(target);
  const d = dev();
  if (d.preset && d.preset.footswitches.some((l, i) => l.join() !== target.footswitches[i]?.join())) d.setFootswitches(target.footswitches);
  useScenes.setState({ ctrlOn: CTRLS_OFF(), momentary: null });
  useHistory.getState().clear();
}

/**
 * After a write of the scene being edited the pedal goes back to the base and the app re-reads what plays. The scene
 * stays selected: once the write is done and that re-read has come (or after a while without it), the Rig plays the
 * saved scene again.
 */
let resume: { k: number; written: boolean; synced: boolean; timer?: ReturnType<typeof setTimeout>; rig?: { preset: PresetState; ctrlOn: boolean[]; momentary: number | null } } | null = null;
const RESUME_FALLBACK_MS = 1500;

async function resumeScene() {
  const r = resume;
  if (!r || !r.written || !r.synced) return;
  clearTimeout(r.timer);
  resume = null;
  const { editing, current } = useScenes.getState();
  const base = dev().saved;
  if (editing !== r.k || !base || dev().status !== "connected") return;
  try {
    // A rename or a delete gives the Rig back what it played (edits not saved into the scene yet included); a save
    // plays the scene as stored.
    if (r.rig) {
      await playOnRig(r.rig.preset);
      useScenes.setState({ ctrlOn: r.rig.ctrlOn, momentary: r.rig.momentary });
    } else await playOnRig(applyScene(base, scenesOf(current?.record ?? null)[r.k]));
  } catch {
    useScenes.setState({ editing: null });
  }
}

const dev = () => useDevice.getState();

function driverFor(write: boolean) {
  const d = dev();
  const driver = getDriver();
  if (!driver || d.status !== "connected") throw new DeviceError("not-connected", t`The pedal is not connected`);
  if (!d.can(write ? "modScenesWrite" : "modScenes") || !driver.readScenes) throw new DeviceError("unsafe", write ? t`The pedal's mod can't write scenes` : t`The pedal doesn't run the GrooveGurus mod`);
  if (d.busy) throw new DeviceError("busy", t`Wait until the ${d.busy.kind} finishes`);
  return driver;
}

export const useScenes = create<ScenesState>((set, get) => {
  /** Reads of an older slot that finish late are dropped. */
  let readSeq = 0;

  const writable = () => {
    const { current } = get();
    const slot = dev().slot;
    if (slot === null || !current || current.slot !== slot) throw new DeviceError("busy", t`The scenes of this preset are still being read`);
    if (current.bytes && !current.record) throw new DeviceError("unsafe", t`These scenes were saved by a newer mod (${current.error ?? t`unknown format`}); Tone Studio can only show that they exist`);
    return { slot, current };
  };

  /** `keepRig`: the Rig plays the same again after the write (rename, delete), not the stored scene (save). */
  const write = async (slot: number, scenes: (Scene | null)[], keepRig = false) => {
    const driver = driverFor(true);
    set({ writing: true });
    const k = get().editing;
    const rig = keepRig && dev().preset ? { preset: dev().preset!, ctrlOn: get().ctrlOn, momentary: get().momentary } : undefined;
    resume = k === null ? null : { k, written: false, synced: false, ...(rig ? { rig } : {}) };
    try {
      const record = get().current?.record;
      const stored = await driver.writeScenes!(slot, scenes, record?.pre2 ?? null, record?.momentary ?? 0, record?.sweeps);
      set({ current: stored, error: null });
      if (resume) {
        // The pedal went back to the base (it reloads the active preset after a write): play the scene again.
        resume.written = true;
        resume.timer = setTimeout(() => {
          if (resume) resume.synced = true;
          void resumeScene();
        }, RESUME_FALLBACK_MS);
        void resumeScene();
      }
      await readList();
      return stored;
    } catch (e) {
      resume = null;
      throw e;
    } finally {
      set({ writing: false, lastWriteAt: Date.now() });
    }
  };

  /** The scenes failed after the preset was written: put the preset, its scenes and the Rig's sound back. */
  const undoPreset = async (slot: number, base: PresetState, before: SlotScenes, rig: { preset: PresetState; ctrlOn: boolean[]; momentary: number | null }, cause: unknown) => {
    set({ writing: true });
    try {
      await dev().writePreset(slot, base.prst);
      set({ current: await driverFor(true).writeScenes!(slot, scenesOf(before.record), before.record?.pre2 ?? null, before.record?.momentary ?? 0, before.record?.sweeps) });
      await playOnRig(rig.preset);
      set({ ctrlOn: rig.ctrlOn, momentary: rig.momentary });
    } catch {
      const why = (cause as Error)?.message ?? String(cause);
      throw new DeviceError("unsafe", t`The scene wasn't saved (${why}), and the preset couldn't be put back, so it may already have the new effect. Its earlier version is in Replaced presets.`);
    }
  };

  const readList = async () => {
    const driver = getDriver();
    if (!driver?.readSceneList || !dev().can("modScenes")) return;
    try {
      set({ list: await driver.readSceneList() });
    } catch {
      // the list is a convenience (marks, free count); the next event reads it again
    }
  };

  return {
    current: null,
    loading: false,
    error: null,
    errorCause: null,
    list: null,
    pedal: null,
    mode: "preset",
    editing: null,
    writing: false,
    lastWriteAt: 0,
    ctrlOn: CTRLS_OFF(),
    momentary: null,
    settings: null,

    async refresh() {
      const slot = dev().slot;
      const driver = getDriver();
      if (slot === null || !driver?.readScenes || !dev().can("modScenes") || dev().status !== "connected") return;
      const seq = ++readSeq;
      set({ loading: true });
      try {
        const current = await driver.readScenes(slot);
        if (seq === readSeq) set({ current, error: null, errorCause: null });
      } catch (e) {
        if (seq === readSeq) set({ error: (e as Error)?.message ?? String(e), errorCause: e });
      } finally {
        if (seq === readSeq) set({ loading: false });
      }
      await readList();
      if (get().settings === null) await get().refreshSettings();
    },

    async edit(k) {
      driverFor(false);
      const { current } = writable();
      const base = dev().saved;
      if (!base) throw new DeviceError("busy", t`The preset is still being read`);
      const scene = scenesOf(current.record)[k];
      set({ editing: k, mode: "scene" });
      try {
        await playOnRig(applyScene(base, scene));
      } catch (e) {
        set({ editing: null });
        throw e;
      }
    },

    async leave() {
      const base = dev().saved;
      resume = null;
      set({ editing: null, ctrlOn: CTRLS_OFF(), momentary: null });
      useHistory.getState().clear();
      if (base && dev().status === "connected") await playOnRig(base);
    },

    capture(k) {
      const { current } = writable();
      const { saved, preset } = dev();
      if (!saved || !preset) throw new DeviceError("busy", t`The preset is still being read`);
      return planSceneSave(saved, preset, k, current.record, get().ctrlOn, { now: liveExtras(get()), base: ctrlExtras(current.record) });
    },

    async save(k, name, approved = []) {
      const { slot, current } = writable();
      const plan = get().capture(k);
      if (name !== undefined) plan.scene.name = sceneName(name, k);
      const scenes = plan.scenes.map((s, i) => (i !== k ? s : sceneIsEmpty(plan.scene) ? null : plan.scene));
      const changesPreset = plan.everywhere.length > 0;
      if (plan.everywhere.some((b) => !approved.includes(b)))
        throw new DeviceError("unsafe", t`This save changes an effect in the preset and every scene. Check the changes and save again.`);
      const base = dev().saved!;
      const rig = { preset: dev().preset!, ctrlOn: get().ctrlOn, momentary: get().momentary };
      if (changesPreset) {
        // What the pedal would refuse is checked before the preset changes.
        driverFor(true);
        if (!current.bytes && get().list?.free === 0 && scenes.some((s) => s))
          throw new DeviceError("unsafe", t`The pedal has no room for the scenes of one more preset. Delete the scenes of a preset you don't use.`);
        encodeSceneRecord({ owner: 2, scenes, pre2: current.record?.pre2 ?? null, momentary: current.record?.momentary ?? 0, sweeps: current.record?.sweeps });
      }
      // The pedal goes back to the base after the write; the scene that plays again on the Rig is the one saved.
      const editing = get().editing;
      if (editing !== null && editing !== k) set({ editing: k });
      let presetWritten = false;
      try {
        if (changesPreset) {
          set({ writing: true });
          await dev().writePreset(slot, plan.base.prst);
          presetWritten = true;
          useHistory.getState().clear();
        }
        await write(slot, scenes);
      } catch (e) {
        if (editing !== null && get().editing === k) set({ editing });
        if (presetWritten) await undoPreset(slot, base, current, rig, e);
        throw e;
      } finally {
        if (changesPreset) set({ writing: false, lastWriteAt: Date.now() });
      }
      return plan;
    },

    async rename(k, name) {
      const { slot, current } = writable();
      const scene = scenesOf(current.record)[k];
      if (!scene) throw new DeviceError("unsafe", t`Save the scene before naming it`);
      const next = sceneName(name, k);
      if (next === scene.name) return;
      await write(slot, withScene(current.record, k, { ...scene, name: next }), true);
    },

    async remove(k) {
      const { slot, current } = writable();
      if (!scenesOf(current.record)[k]) return;
      await write(slot, withScene(current.record, k, null), true);
    },

    toggleMomentary(n) {
      if (get().editing === null || !dev().mod?.caps.gestures) return;
      set({ momentary: liveExtras(get()).momentary ^ (1 << n) });
    },

    async refreshSettings() {
      const driver = getDriver();
      if (!driver?.readModSettings || !dev().can("modSettings")) return;
      try {
        const settings = await driver.readModSettings();
        if (getDriver() === driver) set({ settings });
      } catch {
        // the settings card says they aren't read; the next settings notify, or opening Device, reads them again
      }
    },

    async changeSettings(change) {
      const driver = getDriver();
      if (dev().status !== "connected" || !driver?.writeModSettings || !dev().can("modSettingsWrite")) throw new DeviceError("not-connected", t`The pedal is not connected`);
      set({ lastWriteAt: Date.now() });
      try {
        set({ settings: await driver.writeModSettings(change) });
      } catch (e) {
        await get().refreshSettings();
        throw e;
      } finally {
        set({ lastWriteAt: Date.now() });
      }
    },

    async setMode(mode) {
      if (mode === get().mode) return;
      set({ mode });
      if (mode === "preset" && get().editing !== null) await get().leave();
    },

    toggleCtrl(n) {
      const d = dev();
      const p = d.preset;
      const mask = p ? (ctrlMasks(p)[n] ?? 0) : 0;
      if (!p || !mask) return;
      p.blocks.forEach((b, i) => {
        if (mask & (1 << i)) d.setBlockEnabled(i, !b.enabled);
      });
      set({ ctrlOn: get().ctrlOn.map((on, i) => (i === n ? !on : on)) });
    },
  };
});

// Follow the connection: read the scenes of each preset that becomes active; forget them when the pedal goes away.
useDevice.subscribe((s, p) => {
  const usable = s.status === "connected" && s.features.includes("modScenes");
  const wasUsable = p.status === "connected" && p.features.includes("modScenes");
  if (!usable) {
    resume = null;
    if (useModGuests.getState().byBlock || useModGuests.getState().ownModels) useModGuests.setState({ byBlock: null, ownModels: false });
    if (wasUsable || useScenes.getState().current)
      useScenes.setState({ current: null, list: null, pedal: null, mode: "preset", editing: null, error: null, loading: false, ctrlOn: CTRLS_OFF(), momentary: null, settings: null });
    return;
  }
  if (!wasUsable) {
    useModGuests.setState({ ownModels: s.mod?.caps.suite ?? false });
    void readGuests();
  }
  if (!wasUsable || s.slot !== p.slot) {
    resume = null;
    // Another preset: the scene the pedal plays in it (if any) is what the Rig edits now; its NOTIFY corrects it.
    const k = pedalScene(useScenes.getState().pedal);
    useHistory.getState().clear();
    useScenes.setState({ editing: k, ...(k !== null ? { mode: "scene" as const } : {}), ctrlOn: CTRLS_OFF(), momentary: null, ...(s.slot !== useScenes.getState().current?.slot ? { current: null } : {}) });
    void useScenes.getState().refresh();
    return;
  }
  // The re-read of what plays after our own write: the scene being edited can play again.
  if (resume && s.saved !== p.saved) {
    resume.synced = true;
    void resumeScene();
  }
});

/** The mod's guests of every block, once per connection: the model picker lists them after the block's own models. */
async function readGuests() {
  const driver = getDriver();
  if (!driver?.readModGuests || !dev().can("modGuests")) return;
  try {
    const byBlock: Record<number, Awaited<ReturnType<NonNullable<typeof driver.readModGuests>>>> = {};
    for (let b = 0; b < 11; b++) byBlock[b] = await driver.readModGuests(b);
    if (getDriver() === driver) useModGuests.setState({ byBlock });
  } catch {
    // without the list the picker shows the block's own models; a preset's guest still shows by its origin
  }
}

let recordTimer: ReturnType<typeof setTimeout> | undefined;
onSceneEvent((e) => {
  const prev = useScenes.getState().pedal;
  const pedal = { sceneMode: e.sceneMode, activeScene: e.activeScene };
  const changed = !prev || prev.sceneMode !== pedal.sceneMode || prev.activeScene !== pedal.activeScene;
  // The pedal took over the sound (another scene, scene mode, its base): the editor follows it. With a scene playing
  // in scene mode the Rig edits that scene (the pedal re-reads it as the base plus the scene), so edits made on the
  // pedal or here are saved into the scene, not into the slot; the base or scene mode off edits the preset again. Not
  // after our own write, when the pedal goes back to the base by itself (the scene plays again on the Rig).
  const k = pedalScene(pedal);
  // Our write sends the pedal back to the base: a scene picked on the pedal meanwhile is the player's, and wins.
  const ours = useScenes.getState().writing || (resume !== null && k === null);
  const follow = (e.events & NOTIFY.SCENE) !== 0 && changed && !ours;
  if (follow && resume) {
    clearTimeout(resume.timer);
    resume = null;
  }
  // Scene mode switched on the pedal (double tap on CTRL 1): the editor follows it.
  const modeChanged = !prev || prev.sceneMode !== pedal.sceneMode;
  if (follow) useHistory.getState().clear();
  useScenes.setState({
    pedal,
    ...(modeChanged ? { mode: pedal.sceneMode ? "scene" : "preset" } : {}),
    ...(follow ? { editing: k, ctrlOn: CTRLS_OFF(), momentary: null, ...(k !== null ? { mode: "scene" as const } : {}) } : {}),
  });
  if (e.events & NOTIFY.SETTINGS) void useScenes.getState().refreshSettings();
  if (e.events & NOTIFY.RECORD && !useScenes.getState().writing) {
    clearTimeout(recordTimer);
    recordTimer = setTimeout(() => void useScenes.getState().refresh(), 200);
  }
});
