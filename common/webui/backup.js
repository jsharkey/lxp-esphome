// The web interface's Backup page (experimental_backup_restore): saves every register to a file, compares a file with
// the inverter, and writes back the settings that are ticked, a stage at a time.  lxp_webui serves it as
// /webui/backup.js, with globalThis.LXP_MODEL and LXP_RESTORE (webui/restore/<model>.json) in front, and webui.js loads it.
//
// The first half has no page in it: tools/test_backup.mjs runs it against a simulated inverter.

// ---- What to read ----
// [space, start, count] for each model: at most 125 at once (MAPPING.md rule 17).  Only ranges that are known.  A number
// that isn't a register often reads as leftovers of another reply instead of an error, so looking around would only
// collect junk (lxp-firmware, generated/protocol.md, unserved_registers).  What an older firmware refuses is recorded.
const XP = [
  // IR 400-519 and 1000-1119 are the fault and warning history.
  ["holding", 0, 125], ["holding", 125, 125], ["holding", 250, 10], ["holding", 600, 11],
  ["input", 0, 125], ["input", 125, 125], ["input", 400, 120], ["input", 521, 84], ["input", 1000, 120],
];
export const RANGES = {
  "12000xp": XP,
  "6000xp": XP,
  // Not HR 248-251: reading those makes the inverter ask its grid meter first, without a reply.
  // HR 500-723 only read right from 500 and 612, and come in another order than their numbers (18kpv_weekly.yaml).
  "18kpv": [
    ["holding", 0, 125], ["holding", 125, 123], ["holding", 252, 124], ["holding", 500, 112], ["holding", 612, 112],
    ["holding", 1000, 21], ["input", 0, 125], ["input", 125, 117],
  ],
  xr60: [
    ["holding", 0, 125], ["holding", 125, 123], ["holding", 252, 101], ["holding", 500, 112], ["holding", 612, 112],
    ["holding", 1000, 20], ["input", 0, 125], ["input", 125, 117],
  ],
  // Input registers from 500 only read right if the read starts there or later.
  gridboss: [
    ["holding", 0, 125], ["holding", 125, 125], ["holding", 250, 73], ["input", 0, 125], ["input", 125, 7], ["input", 500, 100],
  ],
};
// The battery packs, four at a time.  Each read of the whole block moves on to the next four.
const PACKS = ["input", 5000, 120];
const WEEK = [500, 723]; // the weekly schedule on the 18kPV and XR 60
const FORMAT = "lxp-esphome-backup";

// ---- The file ----
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/// Reads everything.  device.read(space, start, count) gives { code, why, words }: see lxp_webui.h.
export async function takeBackup(device, model, version, progress = () => {}) {
  const file = {
    format: FORMAT, version: 1, created: new Date().toISOString(), lxp_esphome: version ?? null, model,
    note: "Register values as read, without names, units or scales. HR 500-723 are in the order of the reply.",
    holding: [], input: [],
  };
  const ranges = [...RANGES[model]];
  for (let i = 0; i < ranges.length; i++) {
    const [space, start, count] = ranges[i];
    progress(i, ranges.length);
    const { code, why, words } = await device.read(space, start, count);
    const block = { start, count, time: new Date().toISOString() };
    if (code === 0 && words.length === count) block.words = words;
    else block.error = code > 0 ? `exception ${code}` : why || "wrong length";
    // Without the first settings there's no telling which inverter this is.
    if (!block.words && space === "holding" && start === 0) throw Error(`The inverter's settings can't be read: ${block.error}.`);
    file[space].push(block);
    if (i === ranges.length - 1 && model !== "gridboss" && start < 5000) {
      const packs = wordsOf(file, "input").get(96) ?? 0;
      for (let n = 0; n < Math.min(Math.max(Math.ceil(packs / 4), 1), 7); n++) ranges.push(PACKS);
    }
  }
  file.firmware = firmwareOf(wordsOf(file)).name;
  return file;
}

/// Register number -> value.  null and missing ones are left out.
export function wordsOf(file, space = "holding") {
  const words = new Map();
  for (const { start, words: values } of file[space]) {
    values?.forEach((word, i) => { if (word !== null) words.set(start + i, word); });
  }
  return words;
}

