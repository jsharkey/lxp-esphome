#!/usr/bin/env node
// Makes common/webui/update/known.json: which version each of the maker's own firmware files is, and which battery it's for, by the
// checksum that the Update page works out.  Only checksums and version numbers: the files themselves are private and never go in this repo.
// Needs a checkout of lxp-factory:  node tools/known_firmware.mjs ../lxp-factory [--check]

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { LAYOUTS, readFirmware } from "../common/webui/update.js";

const out = new URL("../common/webui/update/known.json", import.meta.url);
const [factory, check] = process.argv.slice(2);
if (!factory) throw Error("Say where lxp-factory is.");
// Where each model's files are.  other has bridges and bootloaders too, which the page refuses.
const PLACES = {
  "12000xp": ["firmware_archive/PCS/CEAA", "12000xp"], "6000xp": ["firmware_archive/PCS/CCAA", "6000xp"],
  "18kpv": ["firmware_archive/PCS/FAAB", "firmware_archive/other", "18kpv"], xr60: ["firmware_archive/PCS/FCAA", "xr60"],
  gridboss: ["firmware_archive/PCS/IAAB", "gridboss"],
};
const hex = byte => byte.toString(16).toUpperCase().padStart(2, "0");

const known = Object.fromEntries([...new Set(LAYOUTS.map(({ model }) => model))].map(model => [model, { arm: {}, dsp: {} }]));
for (const [model, places] of Object.entries(PLACES)) {
  for (const place of places) {
    for (const path of readdirSync(`${factory}/${place}`, { recursive: true }).filter(name => /\.hex$/i.test(name)).sort()) {
      const name = path.split("/").at(-1);
      let file;
      try {
        file = readFirmware(new Uint8Array(readFileSync(`${factory}/${place}/${path}`)), name, model, {});
      } catch (error) {
        if (!/other/.test(place)) console.log(`left out ${path}: ${error.message}`);
        continue;
      }
      if (file.version === null) throw Error(`${path}: which version is it?`);
      const checksum = file.checksum.toString(16).padStart(8, "0"), list = known[model][file.core];
      if (list[checksum] && list[checksum] !== hex(file.version)) throw Error(`${path} is the same as another version`);
      list[checksum] = hex(file.version);
    }
  }
}
// The same for each model that can update a battery.  Other makers' battery files are left out.
for (const { model } of LAYOUTS.filter(({ core }) => core === "battery")) {
  const list = known[model].battery = {};
  for (const place of ["battery-firmware", "firmware_archive/BATT"]) {
    for (const path of readdirSync(`${factory}/${place}`).filter(name => /\.bin$/i.test(name)).sort()) {
      let file;
      try {
        file = readFirmware(new Uint8Array(readFileSync(`${factory}/${place}/${path}`)), path, model, {});
      } catch (error) {
        if (model === "12000xp") console.log(`left out ${path}: ${error.message}`);
        continue;
      }
      // Two names for one file: the first will do.
      list[file.checksum.toString(16).padStart(8, "0")] ??= `${file.battery.code}-Z${String(file.battery.series).padStart(2, "0")}T${String(file.version).padStart(2, "0")}`;
    }
  }
}
for (const cores of Object.values(known)) {
  for (const core of Object.keys(cores)) {
    cores[core] = Object.fromEntries(Object.entries(cores[core]).sort(([a, v], [b, w]) => v < w ? -1 : v > w ? 1 : a < b ? -1 : 1));
  }
}
const text = `${JSON.stringify(known, null, 1)}\n`;
if (check) {
  if (readFileSync(out, "utf8") !== text) throw Error("known.json is out of date: run this without --check");
  console.log("OK: known.json is up to date");
} else {
  writeFileSync(out, text);
  console.log(Object.entries(known).map(([model, { arm, dsp, battery = {} }]) => `${model}: ${Object.keys(arm).length} ARM, ${Object.keys(dsp).length} DSP, ${Object.keys(battery).length} battery`).join("\n"));
}
