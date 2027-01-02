// The web interface's Update page (experimental_firmware_update): checks a firmware file for the inverter, prepares it, hands
// it to this device, and shows how the update goes.  lxp_updater serves it as /webui/update.js, with globalThis.LXP_MODEL and
// LXP_FIRMWARE (webui/update/known.json) in front, and webui.js loads it.
//
// Files for EG4's batteries go the same way: the inverter passes them on.
//
// The first half has no page in it: tools/test_update.mjs runs it.  The device checks the prepared file again, by the same
// rules (components/lxp_updater/update_core.h), so keep the two the same.

// ---- What each model takes ----
// Addresses are the wire's: bytes for the ARM, 16-bit words for the DSP.  See LAYOUTS in update_core.h.
// gaps: the maker's HEX files always leave something out, so one without gaps came from a .bin.
export const LAYOUTS = [
  { model: "12000xp", core: "arm", tag: "SNEC", family: "ceaa", first: 0x08005000, end: 0x0807F800, marks: [0x08005800, 0x0807F7FC] },
  { model: "12000xp", core: "dsp", tag: "EDSN", family: "ceaa", first: 0x80000, end: 0xA0000, split: 0x90000, marks: [0x81FFC, 0x9FFFC] },
  { model: "6000xp", core: "arm", tag: "SNCC", family: "ccaa", first: 0x08005000, end: 0x0803F800, marks: [0x08005800, 0x0803F7FC] },
  { model: "6000xp", core: "dsp", tag: "CDSN", family: "ccaa", first: 0x3E8000, end: 0x3F7FF8, split: 0x3F0000, marks: [0x3F7F7C] },
  { model: "18kpv", core: "arm", tag: "EAA1", family: "FAAB", first: 0x0800C800, end: 0x0803F800, marks: [0x0800D000, 0x0803F7FC], from: 1, to: 0x1C },
  { model: "18kpv", core: "arm", tag: "EAA1", family: "FAAB", first: 0x08010000, end: 0x0807C000, marks: [0x0803F7FC, 0x0807BFFC], from: 0x1E, to: 0xCB, gaps: true },
  { model: "18kpv", core: "dsp", tag: "A2EA", family: "FAAB", first: 0x80000, end: 0xC0000, marks: [0xBFFFE] },
  { model: "18kpv", core: "dsp", tag: "a2ea", family: "fAAB", first: 0x80000, end: 0xC0000, marks: [0xBFFFE] },
  { model: "xr60", core: "arm", tag: "FCA1", family: "FCAA", first: 0x0800C800, end: 0x0807F800, marks: [0x0800D000, 0x0807F7FC], gaps: true },
  { model: "xr60", core: "dsp", tag: "A2FC", family: "FCAA", first: 0x80000, end: 0xC0000, marks: [0xBFFFE] },
  { model: "gridboss", core: "arm", tag: "IAA1", family: "IAAB", first: 0x0800C800, end: 0x0803F800, marks: [0x0800D000, 0x0803F7FC] },
  // from: the first ARM version that takes it.  The inverter passes it on to the battery over CAN.
  { model: "12000xp", core: "battery", tag: "atez", family: "ceaa", first: 0, end: 0x18000, marks: [0x2000, 0x2008], from: 0x06 },
  { model: "6000xp", core: "battery", tag: "atez", family: "ccaa", first: 0, end: 0x18000, marks: [0x2000, 0x2008], from: 0x14 },
  { model: "18kpv", core: "battery", tag: "atez", family: "FAAB", first: 0, end: 0x18000, marks: [0x2000, 0x2008], from: 0x17 },
];
const NAMES = { "12000xp": "12000XP", "6000xp": "6000XP", "18kpv": "18kPV", xr60: "XR 60", gridboss: "GridBOSS" };
// The ARM's bootloader on the XPs is below their App.  Some files carry it, but the inverter ignores that part.
const BOOTLOADER = 0x08000000;
// A DSP from the first on stays in standby with an ARM older than the second (PAIRS in update_core.h).
const PAIRS = { "12000xp": [[0x09, 0x07], [0x07, 0x05]], "6000xp": [[0x14, 0x14], [0x12, 0x12]] };
export const BLOCK = 768, HEADER = 24, SLOT = 780;
const ROOM = 1 << 20; // more than any of these files covers

const hex = byte => byte.toString(16).toUpperCase().padStart(2, "0");
const text = (bytes, at, size) => String.fromCharCode(...bytes.subarray(at, at + size));
export const coreName = core => ({ arm: "ARM (communication)", dsp: "DSP (power control)", battery: "battery" })[core];

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? n >>> 1 ^ 0xEDB88320 : n >>> 1;
  return n;
});
export function crc32(bytes, crc = 0) {
  crc = ~crc;
  for (const byte of bytes) crc = TABLE[(crc ^ byte) & 0xFF] ^ crc >>> 8;
  return ~crc >>> 0;
}

// ---- Reading the maker's files ----
// Only HEX: it says which addresses it has nothing for, and packets with nothing in them aren't sent.  The maker's .bin files for the
// ARM fill such gaps with zeros, which could overwrite something that the inverter keeps there.

