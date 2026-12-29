// The GrooveGurus firmware's mod service (gp-200-re RFC-0030; living spec: mods/gp-snap/src/servico.h there).
//
// The mod answers its own TLV record, 0x200C, inside the normal editor frames. 0x200C is an empty entry of the
// firmware's record handler table in V1.8.2, so a stock pedal skips it silently: a request just times out.
//
// Record data, little-endian: 12-byte header { u16 magic 0x4747 ("GG"), u8 service version, u8 op, u16 seq,
// u16 status, u32 arg } + payload (<= 1024 B). A reply repeats op and seq and is sent with cmd 0x12. NOTIFY is
// unsolicited, with the pedal's own seq, and only after a HELLO on the open port.
//
// Scene and settings records travel exactly as stored in the pedal's record store; this module also encodes and
// decodes them (format of gp-200-re src/gpsnap/cenas.py and mods/gp-snap/src/registro.c, versions 1-8).

import { concat, readU16, readU32, tlv, u16le, u32le } from "./protocol.mjs";

export const SERVICE_TYPE = 0x200c;
export const SERVICE_MAGIC = 0x4747;
export const SERVICE_VERSION = 1;
export const SERVICE_HEADER = 12;
export const SERVICE_PAYLOAD_MAX = 1024;
/** Record bytes per SCENE_READ / SCENE_WRITE message (payload minus the 4-byte prefix). */
export const RECORD_CHUNK = SERVICE_PAYLOAD_MAX - 4;
/** SCENE_READ target >= this reads the record-store index 258 + (target - 0x100) directly (orphans, backups). */
export const TARGET_INDEX = 0x100;

export const OP = Object.freeze({
  HELLO: 0x00,
  SCENE_LIST: 0x10,
  SCENE_READ: 0x11,
  SCENE_WRITE: 0x12,
  SCENE_DELETE: 0x13,
  SETTINGS_READ: 0x20,
  SETTINGS_WRITE: 0x21,
  GUESTS: 0x30,
  NOTIFY: 0x40,
});

export const STATUS = Object.freeze({
  OK: 0,
  VERSION: 1,
  OP: 2,
  BUSY: 3,
  NO_SPACE: 4,
  CHECKSUM: 5,
  OWNER: 6,
  LENGTH: 7,
  ARG: 8,
});
const STATUS_TEXT = Object.freeze({
  [STATUS.OK]: "ok",
  [STATUS.VERSION]: "the pedal doesn't speak this service version",
  [STATUS.OP]: "the pedal's mod doesn't know this request",
  [STATUS.BUSY]: "the pedal is busy (saving a scene, or reloading the active preset's scenes)",
  [STATUS.NO_SPACE]: "no free record for scenes on the pedal (42 presets with scenes at most)",
  [STATUS.CHECKSUM]: "the pedal refused the record as invalid",
  [STATUS.OWNER]: "the record belongs to another preset",
  [STATUS.LENGTH]: "wrong length",
  [STATUS.ARG]: "argument out of range",
});
export const statusText = (status) => STATUS_TEXT[status] ?? `status ${status}`;

/** HELLO feature bits. */
export const FEATURE = Object.freeze({
  HELLO: 1 << 0,
  SCENES_READ: 1 << 1,
  SCENES_WRITE: 1 << 2,
  SETTINGS_READ: 1 << 3,
  GUESTS: 1 << 4,
  NOTIFY: 1 << 5,
  SETTINGS_WRITE: 1 << 6,
});

/** NOTIFY event bits. */
export const NOTIFY = Object.freeze({ SCENE: 1 << 0, RECORD: 1 << 1, SETTINGS: 1 << 2 });

/** Active scene "none" (the preset plays its base). */
export const NO_SCENE = 0xff;

// ------------------------------------------------------------------------------------------- envelope

/** A 0x200C request record (TLV bytes). */
export function encodeRequest({ op, seq, arg = 0, payload = [], version = SERVICE_VERSION, magic = SERVICE_MAGIC }) {
  const p = Uint8Array.from(payload);
  return tlv(SERVICE_TYPE, concat([Uint8Array.from([...u16le(magic), version, op, ...u16le(seq), 0, 0, ...u32le(arg >>> 0)]), p]));
}

