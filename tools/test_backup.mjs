#!/usr/bin/env node
// Tests the logic of common/webui/backup.js against a simulated inverter that enforces the linked limits and the gates of
// lxp-firmware's write-order.md.  Needs Node 20 or later: node tools/test_backup.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  carryOut, compare, conflicts, firmwareOf, format, parseBackup, plan, RANGES, readSettings, STAGES, takeBackup, warningsOf, withoutSerials, wordsOf,
} from "../common/webui/backup.js";

const read = model => JSON.parse(readFileSync(new URL(`../common/webui/restore/${model}.json`, import.meta.url)));
const MODELS = ["12000xp", "6000xp", "18kpv", "xr60"];
const FIRMWARE = { "12000xp": [0x07, 0x09], "6000xp": [0x12, 0x12], "18kpv": [0x2A, 0x2B], xr60: [0x07, 0x09] };

// Repeatable random numbers.
let seed = 1;
const random = n => (seed = Math.imul(seed ^ seed >>> 15, 2246822519) + 0x6D2B79F5 | 0, (seed >>> 0) % n);

const bounds = (limits, words, reg) => {
  let low = 0, high = 0xFFFF;
  for (const [end, other, offset, since, margin] of limits[reg] ?? []) {
    if (since && words.get(9) >> 8 < since) continue;
    const room = words.get(margin) ?? 0;
    if (end === "min") low = Math.max(low, words.get(other) + offset + room);
    else high = Math.min(high, words.get(other) + offset - room);
  }
  return [low, high];
};

class Inverter {
  constructor(model, data) {
    Object.assign(this, { model, data, writes: [], holding: new Map(), input: new Map([[96, 6]]), packReads: 0 });
    for (const [space, start, count] of RANGES[model]) for (let i = 0; i < count; i++) {
      if (!this[space].has(start + i)) this[space].set(start + i, 0);
    }
    const [arm, dsp] = FIRMWARE[model];
    [0x4145, 0x4243, 0x3132, 0x3334, 0x3536].forEach((word, i) => this.holding.set(2 + i, word));
    this.holding.set(7, 0x4141).set(8, 0x4241).set(9, arm << 8).set(10, dsp);
    // Something that satisfies every linked limit.
    this.settle();
  }
  settle() {
    for (let changed = true, n = 0; changed; n++) {
      assert(n < 1000, "the limits can't all be met");
      changed = false;
      for (const reg of Object.keys(this.data.limits).map(Number)) {
        const [low] = bounds(this.data.limits, this.holding, reg);
        if (this.holding.get(reg) < low) this.holding.set(reg, low), changed = true;
      }
    }
  }
  read = async (space, start, count) => {
    if (start === 5000) this.packReads++;
    if (start === this.refuse) return { code: 2, why: "", words: [] };
    return { code: 0, why: "", words: Array.from({ length: count }, (_, i) => this[space].get(start + i) ?? 0) };
  };
  write = async (reg, from, to) => {
    const now = this.holding.get(reg);
    if (now !== from) return { code: -1, why: "changed", words: [now] };
    this.writes.push([reg, to]);
    if (this.dead) return { code: -1, why: "no reply", words: [] };
    const [low, high] = bounds(this.data.limits, this.holding, reg);
    if ((this.data.limits[reg]) && (to < low || to > high)) return { code: 3, why: "", words: [] };
    if (this.standbyOnly?.includes(reg)) return { code: 3, why: "", words: [] };
    this.holding.set(reg, this.keep?.[reg] ?? to);
    this.after?.(reg, to);
    return { code: 0, why: "", words: [this.holding.get(reg)] };
  };
}

const snapshot = async inverter => parseBackup(JSON.stringify(await takeBackup(inverter, inverter.model, "test")), inverter.model);
const outcomes = ({ results }) => results.map(({ outcome }) => outcome);
let count = 0;
const test = async (name, body) => { await body(); count++; console.log(`ok   ${name}`); };

