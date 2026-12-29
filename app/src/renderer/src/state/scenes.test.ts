// Scenes of the GrooveGurus mod on the simulated GP-200: the firmware's capture/compose rules (scenes-model.ts) and
// the scenes store end to end (read, play a scene to edit it, save, rename, delete, follow the pedal).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CTRL_MOMENTARY, CTRL_PRE2, decodeSceneRecord, encodeSceneRecord, floatToBits, sweepEffect } from "@/gp200/lib/mod-service.mjs";
import { getDriver, useDevice } from "./device";
import type { PresetEdits, PresetState } from "./device-types";
import type { Gp200Driver } from "./driver/gp200-driver";
import { defaultParamsFor, editPrst, modelsFor, toPresetState } from "./preset-codec";
import { useModGuests } from "@/gp200/app/guest-store";
import { applyScene, captureScene, planSceneSave, sceneCtrlSwitches, sceneIsEmpty, sceneName, sceneNameError, sceneRows, withScene } from "./scenes-model";
import { liveExtras, useScenes } from "./scenes";

const stored = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, String(v)),
  removeItem: (k: string) => void stored.delete(k),
});

/** The mod's own reverb. */
const CLOUD = 0x0c0000f1;
const dev = () => useDevice.getState();
const scenes = () => useScenes.getState();
const driver = () => getDriver() as Gp200Driver;
const pedal = () => driver().mock!;
const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 5000, interval: 20 });
/** The edit buffer as the simulated pedal holds it now. */
const onPedal = async () => toPresetState(dev().slot!, await driver().readEditBuffer(""), dev().device);

describe("scene capture and compose (the firmware's rules)", () => {
  beforeAll(async () => {
    await dev().connect("mock", { mockDevice: "gp200", mockMod: true });
  }, 30_000);
  afterAll(async () => {
    await dev().disconnect();
  });

  it("captures on/off, volume, tempo and the params that differ, and composes them back", () => {
    const base = dev().saved!;
    const now = toPresetState(base.slot, editPrst(base.prst, { volume: base.volume + 7, bpm: 140, blocks: { 2: { enabled: !base.blocks[2].enabled }, 3: { params: { 0: 7.5 } } } }), base.device);
    const { scene, dropped } = captureScene(base, now, 1);
    expect(dropped).toEqual([]);
    expect(scene.name).toBe("CENA B");
    expect(scene.volume).toBe(base.volume + 7);
    expect(scene.bpm).toBe(140);
    expect(scene.mask! & 0b100).toBe(base.blocks[2].enabled ? 0 : 0b100);
    expect(scene.params).toEqual([{ block: 3, slot: 0, bits: floatToBits(7.5) }]);
    const back = applyScene(base, scene);
    expect(captureScene(base, back, 1).scene).toEqual(scene);
    expect(sceneRows(base, scene).map((r) => r.parameter)).toEqual(expect.arrayContaining(["On/off", "Volume", "Tempo"]));
  });

  it("a model change: the reserve on PRE, AMP and CAB (all 15 params), refused elsewhere", () => {
    const base = dev().saved!;
    const amp = { ...base.blocks[3] };
    const now = toPresetState(
      base.slot,
      editPrst(base.prst, { blocks: { 3: { enabled: true, fxid: amp.fxid + 1, params: { 0: 1 } }, 8: { fxid: base.blocks[8].fxid + 1 } } }),
      base.device,
    );
    const { scene, dropped } = captureScene(base, now, 0);
    expect(scene.reserve[3].fxid).toBe(amp.fxid + 1);
    expect(scene.reserve[3].params).toHaveLength(15);
    expect(scene.params.some((p) => p.block === 3 || p.block === 8)).toBe(false);
    expect(dropped).toEqual([expect.stringMatching(/^DLY model/)]);
  });

  it("an unchanged scene is removed; names are cleaned for the pedal", () => {
    const base = dev().saved!;
    expect(withScene(null, 2, captureScene(base, base, 2).scene)).toEqual([null, null, null, null]);
    expect(sceneName("  Solo é top!  ", 0)).toBe("Solo e top!");
    expect(sceneName("", 3)).toBe("CENA D");
    expect(sceneNameError("Ação")).toMatch(/without accents/);
    expect(sceneNameError("x".repeat(17))).toMatch(/16/);
  });
});