/** A 0x200C reply record (TLV bytes), as the pedal sends it: for simulators and tests. */
export function encodeReply({ op, seq, status = 0, arg = 0, payload = [] }) {
  const p = Uint8Array.from(payload);
  return tlv(SERVICE_TYPE, concat([Uint8Array.from([...u16le(SERVICE_MAGIC), SERVICE_VERSION, op, ...u16le(seq), ...u16le(status), ...u32le(arg >>> 0)]), p]));
}

/**
 * Data of a 0x200C record -> { kind: "modService" | "modNotify", op, seq, status, arg, payload }, or null when it is
 * not ours (no magic, too short).
 */
export function decodeServiceData(d) {
  if (d.length < SERVICE_HEADER || readU16(d, 0) !== SERVICE_MAGIC) return null;
  const op = d[3];
  return {
    kind: op === OP.NOTIFY ? "modNotify" : "modService",
    version: d[2],
    op,
    seq: readU16(d, 4),
    status: readU16(d, 6),
    arg: readU32(d, 8),
    payload: d.subarray(SERVICE_HEADER),
  };
}

/** A decoded protocol record ({ kind: "unknown", type, data }) -> service record, or the record unchanged. */
export function withModService(r) {
  if (r.kind !== "unknown" || r.type !== SERVICE_TYPE) return r;
  const s = decodeServiceData(r.data);
  if (!s) return r;
  return s.kind === "modNotify" ? { ...s, ...decodeNotify(s.payload) } : s;
}

const ascii = (b) => String.fromCharCode(...b.subarray(0, b.indexOf(0) < 0 ? b.length : b.indexOf(0)));

// ------------------------------------------------------------------------------------------- payloads

/** HELLO reply payload (28 B). */
export function decodeHello(p) {
  if (p.length < 28) throw new RangeError(`HELLO: ${p.length} bytes, expected 28`);
  const features = readU32(p, 16);
  return {
    name: ascii(p.subarray(0, 8)),
    letter: String.fromCharCode(p[8]),
    version: `${p[9]}.${p[10]}.${p[11]}`,
    firmwareTag: ascii(p.subarray(12, 16)),
    features,
    has: Object.fromEntries(Object.entries(FEATURE).map(([k, bit]) => [k, (features & bit) !== 0])),
    scenes: { used: p[20], free: p[21], total: p[22] },
    maxRecord: readU16(p, 24),
    maxFormat: readU16(p, 26),
  };
}

/** SCENE_LIST reply payload -> { free, total, records: [{ owner, slot | null, index, format, scenes, size }] }. */
export function decodeSceneList(p) {
  const n = p[0];
  const records = [];
  for (let i = 0, o = 4; i < n; i++, o += 12) {
    const slot = readU16(p, o + 2);
    records.push({ owner: readU16(p, o), slot: slot === 0xffff ? null : slot, index: p[o + 4], format: p[o + 5], scenes: p[o + 6], size: readU16(p, o + 8) });
  }
  return { free: p[1], total: p[2], records };
}

/** SCENE_READ / SETTINGS_READ reply payload -> { size, owner | index, bytes }. */
export function decodeRecordChunk(p) {
  return { size: readU16(p, 0), ref: readU16(p, 2), bytes: p.subarray(4) };
}

/** GUESTS reply payload -> [{ fxid, fromBlock, fromPos, sliceKb }]. */
export function decodeGuests(p) {
  return Array.from({ length: p[0] }, (_, i) => {
    const o = 4 + 8 * i;
    return { fxid: readU32(p, o), fromBlock: p[o + 4], fromPos: p[o + 5], sliceKb: readU16(p, o + 6) };
  });
}

/** NOTIFY payload (8 B). */
export function decodeNotify(p) {
  if (p.length < 8) return { events: 0 };
  return { events: p[0], sceneMode: p[1] === 1, activeScene: p[2] === NO_SCENE ? null : p[2], savedScenes: p[3], slot: readU16(p, 4), owner: readU16(p, 6) };
}

/** SCENE_WRITE payload of one chunk: u16 total | u16 0 | bytes. */
export const encodeWriteChunk = (total, bytes) => concat([Uint8Array.from([...u16le(total), 0, 0]), Uint8Array.from(bytes)]);

