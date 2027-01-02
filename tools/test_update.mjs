#!/usr/bin/env node
// Tests the half of common/webui/update.js that reads firmware files, with made-up ones: no vendor files needed.
// Needs Node 20 or later: node tools/test_update.mjs [--write DIR]
// --write saves the prepared files, for tools/test_updater.py --files DIR to check with the device's own code.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { batteryInName, BLOCK, crc32, judge, LAYOUTS as ALL, prepare, readFirmware, SLOT, versionInName } from "../common/webui/update.js";

const LAYOUTS = ALL.filter(({ core }) => core !== "battery"), BATTERIES = ALL.filter(({ core }) => core === "battery");
const MODELS = [...new Set(LAYOUTS.map(({ model }) => model))];
const out = process.argv[2] === "--write" ? process.argv[3] : null;
if (out) mkdirSync(out, { recursive: true });
let passed = 0;
const test = (name, run) => {
  run();
  console.log(`ok   ${name}`);
  passed++;
};
const encode = text => new TextEncoder().encode(text);

// ---- Made-up files ----
/// All of a layout's memory, with the marks, and a blank stretch.
function memoryOf(layout) {
  const unit = layout.core === "dsp" ? 2 : 1;
  const image = Uint8Array.from({ length: (layout.end - layout.first) * unit }, (_, i) => (i >> 8) * 31 + i * 7);
  image.fill(0xFF, 0x4000, 0x6000);
  for (const mark of layout.marks) image.set(encode(layout.tag), (mark - layout.first) * unit);
  if (layout.core === "arm") {
    new DataView(image.buffer).setUint32(0, 0x20010000, true);
    new DataView(image.buffer).setUint32(4, layout.first + 0x201, true);
    image.set(encode(layout.family), 0x3000);
  }
  return image;
}

const line = (address, type, data) => {
  const bytes = [data.length, address >> 8 & 0xFF, address & 0xFF, type, ...data];
  bytes.push(-bytes.reduce((sum, byte) => sum + byte, 0) & 0xFF);
  return `:${bytes.map(byte => byte.toString(16).toUpperCase().padStart(2, "0")).join("")}`;
};
/// style: bytes, words, or packets (the maker's own, see wordAddresses in update.js).
function hexOf(layout, image, style = "bytes", extra = []) {
  const dsp = layout.core === "dsp", lines = [];
  let high = null;
  const add = (address, data) => {
    if (high !== address >>> 16) lines.push(line(0, 4, [address >>> 24, (high = address >>> 16) & 0xFF]));
    lines.push(line(address & 0xFFFF, 0, [...data]));
  };
  for (const [address, data] of extra) add(address, data);
  for (let i = 0; i < image.length; i += 32) {
    const data = image.subarray(i, i + 32);
    if (data.every(byte => byte === 0xFF)) continue;
    if (!dsp) add(layout.first + i, data);
    else if (style === "words") add(layout.first + i / 2, data);
    else if (style === "bytes") add(layout.first * 2 + i, data);
    else add(layout.first + (i - i % BLOCK) / 2 + i % BLOCK, data);
  }
  return encode([...lines, line(0, 1, []), ""].join("\r\n"));
}

/// What the packets hold has to be the image again, with blanks where there are none.
function sameAs(file, layout, image) {
  const unit = layout.core === "dsp" ? 2 : 1, found = new Uint8Array(image.length).fill(0xFF);
  let next = layout.first;
  for (const [address, data] of file.packets) {
    assert(address >= next && data.length <= BLOCK && data.length % 16 === 0);
    assert(!layout.split || address >= layout.split || address + data.length / unit <= layout.split, "a packet crosses the bootloader's end");
    found.set(data, (address - layout.first) * unit);
    next = address + data.length / unit;
  }
  assert.deepEqual(found, image);
}