describe("guest effects of the mod (cenas 0.8.x)", () => {
  beforeAll(async () => {
    await dev().connect("mock", { mockDevice: "gp200", mockMod: true });
  }, 30_000);
  afterAll(async () => {
    await dev().disconnect();
  });

  it("reads each block's guests on connect; the picker lists them after the block's own models", async () => {
    await until(() => expect(useModGuests.getState().byBlock?.[7]).toHaveLength(96));
    expect(useModGuests.getState().byBlock?.[3]).toEqual([]); // AMP takes none
    const mod = modelsFor("gp200", 7);
    const own = mod.filter((m) => !m.guest);
    const guests = mod.filter((m) => m.guest);
    expect(own.length).toBeGreaterThan(0);
    expect(mod.slice(0, own.length)).toEqual(own); // natives first
    expect(guests.length).toBeGreaterThan(80);
    expect(guests.every((m) => m.block === "MOD" && m.guest!.from !== "MOD" && m.title.startsWith(`${m.guest!.from} `))).toBe(true);
    expect(new Set(mod.map((m) => m.fxid)).size).toBe(mod.length); // no guest repeats a native id
  });

  it("a guest in a block shows as the pedal names it, with its origin's knobs and defaults", async () => {
    const green = modelsFor("gp200", 7).find((m) => m.guest?.from === "DST" && m.name === "Green OD")!;
    expect(green).toBeDefined();
    await dev().setModel(7, green.fxid);
    const b = dev().preset!.blocks[7];
    expect(b.model).toMatchObject({ title: "DST Green OD", guest: { from: "DST" } });
    expect(b.model!.params.map((p) => p.name)).toEqual(modelsFor("gp200", 2).find((m) => m.fxid === green.fxid)!.params.map((p) => p.name));
    expect(defaultParamsFor("gp200", 7, green.fxid)).toEqual(defaultParamsFor("gp200", 2, green.fxid));
    await until(async () => expect((await onPedal()).blocks[7].fxid).toBe(green.fxid));
    await dev().discard();
  });
});