await test("the data: every row has what the page needs, and the forbidden registers stay out", () => {
  for (const model of MODELS) {
    const { rows, limits } = read(model);
    for (const row of rows) {
      assert(row.m > 0 && row.m <= 0xFFFF && row.n, JSON.stringify(row));
      if (row.x) continue;
      assert(row.s >= 1 && row.s <= STAGES.length && row.o && row.c, JSON.stringify(row));
      assert(!(row.r >= 2 && row.r <= 15) && row.r !== 170 && row.r !== 234, `HR ${row.r} must not be restorable`);
      assert(!(row.r === 0 && row.m & 0xE0));
      assert(RANGES[model].some(([space, start, n]) => space === "holding" && row.r >= start && row.r < start + n),
        `${model} HR ${row.r} is never read`);
    }
    // No register is in two places at once, except for settings that depend on another (q).
    const seen = new Map();
    for (const row of rows.filter(row => !row.q && !row.l)) {
      assert(!(seen.get(row.r) & row.m), `${model} HR ${row.r}: bits twice`);
      seen.set(row.r, seen.get(row.r) | row.m);
    }
    // Linked registers are written in the same stage, or the partner earlier.
    for (const [reg, terms] of Object.entries(limits)) for (const [, other] of terms) {
      const one = rows.find(row => row.r === Number(reg) && !row.x), two = rows.find(row => row.r === other && !row.x);
      if (one && two) assert(two.s <= one.s, `${model}: HR ${other} comes after HR ${reg}`);
    }
  }
});

await test("the order where write-order.md is not enough", () => {
  const at = (model, reg, mask) => { const row = read(model).rows.find(r => r.r === reg && r.m & mask && !r.x); return [row.s, row.o]; };
  assert(at("18kpv", 91, 1)[0] < at("18kpv", 42, 1)[0], "grid frequency before the grid limits that it resets");
  assert(at("18kpv", 90, 1)[0] < at("18kpv", 34, 1)[0], "so does the EPS voltage, with the 208 V grid type");
  assert(at("18kpv", 91, 1)[1] < at("18kpv", 90, 1)[1], "and the frequency would load them for 208 V again");
  const before = (a, b) => a[0] < b[0] || a[0] === b[0] && a[1] < b[1];
  assert(before(at("18kpv", 112, 1), at("18kpv", 0, 0x300)), "both need standby, which the restart after HR 0 ends");
  assert(before(at("18kpv", 179, 0x800), at("18kpv", 110, 2)));
  assert(before(at("18kpv", 110, 2), at("18kpv", 21, 0x8000)));
  assert(before(at("18kpv", 21, 0x8000), at("18kpv", 103, 1)));
  for (const model of MODELS) {
    const last = Math.max(...read(model).rows.filter(r => !r.x && r.s === 5).map(r => r.o));
    assert.deepEqual(at(model, 21, 0x200), [5, last], "Standby is the very last");
  }
});

await test("a backup: complete, with all battery packs, and what was refused", async () => {
  const inverter = new Inverter("18kpv", read("18kpv"));
  inverter.refuse = 500;
  const file = await snapshot(inverter);
  assert.equal(inverter.packReads, 2, "6 packs take 2 reads");
  assert.equal(file.holding.find(block => block.start === 500).error, "exception 2");
  assert.equal(file.firmware, "AAAB-2A2B");
  assert.deepEqual(firmwareOf(wordsOf(file)), { a: 0x2A, d: 0x2B, name: "AAAB-2A2B" });
  const shared = parseBackup(JSON.stringify(withoutSerials(file)), "18kpv");
  assert(![2, 3, 4, 5, 6].some(reg => wordsOf(shared).has(reg)));
  assert(![115, 119, 5019, 5116].some(reg => wordsOf(shared, "input").has(reg)));
  assert(wordsOf(file).has(2), "the original stays whole");
});