const nameOf = ({ family, core }, version = "2A") => core === "arm" ? `${family}-${version}xx_20260101_App.hex` : `${family}-xx${version}_20260101.hex`;
const refuses = (bytes, model, pattern, name = "x.hex") => assert.throws(() => readFirmware(bytes, name, model, {}), pattern);

// ---- Tests ----
test("the checksum is the usual CRC-32", () => assert.equal(crc32(encode("123456789")), 0xCBF43926));

test("reads every kind of file, for every model and no other", () => {
  LAYOUTS.forEach((layout, i) => {
    const image = memoryOf(layout);
    const kinds = { bytes: hexOf(layout, image) };
    if (layout.core === "dsp") Object.assign(kinds, { words: hexOf(layout, image, "words") });
    // The maker's own style, of the 12000XP's newest DSP file.  Its packets don't cross the bootloader's end by themselves.
    if (layout.core === "dsp" && layout.first === 0x80000) kinds.packets = hexOf(layout, image, "packets");
    const checksums = new Set();
    for (const [kind, bytes] of Object.entries(kinds)) {
      const file = readFirmware(bytes, nameOf(layout), layout.model, {});
      assert.equal(file.layout, layout, kind);
      assert.equal(file.version, 0x2A);
      sameAs(file, layout, image);
      checksums.add(file.checksum);
      if (out) writeFileSync(`${out}/${layout.model}-${i}-${kind}.lxpu`, prepare(file, Math.min(0x2A, layout.to ?? 0xFF)));
      for (const model of MODELS) if (model !== layout.model) refuses(bytes, model, /^Error: This file is for the /);
    }
    assert.equal(checksums.size, 1, "the same contents have the same checksum");
  });
});

test("the checksum tells files apart, so an inverter never goes on with another file's first part", () => {
  const [layout] = LAYOUTS, image = memoryOf(layout), one = readFirmware(hexOf(layout, image), "a", layout.model, {});
  image[0x2000] ^= 1;
  const other = readFirmware(hexOf(layout, image), "a", layout.model, {});
  assert.equal(one.packets.length, other.packets.length);
  assert.notEqual(one.checksum, other.checksum);
});

test("leaves out the bootloader in the XPs' ARM files, and refuses it in others", () => {
  for (const layout of LAYOUTS.filter(({ core }) => core === "arm")) {
    const image = memoryOf(layout), bytes = hexOf(layout, image, "bytes", [[0x08000000, new Uint8Array(32).fill(1)]]);
    if (layout.first === 0x08005000) {
      const file = readFirmware(bytes, "x", layout.model, {});
      assert(file.bootloader);
      sameAs(file, layout, image);
    } else {
      refuses(bytes, layout.model, /bootloader/);
    }
  }
});

