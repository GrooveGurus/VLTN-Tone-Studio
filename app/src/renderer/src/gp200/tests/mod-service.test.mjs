import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NOTIFY,
  OP,
  STATUS,
  crc32,
  decodeGuests,
  decodeHello,
  decodeRecordChunk,
  decodeSceneList,
  decodeSceneRecord,
  decodeServiceData,
  decodeSettingsRecord,
  defaultSettings,
  encodeRequest,
  encodeSceneRecord,
  encodeSettingsRecord,
  floatToBits,
  modCaps,
  PRE2_FIRST,
  sweepCurve,
  sweepEffect,
  sweepIsOn,
  SceneRecordError,
  withModService,
} from "../lib/mod-service.mjs";
import { fromHex } from "../lib/protocol.mjs";
import { MOD_VECTORS as V } from "./mod-service-vectors.mjs";

const hex = (s) => fromHex(s);

test("requests are byte-identical to the firmware project's", () => {
  assert.deepEqual(encodeRequest({ op: OP.HELLO, seq: 1 }), hex(V.hello.request));
  assert.deepEqual(encodeRequest({ op: OP.SCENE_LIST, seq: 2 }), hex(V.sceneList.request));
  assert.deepEqual(encodeRequest({ op: OP.SCENE_READ, seq: 3, arg: 0 }), hex(V.sceneRead.request));
  assert.deepEqual(encodeRequest({ op: OP.GUESTS, seq: 4, arg: 7 }), hex(V.guestsMod.request));
});

test("HELLO from the firmware", () => {
  const r = decodeServiceData(hex(V.hello.reply));
  assert.equal(r.kind, "modService");
  assert.deepEqual([r.op, r.seq, r.status], [OP.HELLO, 1, STATUS.OK]);
  const h = decodeHello(r.payload);
  assert.deepEqual([h.name, h.letter, h.version, h.firmwareTag], ["cenas", "C", "0.7.0", "V182"]);
  assert.equal(h.features, 0x7f);
  assert.ok(h.has.SCENES_WRITE && h.has.NOTIFY && h.has.GUESTS);
  assert.deepEqual(h.scenes, { used: 1, free: 41, total: 42 });
  assert.deepEqual([h.maxRecord, h.maxFormat], [0x54c, 3]);
});

test("scene list, scene read and the record it carries", () => {
  const list = decodeSceneList(decodeServiceData(hex(V.sceneList.reply)).payload);
  assert.equal(list.records.length, 1);
  const [e] = list.records;
  assert.deepEqual({ slot: e.slot, index: e.index, format: e.format, scenes: e.scenes }, { slot: 0, index: 0, format: 1, scenes: 0b10 });
  const chunk = decodeRecordChunk(decodeServiceData(hex(V.sceneRead.reply)).payload);
  assert.equal(chunk.ref, e.owner);
  assert.equal(chunk.size, e.size);
  assert.equal(chunk.bytes.length, chunk.size);
  const rec = decodeSceneRecord(chunk.bytes);
  assert.equal(rec.owner, e.owner);
  assert.equal(rec.scenes[0], null);
  assert.equal(rec.scenes[1].name, "CENA B");
  assert.equal(rec.scenes[1].bpm, 140);
  assert.deepEqual(encodeSceneRecord(rec), chunk.bytes); // round trip, byte for byte
});

test("guests of MOD", () => {
  const g = decodeGuests(decodeServiceData(hex(V.guestsMod.reply)).payload);
  assert.equal(g.length, 96);
  assert.ok(g.every((x) => x.fromBlock !== 7));
  assert.ok(g.some((x) => x.sliceKb > 0)); // big delays play in the MOD slice
});