/// Intel HEX, as [[address, bytes]] with the wire's addresses.
function readHex(source) {
  const records = [];
  let base = 0, ended = false;
  for (const [i, line] of source.split(/\r\n|\n|\r/).entries()) {
    const entry = line.trim();
    if (!entry) continue;
    if (ended || !/^:(?:[0-9a-f]{2}){5,}$/i.test(entry)) throw Error(`This HEX file is damaged at line ${i + 1}.`);
    const bytes = Uint8Array.from({ length: (entry.length - 1) / 2 }, (_, n) => parseInt(entry.substr(1 + 2 * n, 2), 16));
    if (bytes.length !== bytes[0] + 5 || bytes.reduce((sum, byte) => sum + byte) & 0xFF) {
      throw Error(`This HEX file is damaged at line ${i + 1}: its checksum is wrong.`);
    }
    const data = bytes.subarray(4, -1), type = bytes[3];
    if (type === 0) records.push([base + (bytes[1] << 8 | bytes[2]), data]);
    else if (type === 1) ended = true;
    else if (type === 2) base = (data[0] << 8 | data[1]) * 16;
    else if (type === 4) base = (data[0] << 8 | data[1]) * 0x10000;
    else if (type !== 3 && type !== 5) throw Error(`This HEX file has a kind of line that we don't know, at line ${i + 1}.`);
  }
  if (!ended) throw Error("This HEX file isn't complete: its end is missing.");
  if (!records.length) throw Error("This HEX file is empty.");
  if (records[0][0] >= BOOTLOADER) return records;
  return wordAddresses(records);
}

/// The addresses in a DSP's HEX file come in three ways.  Which one shows in where the file starts, as the flash of these DSPs
/// is at 0x80000 or 0x3E8000 in words, and twice that in bytes.
function wordAddresses(records) {
  if (records.some(([, data]) => data.length % 2)) throw Error("This HEX file splits a word in two.");
  const first = records.reduce((low, [address]) => Math.min(low, address), Infinity);
  // Bytes all through, so twice the word.
  if (first >= 0x100000 && first < 0x200000 || first >= 0x7D0000) {
    if (records.some(([address]) => address % 2)) throw Error("This HEX file splits a word in two.");
    return records.map(([address, data]) => [address / 2, data]);
  }
  // Words all through.
  const step = records.slice(1).map(([address], i) => (address - records[i][0]) / records[i][1].length);
  if (step.includes(0.5) && !step.includes(1)) return records;
  // The maker's own: packets of up to 768 bytes.  Each starts at its word address, and counts bytes from there.  So the lines of one
  // packet seem to overlap the next.  A packet can also start right where the last one's count ended (lxp-firmware/tools/dsp_hex2bin.py).
  let start = 0, size = 0;
  return records.map(([address, data]) => {
    if (address !== start + size || size + data.length > BLOCK) {
      start = address;
      size = 0;
    }
    const word = start + size / 2;
    size += data.length;
    return [word, data];
  });
}

// ---- What it is ----
/// The version by the maker's file names, such as CEAA-xx08_... or ccaa-xx15xx_...: the only digits that aren't x.
export function versionInName(name) {
  const code = /(?:^|[^a-z0-9])[a-z0-9]{4}[-_]((?:[0-9a-f]{2}|xx){2,3})(?![a-z0-9])/i.exec(name)?.[1];
  const filled = code?.match(/../g).filter(pair => pair.toLowerCase() !== "xx");
  return filled?.length === 1 ? parseInt(filled[0], 16) : null;
}

/// The packets as update_core.h stores them.
function pack(packets) {
  const slots = new Uint8Array(packets.length * SLOT);
  const view = new DataView(slots.buffer);
  // Without the slots' own CRCs: with them, it would be the same for any two files of one size.
  let checksum = 0;
  packets.forEach(([address, data], i) => {
    const slot = i * SLOT;
    view.setUint32(slot, address, true);
    slots.fill(0xFF, slot + 4, slot + 4 + BLOCK);
    slots.set(data, slot + 4);
    view.setUint16(slot + 4 + BLOCK, data.length, true);
    const number = i + 1, content = slots.subarray(slot, slot + SLOT - 4);
    view.setUint32(slot + SLOT - 4, crc32(content, crc32(Uint8Array.of(number, number >> 8, number >> 16, number >> 24))), true);
    checksum = crc32(content, checksum);
  });
  return { slots, checksum };
}

// ---- Batteries ----
// EG4's battery files are plain .bin files, without addresses: the whole program of the battery's own controller, from its first byte.
const BATTERY_MARK = "zeta"; // the tag "atez" backwards
const isBattery = bytes => bytes.length > 0x2010 && Array.from({ length: 9 }, (_, i) => text(bytes, 0x2000 + i, 4)).includes(BATTERY_MARK);
/// { code, capacity, version } by the maker's file names, such as BATT_LL100-Z02T19.bin.
export function batteryInName(name) {
  const [, code, capacity, version] = /(?:^|[^a-z0-9])([a-z]{2}(\d{3}))[-_ ]*z\d\dt(\d\d)(?!\d)/i.exec(name) ?? [];
  return code ? { code: code.toUpperCase(), capacity: Number(capacity), version: Number(version) } : null;
}
export const batteryVersion = word => word ? `Z${String(word >> 8).padStart(2, "0")}T${String(word & 0xFF).padStart(2, "0")}` : "unknown";