// ------------------------------------------------------------------------------------------- crc32

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
/** zlib crc32 (the firmware mod uses the same). */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ------------------------------------------------------------------------------------------- scene record

export const SCENE_MAGIC = "GPSC";
export const SCENE_FORMAT_MAX = 8;
export const SCENE_RECORD_MAX = 0x54c;
export const SCENE_COUNT = 4;
export const SCENE_NAME = 16;
const BLOCKS = 11;
const SLOTS = 15;
const RESERVE_BLOCKS = new Set([0, 3, 5]); // PRE, AMP, CAB
const F = Object.freeze({ MASK: 1, VOLUME: 2, BPM: 4, RESERVE: 8, PRE2: 16, CTRL: 64 });
/** CTRL 1-4 of a scene (BANK-, BANK+, CTRL1 and TAP in scene mode, gp-200-re RFC-0034). */
export const SCENE_CTRLS = 4;
const BLOCK_MASK = 0x7ff;
/** Bits above the 11 blocks in a scene's CTRL mask: the PRE 2 (format 5) and "momentary" (format 6, gp-200-re RFC-0044). */
export const CTRL_PRE2 = 0x800;
export const CTRL_MOMENTARY = 0x1000;
const CTRL_BITS = BLOCK_MASK | CTRL_PRE2 | CTRL_MOMENTARY;
/** Only in the record (format 7): the sweep of this momentary CTRL follows the masks. */
const CTRL_SWEEP = 0x2000;
/** Longest sweep, in tenths of a second. */
const SWEEP_TIME_MAX = 100;
/** What a sweep stores of the effect it was chosen on, to tell when the block has another one (firmware `varre_quem`). */
export const sweepEffect = (fxid) => ((((fxid >>> 24) << 8) ^ fxid) & 0x1fff) | 0x8000;
/** Bits 13-14 of a sweep's `effect`: the curve of the way up (GP-Snap LT 0.5); older mods take it for another effect. */
const SWEEP_CURVES = Object.freeze(["linear", "slow", "fast"]);
const SWEEP_CURVE_BITS = 0x6000;
export const sweepCurve = (effect) => SWEEP_CURVES[(effect & SWEEP_CURVE_BITS) >> 13] ?? "linear";
/** Whether a sweep was chosen on the effect `fxid`, whatever its curve. */
export const sweepIsOn = (effect, fxid) => (effect & ~SWEEP_CURVE_BITS) === sweepEffect(fxid);
/** The sweeps a record stores: those of momentary CTRLs. */
const usedSweeps = (sweeps, momentary) => Array.from({ length: SCENE_CTRLS }, (_, n) => ((momentary >> n) & 1 ? (sweeps?.[n] ?? null) : null));
const momentaryOf = (ctrl) => ctrl.reduce((m, c, n) => (c & CTRL_MOMENTARY ? m | (1 << n) : m), 0);
const P2 = Object.freeze({ EXISTS: 1, ENABLED: 2 });
/** `pre2.after`, bits 2-5 of the PRE 2 flags (format 8): the block it plays after, or this, before every block. */
export const PRE2_FIRST = BLOCKS;

export class SceneRecordError extends Error {}

/** Default scene name ("CENA A".."CENA D"), as the pedal names an unnamed scene. */
export const defaultSceneName = (k) => `CENA ${"ABCD"[k]}`;

/**
 * Scene record bytes -> { format, owner, scenes: [scene | null] x 4, pre2: { fxid, enabled, params, ctrl, after? } | null,
 * momentary, sweeps? }. `pre2.ctrl` and `momentary` are the base's: bit n = CTRL n + 1 switches the PRE 2 / is momentary.
 * `pre2.after` is its own place in the chain: the block it plays after, or PRE2_FIRST; left out when it follows the PRE (0).
 * `sweeps` (the base's, and a scene's with its own `ctrl`; left out when there is none): per CTRL 1-4, the parameter that
 * moves while a momentary CTRL is held, { block, slot, time (0.1 s, 0 = off), effect (sweepEffect), bits }, or null.
 * scene: { name, mask, volume, bpm (null = as the base), params: [{ block, slot, bits }], reserve: { [block]: { fxid,
 * params } }, pre2: boolean | null, ctrl: [u16 x 4: blocks | CTRL_PRE2 | CTRL_MOMENTARY] | null }. Values are raw f32 bits (u32), as stored. Throws
 * SceneRecordError.
 */
