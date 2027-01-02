#!/usr/bin/env node
// Tries the Backup page's logic (common/webui/backup.js) on an emulated inverter that runs the factory's own firmware:
// changes as many settings as it can, makes a backup, resets the inverter to its defaults, restores the backup stage by
// stage, and compares, also after a restart.  Needs lxp-firmware beside this repository, with its tools set up and the
// factory images that aren't public (lxp-firmware/docs/87-test-benches.md).  Takes a few minutes a model.
//
//     node tools/test_backup_bench.mjs [18kpv|12000xp|6000xp] [--firmware ARM DSP] [--seed N] [--all] [--verbose]
//
// --all also changes the battery type and protocol, the grid meter and the parallel settings.  The battery is lost then, and on the
// 18kPV it needs standby, which the test does as the page tells its user to.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  carryOut, compare, conflicts, firmwareOf, format, keyOf, parseBackup, plan, readSettings, STAGES, takeBackup, wordsOf,
} from "../common/webui/backup.js";

const args = process.argv.slice(2);
const option = (name, n) => { const at = args.indexOf(name); return at < 0 ? [] : args.splice(at, n + 1).slice(1); };
const versions = option("--firmware", 2);
let seed = Number(option("--seed", 1)[0] ?? 1);
const all = args.includes("--all");
const verbose = args.includes("--verbose");
const models = args.filter(arg => !arg.startsWith("--"));
if (models.length !== 1) { console.error("Name one model: 18kpv, 12000xp or 6000xp"); process.exit(2); }
const [model] = models;
const here = path => fileURLToPath(new URL(path, import.meta.url));
const data = JSON.parse(readFileSync(here(`../common/webui/restore/${model}.json`)));

const random = n => (seed = Math.imul(seed ^ seed >>> 15, 2246822519) + 0x6D2B79F5 | 0, (seed >>> 0) % n);
const started = Date.now();
const say = text => console.log(`${model} ${String(Math.round((Date.now() - started) / 1000)).padStart(4)} s  ${text}`);
const detail = text => verbose && say(`  ${text}`);

// ---- The inverter ----
const bench = spawn("python3", [here("backup_bench.py"), here("../../lxp-firmware"), model, ...versions], { stdio: ["pipe", "pipe", "inherit"] });
const lines = createInterface({ input: bench.stdout })[Symbol.asyncIterator]();
const answer = async () => {
  const { value, done } = await lines.next();
  if (done) throw Error("the emulated inverter has stopped");
  return JSON.parse(value);
};
const ask = request => { bench.stdin.write(JSON.stringify(request) + "\n"); return answer(); };
const device = {
  read: (space, start, count) => ask({ op: "read", space, start, count }),
  write: (reg, before, after) => ask({ op: "write", reg, before, after }),
};
const run = ms => ask({ op: "run", ms });
const settings = () => readSettings(device, model);
const shift = mask => Math.log2(mask & -mask);
const place = row => `HR ${row.r}${row.m === 0xFFFF ? "" : ` mask ${row.m.toString(16)}`} ${row.n}`;

/// Waits until it answers again, as the page does after a possible restart.
async function comeBack() {
  await run(20000);
  for (let i = 0; i < 20; i++) {
    if ((await device.read("holding", 0, 11)).code === 0) return;
    await run(3000);
  }
  throw Error("it doesn't answer any more");
}
// ---- Other values ----
const start = await answer();
say(`${start.mode}`);
/// Some values for a setting, other than the one it has.
function others(row, now) {
  const at = shift(row.m), has = now >> at, top = row.m >> at;
  let values;
  if (row.t === "time") values = Array.from({ length: 4 }, () => random(60) << 8 | random(24));
  else if (top === 1) values = [1 - has];
  else if (row.e) values = Object.keys(row.e).map(Number).sort(() => random(3) - 1);
  else if (start.ranges[row.n]) {
    const [low, high] = start.ranges[row.n].map(value => Math.round(value / (row.k ?? 1)));
    values = [...Array.from({ length: 6 }, () => low + random(high - low + 1)), ...[1, -1, 5, -5, 10, -10].map(step => (row.z ? has << 16 >> 16 : has) + step)]
      .filter(value => value >= low && value <= high);
  } else values = [has + 1, has - 1, 1, 2];
  return [...new Set(values.map(value => (value & top) << at))].filter(bits => bits >= 0 && bits !== now);
}
const STANDBY = data.rows.find(row => row.r === 21 && row.m === 0x200);
const SKIP = row => row === STANDBY || !all && [0, 1, 112, 113].includes(row.r);
/// Puts it in standby, or back to normal.
async function standby(on) {
  const word = (await device.read("holding", 21, 1)).words[0];
  assert.equal((await ask({ op: "put", reg: 21, before: word, after: on ? word & ~0x200 : word | 0x200 })).code, 0);
  await run(5000);
  say(`  ${on ? "in standby" : "back to normal"}: ${JSON.stringify(await run(1000))}`);
}