/// The versions that the restore data goes by, and the name as in Firmware version.
export function firmwareOf(words) {
  const hex = byte => byte.toString(16).toUpperCase().padStart(2, "0");
  const code = [7, 8].flatMap(reg => [words.get(reg) & 0xFF, words.get(reg) >> 8]);
  const a = words.get(9) >> 8, d = words.get(10) & 0xFF;
  return { a, d, name: `${String.fromCharCode(...code).replace(/[^\w]/g, "?")}-${hex(a)}${hex(d)}` };
}

/// A copy without the serial numbers that we know the place of.
export function withoutSerials(file) {
  const copy = structuredClone(file);
  const blank = (space, from, to) => {
    for (const block of copy[space]) {
      block.words = block.words?.map((word, i) => block.start + i >= from && block.start + i <= to ? null : word);
    }
  };
  blank("holding", 2, 6);
  if (file.model !== "gridboss") blank("input", 115, 119);
  for (let pack = 0; pack < 4; pack++) blank("input", 5019 + 30 * pack, 5026 + 30 * pack); // its name can be its serial
  copy.serials_removed = true;
  return copy;
}

/// The file's contents, or an Error to show.
export function parseBackup(text, model) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw Error("This isn't a backup file: it isn't JSON.");
  }
  if (file?.format !== FORMAT) throw Error("This isn't a backup from this page.");
  if (file.version !== 1) throw Error("This backup is from a newer version of lxp-esphome. Update this device first.");
  const word = value => value === null || Number.isInteger(value) && value >= 0 && value <= 0xFFFF;
  for (const space of ["holding", "input"]) {
    if (!Array.isArray(file[space]) || !file[space].every(block => Number.isInteger(block?.start) && block.start >= 0 &&
      (block.words === undefined || Array.isArray(block.words) && block.words.every(word)))) {
      throw Error("This backup is damaged.");
    }
  }
  if (file.model !== model) throw Error(`This backup is from another model (${file.model}), so it can't be used here.`);
  if (![0, 7, 8, 9, 10].every(reg => wordsOf(file).has(reg))) throw Error("This backup doesn't have the inverter's settings.");
  return file;
}

// ---- Comparing ----
export const STAGES = [
  { title: "Battery type, grid meter and system type", text: "Other settings and their limits depend on these, so they go first. The inverter "
    + "may restart after one of them. That's normal: the rest of this page waits for it." },
  { title: "Presets", text: "Each of these makes the inverter load a whole block of other settings, such as the grid limits. So "
    + "they go before those, and everything is compared again afterwards. New differences can show up in later stages. The "
    + "inverter may restart." },
  { title: "Feature switches", text: "Some later settings are refused until the feature they belong to is on, and some "
    + "switches change each other." },
  { title: "Linked limits", text: "These limits can't cross each other, such as a start and an end. Restore a whole group or "
    + "none of it. The order within a group is worked out for you." },
  { title: "Everything else", text: "Nothing else depends on these. Standby goes last." },
];
const shiftOf = mask => Math.log2(mask & -mask);
const has = (words, reg) => words.has(reg);
export const keyOf = row => `${row.r}/${row.m}`;

/// The warnings about writing row.to.  Some are only for one value: [value, text].
export const warningsOf = row => (row.w ?? []).filter(w => !Array.isArray(w) || w[0] === row.to >> shiftOf(row.m))
  .map(w => Array.isArray(w) ? w[1] : w);

export function format(row, word) {
  let value = (word & row.m) >> shiftOf(row.m);
  if (row.t === "time") return `${word & 0xFF}`.padStart(2, "0") + ":" + `${word >> 8}`.padStart(2, "0");
  if (row.t === "bool") return value !== (row.i ?? 0) ? "On" : "Off";
  if (row.e) return row.e[value] ?? `${value} (unknown)`;
  if (row.z && value >= 0x8000) value -= 0x10000;
  const text = (value * (row.k ?? 1)).toFixed(row.d ?? 0);
  return row.u ? `${text} ${row.u}` : text;
}