export function decodeSceneRecord(data) {
  const d = Uint8Array.from(data);
  const fail = (why) => {
    throw new SceneRecordError(why);
  };
  if (d.length < 16) fail("too short for a header");
  if (ascii(d.subarray(0, 4)) !== SCENE_MAGIC) fail("not a scene record (magic)");
  const format = readU16(d, 4);
  if (format < 1 || format > SCENE_FORMAT_MAX) fail(`unknown format ${format}`);
  const owner = readU16(d, 6);
  const size = readU16(d, 8);
  const present = d[10];
  if (16 + size > d.length || 16 + size > SCENE_RECORD_MAX) fail("inconsistent size");
  const body = d.subarray(16, 16 + size);
  if (crc32(body) !== readU32(d, 12)) fail("checksum mismatch");
  let o = 0;
  const need = (n) => {
    if (o + n > body.length) fail("truncated body");
  };
  const u8 = () => (need(1), body[o++]);
  const u16 = () => (need(2), (o += 2), readU16(body, o - 2));
  const u32 = () => (need(4), (o += 4), readU32(body, o - 4));
  const u32s = (n) => Array.from({ length: n }, u32);
  const sweep = () => {
    const at = u8();
    const s = { block: at >> 4, slot: at & 15, time: u8(), effect: u16(), bits: u32() };
    if (s.block >= BLOCKS || s.slot >= SLOTS || s.time > SWEEP_TIME_MAX || !(s.effect & 0x8000)) fail("bad parameter on a momentary CTRL");
    return s;
  };
  const rec = { format, owner, scenes: [null, null, null, null], pre2: null, momentary: 0 };
  const reserves = {};
  if (format >= 3) {
    const flags = u8();
    const after = flags >> 2;
    if (after > (format >= 8 ? PRE2_FIRST : 0)) fail("unknown PRE 2 flags");
    if (flags & P2.EXISTS) rec.pre2 = { fxid: u32(), enabled: (flags & P2.ENABLED) !== 0, params: u32s(SLOTS), ctrl: 0, ...(after ? { after } : {}) };
    else if (flags) fail("PRE 2 enabled or placed without a PRE 2");
    if (format === 5 && !rec.pre2) fail("CTRL of the PRE 2 without a PRE 2");
    if (format >= 5 && rec.pre2) rec.pre2.ctrl = u8();
    if (format >= 6) {
      rec.momentary = u8();
      if (rec.momentary >> SCENE_CTRLS) fail("momentary outside CTRL 1-4");
    }
    if (format >= 7) {
      const used = u8();
      if (used & ~rec.momentary) fail("a parameter on a CTRL that isn't momentary");
      if (used) rec.sweeps = Array.from({ length: SCENE_CTRLS }, (_, n) => ((used >> n) & 1 ? sweep() : null));
    }
  }
  if (format >= 2) {
    for (let n = u8(); n > 0; n--) {
      const block = u8();
      const fxid = u32();
      if (!RESERVE_BLOCKS.has(block) || block in reserves) fail(`bad reserve on block ${block}`);
      reserves[block] = fxid;
    }
  }
  for (let k = 0; k < SCENE_COUNT; k++) {
    if (!((present >> k) & 1)) continue;
    need(SCENE_NAME + 2);
    const name = ascii(body.subarray(o, o + SCENE_NAME));
    o += SCENE_NAME;
    const flags = u8();
    const n = u8();
    if (flags & ~(F.MASK | F.VOLUME | F.BPM | F.RESERVE | F.PRE2 | F.CTRL)) fail("unknown scene fields");
    const s = { name, mask: null, volume: null, bpm: null, params: [], reserve: {}, pre2: null, ctrl: null };
    if (flags & F.MASK) s.mask = u16();
    if (flags & F.VOLUME) s.volume = u16();
    if (flags & F.BPM) s.bpm = u16();
    for (let i = 0; i < n; i++) {
      const block = u8();
      const slot = u8();
      if (block >= BLOCKS || slot >= SLOTS) fail(`parameter out of range (${block}, ${slot})`);
      s.params.push({ block, slot, bits: u32() });
    }
    if (flags & F.RESERVE) {
      if (format === 1) fail("reserve in a format 1 record");
      const blocks = u16();
      if (blocks >> BLOCKS) fail("reserve block out of range");
      for (let b = 0; b < BLOCKS; b++) {
        if (!((blocks >> b) & 1)) continue;
        if (!(b in reserves)) fail(`scene uses the reserve of block ${b}, missing from the table`);
        s.reserve[b] = { fxid: reserves[b], params: u32s(SLOTS) };
      }
    }
    if (flags & F.PRE2) {
      if (format < 3 || !rec.pre2) fail("scene PRE 2 without the preset's PRE 2");
      const v = u8();
      if (v > 1) fail("scene PRE 2 out of range");
      s.pre2 = v === 1;
    }
    if (flags & F.CTRL) {
      if (format < 4) fail("scene CTRL in a record before format 4");
      s.ctrl = Array.from({ length: SCENE_CTRLS }, u16);
      if (s.ctrl.some((m) => m & ~(format >= 7 ? CTRL_BITS | CTRL_SWEEP : format === 6 ? CTRL_BITS : BLOCK_MASK | CTRL_PRE2))) fail("unknown bits in a CTRL mask");
      if ((format < 5 || !rec.pre2) && s.ctrl.some((m) => m & CTRL_PRE2)) fail("PRE 2 on a CTRL before format 5 or without a PRE 2");
      if (s.ctrl.some((m) => m & CTRL_SWEEP && !(m & CTRL_MOMENTARY))) fail("a parameter on a CTRL that isn't momentary");
      if (s.ctrl.some((m) => m & CTRL_SWEEP)) s.sweeps = s.ctrl.map((m) => (m & CTRL_SWEEP ? sweep() : null));
      s.ctrl = s.ctrl.map((m) => m & ~CTRL_SWEEP);
    }
    rec.scenes[k] = s;
  }
  if (o !== size) fail("bytes left after the last scene");
  return rec;
}