function readBattery(bytes, name, model, known) {
  const layout = LAYOUTS.find(one => one.model === model && one.core === "battery");
  if (!layout) throw Error(`This is a file for an EG4 battery that the ${NAMES[model]} can't update.`);
  if (bytes.length > layout.end) throw Error("This file is too big for an EG4 battery.");
  const view = new DataView(bytes.buffer, bytes.byteOffset), stack = view.getUint32(0, true), entry = view.getUint32(4, true);
  // Two kinds of battery, whose programs start at different places.  They call themselves Z02 and Z03, whatever the file's name says.
  const base = entry & ~0xFFFF, series = { 0x20000: 2, 0x10000: 3 }[base];
  if (!series || stack >>> 18 !== 0x20000000 >>> 18 || !(entry & 1) || entry - base >= bytes.length) {
    throw Error("This file doesn't start like firmware for an EG4 battery.");
  }
  // Blank up to a whole block of the inverter's: 128 bytes.
  const image = new Uint8Array(Math.ceil(bytes.length / 128) * 128).fill(0xFF);
  image.set(bytes);
  const packets = [];
  for (let at = 0; at < image.length; at += BLOCK) packets.push([at, image.slice(at, at + BLOCK)]);
  const { slots, checksum } = pack(packets);
  const listed = known?.[model]?.battery?.[checksum.toString(16).padStart(8, "0")];
  const named = batteryInName(name), found = listed === undefined ? named : batteryInName(listed);
  if (!found) {
    throw Error("This is a file for an EG4 battery, but its name doesn't say which one. Use the maker's own file name, such as BATT_LL100-Z02T19.bin.");
  }
  // One kind has its version in the file too, as text.
  const inside = /Z02T(\d\d)/.exec(new TextDecoder("latin1").decode(bytes))?.[1];
  if (inside !== undefined && Number(inside) !== found.version) {
    throw Error(`This file's name says version T${String(found.version).padStart(2, "0")}, but inside it is T${inside}.`);
  }
  return {
    name, core: "battery", layout, packets, slots, checksum, known: listed !== undefined, version: found.version,
    battery: { series, ...found, code: named?.code ?? found.code },
    misnamed: listed !== undefined && named !== null && (named.version !== found.version || named.capacity !== found.capacity),
  };
}