/// Everything in the settings that differs: { stages: five lists of rows, blocked: rows with why }.
/// Each row also has from and to, the bits now and in the file.
export function compare(data, file, now) {
  const saved = wordsOf(file);
  const then = firmwareOf(saved), here = firmwareOf(now);
  const stages = STAGES.map(() => []), blocked = [];
  const covered = new Map();
  for (const row of data?.rows ?? []) {
    for (let i = 0; i < (row.l ?? 1); i++) covered.set(row.r + i, covered.get(row.r + i) | row.m);
    if (row.l || row.r >= 12 && row.r <= 14 || !has(saved, row.r) || !has(now, row.r)) continue;
    const from = now.get(row.r) & row.m, to = saved.get(row.r) & row.m;
    if (from === to) continue;
    // Such as the lithium brand, with lead-acid in the backup.
    if (row.q && (saved.get(row.q[0]) & row.q[1]) >> shiftOf(row.q[1]) !== row.q[2]) continue;
    const found = { ...row, from, to };
    const older = ([cpu, version]) => Math.min(then[cpu], here[cpu]) < version;
    const between = ([cpu, version]) => then[cpu] < version !== here[cpu] < version;
    if (!row.x && row.a?.some(older)) found.x = "Not on both firmware versions";
    if (!row.x && row.f?.some(between)) found.x = "Its meaning, unit or options differ between the two firmware versions";
    if (!row.x && row.v && here.a >= row.v[0] && here.a <= row.v[1]) found.x = row.v[2];
    if (found.x) blocked.push(found);
    else stages[row.s - 1].push(found);
  }
  // And what we have no description of.  Not the clock.
  let week = 0;
  const repeats = (words, reg) => words.has(reg - 1) && words.get(reg) === words.get(reg - 1);
  for (const [reg, word] of saved) {
    if (data && reg >= WEEK[0] && reg <= WEEK[1]) {
      week += has(now, reg) && word !== now.get(reg);
      continue;
    }
    const rest = 0xFFFF & ~covered.get(reg);
    if (!has(now, reg) || reg >= 12 && reg <= 14 || !((word ^ now.get(reg)) & rest)) continue;
    // The 18kPV answers a number without a register with the value of the one before it.
    if (data && rest === 0xFFFF && repeats(saved, reg) && repeats(now, reg)) continue;
    blocked.push({ r: reg, m: rest, n: "", from: now.get(reg) & rest, to: word & rest, x: "Not a register that we know" });
  }
  if (week) {
    blocked.push({ r: WEEK[0], l: WEEK[1] - WEEK[0] + 1, m: 0xFFFF, n: "Weekly schedule", text: `${week} registers differ`,
      x: "The inverter takes it a day at a time: set it under Advanced" });
  }
  for (const rows of stages) rows.sort((a, b) => a.o - b.o || a.r - b.r || a.m - b.m);
  blocked.sort((a, b) => a.r - b.r);
  return { stages, blocked };
}

// ---- Order ----
// Whether the linked limits let reg have this value.  The fixed ends differ by firmware: the inverter checks those.
// HR 117, which limits HR 116 on the 18kPV and XR 60, is -50 W by default.
const signed = word => word >= 0x8000 ? word - 0x10000 : word;
// Some limits came with an App version, and some take their distance from another register (18kPV, HR 254).
const allowed = (limits, words, reg, value) => (limits[reg] ?? []).every(([end, other, offset, since, margin]) => {
  if (!words.has(other) || since && !(words.get(9) >> 8 >= since)) return true;
  const room = words.get(margin) ?? 0;
  return end === "min" ? signed(value) >= signed(words.get(other)) + offset + room : signed(value) <= signed(words.get(other)) + offset - room;
});

/// The writes for the ticked rows, in order: { r, m, v, rows }, one for each register.  What is only taken in standby gets a
/// write of its own, after the others: together, its refusal would keep the rest of the register from being written too.
export function plan(rows, now, limits = {}) {
  const writes = new Map();
  for (const row of rows) {
    const standby = Boolean(row.y);
    const key = `${row.o}/${row.r}/${standby}`;
    const write = writes.get(key) ?? { r: row.r, m: 0, v: 0, o: row.o, rows: [], restarts: false, standby };
    write.m |= row.m;
    write.v |= row.to;
    write.rows.push(row);
    write.restarts ||= Boolean(row.b);
    writes.set(key, write);
  }
  const waiting = [...writes.values()].sort((a, b) => a.o - b.o || a.standby - b.standby || a.restarts - b.restarts || a.r - b.r);
  const words = new Map(now);
  const next = write => words.get(write.r) & ~write.m | write.v;
  const order = [];
  // The distance itself is free to change, so the least of both while the limits move: up after them, down before.
  const margins = new Set(Object.values(limits).flat().map(limit => limit[4]));
  const early = (write, same) => margins.has(write.r) && next(write) > words.get(write.r) && same.some(other => limits[other.r]?.some(limit => limit[4] === write.r));
  while (waiting.length) {
    // The first that its neighbours allow right now.  Moving one to its target never shuts another out for good, as the
    // targets fit together (lxp-firmware, write-order.md).  If they don't, the inverter gets to refuse the first.
    const same = waiting.filter(write => write.o === waiting[0].o);
    const write = same.find(write => !early(write, same) && allowed(limits, words, write.r, next(write))) ?? same[0];
    waiting.splice(waiting.indexOf(write), 1);
    words.set(write.r, next(write));
    order.push(write);
  }
  return order;
}