await test("files that aren't ours are refused", async () => {
  const good = JSON.stringify(await takeBackup(new Inverter("12000xp", read("12000xp")), "12000xp", "test"));
  for (const [text, model] of [["{", "12000xp"], ["null", "12000xp"], ["{}", "12000xp"], [good, "18kpv"],
    [good.replace('"version":1', '"version":2'), "12000xp"], [good.replace(/"words":\[\d+/, '"words":["x"'), "12000xp"],
    [good.replace(/"words":\[\d+/, '"words":[65536'), "12000xp"], [good.replace('"start":0', '"start":-1'), "12000xp"]]) {
    assert.throws(() => parseBackup(text, model), Error);
  }
});

await test("nothing differs from a backup just made, whatever the clock says", async () => {
  for (const model of MODELS) {
    const inverter = new Inverter(model, read(model));
    const file = await snapshot(inverter);
    inverter.holding.set(12, 1).set(14, 7);
    const { stages, blocked } = compare(inverter.data, file, await readSettings(inverter, model));
    assert.deepEqual([stages.flat(), blocked], [[], []]);
  }
});

await test("values read like the entities show them", () => {
  const row = (model, reg, mask) => read(model).rows.find(r => r.r === reg && r.m & mask);
  assert.equal(format(row("18kpv", 21, 0x200), 0x200), "Off"); // the bit is 1 when not in standby
  assert.equal(format(row("18kpv", 21, 0x200), 0), "On");
  assert.equal(format(row("12000xp", 179, 0x4000), 0x4000), "Off");
  assert.equal(format(row("18kpv", 21, 0x80), 0x80), "On");
  assert.equal(format(row("18kpv", 68, 1), 30 << 8 | 7), "07:30");
  assert.equal(format(row("18kpv", 99, 1), 560), "56.0 V");
  assert.equal(format(row("18kpv", 119, 1), 0xFFFF), "-1 W");
  assert.equal(format(row("18kpv", 110, 0x60), 0x1000), "6000:1");
  assert.equal(format(row("18kpv", 110, 0x60), 0x0060), "4000:1");
  assert.equal(format(row("18kpv", 203, 1), 26), "Regulation 1"); // not the 26th option of the list
});

await test("differences that can't be restored say why", async () => {
  const inverter = new Inverter("18kpv", read("18kpv"));
  const file = await snapshot(inverter);
  const holding = file.holding[0].words;
  holding[3] ^= 1; // the serial number
  holding[9] = 0x1B00; // from an older firmware, without HR 275
  file.holding.find(block => block.start === 252).words[275 - 252] = 5;
  file.holding.find(block => block.start === 500).words[7] = 5;
  const { stages, blocked } = compare(inverter.data, file, inverter.holding);
  assert(!stages.flat().some(row => row.r === 275));
  assert(blocked.some(row => row.r === 275 && /firmware/.test(row.x)));
  assert.equal(blocked.filter(row => row.r >= 500 && row.r <= 723).length, 1);
});

await test("only the ticked bits change, even next to a setting that changed meanwhile", async () => {
  const inverter = new Inverter("12000xp", read("12000xp"));
  inverter.holding.set(110, 0x4001);
  const file = await snapshot(inverter);
  inverter.holding.set(110, 0x0008);
  const now = await readSettings(inverter, "12000xp");
  const rows = compare(inverter.data, file, now).stages.flat().filter(row => row.r === 110 && row.m === 1);
  assert.equal(rows.length, 1);
  inverter.holding.set(110, 0x0088); // the buzzer, from Home Assistant
  assert.deepEqual(outcomes(await carryOut(inverter, plan(rows, now), now)), ["ok"]);
  assert.equal(inverter.holding.get(110), 0x0089);
  // The setting itself: that is someone's own change, so stop.
  inverter.holding.set(110, 0x0088);
  const moved = await carryOut(inverter, plan([{ ...rows[0], m: 0x60, from: 0x20, to: 0x40 }], new Map([[110, 0x20]])), new Map([[110, 0x20]]));
  assert.equal(moved.stopped, "failed");
  assert.equal(inverter.holding.get(110), 0x0088);
});

await test("a refusal stops, and so does a possible restart; a value the inverter won't keep doesn't", async () => {
  const data = read("18kpv");
  const inverter = new Inverter("18kpv", data);
  inverter.holding.set(205, 1).set(203, 2).set(91, 60);
  const file = await snapshot(inverter);
  inverter.holding.set(205, 0).set(203, 0).set(91, 50);
  let now = await readSettings(inverter, "18kpv");
  let rows = compare(data, file, now).stages[1];
  assert.deepEqual(plan(rows, now).map(write => write.r), [205, 203, 91]);
  let run = await carryOut(inverter, plan(rows, now), now);
  assert.deepEqual([run.stopped, inverter.writes.length], ["restart", 1]);
  // Going on is comparing again: HR 205 is done.
  now = await readSettings(inverter, "18kpv");
  rows = compare(data, file, now).stages[1];
  assert.deepEqual(rows.map(row => row.r), [203, 91]);
  inverter.dead = true;
  run = await carryOut(inverter, plan(rows, now), now);
  assert.equal(run.stopped, "restart", "no answer to a write that restarts");
  run = await carryOut(inverter, plan(rows.slice(1), now), now);
  assert.equal(run.stopped, "failed", "no answer to one that doesn't");
  inverter.dead = false;
  inverter.standbyOnly = [203];
  run = await carryOut(inverter, plan(rows, now), now);
  assert.deepEqual([run.stopped, run.results.length], ["failed", 1]);
  inverter.keep = { 91: 55 };
  run = await carryOut(inverter, plan(rows.slice(1), now), now);
  assert.deepEqual([run.stopped, ...outcomes(run)], ["", "kept"]);
});

await test("linked limits: any fitting target is taken in the planned order, whatever is where now", async () => {
  let refusedByNumber = 0, runs = 0;
  for (const model of MODELS) {
    const data = read(model);
    const linked = data.rows.filter(row => row.g).map(row => row.r);
    const partners = new Set([...linked, ...Object.keys(data.limits).map(Number)]);
    const shuffle = inverter => {
      for (let i = 0; i < 400; i++) {
        const reg = [...partners][random(partners.size)];
        let [low, high] = bounds(data.limits, inverter.holding, reg);
        // The inverter takes any margin, but one wider than what is there already can lock both ends in place.
        for (const [other, terms] of Object.entries(data.limits)) for (const [end, partner, , , margin] of terms) {
          if (margin === reg && end === "max") high = Math.min(high, inverter.holding.get(partner) - inverter.holding.get(Number(other)));
        }
        if (high >= low) inverter.holding.set(reg, low + random(Math.min(high, low + 300) - low + 1));
      }
    };
    for (let i = 0; i < 150; i++) {
      const inverter = new Inverter(model, data);
      shuffle(inverter);
      const file = await snapshot(inverter);
      const target = new Map(inverter.holding);
      shuffle(inverter);
      const start = new Map(inverter.holding);
      const now = new Map(start);
      const rows = compare(data, file, now).stages[3];
      if (conflicts(rows, now, data.limits).length) continue; // a partner that isn't restorable is in the way
      runs++;
      const { stopped } = await carryOut(inverter, plan(rows, now, data.limits), now);
      assert.equal(stopped, "", `${model} ${i}`);
      for (const row of rows) assert.equal(inverter.holding.get(row.r) & row.m, target.get(row.r) & row.m);
      const other = new Inverter(model, data);
      other.holding = new Map(start);
      const plain = plan(rows, start).sort((a, b) => a.r - b.r);
      refusedByNumber += (await carryOut(other, plain, new Map(start))).stopped === "failed";
    }
  }
  assert(runs > 300, `only ${runs} runs`);
  assert(refusedByNumber > 0, "the simulated inverter refuses nothing");
  console.log(`     ${runs} runs; ${refusedByNumber} of them are refused in the order of the numbers`);
});

await test("warnings that are only for one value", () => {
  const eps = read("18kpv").rows.find(row => row.r === 21 && row.m === 1);
  assert.equal(warningsOf({ ...eps, to: 1 }).length, 0);
  assert.match(warningsOf({ ...eps, to: 0 })[0], /lose power/);
  assert(warningsOf({ ...read("12000xp").rows.find(row => row.r === 179 && row.w), to: 0 }).every(text => typeof text === "string"));
});

await test("half of a linked pair is pointed out", () => {
  const { rows, limits } = read("12000xp");
  const row = { ...rows.find(r => r.r === 125), from: 15, to: 30 };
  const now = new Map([[125, 15], [105, 20], [164, 40]]);
  assert.deepEqual(conflicts([row], now, limits).map(([r, other]) => [r.r, other]), [[125, 105]]);
  assert.deepEqual(conflicts([row, { r: 105, m: 0xFFFF, to: 50 }], now, limits), []);
});

await test("what needs standby doesn't keep the rest of its register from being written", async () => {
  const data = read("18kpv");
  const inverter = new Inverter("18kpv", data);
  const write = inverter.write;
  inverter.write = async (reg, from, to) => reg === 110 && (from ^ to) & 1 ? { code: 3, why: "", words: [] } : write(reg, from, to);
  inverter.holding.set(110, 0x0019);
  const file = await snapshot(inverter);
  inverter.holding.set(110, 0);
  const now = await readSettings(inverter, "18kpv");
  const run = await carryOut(inverter, plan(compare(data, file, now).stages[2], now, data.limits), now);
  assert.equal(inverter.holding.get(110), 0x0018);
  assert.deepEqual([run.stopped, run.results.filter(({ outcome }) => outcome === "failed").map(({ row }) => row.m)], ["failed", [1]]);
});

await test("18kPV: the forced discharge ends cap the off-grid cut-off, from App 0x2A", async () => {
  const data = read("18kpv"), inverter = new Inverter("18kpv", data);
  for (const reg of [100, 169, 202, 277, 278]) inverter.holding.set(reg, 450);
  const file = await snapshot(inverter);
  for (const reg of [100, 169, 202, 277, 278]) inverter.holding.set(reg, 400);
  const now = new Map(inverter.holding), rows = compare(data, file, now).stages[3];
  const order = plan(rows, now, data.limits).map(write => write.r);
  assert.deepEqual([order.length, order.at(-1)], [5, 100]);
  const row = rows.find(row => row.r === 100);
  assert.deepEqual(conflicts([row], now, data.limits).map(([, other]) => other), [169, 202, 277, 278]);
  assert.deepEqual(conflicts([row], new Map(now).set(9, 0x1B00), data.limits).map(([, other]) => other), [169]);
});

await test("a limit below zero is no conflict", () => {
  const { rows, limits } = read("18kpv");
  const row = { ...rows.find(r => r.r === 116), from: 100, to: 66 };
  assert.deepEqual(conflicts([row], new Map([[116, 100], [117, 0xFFCE]]), limits), []); // -50 W
  assert.equal(conflicts([row], new Map([[116, 100], [117, 80]]), limits).length, 1);
});

await test("a whole restore, stage by stage, with settings that change each other", async () => {
  const data = read("18kpv");
  const inverter = new Inverter("18kpv", data);
  inverter.after = (reg, to) => {
    if (reg === 91) for (const r of [42, 46, 50]) inverter.holding.set(r, 5000); // resets the grid limits
    if (reg === 110 && to & 2) inverter.holding.set(21, inverter.holding.get(21) & 0x7FFF).set(103, 0);
  };
  inverter.holding.set(91, 60).set(42, 5930).set(46, 5700).set(50, 5650).set(21, 0x8281).set(103, 80);
  const file = await snapshot(inverter);
  inverter.holding.set(91, 50).set(42, 4900).set(46, 4800).set(50, 4700).set(21, 0x0200).set(103, 0);
  for (let stage = 0; stage < STAGES.length; stage++) {
    for (let round = 0; round < 5; round++) {
      const now = await readSettings(inverter, "18kpv");
      const rows = compare(data, file, now).stages[stage];
      if (!rows.length) break;
      const { stopped } = await carryOut(inverter, plan(rows, now, data.limits), now);
      assert.notEqual(stopped, "failed");
    }
  }
  assert.deepEqual(compare(data, file, inverter.holding).stages.flat(), []);
});

await test("what the inverter's firmware gets wrong isn't restored", async () => {
  for (const [model, reg, bad, good] of [["12000xp", 228, [0x03, 0x06], [0x07]], ["6000xp", 228, [0x0D, 0x10], [0x12]],
    ["18kpv", 201, [0x1E, 0x20], [0x1C, 0x21]], ["18kpv", 202, [0x1E, 0x20], [0x1C, 0x21]]]) {
    for (const arm of [...bad, ...good]) {
      const inverter = new Inverter(model, read(model));
      inverter.holding.set(9, arm << 8).set(reg, 540);
      const file = await snapshot(inverter);
      inverter.holding.set(reg, 550);
      const { stages, blocked } = compare(inverter.data, file, inverter.holding);
      assert.equal(blocked.some(row => row.r === reg), bad.includes(arm), `${model} HR ${reg} on ${arm}`);
      assert.equal(stages.flat().some(row => row.r === reg), good.includes(arm), `${model} HR ${reg} on ${arm}`);
    }
  }
});

console.log(`${count} tests passed`);