/// Works out what a file is, and cuts it into packets.  An Error says what's wrong with it, for the user.
export function readFirmware(bytes, name, model, known = globalThis.LXP_FIRMWARE) {
  if (bytes.length > 4 << 20) throw Error("This file is far too big to be inverter firmware.");
  let start = 0;
  while (start < bytes.length && bytes[start] <= 0x20) start++;
  if (bytes[start] !== 0x3A) {
    if (isBattery(bytes)) return readBattery(bytes, name, model, known);
    throw Error("This isn't a .hex file for the inverter, or a .bin file for an EG4 battery. Only the maker's own files of those two kinds can be used here.");
  }
  const segments = readHex(new TextDecoder("latin1").decode(bytes));
  const core = segments[0][0] >= BOOTLOADER ? "arm" : "dsp";
  const unit = core === "dsp" ? 2 : 1;
  // All of it in one piece, from the lowest address.
  let first = Infinity, end = 0;
  for (const [address, data] of segments) {
    first = Math.min(first, address);
    end = Math.max(end, address + data.length / unit);
  }
  if ((end - first) * unit > ROOM) throw Error("This file's parts are too far from each other for inverter firmware.");
  const image = new Uint8Array((end - first) * unit).fill(0xFF), used = new Uint8Array(image.length);
  for (const [address, data] of segments) {
    const at = (address - first) * unit;
    for (let i = 0; i < data.length; i++) {
      if (used[at + i] && image[at + i] !== data[i]) throw Error("This file says two different things about the same address.");
      image[at + i] = data[i];
      used[at + i] = 1;
    }
  }
  const at = address => (address - first) * unit;
  const tagAt = address => address >= first && at(address) + 4 <= image.length ? text(image, at(address), 4) : null;
  const anywhere = what => {
    const bytes = [...what].map(char => char.charCodeAt());
    for (let i = image.indexOf(bytes[0]); i >= 0; i = image.indexOf(bytes[0], i + 1)) {
      if (bytes.every((byte, n) => image[i + n] === byte)) return true;
    }
    return false;
  };

  // The marks say which model it's for.  Several models share an ARM's EAA1, so that one has to say its family too.
  const fits = LAYOUTS.filter(one => one.core === core && one.marks.every(mark => tagAt(mark) === one.tag) &&
    (core === "dsp" || anywhere(one.family)));
  // By the lowest address: the 18kPV's two kinds of ARM file share a mark.
  const layout = fits.find(one => one.first === first) ?? fits[0];
  if (!layout) throw Error(`This is ${core === "arm" ? "an ARM" : "a DSP"} file, but not for any model that we know.`);
  if (layout.model !== model) throw Error(`This file is for the ${NAMES[layout.model]}. This device is set up for the ${NAMES[model]}.`);

  const xp = layout.first === 0x08005000;
  if (core === "arm" && tagAt(0x0800FFFC) === "BTLD" || first < layout.first && !xp) {
    throw Error("This file brings a bootloader. That needs the maker's own app.");
  }
  if (xp && first < BOOTLOADER || end > layout.end) throw Error("This file has parts that don't belong in this model.");
  if (core === "arm") {
    // Where the App starts: its stack, in RAM, and its first instruction, in the App itself.
    const view = new DataView(image.buffer);
    const stack = view.getUint32(at(layout.first), true), entry = view.getUint32(at(layout.first) + 4, true);
    if (stack >>> 20 !== 0x200 || !(entry & 1) || entry < layout.first || entry >= layout.end) {
      throw Error("This file doesn't start like ARM firmware for this model.");
    }
  }

  // The packets, on the grid that the maker uses.  Never across the end of the DSP's bootloader: the inverter would drop the rest.
  const packets = [];
  for (const [from, to] of layout.split ? [[layout.first, layout.split], [layout.split, layout.end]] : [[layout.first, layout.end]]) {
    for (let address = from; address < to; address += BLOCK / unit) {
      const size = Math.min(BLOCK, (to - address) * unit);
      const data = new Uint8Array(size).fill(0xFF);
      let some = false;
      for (let i = 0; i < size; i++) {
        const place = at(address) + i;
        if (place >= 0 && place < image.length && used[place]) {
          data[i] = image[place];
          some = true;
        }
      }
      if (some) packets.push([address, data]);
    }
  }

  if (layout.gaps && packets.length === Math.ceil((layout.end - layout.first) / BLOCK)) {
    throw Error("This file has no gaps, so it was probably made from a .bin file, with its gaps filled. Those could overwrite "
      + "memory that the maker's .hex file leaves alone.");
  }

  const { slots, checksum } = pack(packets);
  const listed = known?.[model]?.[core]?.[checksum.toString(16).padStart(8, "0")];
  const named = versionInName(name);
  return {
    name, core, layout, packets, slots, checksum,
    bootloader: xp && core === "arm" && first < layout.first, // left out
    known: listed !== undefined,
    version: listed !== undefined ? parseInt(listed, 16) : named,
    misnamed: listed !== undefined && named !== null && named !== parseInt(listed, 16),
  };
}

/// The prepared file, as update_core.h reads it.
export function prepare({ core, layout, packets, slots, checksum, battery }, version) {
  const out = new Uint8Array(HEADER + slots.length);
  const view = new DataView(out.buffer);
  out.set([..."LXPU"].map(char => char.charCodeAt()));
  const kind = battery ? battery.series | (battery.capacity >= 200 ? 0x80 : 0) : 0;
  out.set([1, ["arm", "dsp", "battery"].indexOf(core), version, kind], 4);
  out.set([...layout.tag].map(char => char.charCodeAt()), 8);
  view.setUint32(12, packets.length, true);
  view.setUint32(16, checksum, true);
  view.setUint32(20, crc32(out.subarray(0, 20)), true);
  out.set(slots, HEADER);
  return out;
}