test("refuses damaged, incomplete and unknown files", () => {
  const [layout] = LAYOUTS, image = memoryOf(layout), good = new TextDecoder().decode(hexOf(layout, image)), { model } = layout;
  const lines = good.split("\r\n");
  refuses(encode(lines.slice(0, 500).join("\n")), model, /end is missing/);
  refuses(encode(lines.with(300, lines[300].replace(/.$/, last => last === "0" ? "1" : "0")).join("\n")), model, /checksum is wrong/);
  refuses(encode(lines.with(300, lines[300].slice(0, -4)).join("\n")), model, /damaged/);
  refuses(encode(lines.with(300, "hello").join("\n")), model, /line 301/);
  refuses(encode(good.replaceAll(lines.at(-3) + "\r\n", "")), model, /not for any model/); // without the last mark
  refuses(encode(""), model, /isn't a \.hex file/);
  refuses(new Uint8Array(5000), model, /isn't a \.hex file/);
  refuses(new Uint8Array(5 << 20), model, /too big/);
  const outside = layout.end + 0x100;
  refuses(hexOf(layout, image, "bytes", [[outside, new Uint8Array(32)]]), model, /don't belong/);
  image.fill(0, 0, 8);
  refuses(hexOf(layout, image), model, /doesn't start like/);
  image.set(encode("EAA1"), layout.marks[0] - layout.first);
  refuses(hexOf(layout, image), model, /not for any model/);
});

test("refuses a file made from a .bin, with its gaps filled", () => {
  for (const layout of LAYOUTS.filter(({ gaps }) => gaps)) {
    const image = memoryOf(layout);
    image.fill(0, 0x4000, 0x6000);
    refuses(hexOf(layout, image), layout.model, /has no gaps/);
  }
});

test("takes the version from the maker's file names", () => {
  const names = {
    "CEAA-xx08_vE_260128.hex": 0x08, "ceaa-07xx_vE.hex": 0x07, "ccaa-xx15xx_260519.hex": 0x15, "CCAA-xxxx15_260519.hex": 0x15,
    "FAAB-2Axx_20261012_App.hex": 0x2A, "fAAB-xx2B_Para375_20260928.hex": 0x2B, "eg40278_FCAA-xx0B_DSP.hex": 0x0B,
    "APP_PCS_FAAB_xx09_Para075.hex": 0x09, "firmware.hex": null, "FAAB-2A2B.hex": null, "FAAB-xxxx.hex": null,
  };
  for (const [name, version] of Object.entries(names)) assert.equal(versionInName(name), version, name);
});

test("a file on the list has the list's version, whatever its name", () => {
  const [layout] = LAYOUTS, bytes = hexOf(layout, memoryOf(layout));
  const { checksum } = readFirmware(bytes, "x", layout.model, {});
  const known = { [layout.model]: { arm: { [checksum.toString(16).padStart(8, "0")]: "07" } } };
  const file = readFirmware(bytes, "ceaa-06xx.hex", layout.model, known);
  assert(file.known && file.version === 7 && file.misnamed);
  assert(!readFirmware(bytes, "ceaa-06xx.hex", layout.model, {}).known);
});

test("the list of known files is well formed", () => {
  const known = JSON.parse(readFileSync(new URL("../common/webui/update/known.json", import.meta.url)));
  assert.deepEqual(Object.keys(known), MODELS);
  for (const { battery, ...cores } of Object.values(known)) {
    for (const [checksum, name] of Object.entries(battery ?? {})) assert(/^[0-9a-f]{8}$/.test(checksum) && batteryInName(name), name);
    for (const [checksum, version] of Object.values(cores).flatMap(Object.entries)) assert(/^[0-9a-f]{8}$/.test(checksum) && /^[0-9A-F]{2}$/.test(version));
  }
});

// The same cases as in tools/test_updater.py, for the device's own rules.  Not the last switch: the page doesn't read HR 226.
test("refuses the same inverters as the device", () => {
  const cases = JSON.parse(readFileSync(new URL("test_update_cases.json", import.meta.url)));
  assert(cases.length > 25);
  for (const [layout, version, family, arm, dsp, gridboss, may] of cases) {
    if (gridboss && !may) continue;
    const file = { core: LAYOUTS[layout].core, layout: LAYOUTS[layout], known: true };
    const { stop } = judge(file, version, { family, arm, dsp });
    assert.equal(stop.length === 0, may, JSON.stringify([layout, version, family, arm, dsp, stop]));
  }
  const file = { core: "arm", layout: LAYOUTS[0], known: false };
  assert(judge(file, null, { family: "ceaa", arm: 7, dsp: 9 }).stop.length);
  assert.equal(judge(file, 7, { family: "ceaa", arm: 7, dsp: 9 }).warn.length, 3);
});

// ---- Batteries ----
/// series: 2 or 3, for the two places where their programs start.
function batteryFile(series, inside = "") {
  const image = Uint8Array.from({ length: 70001 }, (_, i) => (i >> 8) * 31 + i * 7);
  new DataView(image.buffer).setUint32(0, series === 2 ? 0x20001A40 : 0x2001D2E0, true);
  new DataView(image.buffer).setUint32(4, (series === 2 ? 0x20000 : 0x10000) + 0x20D, true);
  image.set(encode(series === 2 ? "zeta" : "EG4-LL\0zeta"), 0x2000);
  image.set(encode(inside), 0x9000);
  return image;
}

test("reads a battery's file, on the models that can pass it on", () => {
  for (const [series, name, large] of [[2, "BATT_LL100-Z02T19.bin", 0], [2, "BATT_IN280-Z03T19.bin", 0x80], [3, "BATT_LA100-Z03T19.bin", 0]]) {
    const bytes = batteryFile(series, series === 2 ? "Z02T19" : "");
    for (const layout of BATTERIES) {
      const file = readFirmware(bytes, name, layout.model, {});
      assert.equal(file.layout, layout);
      assert.deepEqual([file.version, file.battery.series, file.battery.capacity, file.known], [19, series, large ? 280 : 100, false]);
      const sent = Uint8Array.from(file.packets.flatMap(([, data]) => [...data]));
      assert.deepEqual(sent.subarray(0, bytes.length), bytes);
      assert(sent.length === 70016 && sent.subarray(bytes.length).every(byte => byte === 0xFF));
      assert(file.packets.every(([address, data], i) => address === i * BLOCK && (data.length === BLOCK || i === file.packets.length - 1)));
      const prepared = prepare(file, file.version);
      assert.deepEqual([...prepared.subarray(5, 8)], [2, 19, series | large]);
      if (out && layout === BATTERIES[0]) writeFileSync(`${out}/battery-${name.slice(5, 10)}.lxpu`, prepared);
    }
    for (const model of ["xr60", "gridboss"]) refuses(bytes, model, /can't update/, name);
  }
});

test("refuses other .bin files, and a battery's file that can't be told apart", () => {
  const good = batteryFile(2, "Z02T19"), name = "BATT_LL100-Z02T19.bin", model = "12000xp";
  refuses(good, model, /doesn't say which one/, "firmware.bin");
  refuses(good, model, /inside it is T19/, "BATT_LL100-Z02T18.bin");
  refuses(good.with(0x2000, 0), model, /isn't a \.hex file/, name);
  refuses(good.with(6, 9), model, /doesn't start like/, name);
  refuses(good.with(3, 0), model, /doesn't start like/, name);
  const big = new Uint8Array(0x18001);
  big.set(good);
  refuses(big, model, /too big/, name);
  const { checksum } = readFirmware(good, name, model, {}), known = { [model]: { battery: { [checksum.toString(16).padStart(8, "0")]: "LL100-Z02T19" } } };
  assert(readFirmware(good, "firmware.bin", model, known).known);
  assert(!readFirmware(good, "BATT_SC100-Z02T19 .bin", model, known).misnamed);
  assert(readFirmware(good, "BATT_IN280-Z02T19.bin", model, known).misnamed);
  assert.equal(batteryInName("BATT_GP53.bin"), null);
});

test("refuses a battery's file where the inverter's ARM is too old", () => {
  for (const layout of BATTERIES) {
    const file = { ...readFirmware(batteryFile(2), "BATT_LL100-Z02T19.bin", layout.model, {}) };
    const at = arm => judge(file, 19, { family: layout.family, arm, dsp: 1 }).stop.length;
    assert.deepEqual([at(layout.from - 1), at(layout.from)], [1, 0]);
    assert.equal(judge(file, 19, { family: "IAAB", arm: 0x30, dsp: 1 }).stop.length, 1);
  }
});

test("the prepared file has the size that it says", () => {
  const [layout] = LAYOUTS, file = readFirmware(hexOf(layout, memoryOf(layout)), "x", layout.model, {});
  assert.equal(prepare(file, 7).length, 24 + file.packets.length * SLOT);
});

console.log(`${passed} tests passed`);