/// The ticked rows whose linked limits wouldn't fit together afterwards: [row, number of the other register].
export function conflicts(rows, now, limits = {}) {
  const words = new Map(now);
  for (const row of rows) words.set(row.r, words.get(row.r) & ~row.m | row.to);
  // Not the ones with a distance of their own: that can have changed after them.
  return rows.flatMap(row => (limits[row.r] ?? [])
    .filter(limit => !limit[4] && !allowed({ [row.r]: [limit] }, words, row.r, words.get(row.r)))
    .map(([, other]) => [row, other]));
}

// ---- Writing ----
/// Makes the writes one by one, and stops at the first that goes wrong or may restart the inverter.
/// device.write(reg, from, to) reads the register again after writing.
/// Gives { results: [{ row, outcome: "ok", "kept" or "failed", text }], stopped: "", "restart" or "failed" }.
export async function carryOut(device, writes, now, progress = () => {}, pause = 1000) {
  const results = [];
  const stop = (write, text, stopped = "failed") => {
    for (const row of write.rows) results.push({ row, outcome: "failed", text });
    return { results, stopped };
  };
  for (const [i, write] of writes.entries()) {
    progress(i, writes.length, write);
    for (let attempt = 0; ; attempt++) {
      const from = now.get(write.r);
      const to = from & ~write.m | write.v;
      // An earlier write can have done this one already.
      const { code, why, words } = from === to ? { code: 0, words: [from] } : await device.write(write.r, from, to);
      if (code === 0 && words.length === 1) {
        now.set(write.r, words[0]);
        for (const row of write.rows) {
          const kept = words[0] & row.m;
          results.push(kept === row.to ? { row, outcome: "ok", text: "" }
            : { row, outcome: "kept", text: `The inverter kept ${format(row, kept)}` });
        }
        if (write.restarts && from !== to) return { results, stopped: "restart" };
        break;
      }
      if (why === "changed" && words.length === 1 && attempt < 3) {
        // Other settings in the register: put ours in the new value.  This very setting: don't undo what someone just did.
        const moved = write.rows.some(row => (words[0] & row.m) !== row.from && (words[0] & row.m) !== row.to);
        now.set(write.r, words[0]);
        if (moved) return stop(write, "It was changed somewhere else in the meantime");
        continue;
      }
      // Exception 6: still busy saving the last one.
      if (code === 6 && attempt < 3) {
        await wait(pause);
        continue;
      }
      if (code > 0) {
        const standby = write.rows.some(row => row.y) ? ". It only takes this in standby, which a restart ends" : "";
        return stop(write, `The inverter refused it (exception ${code})${standby}`);
      }
      // A restarting inverter may not get round to answering.
      if (write.restarts && why === "no reply") return stop(write, "No answer, which can be the restart", "restart");
      return stop(write, `Not written: ${why || "wrong reply"}`);
    }
  }
  return { results, stopped: "" };
}

/// Reads the settings that the comparison needs.
export async function readSettings(device, model, progress = () => {}) {
  const file = { holding: [] };
  const ranges = RANGES[model].filter(([space]) => space === "holding");
  for (const [i, [space, start, count]] of ranges.entries()) {
    progress(i, ranges.length);
    const { code, why, words } = await device.read(space, start, count);
    if (code === 0 && words.length === count) file.holding.push({ start, words });
    // Older firmware refuses the higher ranges.  No reply at all is another matter.
    else if (code <= 0 || start === 0) throw Error(`The inverter's settings can't be read: ${code > 0 ? `exception ${code}` : why}.`);
  }
  return wordsOf(file);
}