const isEmptyScene = (s) =>
  s.mask == null && s.volume == null && s.bpm == null && !s.params?.length && !Object.keys(s.reserve ?? {}).length && s.pre2 == null && s.ctrl == null;

/**
 * Scene record -> bytes, in the lowest format that holds it (1: plain; 2: reserves; 3: PRE 2; 4: CTRL 1-4 per scene; 5: the
 * PRE 2 on a CTRL; 6: momentary CTRLs; 7: their sweeps; 8: the PRE 2's place), byte-identical to the pedal's writer. Empty scenes are left out (saving a scene equal to the base deletes it).
 */
export function encodeSceneRecord({ owner, scenes = [], pre2 = null, momentary = 0, sweeps = null }) {
  if (!Number.isInteger(owner) || owner < 2 || owner > 257) throw new RangeError(`owner ${owner} is not a preset record (2-257)`);
  const reserves = {};
  for (const s of scenes) {
    for (const [b, r] of Object.entries(s?.reserve ?? {})) {
      const block = Number(b);
      if (!RESERVE_BLOCKS.has(block)) throw new SceneRecordError(`block ${block} has no reserve`);
      if ((reserves[block] ?? r.fxid) !== r.fxid) throw new SceneRecordError(`two scenes use different effects in the reserve of block ${block}`);
      if (r.params.length !== SLOTS) throw new SceneRecordError(`the reserve of block ${block} needs ${SLOTS} parameters`);
      reserves[block] = r.fxid;
    }
  }
  const scenePre2 = scenes.some((s) => s && s.pre2 != null);
  if (scenePre2 && !pre2) throw new SceneRecordError("a scene turns PRE 2 on or off, but the preset has no PRE 2");
  if (!Number.isInteger(momentary) || momentary < 0 || momentary >> SCENE_CTRLS) throw new SceneRecordError("only CTRL 1-4 can be momentary");
  const ctrls = scenes.slice(0, SCENE_COUNT).flatMap((s) => s?.ctrl ?? []);
  const v5 = !!pre2?.ctrl || ctrls.some((m) => m & CTRL_PRE2);
  if (v5 && !pre2) throw new SceneRecordError("a scene puts PRE 2 on a CTRL, but the preset has no PRE 2");
  const baseSweeps = usedSweeps(sweeps, momentary);
  const sceneSweeps = scenes.slice(0, SCENE_COUNT).map((s) => (s?.ctrl ? usedSweeps(s.sweeps, momentaryOf(s.ctrl)) : []));
  const after = pre2?.after ?? 0;
  if (!Number.isInteger(after) || after < 0 || after > PRE2_FIRST) throw new SceneRecordError(`the place of PRE 2 goes from 0 to ${PRE2_FIRST}`);
  const v8 = after !== 0;
  const v7 = v8 || [baseSweeps, ...sceneSweeps].some((list) => list.some(Boolean));
  const v6 = v7 || momentary !== 0 || ctrls.some((m) => m & CTRL_MOMENTARY);
  const v4 = v5 || v6 || ctrls.length > 0;
  const v3 = !!pre2 || scenePre2 || v4;
  const reserveBlocks = Object.keys(reserves).map(Number).sort((a, b) => a - b);
  const body = [];
  const p16 = (v) => body.push(...u16le(v));
  const p32 = (v) => body.push(...u32le(v >>> 0));
  const pSweeps = (list) => {
    for (const s of list) {
      if (!s) continue;
      if (!(s.block >= 0 && s.block < BLOCKS && s.slot >= 0 && s.slot < SLOTS && s.time >= 0 && s.time <= SWEEP_TIME_MAX && s.effect & 0x8000)) throw new SceneRecordError("the parameter of a momentary CTRL is out of range");
      body.push((s.block << 4) | s.slot, s.time);
      p16(s.effect);
      p32(s.bits);
    }
  };
  if (v3 && !pre2) body.push(0);
  else if (v3) {
    if (pre2.params.length !== SLOTS) throw new SceneRecordError(`PRE 2 needs ${SLOTS} parameters`);
    body.push(P2.EXISTS | (pre2.enabled ? P2.ENABLED : 0) | (after << 2));
    p32(pre2.fxid);
    pre2.params.forEach(p32);
    if (v5 || v6) body.push((pre2.ctrl ?? 0) & 0xff);
  }
  if (v6) body.push(momentary);
  if (v7) {
    body.push(baseSweeps.reduce((m, s, n) => (s ? m | (1 << n) : m), 0));
    pSweeps(baseSweeps);
  }
  if (reserveBlocks.length || v3) {
    body.push(reserveBlocks.length);
    for (const b of reserveBlocks) body.push(b), p32(reserves[b]);
  }
  let present = 0;
  scenes.slice(0, SCENE_COUNT).forEach((s, k) => {
    if (!s || isEmptyScene(s)) return;
    const params = [...(s.params ?? [])].sort((a, b) => a.block - b.block || a.slot - b.slot);
    if (params.length > 255) throw new SceneRecordError("a scene can't have more than 255 changed parameters");
    const name = Array.from(s.name || defaultSceneName(k), (c) => (c.charCodeAt(0) < 128 ? c.charCodeAt(0) : 0x3f)).slice(0, SCENE_NAME);
    body.push(...name, ...Array(SCENE_NAME - name.length).fill(0));
    const rb = Object.keys(s.reserve ?? {}).map(Number).sort((a, b) => a - b);
    const flags = (s.mask != null ? F.MASK : 0) | (s.volume != null ? F.VOLUME : 0) | (s.bpm != null ? F.BPM : 0) | (rb.length ? F.RESERVE : 0) | (s.pre2 != null ? F.PRE2 : 0) | (s.ctrl != null ? F.CTRL : 0);
    body.push(flags, params.length);
    if (s.mask != null) p16(s.mask);
    if (s.volume != null) p16(s.volume);
    if (s.bpm != null) p16(s.bpm);
    for (const p of params) body.push(p.block, p.slot), p32(p.bits);
    if (rb.length) {
      p16(rb.reduce((m, b) => m | (1 << b), 0));
      for (const b of rb) s.reserve[b].params.forEach(p32);
    }
    if (s.pre2 != null) body.push(s.pre2 ? 1 : 0);
    if (s.ctrl != null) {
      if (s.ctrl.length !== SCENE_CTRLS || s.ctrl.some((m) => !Number.isInteger(m) || m & ~CTRL_BITS)) throw new SceneRecordError(`a scene needs ${SCENE_CTRLS} CTRL masks (11 blocks, PRE 2, momentary)`);
      s.ctrl.forEach((m, n) => p16(sceneSweeps[k][n] ? m | CTRL_SWEEP : m));
      pSweeps(sceneSweeps[k]);
    }
    present |= 1 << k;
  });
  if (16 + body.length > SCENE_RECORD_MAX) throw new SceneRecordError(`the scenes take ${16 + body.length} B; a record holds ${SCENE_RECORD_MAX} B`);
  const format = v8 ? 8 : v7 ? 7 : v6 ? 6 : v5 ? 5 : v4 ? 4 : v3 ? 3 : reserveBlocks.length ? 2 : 1;
  const b = Uint8Array.from(body);
  return concat([Uint8Array.from([0x47, 0x50, 0x53, 0x43, ...u16le(format), ...u16le(owner), ...u16le(b.length), present, 0, ...u32le(crc32(b))]), b]);
}