/// Gives each setting another value, as far as the inverter takes one.  What it refuses gets another try with the others changed.
async function change() {
  let waiting = data.rows.filter(row => !row.x && !SKIP(row)).sort((a, b) => a.s - b.s || a.o - b.o || a.r - b.r);
  const before = await settings();
  const here = firmwareOf(before);
  waiting = waiting.filter(row => before.has(row.r) && !row.a?.some(([cpu, version]) => here[cpu] < version));
  const tried = waiting;
  const needed = all && waiting.some(row => row.y);
  if (needed) await standby(true);
  for (let pass = 0; pass < 3; pass++) {
    const refused = [];
    for (const row of waiting) {
      let word = before.get(row.r);
      if (row.m !== 0xFFFF) word = (await device.read("holding", row.r, 1)).words[0];
      // Such as the lithium brand, with lead-acid.
      if (row.q && (await device.read("holding", row.q[0], 1)).words[0] & row.q[1] ^ row.q[2] << shift(row.q[1])) continue;
      let code = 3;
      for (const bits of others(row, word & row.m)) {
        ({ code } = await ask({ op: "put", reg: row.r, before: word, after: word & ~row.m | bits }));
        if (code === 0) break;
      }
      if (code) refused.push(row);
      else if (row.b) await comeBack();
    }
    waiting = refused;
    detail(`pass ${pass + 1}: ${refused.length} refused`);
  }
  if (needed) await standby(false);
  const now = await settings();
  const same = row => (now.get(row.r) & row.m) === (before.get(row.r) & row.m);
  return { changed: tried.filter(row => !same(row)), stuck: tried.filter(same) };
}

// ---- As someone would on the page ----
async function restore(file) {
  const written = [], problems = [];
  let now = await settings();
  const kept = new Map();
  for (let stage = 0; stage < STAGES.length; stage++) {
    let inStandby = false; // once a stage: a restart ends it
    for (let round = 0; ; round++) {
      assert(round < 40, "it goes round in circles");
      const rows = compare(data, file, now).stages[stage].filter(row => kept.get(keyOf(row)) !== row.from);
      if (!rows.length) break;
      const clash = conflicts(rows, now, data.limits);
      if (clash.length) detail(`conflicts: ${clash.map(([row, other]) => `${place(row)} with HR ${other}`).join("; ")}`);
      const { results, stopped } = await carryOut(device, plan(rows, now, data.limits), now, () => {}, 0);
      const before = problems.length;
      for (const { row, outcome, text } of results) {
        if (outcome === "ok") written.push(row);
        else {
          if (outcome === "kept") kept.set(keyOf(row), now.get(row.r) & row.m);
          else kept.set(keyOf(row), row.from); // leave it, and go on with the others
          problems.push(`stage ${stage + 1}, ${place(row)}: ${format(row, row.from)} -> ${format(row, row.to)}: ${text}`);
          say(`  ${problems.at(-1)}`);
        }
      }
      if (stopped === "restart") await comeBack();
      // What the page says to do about it.
      if (!inStandby && results.some(({ row, outcome }) => outcome === "failed" && row.y)) {
        await standby(true);
        kept.clear();
        problems.length = before;
        inStandby = true;
      }
      now = await settings();
    }
  }
  return { written, problems, now };
}
const list = found => [...found.stages.flat(), ...found.blocked.filter(row => !/^(The (serial|firmware)|A command)/.test(row.x))]
  .map(row => `${place(row)}: ${row.text ?? `${format(row, row.from)}, in the backup ${format(row, row.to)}`}${row.x ? ` (${row.x})` : ""}`);

const before = await settings();
const { changed, stuck } = await change();
say(`${changed.length} settings changed`);
if (stuck.length) say(`not changed: ${stuck.map(place).join("; ")}`);
// What the inverter itself doesn't keep over a restart isn't the backup's fault.
await run(3000);
await ask({ op: "restart" });
await comeBack();
const file = parseBackup(JSON.stringify(await takeBackup(device, model, "test")), model);
say(`backup of ${file.firmware}: ${wordsOf(file).size} settings registers, ${wordsOf(file, "input").size} readings`);
for (const block of [...file.holding, ...file.input]) if (block.error) say(`  ${block.start}+${block.count}: ${block.error}`);
assert.deepEqual(list(compare(data, file, await settings())), [], "a backup just made differs");

assert.equal((await ask({ op: "put", reg: 11, before: 0, after: 2 })).code, 0);
await run(3000);
await ask({ op: "restart" });
await comeBack();
if (all) {
  // A reset leaves these alone, so put them back as they were, as on a unit that came new.
  const standing = data.rows.some(row => row.y && !row.x);
  if (standing) await standby(true);
  for (const reg of [1, 0, 205, 203, 112]) {
    if (data.rows.every(row => row.r !== reg || row.x)) continue;
    const word = (await device.read("holding", reg, 1)).words[0];
    if (word === before.get(reg)) continue;
    const { code } = await ask({ op: "put", reg, before: word, after: before.get(reg) });
    say(`  HR ${reg} back from ${word} to ${before.get(reg)}${code ? `: refused, ${code}` : ""}`);
    await comeBack();
  }
  if (standing) await standby(false);
}
const reset = compare(data, file, await settings());
say(`after the factory reset and a restart ${reset.stages.flat().length} settings differ (stages ${reset.stages.map(rows => rows.length)}), and ${reset.blocked.length} that can't be restored`);
for (const text of list({ stages: [], blocked: reset.blocked })) say(`  ${text}`);

const { written, problems, now } = await restore(file);
const left = list({ ...compare(data, file, now), blocked: [] });
say(`${written.length} settings written back, ${problems.length} problems, ${left.length} still differ`);
for (const text of left) say(`  ${text}`);
await run(3000);
await ask({ op: "restart" });
await comeBack();
const after = list({ ...compare(data, file, await settings()), blocked: [] });
say(`after another restart ${after.length} differ`);
for (const text of after) say(`  ${text}`);
say(`now ${JSON.stringify(await run(30000))}`);
bench.stdin.end();
process.exitCode = left.length || after.length || problems.length ? 1 : 0;