describe("scenes store on a modded pedal", () => {
  beforeAll(async () => {
    await dev().connect("mock", { mockDevice: "gp200", mockMod: true });
    await until(() => expect(scenes().current?.slot).toBe(dev().slot));
  }, 30_000);
  afterAll(async () => {
    await dev().disconnect();
  });

  it("reads the active preset's scenes (none yet) and the free records", () => {
    expect(dev().features).toContain("modScenesWrite");
    expect(scenes().current).toMatchObject({ record: null, bytes: null });
    expect(scenes().list).toMatchObject({ free: 42, total: 42 });
    // Right after HELLO the pedal says where it is: scene mode off, the base playing.
    expect(scenes().pedal).toEqual({ sceneMode: false, activeScene: null });
  });

  it("saves what the Rig plays as a scene; the pedal stores it and goes back to the base", async () => {
    const base = dev().saved!;
    dev().setVolume(base.volume + 5);
    dev().setBlockEnabled(7, !base.blocks[7].enabled);
    const { dropped } = await scenes().save(1);
    expect(dropped).toEqual([]);
    const rec = decodeSceneRecord(pedal().modScenes(dev().slot!)!);
    expect(rec.scenes[1]).toMatchObject({ name: "CENA B", volume: base.volume + 5 });
    expect(scenes().current?.record?.scenes[1]?.volume).toBe(base.volume + 5);
    expect(scenes().list?.slots.get(dev().slot!)).toBe(0b10);
    // The pedal reloaded the base and said so; the Rig re-reads it.
    await until(() => expect(dev().preset?.volume).toBe(base.volume));
    expect(dev().unsavedChanges).toBe(0);
  });

  it("plays a saved scene on the pedal to edit it, and saves the edit into it", { timeout: 20_000 }, async () => {
    const base = dev().saved!;
    await scenes().edit(1);
    expect(scenes().editing).toBe(1);
    await until(async () => expect((await onPedal()).volume).toBe(base.volume + 5));
    expect((await onPedal()).blocks[7].enabled).toBe(!base.blocks[7].enabled);
    dev().setBpm(150);
    await scenes().save(1);
    expect(decodeSceneRecord(pedal().modScenes(dev().slot!)!).scenes[1]).toMatchObject({ volume: base.volume + 5, bpm: 150 });
    // The pedal went back to the base after the write; the scene stays selected and plays again on the Rig.
    expect(scenes().editing).toBe(1);
    await until(async () => expect((await onPedal()).volume).toBe(base.volume + 5));
    await until(() => expect(dev().preset).toMatchObject({ volume: base.volume + 5, bpm: 150 }));
    expect(scenes().editing).toBe(1);
    expect(dev().saved?.volume).toBe(base.volume);
    await scenes().leave();
  });

  it("saves with a name from the save flow, cleaned for the pedal; capture writes nothing", { timeout: 20_000 }, async () => {
    const base = dev().saved!;
    await scenes().edit(1);
    dev().setBpm(133);
    const before = pedal().modScenes(dev().slot!);
    expect(scenes().capture(1).scene).toMatchObject({ name: "CENA B", bpm: 133 });
    expect(pedal().modScenes(dev().slot!)).toEqual(before);
    await scenes().save(1, "  Verso Ação ");
    expect(decodeSceneRecord(pedal().modScenes(dev().slot!)!).scenes[1]).toMatchObject({ name: "Verso Acao", bpm: 133 });
    expect(scenes().editing).toBe(1);
    await until(() => expect(dev().preset?.bpm).toBe(133));
    expect(dev().saved?.volume).toBe(base.volume);
    await scenes().leave();
  });

  it("saves into another scene: the edit moves there and the scene it came from stays as stored", { timeout: 20_000 }, async () => {
    const base = dev().saved!;
    await scenes().edit(1);
    await until(() => expect(dev().preset?.bpm).toBe(133));
    const b = decodeSceneRecord(pedal().modScenes(dev().slot!)!).scenes[1];
    dev().setVolume(base.volume + 3);
    await scenes().save(3, "Refrao");
    const rec = decodeSceneRecord(pedal().modScenes(dev().slot!)!);
    expect(rec.scenes[1]).toEqual(b);
    expect(rec.scenes[3]).toMatchObject({ name: "Refrao", bpm: 133, volume: base.volume + 3 });
    expect(scenes().editing).toBe(3);
    await until(async () => expect((await onPedal()).volume).toBe(base.volume + 3));
    await scenes().remove(3);
    await scenes().leave();
  });

  it("CTRL 1-4 of a scene: the Rig takes them, the footswitch on screen switches the blocks, the save undoes it", { timeout: 20_000 }, async () => {
    const base = dev().saved!;
    await scenes().edit(3);
    dev().setFootswitches(base.footswitches.map((l, n) => (n === 0 ? [7] : l))); // CTRL 1 (BANK−) on DLY
    const dly = dev().preset!.blocks[7].enabled;
    scenes().toggleCtrl(0);
    expect(scenes().ctrlOn).toEqual([true, false, false, false]);
    expect(dev().preset!.blocks[7].enabled).toBe(!dly);
    await scenes().save(3);
    const saved = decodeSceneRecord(pedal().modScenes(dev().slot!)!);
    expect(saved.format).toBe(4);
    expect(saved.scenes[3]?.ctrl?.[0]).toBe(1 << 7);
    expect(saved.scenes[3]?.mask ?? null).toBeNull(); // the CTRL switched on doesn't go into the scene's sound
    // Playing it again puts its CTRLs on the Rig, all off.
    await until(() => expect(scenes().ctrlOn).toEqual([false, false, false, false]));
    expect(dev().preset?.footswitches[0]).toEqual([7]);
    expect(dev().preset!.blocks[7].enabled).toBe(dly);
    await scenes().leave();
    expect(dev().preset?.footswitches[0]).toEqual(base.footswitches[0]);
    await scenes().remove(3);
  });

  it("edit mode: playing a scene switches to scenes; back to preset plays the base; the pedal's scene mode leads", async () => {
    const base = dev().saved!;
    await scenes().edit(1);
    expect(scenes().mode).toBe("scene");
    await scenes().setMode("preset");
    expect(scenes()).toMatchObject({ mode: "preset", editing: null });
    await until(async () => expect((await onPedal()).volume).toBe(base.volume));
    pedal().setSceneMode(true);
    await until(() => expect(scenes().mode).toBe("scene"));
    pedal().setSceneMode(false);
    await until(() => expect(scenes().mode).toBe("preset"));
  });

  it("back to the base plays the saved preset again", async () => {
    const base = dev().saved!;
    await scenes().edit(1);
    await scenes().leave();
    expect(scenes().editing).toBeNull();
    await until(async () => expect((await onPedal()).volume).toBe(base.volume));
  });

  it("renames and deletes a scene; the last one deletes the record", async () => {
    await scenes().rename(1, "Solo");
    expect(decodeSceneRecord(pedal().modScenes(dev().slot!)!).scenes[1]?.name).toBe("Solo");
    await scenes().remove(1);
    expect(pedal().modScenes(dev().slot!)).toBeNull();
    expect(scenes().current?.record).toBeNull();
  });

  it("follows the pedal: a scene played on the pedal in scene mode is what the editor edits and saves", { timeout: 20_000 }, async () => {
    const base = dev().saved!;
    dev().setVolume(base.volume + 9);
    await scenes().save(2);
    await until(() => expect(dev().preset?.volume).toBe(base.volume));
    await scenes().edit(0);
    pedal().setSceneMode(true);
    pedal().selectScene(2);
    await until(() => expect(scenes().pedal).toEqual({ sceneMode: true, activeScene: 2 }));
    expect(scenes()).toMatchObject({ editing: 2, mode: "scene" });
    await until(() => expect(dev().preset?.volume).toBe(base.volume + 9));
    // The saved preset stays the base: the scene shows as changes, not as the stored preset.
    expect(dev().saved?.volume).toBe(base.volume);
    // Saved as it plays, without an edit: the scene stays as stored (the pedal reports the buffer unmodified, but the
    // base is still the stored preset, so the scene isn't diffed against itself and deleted).
    const stored = decodeSceneRecord(pedal().modScenes(dev().slot!)!).scenes[2];
    await scenes().save(2);
    expect(decodeSceneRecord(pedal().modScenes(dev().slot!)!).scenes[2]).toEqual(stored);
    await until(() => expect(dev().preset?.volume).toBe(base.volume + 9));
    // An edit while the pedal plays the scene goes into the scene, and the slot keeps its preset.
    dev().setBpm(97);
    await scenes().save(scenes().editing!);
    expect(decodeSceneRecord(pedal().modScenes(dev().slot!)!).scenes[2]).toMatchObject({ volume: base.volume + 9, bpm: 97 });
    expect(dev().saved).toMatchObject({ volume: base.volume, bpm: base.bpm });
    expect(scenes().editing).toBe(2);
    await until(() => expect(dev().preset?.bpm).toBe(97));
  });

  it("follows the pedal back to the base: pressing the scene again or scene mode off edits the preset", async () => {
    pedal().selectScene(1);
    await until(() => expect(scenes().pedal).toEqual({ sceneMode: true, activeScene: 1 }));
    expect(scenes().editing).toBe(1);
    pedal().selectScene(1);
    await until(() => expect(scenes().pedal).toEqual({ sceneMode: true, activeScene: null }));
    expect(scenes()).toMatchObject({ editing: null, mode: "scene" });
    pedal().selectScene(2);
    await until(() => expect(scenes().editing).toBe(2));
    pedal().setSceneMode(false);
    await until(() => expect(scenes().pedal).toEqual({ sceneMode: false, activeScene: null }));
    expect(scenes()).toMatchObject({ editing: null, mode: "preset" });
  });
});