/// now: { family, arm, dsp } as the inverter says.  Gives { stop: [text], warn: [text] }.  check_inverter in update_core.h has the
/// same rules for what stops it.
export function judge(file, version, now) {
  const { core, layout } = file, { model } = layout, stop = [], warn = [];
  if (!(version >= 1 && version <= 0xFF)) return { stop: ["Enter the version of this file first."], warn };
  if (core === "arm" && (version < (layout.from ?? 0) || version > (layout.to ?? 0xFF))) {
    stop.push(`Version ${hex(version)} can't be right: files of this kind are ${hex(layout.from)} to ${hex(layout.to)}.`);
  }
  const family = model === "18kpv" ? now.family.replace(/^E(?=AAB$)/, "F").replace(/^e(?=AAB$)/, "f") : now.family;
  if (family.toUpperCase() !== layout.family.toUpperCase()) {
    stop.push(`The inverter says it is ${now.family}, and this file is for ${layout.family}.`);
    return { stop, warn };
  }
  if (core === "battery") {
    if (now.arm < layout.from) stop.push(`This inverter can update EG4 batteries from ARM version ${hex(layout.from)} on, and it has ${hex(now.arm)}. Update the ARM first.`);
    warn.push("This updates the battery that is connected to the inverter. We don't know whether it passes the update on to other batteries in "
      + "the same stack.");
    if (!file.known) {
      warn.push("We don't have this exact file on our list. It looks like firmware for an EG4 battery, but only its name says for which one. "
        + "Use it only if you got it from the maker, unchanged.");
    }
    return { stop, warn };
  }
  const old = now[core], other = core === "arm" ? now.dsp : now.arm;
  if (model === "18kpv" && core === "dsp" && family[0] !== layout.family[0]) {
    const chip = letter => letter === "F" ? "Para075" : "Para375";
    stop.push(`This file is for the ${chip(layout.family[0])} chip, and this inverter has the ${chip(family[0])}.`);
  }
  if (model === "18kpv" && core === "arm" && (now.arm < layout.from || now.arm > layout.to)) {
    stop.push("Between ARM version 1C and 1E the firmware moved to another place in the chip, which takes a new bootloader first. "
      + "Only EG4 or the installer's app can do that step.");
  }
  if (version < old) stop.push(`The inverter has ${core.toUpperCase()} version ${hex(old)}. Going back to ${hex(version)} isn't possible here.`);
  if (core === "dsp") {
    const needs = PAIRS[model]?.find(([dsp]) => version >= dsp)?.[1];
    if (needs > now.arm) {
      stop.push(`DSP version ${hex(version)} needs ARM version ${hex(needs)} or newer, and the inverter has ${hex(now.arm)}. Without it, the `
        + "inverter stays in standby. Update the ARM first.");
    }
    if (old === 0) warn.push("The DSP isn't running. An earlier update may have been cut off, and sending the file again can repair that.");
  } else if (model === "12000xp" && version >= 0x07 && other < 0x09) {
    // lxp-firmware/docs/changelog/12000xp.md
    warn.push(`ARM version 07 belongs with DSP version 09, and the inverter has DSP ${hex(other)}. Until that is updated too, it treats every `
      + "battery as lead-acid, with other voltage limits. Have the DSP 09 file ready, and install it right after this one.");
  } else if (PAIRS[model]) {
    warn.push("If there is a DSP file that belongs to this version, install it right after this one.");
  }
  if (version === old) warn.push(`The inverter already has version ${hex(version)}. This installs it again.`);
  if (!file.known) {
    warn.push("We don't have this exact file on our list. It has the right marks, but only the file's name or you say which version it is. "
      + "Use it only if you got it from the maker, unchanged.");
  }
  return { stop, warn };
}

// ---- Page ----
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const CHUNK = 4096; // one sector of this device's flash