test("errors and notifications", () => {
  const bad = decodeServiceData(hex(V.badVersion.reply));
  assert.deepEqual([bad.seq, bad.status], [5, STATUS.VERSION]);
  const n = withModService({ kind: "unknown", type: 0x200c, data: hex(V.notifyScene.reply) });
  assert.equal(n.kind, "modNotify");
  assert.equal(n.events, NOTIFY.SCENE);
  assert.deepEqual([n.sceneMode, n.activeScene, n.savedScenes, n.slot], [true, 2, 0b10, 0]);
  assert.equal(decodeServiceData(Uint8Array.from([0x34, 0x12, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0])), null); // not ours
  const other = { kind: "unknown", type: 0x1234, data: new Uint8Array() };
  assert.equal(withModService(other), other);
});

test("scene records of formats 1-3 match the reference serializer", () => {
  for (const [i, h] of V.records.entries()) {
    const bytes = hex(h);
    const rec = decodeSceneRecord(bytes);
    assert.equal(rec.format, i + 1);
    assert.deepEqual(encodeSceneRecord(rec), bytes, `format ${i + 1}`);
  }
  const [r1, r2, r3] = V.records.map((h) => decodeSceneRecord(hex(h)));
  assert.deepEqual([r1.scenes[0].name, r1.scenes[0].volume, r1.scenes[0].params[0]], ["LEAD", 62, { block: 3, slot: 0, bits: floatToBits(7.5) }]);
  assert.equal(r1.scenes[3].name, "CENA D");
  assert.equal(r2.scenes[1].reserve[3].fxid, 0x0700003a);
  assert.equal(r3.pre2.fxid, 3);
  assert.deepEqual([r3.scenes[0].pre2, r3.scenes[2].pre2], [true, false]);
});

test("format 4 records (CTRL 1-4 per scene) match the reference serializer", () => {
  for (const h of V.records4) {
    const bytes = hex(h);
    assert.equal(decodeSceneRecord(bytes).format, 4);
    assert.deepEqual(encodeSceneRecord(decodeSceneRecord(bytes)), bytes);
  }
  const [a, b] = V.records4.map((h) => decodeSceneRecord(hex(h)));
  assert.equal(a.pre2, null); // format 3 layout with an empty PRE 2
  assert.deepEqual(a.scenes[0].ctrl, [0x004, 0x080, 0, 0x200]);
  assert.equal(a.scenes[2].ctrl, null);
  assert.deepEqual([b.pre2.fxid, b.scenes[1].pre2, b.scenes[1].reserve[3].fxid], [5, true, 0x0700003a]);
  assert.deepEqual(b.scenes[3].ctrl, [0, 0x100, 0, 0]);
  // a scene with CTRL alone is format 4; masks must be 4 x 11 bits
  assert.equal(decodeSceneRecord(encodeSceneRecord({ owner: 9, scenes: [{ ctrl: [1, 0, 0, 0] }] })).format, 4);
  assert.throws(() => encodeSceneRecord({ owner: 9, scenes: [{ ctrl: [0x2000, 0, 0, 0] }] }), SceneRecordError);
  assert.throws(() => encodeSceneRecord({ owner: 9, scenes: [{ ctrl: [0x800, 0, 0, 0] }] }), /no PRE 2/);
});

test("encoder picks the lowest format, drops empty scenes, refuses what the pedal would", () => {
  const plain = decodeSceneRecord(encodeSceneRecord({ owner: 9, scenes: [{ name: "A", volume: 50 }, { name: "EMPTY" }] }));
  assert.equal(plain.format, 1);
  assert.equal(plain.scenes[1], null);
  assert.throws(() => encodeSceneRecord({ owner: 1, scenes: [] }), RangeError);
  assert.throws(() => encodeSceneRecord({ owner: 9, scenes: [{ pre2: true }] }), SceneRecordError);
  const huge = { name: "BIG", params: Array.from({ length: 165 }, (_, i) => ({ block: i % 11, slot: Math.floor(i / 11), bits: 0 })) };
  assert.throws(() => encodeSceneRecord({ owner: 9, scenes: [huge, huge] }), /a record holds/);
  const bytes = Uint8Array.from(hex(V.records[0]));
  bytes[bytes.length - 1] ^= 0xff;
  assert.throws(() => decodeSceneRecord(bytes), /checksum/);
});