// ---- The device ----
/// post(path) sends a request with the password, and gives the Response.
export function deviceOver(post, pause = 250) {
  const run = async query => {
    const job = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
    const send = async path => {
      // The dongle's Wi-Fi can drop a request, and sending the same job again is harmless.
      for (let attempt = 0; ; attempt++) {
        try {
          return await post(path);
        } catch (error) {
          if (attempt === 4) throw Error("This device doesn't answer. Check that you're still connected.");
          await wait(1000);
        }
      }
    };
    for (let attempt = 0; ; attempt++) {
      const { ok, status } = await send(`/webui/registers?job=${job}&${query}`);
      if (ok) break;
      // Busy with one from another page, or from this one before it was loaded again.
      if (status !== 409 || attempt === 30) {
        throw Error(status === 409 ? "Someone else is using this page." : `This device refused it (${status}).`);
      }
      await wait(1000);
    }
    const end = Date.now() + 120e3;
    while (Date.now() < end) {
      await wait(pause);
      const response = await send(`/webui/job?job=${job}`);
      if (!response.ok) throw Error(`This device refused it (${response.status}).`);
      const answer = await response.json();
      if (answer.state === "done") return answer;
      if (answer.state === "none") throw Error("This device has restarted.");
    }
    throw Error("The inverter doesn't answer.");
  };
  return {
    read: (space, start, count) => run(`op=read&space=${space}&start=${start}&count=${count}`),
    write: (reg, from, to) => run(`op=write&reg=${reg}&from=${from}&to=${to}`),
  };
}