/// tools: html, post, signIn (asks for the password if it isn't known, false if cancelled), and readOnly.
export function startUpdate({ html, post, signIn, readOnly }) {
  const model = globalThis.LXP_MODEL;
  const unit = model === "gridboss" ? "GridBOSS" : "inverter";
  const takesBattery = LAYOUTS.some(one => one.model === model && one.core === "battery");
  const button = (label, onclick, secondary) => {
    const element = html("button", { type: "button", ...(secondary && { class: "second" }) }, label);
    element.onclick = onclick;
    return element;
  };
  let file = null, status = null, busy = false, offline = false;
  let started = false; // from this page, since it was loaded
  let copying = false; // a file to this device

  const problem = html("p", { class: "problem", role: "alert" });
  const working = html("p", { class: "job", role: "status" });
  const picker = html("input", { type: "file", accept: ".hex,.bin", "aria-label": "Firmware file" });
  const versionField = html("input", { type: "text", maxlength: "2", size: "4", autocomplete: "off", spellcheck: "false" });
  const nowLine = html("p");
  const chosen = html("div"), running = html("div");
  const choose = html("div", { class: "panel" },
    html("h2", {}, `Update the ${unit}'s firmware`),
    html("p", { class: "warn" }, `Experimental, and never tried on a real ${unit}${takesBattery ? " or battery" : ""}. If it goes wrong, the ${unit} can stop working until the `
      + "maker repairs it, and your warranty may not cover that. The usual way is EG4's own app."),
    nowLine,
    html("p", {}, `Pick one of the maker's .hex files${takesBattery ? ` for the ${unit}, or a .bin file for an EG4 battery that is connected to it` : ""}. `
      + "First it's only checked. Nothing is sent until you confirm."),
    picker);
  const page = html("section", { id: "update", class: "tool", hidden: "" }, choose, working, problem, running, chosen);

  const version = () => file.known || file.battery ? file.version : /^[0-9a-f]{1,2}$/i.test(versionField.value.trim()) ? parseInt(versionField.value, 16) : null;
  const active = () => ["waiting", "checking", "starting", "sending", "committing", "installing"].includes(status?.phase);
  const nameOf = ({ family, arm, dsp }) => `${family}-${hex(arm)}${hex(dsp)}`;

  async function work(task) {
    if (busy) return;
    problem.textContent = "";
    if (!await signIn()) return;
    busy = true;
    draw();
    try {
      await task();
    } catch (error) {
      console.error(error);
      problem.textContent = error.name === "TimeoutError" ? "This device doesn't answer." : error.message;
    }
    busy = false;
    working.textContent = "";
    draw();
  }
  addEventListener("beforeunload", event => { if (busy) event.preventDefault(); });

  picker.onchange = async () => {
    const [picked] = picker.files;
    if (!picked) return;
    file = null;
    problem.textContent = "";
    draw();
    try {
      file = readFirmware(new Uint8Array(await picked.arrayBuffer()), picked.name, model);
      versionField.value = file.version === null ? "" : hex(file.version);
    } catch (error) {
      console.error(error);
      problem.textContent = error.message;
    }
    picker.value = ""; // so that the same file can be picked again
    draw();
  };
  versionField.onchange = () => draw();

  async function call(path, body) {
    const response = await post(path, body);
    if (!response.ok) throw Error((await response.text()).trim() || `This device refused it (${response.status}).`);
    return response;
  }

  // In steps of one sector.  Each can be sent again, if the Wi-Fi drops one.
  async function upload(data) {
    for (let at = 0; at < data.length; at += CHUNK) {
      working.textContent = `Copying the file to this device: ${Math.round(100 * at / data.length)} %…`;
      const part = data.slice(at, at + CHUNK);
      for (let tries = 1; ; tries++) {
        try {
          await call(`/webui/update/data?at=${at}&crc=${crc32(part)}`, part);
          break;
        } catch (error) {
          if (tries >= 5) throw error;
          await wait(1000);
        }
      }
    }
    working.textContent = "This device checks the file…";
    await call("/webui/update/check");
  }

  function confirmUpdate(warnings) {
    const { battery } = file;
    const target = battery ? `${battery.code} T${String(battery.version).padStart(2, "0")}` : `${file.core.toUpperCase()} ${hex(version())}`;
    // Each box confirms something, in the user's words.  The warnings are text, with one box for all of them.
    const checks = [
      ...(warnings.length ? ["I've read the warnings above."] : []),
      ...(battery ? [`My battery is the one that EG4 makes the ${battery.code} file for.`] : []),
      "My loads can be without power for several minutes.",
      ...(battery ? [
        "The inverter has power from the grid or a generator, because the battery may switch off during the update.",
        "I won't switch off the inverter, the battery or this device until the update is finished.",
        "Nothing else, such as the EG4 app, is updating the inverter or the battery.",
      ] : [
        `The ${unit} will stay powered on until the update is finished.`,
        `Nothing else, such as the EG4 app, is updating the ${unit} or changing its settings.`,
        "I've saved a copy of my settings, because an update can reset some of them.",
        ...(model === "gridboss" ? [] : ["If I have inverters in parallel, I'll update all of them."]),
      ]),
    ];
    const boxes = checks.map(() => html("input", { type: "checkbox" }));
    const typed = html("input", { type: "text", autocomplete: "off", spellcheck: "false" });
    const no = button("Cancel", () => dialog.close(), true);
    const yes = button("Update now", () => dialog.close("yes"));
    const check = () => { yes.disabled = !boxes.every(box => box.checked) || typed.value.trim().toUpperCase() !== target; };
    for (const input of [...boxes, typed]) input.oninput = check;
    check();
    const dialog = html("dialog", { class: "wide", "aria-label": "Confirm" },
      html("p", {}, `Install ${file.name} on the ${battery ? "battery" : unit}?`),
      ...warnings.map(line => html("p", { class: "warn" }, line)),
      ...boxes.map((box, i) => html("label", { class: "check" }, box, checks[i])),
      html("label", { class: "typed" }, "To go ahead, type ", html("b", {}, target), typed),
      html("div", {}, no, yes));
    page.append(dialog);
    return new Promise(resolve => {
      dialog.addEventListener("close", () => {
        dialog.remove();
        resolve(dialog.returnValue === "yes");
      });
      dialog.showModal();
      no.focus();
    });
  }

  async function update(warnings) {
    if (busy || !await confirmUpdate(warnings)) return;
    await work(async () => {
      copying = true;
      drawStatus();
      try {
        await upload(prepare(file, version()));
        await call(`/webui/update/start?checksum=${file.checksum}`);
        started = true;
        await refresh();
      } finally {
        copying = false;
        drawStatus();
      }
    });
  }

  // ---- Drawing ----
  const facts = rows => html("table", { class: "facts" },
    ...rows.map(([name, value]) => html("tr", {}, html("th", {}, name), html("td", {}, value))));

  function drawFile() {
    if (!file || active()) return chosen.replaceChildren();
    const now = status?.now;
    const { stop, warn } = now ? judge(file, version(), now) : { stop: [], warn: [] };
    const old = now?.[file.core];
    const go = button("Update…", () => update(warn));
    go.disabled = busy || !now || offline || stop.length > 0;
    const minutes = Math.ceil(file.packets.length * .55 / 60);
    const size = ["Size", `${file.packets.length} packets, ${minutes < 2 ? "about a minute" : `about ${minutes} minutes`} to send`];
    chosen.replaceChildren(html("div", { class: "panel" },
      html("h2", {}, file.name),
      facts(file.battery ? [
        ["For", `EG4 battery ${file.battery.code}, ${file.battery.capacity} Ah`],
        ["Version", batteryVersion(file.battery.series << 8 | file.version)],
        ["Battery has now", "Checked when you start. Nothing is sent if the file doesn't fit it."],
        ["The file", file.known ? "Recognized: one of the maker's, unchanged" : "Not on our list"],
        [size[0], `${size[1]}, and about 3 more to reach the battery`],
      ] : [
        ["For", `${NAMES[file.layout.model]}, ${coreName(file.core)}`
          + (file.layout.model === "18kpv" && file.core === "dsp" ? `, ${file.layout.family[0] === "F" ? "Para075" : "Para375"} chip` : "")],
        ["Version", file.known ? hex(file.version) : versionField],
        ["Inverter has now", old === undefined ? "not read yet" : hex(old)],
        ["The file", file.known ? "Recognized: one of the maker's, unchanged" : "Not on our list"],
        size,
      ]),
      ...(file.known || file.battery ? [] : [html("p", {}, html("small", {}, "The version is two hexadecimal digits, as in the maker's file name: 08 in CEAA-xx08, 2A in FAAB-2Axx."))]),
      ...(file.misnamed ? [html("p", { class: "warn" }, file.battery ? "Its name says something else than what we know this file to be."
        : `Its name says another version, but the contents are version ${hex(file.version)}.`)] : []),
      ...(file.bootloader ? [html("p", {}, html("small", {}, "It carries a bootloader too. That part is left out, as the inverter ignores it."))] : []),
      ...stop.map(line => html("p", { class: "problem" }, line)),
      ...(stop.length ? [] : warn.map(line => html("p", { class: "warn" }, line))),
      ...(now ? [] : [html("p", { class: "warn" }, `The ${unit}'s own version hasn't been read yet. Wait a minute.`)]),
      ...(readOnly ? [html("p", { class: "warn" }, "Settings are read-only here (settings_read_only in dongle.yaml), so this only checks files.")]
        : [html("div", { class: "actions" }, go)])));
  }

  const PHASES = {
    waiting: "Waiting for other reads and writes to finish…", checking: "Checking the file and the inverter…",
    starting: "Asking the inverter to take the file…", sending: "Sending the file…", committing: "The inverter checks the file…",
    installing: "The inverter installs it…",
  };
  function drawBattery({ phase, version: target, packet, count, why, battery, installed, repeats, delivered }) {
    const what = `version T${String(target).padStart(2, "0")}`, parts = [];
    if (active()) {
      const passing = phase === "installing";
      parts.push(html("h2", {}, `Updating the battery to ${what}`), html("p", { class: "job", role: "status" },
        !passing ? PHASES[phase].replace("the inverter…", "the battery…")
          : delivered ? "The battery has the file. Waiting for it to say its new version…" : "The inverter passes the file on to the battery…"));
      const share = phase === "sending" ? packet / count : passing && installed >= 0 ? installed / 100 : null;
      if (share !== null) {
        parts.push(html("progress", { max: "1", value: String(share) }),
          html("p", {}, passing ? `${installed} %` : `${packet} of ${count} packets${repeats ? `, ${repeats} sent again` : ""}`));
      }
      if (passing) {
        parts.push(html("p", { class: "warn" }, "Don't switch off the inverter, the battery or this device. The battery may switch off for a while."));
      } else {
        const stop = button("Stop", () => work(() => call("/webui/update/stop")), true);
        stop.disabled = busy || phase === "committing";
        parts.push(html("p", {}, "Until the inverter has the whole file, nothing changes on the battery. You can close this page: this device goes on by itself. "
          + "Other readings and settings wait until it's done."), html("div", { class: "actions" }, stop));
      }
    } else if (phase === "done") {
      parts.push(html("h2", {}, `Done: the battery has ${what}`), html("p", {}, battery.before === battery.reached
        ? `It had ${batteryVersion(battery.before)} before too, so we only know that it took the whole file. Check that it charges and discharges.`
        : `It had ${batteryVersion(battery.before)}, and now says ${batteryVersion(battery.reached)}. Check that it charges and discharges.`));
    } else if (phase === "unconfirmed") {
      parts.push(html("h2", {}, "Not confirmed"), html("p", { class: "warn" },
        `${delivered ? "The battery took the whole file" : "We couldn't see whether the battery took the file"}, but it hasn't said that it runs ${what}. It last said `
        + `${batteryVersion(battery.reached)}. If it works, check its version on its own screen. If it doesn't, leave the inverter on and send the same file again.`));
    } else if (phase === "stopped") {
      parts.push(html("h2", {}, "Stopped"), html("p", {}, "Nothing was sent to the battery. It still has its old version."));
    } else {
      parts.push(html("h2", {}, "The update failed"), html("p", { class: "problem" }, `${why[0].toUpperCase()}${why.slice(1)}.`));
      // Only once the inverter has begun can the battery have changed.
      parts.push(html("p", status.committed ? { class: "warn" } : {}, status.committed
        ? "The battery may be waiting for the rest, and be off until it gets it. Leave the inverter on, and send the same file again now."
        : "Nothing was sent to the battery. It still has its old version."));
    }
    if (offline) parts.push(html("p", { class: "warn" }, "This device doesn't answer right now."));
    running.replaceChildren(html("div", { class: "panel" }, ...parts));
  }

  function drawStatus() {
    // While the next file is copied to this device, how the last one went would look like news of this one.
    if (copying) return running.replaceChildren();
    if (!status || status.phase === "idle") {
      // It forgets when it restarts, and an inverter that powers this device restarts it.  We can't tell how far it was.
      return running.replaceChildren(...(started && !busy ? [html("div", { class: "panel" }, html("h2", {}, "This device has restarted"),
        html("p", { class: "warn" }, `So it no longer knows how far the update was. The ${unit} may be installing it on its own: leave it on, and don't `
          + "start again, for 25 minutes. Then check its version above. If it's still the old one, you can start again."))] : []));
    }
    if (status.core === "battery") return drawBattery(status);
    const { phase, core, version: target, packet, count, why, before, reached, installed, repeats, committed } = status;
    const what = `${core.toUpperCase()} ${hex(target)}`;
    const parts = [];
    if (active()) {
      parts.push(html("h2", {}, `Updating to ${what}`), html("p", { class: "job", role: "status" }, PHASES[phase]));
      const share = phase === "sending" ? packet / count : phase === "installing" && installed >= 0 ? installed / 100 : null;
      if (share !== null) {
        parts.push(html("progress", { max: "1", value: String(share) }),
          html("p", {}, phase === "sending" ? `${packet} of ${count} packets${repeats ? `, ${repeats} sent again` : ""}` : `${installed} %`));
      }
      if (phase === "installing") {
        parts.push(html("p", { class: "warn" }, `Don't switch the ${unit} off, and don't restart this device. This can take 25 minutes. The ${unit} may restart, `
          + "and its loads may lose power."),
        ...(committed ? [] : [html("p", { class: "warn" }, "The inverter didn't say whether it accepted the file, so this may end without an update.")]));
      } else {
        parts.push(html("p", {}, `Until the whole file is there, the ${unit} keeps running its old version. You can close this page: this device goes on by itself. `
          + "Other readings and settings wait until it's done."));
        const stop = button("Stop", () => work(() => call("/webui/update/stop")), true);
        stop.disabled = busy || phase === "committing";
        parts.push(html("div", { class: "actions" }, stop));
      }
    } else if (phase === "done") {
      parts.push(html("h2", {}, `Done: the ${unit} runs ${what}`),
        html("p", {}, `It had ${hex(before.arm)}${hex(before.dsp)}, and now says ${hex(reached.arm)}${hex(reached.dsp)}. Check your settings, and that `
          + "everything runs."));
    } else if (phase === "unconfirmed") {
      parts.push(html("h2", {}, "Not confirmed"),
        html("p", { class: "warn" }, `The ${unit} ${committed ? "accepted the file" : "got the file"}, but in 25 minutes we didn't see it install ${what}. `
          + `Its versions last read ${hex(reached.arm)} (ARM) and ${hex(reached.dsp)} (DSP). ${target === before[core]
            ? "With the same version as before, there may have been nothing to see. Check that everything runs." : "Check its screen before you try anything else."}`));
    } else if (phase === "stopped") {
      parts.push(html("h2", {}, "Stopped"), html("p", {}, `Nothing was installed. The ${unit} still has its old version.`));
    } else {
      parts.push(html("h2", {}, "The update failed"), html("p", { class: "problem" }, `${why[0].toUpperCase()}${why.slice(1)}.`),
        html("p", {}, `The ${unit} still has its old version. You can try again.`));
    }
    if (offline) parts.push(html("p", { class: "warn" }, "This device doesn't answer right now."));
    running.replaceChildren(html("div", { class: "panel" }, ...parts));
  }

  function draw() {
    picker.disabled = busy || active();
    const now = status?.now;
    nowLine.textContent = now ? `The ${unit} has ${nameOf(now)}: ARM ${hex(now.arm)}, DSP ${hex(now.dsp)}.` : `The ${unit}'s version hasn't been read yet.`;
    drawStatus();
    const focused = page.getRootNode().activeElement;
    if (focused === versionField) return; // someone types a version
    const onButton = chosen.contains(focused);
    drawFile();
    if (onButton) chosen.querySelector("button")?.focus({ preventScroll: true });
  }

  async function refresh() {
    try {
      const response = await fetch("/webui/update/status", { signal: AbortSignal.timeout(5000) });
      status = await response.json();
      if (active()) started = true;
      // The sensors behind `now` are only read again some seconds after an update.
      if (status.phase === "done" && status.core !== "battery" && status.now) Object.assign(status.now, status.reached);
      offline = false;
    } catch (error) {
      console.error(error);
      offline = true;
    }
    draw();
  }
  (async () => {
    for (;;) {
      const shown = !page.hidden && !document.hidden;
      if (shown) await refresh();
      await wait(!shown ? 300 : active() ? 1500 : 5000);
    }
  })();
  draw();
  return page;
}