describe("GP-Snap 1.1 (Prism)", () => {
  beforeAll(async () => {
    await dev().connect("mock", { mockDevice: "gp200", mockMod: "prism" });
    await until(() => expect(scenes().current?.slot).toBe(dev().slot));
    await until(() => expect(scenes().settings).not.toBeNull());
  }, 30_000);
  afterAll(async () => {
    await dev().disconnect();
  });

  it("offers guests on WAH and the mod's Cloud reverb; a stock pedal lists neither", async () => {
    await until(() => expect(useModGuests.getState().byBlock?.[9]).toBeDefined());
    const wah = modelsFor("gp200", 1).filter((m) => m.guest);
    expect(wah).toHaveLength(71);
    expect(new Set(wah.map((m) => m.guest!.from))).toEqual(new Set(["PRE", "DST", "EQ", "MOD"]));
    expect(modelsFor("gp200", 9).filter((m) => !m.guest).at(-1)).toMatchObject({ name: "Cloud", block: "RVB" });
    expect(defaultParamsFor("gp200", 9, CLOUD).slice(0, 6)).toEqual([40, 20, 55, 40, 35, 1]);
    useModGuests.setState({ ownModels: false });
    expect(modelsFor("gp200", 9).some((m) => m.fxid === CLOUD)).toBe(false);
    useModGuests.setState({ ownModels: true });
  });

  it("reads a format 6 record and saving a scene keeps its PRE 2, PRE 2 CTRL and momentary bits", async () => {
    const slot = dev().slot!;
    const pre2 = { fxid: 5, enabled: true, params: Array(15).fill(0), ctrl: 0b0010 };
    const owner = scenes().current!.owner;
    await driver().writeScenes(slot, decodeSceneRecord(encodeSceneRecord({ owner, scenes: [{ name: "LEAD", ctrl: [CTRL_PRE2 | 4, 0, 0, CTRL_MOMENTARY | 2] }], pre2, momentary: 0b0001 })).scenes, pre2, 0b0001);
    await scenes().refresh();
    expect(scenes().current!.record).toMatchObject({ format: 6, momentary: 0b0001 });

    await scenes().edit(0);
    expect(liveExtras(scenes())).toEqual({ pre2: 0b0001, momentary: 0b1000 });
    await dev().setVolume(33);
    scenes().toggleMomentary(1);
    await scenes().save(0);
    const rec = decodeSceneRecord(pedal().modScenes(slot)!);
    expect(rec.scenes[0]).toMatchObject({ name: "LEAD", volume: 33, ctrl: [CTRL_PRE2 | 4, CTRL_MOMENTARY, 0, CTRL_MOMENTARY | 2] });
    expect([rec.pre2, rec.momentary]).toEqual([pre2, 0b0001]);
    expect(sceneRows(dev().saved!, rec.scenes[0]!, { pre2: 0b0010, momentary: 0b0001 }).some((r) => /DST \+ PRE 2/.test(r.now))).toBe(true);

    // deleting the last scene keeps the preset's PRE 2 and momentary CTRLs
    await scenes().remove(0);
    expect(decodeSceneRecord(pedal().modScenes(slot)!)).toMatchObject({ scenes: [null, null, null, null], pre2, momentary: 0b0001 });
    await scenes().leave();
  });

  it("reads a format 7 record, shows the parameter a held CTRL moves, and keeps it through a save, a rename and a delete", async () => {
    const slot = dev().slot!;
    const { fxid, model } = dev().saved!.blocks[2];
    const param = model!.params[0];
    const sweep = { block: 2, slot: param.index, time: 15, effect: sweepEffect(fxid), bits: floatToBits(param.max) };
    const base = [null, { ...sweep, time: 20 }, null, null];
    const scene = decodeSceneRecord(encodeSceneRecord({ owner: 2, scenes: [{ name: "LEAD", ctrl: [CTRL_MOMENTARY | 4, 0, 0, 0], sweeps: [sweep, null, null, null] }] })).scenes;
    await driver().writeScenes(slot, scene, null, 0b0010, base);
    await scenes().refresh();
    expect(scenes().current!.record).toMatchObject({ format: 7, sweeps: base });
    expect(sceneRows(dev().saved!, scene[0]!).map((r) => r.now)).toContainEqual(expect.stringMatching(new RegExp(`DST · momentary · DST ${param.name} to .* in 1\\.5 s`)));

    const stored = () => decodeSceneRecord(pedal().modScenes(slot)!);
    await scenes().edit(0);
    await dev().setVolume(41);
    await scenes().save(0);
    expect(stored()).toMatchObject({ format: 7, sweeps: base, scenes: [{ volume: 41, sweeps: [sweep, null, null, null] }, null, null, null] });
    await scenes().rename(0, "SOLO");
    expect(stored()).toMatchObject({ sweeps: base, scenes: [{ name: "SOLO", sweeps: [sweep, null, null, null] }, null, null, null] });
    await scenes().leave();

    // a scene started from the base has the base's sweeps, so it stores none of its own
    await scenes().edit(1);
    await dev().setVolume(42);
    await scenes().save(1);
    expect(stored().scenes[1]).toMatchObject({ volume: 42, ctrl: null });
    await scenes().leave();
    await scenes().remove(1);
    await scenes().remove(0);
    expect(stored()).toMatchObject({ scenes: [null, null, null, null], momentary: 0b0010, sweeps: base });
  });

  it("changes the mod's settings on the pedal and keeps what it reads back", async () => {
    await scenes().changeSettings({ balance: 6 });
    await scenes().changeSettings({ sceneFs: "pedal" });
    expect(scenes().settings).toMatchObject({ balance: 6, sceneFs: "pedal", tuner: "matrix", tapTempo: "preset" });
    expect([...pedal().mod!.settings!.subarray(16)]).toEqual([0, 1, 0, 6]);
  });
});