test("format 5 and 6 records (PRE 2 on a CTRL, momentary CTRLs) match the reference serializer", () => {
  const recs = V.records56.map((h) => {
    const rec = decodeSceneRecord(hex(h));
    assert.deepEqual(encodeSceneRecord(rec), hex(h), `format ${rec.format}`);
    return rec;
  });
  assert.deepEqual(recs.map((r) => r.format), [5, 6, 6]);
  assert.deepEqual([recs[0].pre2.ctrl, recs[0].momentary, recs[0].scenes[1].ctrl], [0b0010, 0, [0x804, 0, 0, 0x200]]);
  assert.deepEqual([recs[1].pre2.ctrl, recs[1].momentary, recs[1].scenes[0].ctrl], [0, 0b0001, [0x1004, 0x880, 0, 0x1200]]);
  assert.deepEqual([recs[2].pre2, recs[2].momentary, recs[2].scenes], [null, 0b1000, [null, null, null, null]]);
  assert.throws(() => encodeSceneRecord({ owner: 9, momentary: 0x10 }), SceneRecordError);
});

test("format 7 records (the parameter a momentary CTRL moves) match the reference serializer", () => {
  const recs = V.records7.map((h) => {
    const rec = decodeSceneRecord(hex(h));
    assert.deepEqual(encodeSceneRecord(rec), hex(h));
    assert.equal(rec.format, 7);
    return rec;
  });
  const dst = sweepEffect(0x03000000);
  const dly = sweepEffect(0x0b00001f);
  assert.deepEqual(recs[0].sweeps, [{ block: 2, slot: 0, time: 15, effect: dst, bits: floatToBits(80) }, null, null, null]);
  assert.equal(recs[1].sweeps, undefined);
  assert.deepEqual(recs[1].scenes[0].ctrl, [0x1004, 0, 0, 0x1100]);
  assert.deepEqual(recs[1].scenes[0].sweeps[3], { block: 8, slot: 2, time: 100, effect: dly, bits: floatToBits(-6) });
  assert.deepEqual([recs[2].pre2.ctrl, recs[2].sweeps[3].bits, recs[2].scenes[1].sweeps[0].time], [2, floatToBits(60), 20]);
  // a CTRL that is no longer momentary loses it, and the record goes back to a lower format
  assert.equal(decodeSceneRecord(encodeSceneRecord({ ...recs[0], momentary: 0b0010 })).format, 6);
  assert.throws(() => encodeSceneRecord({ owner: 9, momentary: 1, sweeps: [{ ...recs[0].sweeps[0], time: 101 }] }), SceneRecordError);
});

test("format 8 records (the place of the PRE 2) match the reference serializer", () => {
  const recs = V.records8.map((h) => {
    const rec = decodeSceneRecord(hex(h));
    assert.deepEqual(encodeSceneRecord(rec), hex(h));
    assert.equal(rec.format, 8);
    return rec;
  });
  assert.deepEqual(recs.map((r) => [r.pre2.enabled, r.pre2.after, r.pre2.ctrl]), [[true, 8, 0], [false, PRE2_FIRST, 2]]);
  const { effect } = recs[1].sweeps[0];
  assert.deepEqual([sweepCurve(effect), sweepIsOn(effect, 0x03000000), sweepIsOn(effect, 0x03000001)], ["slow", true, false]);
  assert.deepEqual([0x8300, 0xc300, 0xe300].map(sweepCurve), ["linear", "fast", "linear"]);
  // back after the PRE, the record goes back to a lower format
  assert.equal(decodeSceneRecord(encodeSceneRecord({ ...recs[0], pre2: { ...recs[0].pre2, after: 0 } })).format, 3);
  assert.throws(() => encodeSceneRecord({ owner: 9, pre2: { ...recs[0].pre2, after: 12 } }), SceneRecordError);
  // the place in a record that says format 7 is not one the pedal takes
  const old = hex(V.records8[0]);
  old[4] = 7;
  assert.throws(() => decodeSceneRecord(old), /unknown PRE 2 flags/);
});