// ------------------------------------------------------------------------------------------- settings record

/** Tap tempo, body byte 0 of "GPAJ": 0 per preset, 1 global, 2 off (TAP is CTRL 4; cenas 0.8.3 to GP-Snap 1.0, and the LT before 0.4). */
const TAP_TEMPO = Object.freeze(["preset", "global", "disabled"]);
/** Hold time of the footswitches in seconds, body byte 2. */
export const HOLD_TIMES = Object.freeze([1.5, 1, 0.5]);
/** Output balance, body byte 3: cuts one side by up to this many dB. */
export const BALANCE_MAX = 20;
/** Body byte 1: Scene FS (MIDI, on the LT from 0.5, always with PEDAL_FS), and the tuner style (BOXES chosen, else Matrix; on the LT before 0.4: MATRIX chosen, else Boxes). */
const AJ = Object.freeze({ PEDAL_FS: 1, MATRIX: 2, BOXES: 4, MIDI_FS: 8 });
const SCENE_FS = Object.freeze({ gpsnap: 0, pedal: AJ.PEDAL_FS, midi: AJ.PEDAL_FS | AJ.MIDI_FS });
const SETTINGS_HEADER = 16;
/** Body sizes by record version: 1 = the GP-200's; 2 and 3 = the LT's, with its MIDI CCs after the shared 4 bytes. */
const SETTINGS_BODY = Object.freeze({ 1: 4, 2: 16, 3: 20 });