describe("GP-Snap LT with Prism", () => {
  beforeAll(async () => {
    await dev().connect("mock", { mockDevice: "gp200lt", mockMod: "prism" });
    await until(() => expect(scenes().current?.slot).toBe(dev().slot));
    await until(() => expect(scenes().settings).not.toBeNull());
    await until(() => expect(useModGuests.getState().byBlock?.[1]).toHaveLength(71));
  }, 30_000);
  afterAll(async () => {
    await dev().disconnect();
  });

  it("has what the GP-200's has: settings, Cloud, momentary CTRLs; its footswitches keep their names", async () => {
    expect(dev().mod).toMatchObject({ label: "GP-Snap LT 0.5.0", caps: { gestures: true, suite: true, midiFs: true, tapDisabled: false } });
    expect(scenes().settings).toMatchObject({ tuner: "matrix", tapTempo: "preset" });
    expect(modelsFor("gp200lt", 9).some((m) => m.fxid === CLOUD)).toBe(true);
    await scenes().edit(0);
    scenes().toggleMomentary(3);
    await scenes().save(0);
    const scene = scenes().current!.record!.scenes[0]!;
    expect(scene.ctrl![3] & CTRL_MOMENTARY).toBe(CTRL_MOMENTARY);
    expect(sceneRows(dev().saved!, scene).map((r) => r.parameter)).toEqual(["CTRL 4 (TAP)"]);
    expect(sceneCtrlSwitches("gp200lt")[0]).toBe("PATCH−");
    await scenes().leave();
  });

  it("reads a format 8 record, and saving a scene keeps the place of the PRE 2 and the curve of a sweep", async () => {
    const slot = dev().slot!;
    const { fxid, model } = dev().saved!.blocks[2];
    const param = model!.params[0];
    const slow = { block: 2, slot: param.index, time: 15, effect: sweepEffect(fxid) | (1 << 13), bits: floatToBits(param.max) };
    const pre2 = { fxid: 5, enabled: true, params: Array(15).fill(0), ctrl: 0, after: 8 };
    const lead = (blocks: number) => decodeSceneRecord(encodeSceneRecord({ owner: 2, scenes: [{ name: "LEAD", ctrl: [CTRL_MOMENTARY | blocks, 0, 0, 0], sweeps: [slow, null, null, null] }] })).scenes;
    await driver().writeScenes(slot, lead(1 << 2), pre2);
    await scenes().refresh();
    expect(scenes().current!.record).toMatchObject({ format: 8, pre2 });
    const texts = (s: Parameters<typeof sceneRows>[1]) => sceneRows(dev().saved!, s).map((r) => r.now).join();
    expect(texts(scenes().current!.record!.scenes[0]!)).toMatch(/momentary · DST .* in 1\.5 s \(slow curve\)/);
    // with two blocks the pedal only switches them
    expect(texts(lead(0b110)[0]!)).toMatch(/momentary$/);

    await scenes().edit(0);
    await dev().setVolume(37);
    await scenes().save(0);
    const rec = decodeSceneRecord(pedal().modScenes(slot)!);
    expect(rec).toMatchObject({ format: 8, pre2 });
    expect(rec.scenes[0]).toMatchObject({ volume: 37, sweeps: [slow, null, null, null] });
    await scenes().leave();
  });

  it("changes Scene FS to CTRL + MIDI and back", async () => {
    await scenes().changeSettings({ sceneFs: "midi" });
    expect(scenes().settings).toMatchObject({ sceneFs: "midi" });
    await scenes().changeSettings({ sceneFs: "gpsnap" });
    expect(scenes().settings).toMatchObject({ sceneFs: "gpsnap", tuner: "matrix" });
  });
});