test("settings record", () => {
  const b = encodeSettingsRecord({ tapTempo: "global" });
  assert.equal(b.length, 20);
  assert.deepEqual(decodeSettingsRecord(b), { ...defaultSettings(), tapTempo: "global" });
  assert.deepEqual(decodeSettingsRecord(encodeSettingsRecord()), defaultSettings());
  assert.equal(encodeSettingsRecord({ tapTempo: "disabled" })[16], 2);
  // the bytes GP-Snap 1.1 writes (cenas.c ajustes_grava): Scene FS and tuner in byte 1, hold time, signed balance
  const all = { tapTempo: "preset", sceneFs: "pedal", holdTime: 0.5, tuner: "boxes", balance: -3 };
  const rec = encodeSettingsRecord(all);
  assert.deepEqual([...rec.subarray(16)], [0, 1 | 4, 2, 0xfd]);
  assert.deepEqual(decodeSettingsRecord(rec), all);
  // one change leaves the others
  assert.deepEqual(decodeSettingsRecord(encodeSettingsRecord({ tapTempo: "global" }, rec)), { ...all, tapTempo: "global" });
  // CTRL + MIDI (LT 0.5) goes with the Pedal bit, and leaves with it
  const midi = encodeSettingsRecord({ sceneFs: "midi" }, rec);
  assert.deepEqual([midi[17], decodeSettingsRecord(midi)], [1 | 4 | 8, { ...all, sceneFs: "midi" }]);
  assert.equal(decodeSettingsRecord(encodeSettingsRecord({ balance: 2 }, midi)).sceneFs, "midi");
  assert.equal(encodeSettingsRecord({ sceneFs: "pedal" }, midi)[17], 1 | 4);
  assert.equal(encodeSettingsRecord({ sceneFs: "gpsnap" }, midi)[17], 4);
  assert.throws(() => encodeSettingsRecord({ balance: 21 }), RangeError);
  assert.throws(() => encodeSettingsRecord({ holdTime: 2 }), RangeError);
});

test("the GP-200LT's settings record keeps its MIDI CCs, and its tuner starts on Boxes", () => {
  const body = Uint8Array.from([0, 0, 0, 0, 80, 81, 82, 83, 69, 70, 71, 72, 84, 85, 86, 87, 88, 89, 90, 1]);
  const crc = crc32(body);
  const lt = Uint8Array.from([0x47, 0x50, 0x41, 0x4a, 3, 0, 0, 0, 20, 0, 0, 0, crc & 0xff, (crc >>> 8) & 0xff, (crc >>> 16) & 0xff, crc >>> 24, ...body]);
  assert.equal(decodeSettingsRecord(lt, { boxesDefault: true }).tuner, "boxes");
  const next = encodeSettingsRecord({ tuner: "matrix", balance: 6 }, lt);
  assert.deepEqual([...next.subarray(20)], [...body.subarray(4)]);
  assert.deepEqual(decodeSettingsRecord(next, { boxesDefault: true }), { ...defaultSettings({ boxesDefault: true }), tuner: "matrix", balance: 6 });
});

test("what each version of the mod can do", () => {
  const caps = (version, device = "gp200") => modCaps({ version }, device);
  assert.deepEqual(caps("1.0.3"), { gestures: false, suite: false, midiFs: false, tapDisabled: true, boxesDefault: false });
  assert.deepEqual(caps("1.1.0"), { gestures: true, suite: true, midiFs: false, tapDisabled: false, boxesDefault: false });
  assert.deepEqual(caps("0.1.7", "gp200lt"), { gestures: true, suite: false, midiFs: false, tapDisabled: true, boxesDefault: true });
  assert.deepEqual(caps("0.3.0", "gp200lt"), { gestures: true, suite: true, midiFs: false, tapDisabled: true, boxesDefault: true });
  assert.deepEqual(caps("0.4.0", "gp200lt"), caps("1.1.0"));
  assert.deepEqual(caps("0.5.0", "gp200lt"), { ...caps("1.1.0"), midiFs: true });
});