/** What the settings are on a pedal that never stored them. */
export const defaultSettings = ({ boxesDefault = false } = {}) => ({ tapTempo: "preset", sceneFs: "gpsnap", holdTime: 1.5, tuner: boxesDefault ? "boxes" : "matrix", balance: 0 });

/**
 * Mod settings record ("GPAJ", gp-200-re ADR-0030) -> { tapTempo, sceneFs, holdTime, tuner, balance }. `balance` n > 0
 * cuts the left side by n dB, n < 0 the right. `boxesDefault`: ModCaps.boxesDefault of the pedal's mod.
 */
export function decodeSettingsRecord(data, { boxesDefault = false } = {}) {
  const d = Uint8Array.from(data);
  const size = d.length < SETTINGS_HEADER || ascii(d.subarray(0, 4)) !== "GPAJ" ? 0 : (SETTINGS_BODY[readU16(d, 4)] ?? 0);
  if (!size || readU16(d, 8) !== size || d.length < SETTINGS_HEADER + size) throw new SceneRecordError("not a settings record");
  const body = d.subarray(SETTINGS_HEADER, SETTINGS_HEADER + size);
  if (crc32(body) !== readU32(d, 12)) throw new SceneRecordError("settings checksum mismatch");
  if (body[0] >= TAP_TEMPO.length) throw new SceneRecordError(`unknown tap tempo ${body[0]}`); // the mod refuses it too
  const balance = (body[3] << 24) >> 24;
  return {
    tapTempo: TAP_TEMPO[body[0]],
    sceneFs: body[1] & AJ.MIDI_FS ? "midi" : body[1] & AJ.PEDAL_FS ? "pedal" : "gpsnap",
    holdTime: HOLD_TIMES[body[2]] ?? HOLD_TIMES[0],
    tuner: (boxesDefault ? body[1] & AJ.MATRIX : !(body[1] & AJ.BOXES)) ? "matrix" : "boxes",
    balance: Math.abs(balance) <= BALANCE_MAX ? balance : 0,
  };
}