describe("a changed effect when a scene is saved (the pedal's rule, gp-200-re RFC-0043)", () => {
  beforeAll(async () => {
    await dev().connect("mock", { mockDevice: "gp200", mockMod: true });
    await until(() => expect(scenes().current?.slot).toBe(dev().slot));
    await until(() => expect(useModGuests.getState().byBlock?.[7]).toHaveLength(96));
  }, 30_000);
  afterAll(async () => {
    await dev().disconnect();
  });

  const [AMP, DLY] = [3, 8];
  const edited = (p: PresetState, e: PresetEdits) => toPresetState(p.slot, editPrst(p.prst, e), p.device);
  /** The saved preset with DLY on or off, nothing on a CTRL. */
  const baseWith = (dly: boolean) => edited(dev().saved!, { footswitches: dev().saved!.footswitches.map(() => []), blocks: { [DLY]: { enabled: dly }, [AMP]: { enabled: true } } });
  /** Another model of `block`, `n` places down its list. */
  const other = (p: PresetState, block: number, n = 1) => modelsFor("gp200", block).filter((m) => !m.guest && m.fxid !== p.blocks[block].fxid && m.fxid >>> 24 !== 0x0f)[n - 1].fxid;
  const record = (list: Parameters<typeof withScene>[2][]) => decodeSceneRecord(encodeSceneRecord({ owner: 2, scenes: [0, 1, 2, 3].map((i) => list[i] ?? null) }));

  it("a block nothing uses: the effect goes to the preset, without a question, and old parameters of it leave the scenes", () => {
    const base = baseWith(false);
    const b = captureScene(base, edited(base, { volume: base.volume + 1, blocks: { [DLY]: { params: { 0: base.blocks[DLY].params[0] + 1 } } } }), 1).scene;
    expect(b.params).toHaveLength(1);
    const fxid = other(base, DLY);
    const now = edited(base, { blocks: { [DLY]: { enabled: true, fxid, params: { 0: 12 } } } });
    const plan = planSceneSave(base, now, 0, record([null, b]));
    expect(plan).toMatchObject({ everywhere: [DLY], asked: [], dropped: [], suggestion: null });
    expect(plan.base.blocks[DLY]).toMatchObject({ fxid, enabled: false });
    expect(plan.base.blocks[DLY].params).toEqual(now.blocks[DLY].params);
    expect(plan.scenes[1]).toMatchObject({ volume: base.volume + 1, params: [] });
    expect(applyScene(plan.base, plan.scene).blocks[DLY]).toEqual(now.blocks[DLY]);
  });

  it("a block the preset uses is asked about; a free block that takes the effect is suggested", () => {
    const off = baseWith(true);
    const base = edited(off, { blocks: { 7: { enabled: false }, 6: { enabled: false } } });
    const guest = modelsFor("gp200", 7).find((m) => m.guest?.from === "DLY");
    const fxid = guest?.fxid ?? other(base, DLY);
    const plan = planSceneSave(base, edited(base, { blocks: { [DLY]: { fxid } } }), 0, null);
    expect(plan).toMatchObject({ everywhere: [DLY], asked: [DLY] });
    if (guest) expect(plan.suggestion?.block).toBe(7);
    expect(sceneIsEmpty(plan.scene)).toBe(true); // only the effect differed: the preset is that sound now
  });

  it("a block only another scene uses: asked, and left out when this scene has it off", () => {
    const base = baseWith(false);
    const b = captureScene(base, edited(base, { blocks: { [DLY]: { enabled: true } } }), 1).scene;
    const fxid = other(base, DLY);
    const on = planSceneSave(base, edited(base, { blocks: { [DLY]: { fxid, enabled: true } } }), 0, record([null, b]));
    expect(on.asked).toEqual([DLY]);
    const out = planSceneSave(base, edited(base, { volume: base.volume + 1, blocks: { [DLY]: { fxid } } }), 0, record([null, b]));
    expect(out).toMatchObject({ everywhere: [], dropped: [expect.stringMatching(/^DLY model/)] });
    expect(out.base).toBe(base);
    expect(out.scene).toMatchObject({ volume: base.volume + 1, params: [] });
  });

  it("AMP stays in the scene; a second effect for it is asked about and replaces the other scene's", () => {
    const base = baseWith(false);
    const [one, two] = [other(base, AMP, 1), other(base, AMP, 2)];
    const first = planSceneSave(base, edited(base, { blocks: { [AMP]: { fxid: one } } }), 0, null);
    expect(first.everywhere).toEqual([]);
    expect(first.scene.reserve[AMP].fxid).toBe(one);
    const rec = record([first.scene]);
    expect(planSceneSave(base, edited(base, { blocks: { [AMP]: { fxid: one } } }), 1, rec).everywhere).toEqual([]); // shared
    const second = planSceneSave(base, edited(base, { volume: base.volume + 1, blocks: { [AMP]: { fxid: two } } }), 1, rec);
    expect(second.asked).toEqual([AMP]);
    expect(second.base.blocks[AMP].fxid).toBe(two);
    expect(second.scenes[0]).toBeNull();
    expect(second.scene.reserve).toEqual({});
  });

  it("an effect in PRE, AMP or CAB that is off but on a CTRL is kept in the scene", () => {
    const base = edited(baseWith(false), { footswitches: dev().saved!.footswitches.map((_, n) => (n === 0 ? [AMP] : [])) });
    const fxid = other(base, AMP);
    expect(captureScene(base, edited(base, { blocks: { [AMP]: { fxid, enabled: false } } }), 0)).toMatchObject({ dropped: [], scene: { reserve: { [AMP]: { fxid } } } });
  });

  it("saves only what was agreed to, preset first; a failed scene write puts everything back", { timeout: 40_000 }, async () => {
    const base = dev().saved!;
    const slot = dev().slot!;
    const fxid = other(base, DLY);
    await scenes().edit(2);
    await dev().setModel(DLY, fxid);
    dev().setBlockEnabled(DLY, true);
    dev().setVolume(base.volume + 4);
    expect(scenes().capture(2).everywhere).toEqual([DLY]);
    const inSlot = async () => toPresetState(slot, await driver().exportPreset(slot), dev().device);

    await expect(scenes().save(2, "Solo")).rejects.toMatchObject({ code: "unsafe" });
    expect((await inSlot()).blocks[DLY].fxid).toBe(base.blocks[DLY].fxid);

    const fail = vi.spyOn(driver(), "writeScenes").mockRejectedValueOnce(new Error("cable"));
    await expect(scenes().save(2, "Solo", [DLY])).rejects.toThrow("cable");
    fail.mockRestore();
    expect((await inSlot()).prst).toEqual(toPresetState(slot, base.prst, dev().device).prst);
    expect(pedal().modScenes(slot)).toBeNull();
    expect(dev().preset).toMatchObject({ volume: base.volume + 4 });
    expect(dev().preset!.blocks[DLY]).toMatchObject({ fxid, enabled: true });
    expect(scenes()).toMatchObject({ editing: 2, writing: false });

    await scenes().save(2, "Solo", [DLY]);
    expect((await inSlot()).blocks[DLY]).toMatchObject({ fxid, enabled: base.blocks[DLY].enabled });
    expect((await inSlot()).volume).toBe(base.volume);
    expect(decodeSceneRecord(pedal().modScenes(slot)!).scenes[2]).toMatchObject({ name: "Solo", volume: base.volume + 4, params: [], reserve: {} });
    expect(dev().saved?.blocks[DLY].fxid).toBe(fxid);
    await until(() => expect(dev().preset).toMatchObject({ volume: base.volume + 4 }));
    await until(async () => expect((await onPedal()).blocks[DLY]).toMatchObject({ fxid, enabled: true }));
    expect(scenes()).toMatchObject({ editing: 2, writing: false });
    await scenes().leave();
  });
});