// ---- Page ----
/// tools: html, post, signIn (asks for the password if it isn't known, false if cancelled), readOnly and version.
export function startBackup({ html, post, signIn, readOnly, version }) {
  const model = globalThis.LXP_MODEL, data = globalThis.LXP_RESTORE;
  const unit = model === "gridboss" ? "GridBOSS" : "inverter";
  const device = deviceOver(post);
  const plural = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
  const button = (text, onclick, secondary) => {
    const element = html("button", { type: "button", ...(secondary && { class: "second" }) }, text);
    element.onclick = onclick;
    return element;
  };

  // docs/DETAILS.md, How it was tested.
  const TRIED = {
    "12000xp": "tried with nearly all settings on an emulated 12000XP that runs the factory's firmware, but with only a few on a real one.",
    "6000xp": "tried with nearly all settings on an emulated 6000XP that runs the factory's firmware, but not on a real one.",
    "18kpv": "tried with nearly all settings on an emulated 18kPV that runs the factory's firmware, but not on a real one.",
    xr60: "not tried on this model so far, only on others.",
  };

  let busy = false;
  let state = null; // { file, now, found, stage, ticked, results, kept, message, accepted }
  const status = html("p", { class: "job", role: "status" });
  const problem = html("p", { class: "problem", role: "alert" });
  const share = html("input", { type: "checkbox" });
  const picker = html("input", { type: "file", accept: ".json,application/json", "aria-label": "Backup file" });
  const download = button("Download backup", () => work(save));
  const result = html("div");
  const page = html("section", { id: "backup", class: "tool", hidden: "" },
    html("div", { class: "panel" },
      html("h2", {}, "Back up"),
      html("p", {}, `Saves every register of the ${unit} that we know of to a file, just as read: the settings, and all the `
        + "readings at that moment. It changes nothing. It takes up to a minute."),
      html("label", { class: "check" }, share, "Leave out serial numbers, to share the file. Check it yourself too: "
        + "a register that we don't know could still hold one."),
      download),
    html("div", { class: "panel" },
      html("h2", {}, data ? "Compare and restore" : "Compare"),
      html("p", {}, data ? "Shows what differs from a backup. Nothing is written until you tick it and confirm."
        : "Shows what differs from a backup. The GridBOSS's settings can't be restored from here yet."),
      ...(data ? [html("p", { class: "warn" }, `Experimental: ${TRIED[model]} `
        + "Download a backup of how it is now first, so you can go back.")] : []),
      picker),
    status, problem, result);

  // One thing at a time, with the page's buttons off meanwhile.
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
      problem.textContent = error.message;
    }
    busy = false;
    status.textContent = "";
    draw();
  }
  const reading = (i, n) => { status.textContent = `Reading the ${unit}: ${i + 1} of ${n}…`; };
  addEventListener("beforeunload", event => { if (busy) event.preventDefault(); });

  async function save() {
    let file = await takeBackup(device, model, version, reading);
    if (share.checked) file = withoutSerials(file);
    const link = html("a", {
      href: URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" })),
      download: `${model}-backup-${file.created.slice(0, 16).replace(/[-:]/g, "").replace("T", "-")}${share.checked ? "-shared" : ""}.json`,
    });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60e3);
  }

  picker.onchange = () => {
    const [chosen] = picker.files;
    if (!chosen) return;
    state = null;
    work(async () => {
      const file = parseBackup(await chosen.text(), model);
      const next = { file, stage: 0, ticked: new Set(), kept: new Map(), results: [], message: "", accepted: false };
      next.now = await readSettings(device, model, reading);
      state = next;
      update();
    });
    picker.value = ""; // so that the same file can be picked again
  };

  // After every read: what still differs.  Ticks stay with the settings that do.
  function update() {
    state.found = compare(data, state.file, state.now);
    const left = new Set(state.found.stages.flat().map(keyOf));
    for (const key of state.ticked) if (!left.has(key)) state.ticked.delete(key);
    const rows = state.found.stages[state.stage];
    // Only what the inverter won't take as it is: nothing left to do here.
    while (state.stage < STAGES.length && !state.found.stages[state.stage].some(row => !isKept(row))) state.stage++;
    if (rows !== state.found.stages[state.stage]) state.ticked.clear();
  }
  const isKept = row => state.kept.get(keyOf(row)) === row.from;
  const tickedRows = () => state.found.stages[state.stage].filter(row => state.ticked.has(keyOf(row)));

  async function reread() {
    state.now = await readSettings(device, model, reading);
    update();
  }

  // An open question in docs/MAPPING.md: whether to check, and against which range.
  const UNCHECKED = "Restoring doesn't check values against the ranges that these settings have elsewhere in this interface and in "
    + "Home Assistant. A value above or below them is written as it is in the file, so check each one yourself.";

  // Asks once more, with the warnings to tick off one by one.
  function confirmWrites(rows) {
    const warnings = [...new Set(rows.flatMap(warningsOf))];
    if (rows.some(row => row.b)) {
      warnings.push(`The ${unit} may restart, and its loads can lose power for a moment. A restart also ends standby.`);
    }
    const boxes = warnings.map(() => html("input", { type: "checkbox" }));
    const no = button("Cancel", () => dialog.close(), true);
    const yes = button(`Write ${plural(rows.length, "setting")}`, () => dialog.close("yes"));
    const check = () => { yes.disabled = !boxes.every(box => box.checked); };
    boxes.forEach(box => { box.onchange = check; });
    check();
    const dialog = html("dialog", { class: "wide", "aria-label": "Confirm" },
      html("p", {}, `Change ${plural(rows.length, "setting")} on the ${unit}?`),
      html("ul", {}, ...rows.map(row => html("li", {}, `${row.n}: ${format(row, row.from)} → `, html("b", {}, format(row, row.to))))),
      html("p", { class: "warn" }, UNCHECKED),
      ...boxes.map((box, i) => html("label", { class: "check warn" }, box, warnings[i])),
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

  async function write() {
    const rows = tickedRows();
    if (busy || !rows.length || !await confirmWrites(rows)) return;
    await work(async () => {
      state.message = "";
      const writes = plan(rows, state.now, data.limits);
      const { results, stopped } = await carryOut(device, writes, state.now, (i, n, { rows: [row] }) => {
        status.textContent = `Writing ${i + 1} of ${n}: ${row.n}…`;
      });
      for (const { row, outcome } of results) {
        state.ticked.delete(keyOf(row));
        if (outcome === "kept") state.kept.set(keyOf(row), state.now.get(row.r) & row.m);
      }
      state.results = results;
      const left = rows.length - results.filter(({ outcome }) => outcome !== "failed").length;
      if (stopped === "restart") {
        await comeBack();
        state.message = `The ${unit} may have restarted, so everything was compared again.`
          + (left ? " What you ticked and isn't written yet is still ticked: check it, and write again to go on." : "");
      } else if (stopped) {
        state.message = `Stopped at the first problem.${left > 1 ? ` ${left - 1} more weren't tried, and are still ticked.` : ""}`;
      }
      await reread();
    });
  }

  // Gives the inverter time to go down, then waits until it answers again.
  async function comeBack() {
    const start = Date.now();
    const seconds = () => Math.round((Date.now() - start) / 1000);
    while (seconds() < 20) {
      status.textContent = `The ${unit} may be restarting. Waiting ${20 - seconds()} s…`;
      await wait(1000);
    }
    while (seconds() < 600) {
      status.textContent = `Waiting for the ${unit} to answer again: ${seconds()} s…`;
      try {
        if ((await device.read("holding", 0, 11)).code === 0) return;
      } catch (error) {
        console.error(error); // the dongle may be powered by the inverter, and restart with it
      }
      await wait(3000);
    }
    throw Error(`The ${unit} hasn't answered for 10 minutes. Check it, then pick the same file again to go on.`);
  }

  // ---- Drawing ----
  const topicName = topic => (topic[0].toUpperCase() + topic.slice(1)).replaceAll("-", " ")
    .replace(/\b(ac|pv|soc)\b/gi, word => word.toUpperCase());
  const bits = row => {
    if (row.m === 0xFFFF) return `HR ${row.r}${row.l ? `-${row.r + row.l - 1}` : ""}`;
    const on = Array.from({ length: 16 }, (_, bit) => bit).filter(bit => row.m >> bit & 1);
    return `HR ${row.r} bit${on.length > 1 ? "s" : ""} ${on.length > 1 && on.at(-1) - on[0] === on.length - 1
      ? `${on[0]}-${on.at(-1)}` : on.join(", ")}`;
  };
  const values = row => row.text ? html("span", { class: "values" }, row.text) : html("span", { class: "values" }, `${format(row, row.from)} → `, html("b", {}, format(row, row.to)));

  function drawRow(row, active) {
    const notes = [];
    if (active) {
      notes.push(...warningsOf(row).map(text => html("small", { class: "warn" }, text)));
      if (row.b) notes.push(html("small", { class: "warn" }, `The ${unit} may restart.`));
      if (row.y) notes.push(html("small", {}, `The ${unit} only takes this in standby, which stops it. Put it in standby yourself first, and again after a restart, which ends standby.`));
      if (isKept(row)) notes.push(html("small", {}, `The ${unit} kept its own value when this was written.`));
    }
    if (row.x) notes.push(html("small", {}, row.x));
    const text = html("span", { class: "name" }, row.n || "Unknown", html("small", {}, bits(row)), ...notes);
    if (!active || readOnly) return html("div", { class: "row" }, text, values(row));
    const box = html("input", { type: "checkbox" });
    box.checked = state.ticked.has(keyOf(row));
    box.disabled = busy;
    box.onchange = () => {
      box.checked ? state.ticked.add(keyOf(row)) : state.ticked.delete(keyOf(row));
      draw();
    };
    return html("label", { class: "row" }, box, text, values(row));
  }

  // By linked group in stage 4, and otherwise by topic.
  function drawGroups(rows, active) {
    const groups = Map.groupBy ? Map.groupBy(rows, row => row.g ?? row.c) : rows.reduce(
      (map, row) => map.set(row.g ?? row.c, [...map.get(row.g ?? row.c) ?? [], row]), new Map());
    return [...groups].map(([name, members]) => {
      // Never the ones with a warning: those need a tick of their own.
      const plain = members.filter(row => !warningsOf(row).length && !row.b && !isKept(row));
      const linked = members.some(row => row.g);
      const all = plain.every(row => state.ticked.has(keyOf(row)));
      const tick = button(all ? "Untick all" : "Tick all", () => {
        for (const row of plain) all ? state.ticked.delete(keyOf(row)) : state.ticked.add(keyOf(row));
        draw();
      }, true);
      tick.disabled = busy;
      return html("div", { class: "group" },
        html("div", { class: "grouphead" }, html("h4", {}, topicName(name)),
          ...(linked ? [html("small", {}, "linked: restore together")] : []),
          ...(active && !readOnly && plain.length > 1 ? [tick] : [])),
        ...members.map(row => drawRow(row, active)));
    });
  }

  function drawStage(stage, i) {
    const rows = state.found.stages[i];
    const active = i === state.stage;
    const title = `${i + 1}. ${stage.title}`;
    const count = rows.length ? plural(rows.length, "difference") : "no differences";
    if (!active) {
      const when = i < state.stage ? (rows.length ? "passed, " : "done, ") : "";
      const element = html("details", { class: "panel stage" },
        html("summary", {}, title, html("small", {}, when + count)), ...(rows.length ? drawGroups(rows, false) : []));
      return element;
    }
    const ticked = tickedRows();
    const clash = conflicts(ticked, state.now, data.limits).map(([row, other]) => {
      const partner = rows.find(({ r }) => r === other) ?? data.rows.find(({ r }) => r === other);
      return html("p", { class: "warn" }, `${row.n} wouldn't fit with ${partner?.n ?? `HR ${other}`}, so the ${unit} will `
        + `probably refuse it.${partner?.to !== undefined && !state.ticked.has(keyOf(partner)) ? " Tick both." : ""}`);
    });
    const go = button(ticked.length ? `Write ${ticked.length} ticked…` : "Write ticked…", write);
    go.disabled = busy || !ticked.length || different() && !state.accepted;
    const skip = button(i + 1 < STAGES.length ? "Leave the rest, next stage" : "Leave the rest, finish", () => {
      state.ticked.clear();
      state.results = [];
      state.message = "";
      state.stage++;
      update();
      draw();
    }, true);
    skip.disabled = busy;
    return html("div", { class: "panel stage active" },
      html("h3", {}, title, html("small", {}, `stage ${i + 1} of ${STAGES.length}, ${count}`)),
      html("p", {}, stage.text), ...drawGroups(rows, true), ...clash,
      ...(readOnly ? [html("p", { class: "warn" }, "Settings are read-only here (settings_read_only in dongle.yaml), so this only compares.")]
        : [html("div", { class: "actions" }, go)]), html("div", { class: "actions" }, skip));
  }

  // undefined: a shared file without a serial number.
  const serial = words => [2, 3, 4, 5, 6].map(reg => words.get(reg)).join();
  const different = () => serial(wordsOf(state.file)) !== serial(state.now);

  function draw() {
    download.disabled = picker.disabled = share.disabled = busy;
    if (!state?.found) return result.replaceChildren();
    const { file, found } = state;
    const total = found.stages.flat().length;
    const then = firmwareOf(wordsOf(file)).name, here = firmwareOf(state.now).name;
    const created = new Date(file.created);
    const head = html("div", { class: "panel" },
      html("h2", {}, total ? `${plural(total, "setting")} ${total === 1 ? "differs" : "differ"}`
        : found.blocked.length && !data ? `${plural(found.blocked.length, "register")} ${found.blocked.length === 1 ? "differs" : "differ"}`
          : data ? "No settings to restore" : "Nothing differs"),
      html("p", {}, `Backup of ${isNaN(created) ? "an unknown date" : created.toLocaleString()}, firmware ${then}. `
        + `This ${unit} now has ${then === here ? "the same firmware" : `firmware ${here}`}. Shown as now → backup.`));
    if (data && total && !readOnly) {
      head.append(html("p", {}, "The settings are split into five stages, because the order matters: some change others, some are "
        + `refused until another is set, and some restart the ${unit}. Finish one stage at a time. After each, everything `
        + "is read and compared again. If you're cut off, or have to load this page again, just pick the same file: only "
        + "what still differs is left."),
      html("p", { class: "warn" }, UNCHECKED),
      html("p", {}, `With ${unit}s in parallel, many settings are copied to the others at once. Restore one, then compare the next.`));
    }
    if (data && then !== here) {
      head.append(html("p", { class: "warn" }, "The firmware differs. Settings that changed between the two versions, as far as we "
        + "know, are listed under Not restored."));
    }
    if (data && total && !readOnly && different()) {
      const box = html("input", { type: "checkbox" });
      box.checked = state.accepted;
      box.onchange = () => {
        state.accepted = box.checked;
        draw();
      };
      head.append(html("label", { class: "check warn" }, box, file.serials_removed
        ? `This backup has no serial number, so it may be from another ${unit}. Battery, grid and wiring settings could be `
        + "wrong here. I've checked that it fits."
        : `This backup is from another ${unit}. Battery, grid and wiring settings could be wrong here. I've checked that it fits.`));
    }
    const problems = state.results.filter(({ outcome }) => outcome !== "ok");
    const done = state.results.length - problems.length;
    const last = state.results.length || state.message ? [html("div", { class: "panel", role: "status" },
      ...(state.message ? [html("p", { class: "warn" }, state.message)] : []),
      ...(done ? [html("p", {}, `${plural(done, "setting")} written and read back.`)] : []),
      ...problems.map(({ row, outcome, text }) => html("p", { class: outcome === "failed" ? "problem" : "" }, `${row.n}: ${text}.`)))] : [];
    const finished = data && state.stage >= STAGES.length && total
      ? [html("p", { class: "panel" }, "That was the last stage. What still differs is listed in the stages above.")] : [];
    result.replaceChildren(head, ...last, ...(data && total ? STAGES.map(drawStage) : []), ...finished,
      ...(found.blocked.length ? [html("details", { class: "panel stage" },
        html("summary", {}, data ? "Not restored" : "Differences", html("small", {}, plural(found.blocked.length, "difference"))),
        ...found.blocked.map(row => drawRow(row, false)))] : []));
  }
  draw();
  return page;
}