/** `base` (the record on the pedal, or null) with `settings` changed; every other byte stays (the LT's MIDI CCs). */
export function encodeSettingsRecord(settings = {}, base = null) {
  const rec = base ? Uint8Array.from(base) : Uint8Array.from([0x47, 0x50, 0x41, 0x4a, 1, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  if (base) decodeSettingsRecord(rec);
  const body = rec.subarray(SETTINGS_HEADER);
  const pick = (list, value, what) => {
    const i = list.indexOf(value);
    if (i < 0) throw new RangeError(`${what} "${value}" is not one of ${list.join(", ")}`);
    return i;
  };
  const { tapTempo, sceneFs, holdTime, tuner, balance } = settings;
  if (tapTempo !== undefined) body[0] = pick(TAP_TEMPO, tapTempo, "tap tempo");
  if (sceneFs !== undefined) {
    const list = Object.keys(SCENE_FS);
    body[1] = (body[1] & ~SCENE_FS.midi) | SCENE_FS[list[pick(list, sceneFs, "scene footswitches")]];
  }
  if (tuner !== undefined) body[1] = (body[1] & ~(AJ.MATRIX | AJ.BOXES)) | [AJ.MATRIX, AJ.BOXES][pick(["matrix", "boxes"], tuner, "tuner")];
  if (holdTime !== undefined) body[2] = pick(HOLD_TIMES, holdTime, "hold time");
  if (balance !== undefined) {
    if (!Number.isInteger(balance) || Math.abs(balance) > BALANCE_MAX) throw new RangeError(`balance ${balance} is not a whole number of dB from -${BALANCE_MAX} to ${BALANCE_MAX}`);
    body[3] = balance;
  }
  rec.set(u32le(crc32(body)), 12);
  return rec;
}

/**
 * What the mod on this pedal can do beyond the HELLO's bits, which are the same in every version (its maxFormat still
 * says 3 in GP-Snap 1.1). The HELLO has no alpha number: an early 1.1.0 alpha counts as 1.1, so settings are read back
 * after a write. The LT has all of Prism from 0.4 on.
 */
export function modCaps(hello, device) {
  const [major = 0, minor = 0, patch = 0] = hello.version.split(".").map(Number);
  const from = (a, b, c) => (major - a || minor - b || patch - c) >= 0;
  const lt = device === "gp200lt";
  const gestures = lt ? from(0, 1, 7) : from(1, 1, 0);
  const prism = lt ? from(0, 4, 0) : from(1, 1, 0);
  const suite = lt ? from(0, 2, 0) : from(1, 1, 0);
  return {
    /** Scene FS and Hold Time settings, momentary CTRLs (gp-200-re RFC-0044) */
    gestures,
    /** Tuner style and output balance settings (RFC-0026), and the mod's own effects (Cloud) */
    suite,
    /** Scene FS "CTRL + MIDI", for scenes played from a MIDI controller: only on the LT */
    midiFs: lt && from(0, 5, 0),
    /** Tap Tempo "Disabled" makes TAP the CTRL 4; in Prism the GLOBAL footswitch function does */
    tapDisabled: !prism,
    /** The tuner is Boxes unless Matrix was chosen; elsewhere the other way round */
    boxesDefault: lt && !prism,
  };
}

/** f32 bits <-> number, for the raw values of scene parameters. */
export function bitsToFloat(bits) {
  const v = new DataView(new ArrayBuffer(4));
  v.setUint32(0, bits >>> 0, true);
  return v.getFloat32(0, true);
}
export function floatToBits(x) {
  const v = new DataView(new ArrayBuffer(4));
  v.setFloat32(0, x, true);
  return v.getUint32(0, true);
}
