// The web interface's own part: the styles, the overview cards and the 24-hour graph.
// lxp_webui serves this file as /webui/webui.js, which loader.js loads, and ESPHome serves webui.css as
// /0.css (css_include).

// ---- Styles ----
// The v3 interface keeps its parts in shadow roots, which a page's stylesheet can't reach, so
// add webui.css to each one as it's created.  This has to happen before the interface loads.
const theme = new CSSStyleSheet();
try {
  theme.replaceSync(await (await fetch("/0.css")).text());
} catch (error) {
  console.error("No styles:", error);
}
const attachShadow = Element.prototype.attachShadow;
Element.prototype.attachShadow = function (options) {
  const root = attachShadow.call(this, options);
  // Afterwards, because the interface replaces the list right after creating the root.
  queueMicrotask(() => root.adoptedStyleSheets = [...root.adoptedStyleSheets, theme]);
  return root;
};

// ---- Data ----
// The lines of the graph, for each overview page, in the order of its series in OVERVIEWS in
// components/lxp_webui/__init__.py; scale is to W, or to % for SOC, which is always last.
const GRIDBOSS = globalThis.LXP_OVERVIEW === "gridboss";
const SERIES = GRIDBOSS ? [
  { key: "grid", name: "Grid", scale: 10, plus: "exporting", minus: "importing", dash: "6 4" },
  { key: "backup", name: "Backup load", scale: 10 },
  { key: "nonbackup", name: "Non-backup load", scale: 10, dash: "1 5" },
  { key: "generator", name: "Generator", scale: 10 },
  { key: "ports-load", name: "Smart loads", scale: 10 },
  { key: "ports-ac", name: "AC couple", scale: 10 },
  { key: "soc", name: "SOC", scale: 1 },
] : [
  { key: "pv", name: "PV", scale: 10 },
  { key: "battery", name: "Battery", scale: 10, plus: "discharging", minus: "charging" },
  { key: "grid", name: "Grid", scale: 10, plus: "exporting", minus: "importing", dash: "6 4" },
  { key: "load", name: "Load", scale: 10 },
  { key: "ac", name: "AC couple", scale: 10 },
  { key: "soc", name: "SOC", scale: 1 },
];
const SOC = SERIES.length - 1;
// The sensors each line adds up, with their signs.  Empty when no smart port is used that way.
const TERMS = globalThis.LXP_SERIES;
const used = s => Object.keys(TERMS[s]).length > 0;
// The GridBOSS only gives a SOC on some firmware.  Without one, there is no line and no strip for it.
const hasSoc = () => !GRIDBOSS || known(live?.battery_soc) || points.some(p => known(p.values[SOC]));
const drawn = s => used(s) && !hidden.has(s) && (s !== SOC || hasSoc());
const DAY = 24 * 3600 * 1000;
const NO_DATA = -32768;

let live = null;      // the last /webui/live, or null when the device doesn't answer
let points = [];      // [{ time, values: [W, W, ..., %] }], null where there's no data
let interval = 300e3; // between points, in ms
const hidden = new Set();

function parseHistory(buffer) {
  const view = new DataView(buffer);
  const newest = Date.now() - view.getUint32(0, true) * 1000;
  interval = view.getUint16(4, true) * 1000;
  const count = view.getUint16(6, true);
  points = Array.from({ length: count }, (_, i) => ({
    // A point is the average of the interval that ended then, so put it in the middle.
    time: newest - (count - 1 - i) * interval - interval / 2,
    values: SERIES.map((series, s) => {
      const raw = view.getInt16(8 + (i * SERIES.length + s) * 2, true);
      return raw === NO_DATA ? null : raw * series.scale;
    }),
  }));
}

// The current values, in the same order and with the same signs as the history.
function liveValues() {
  if (!live?.online) return SERIES.map(() => null);
  return TERMS.map(terms => {
    const values = Object.entries(terms).map(([key, sign]) => known(live[key]) ? live[key] * sign : null);
    return !values.length || values.includes(null) ? null : values.reduce((a, b) => a + b);
  });
}

// ---- Formatting ----
const number = (value, digits = 0) =>
  value.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const known = value => value !== null && value !== undefined;
const clock = (time, options = { hour: "numeric", minute: "2-digit" }) =>
  new Date(time).toLocaleTimeString(undefined, options);

function format(s, value) {
  if (!known(value)) return "–";
  if (s === SOC) return `${number(value)} %`;
  return `${number(Math.abs(value))} W`;
}
const direction = (s, value) =>
  known(value) && Math.round(value) ? (value > 0 ? SERIES[s].plus : SERIES[s].minus) ?? "" : "";

// ---- Password ----
// Anyone can look, but the device wants the password with every change.  It's kept here, so until the
// page is closed or loaded again.
let password = null;

// RFC 1321.  Browsers have no MD5, and none of their hashes work on a page without https.
function md5(text) {
  const bytes = new TextEncoder().encode(text);
  const blocks = new DataView(new ArrayBuffer(((bytes.length + 8 >> 6) + 1) * 64));
  bytes.forEach((byte, i) => blocks.setUint8(i, byte));
  blocks.setUint8(bytes.length, 0x80);
  blocks.setUint32(blocks.byteLength - 8, bytes.length * 8, true);
  const shifts = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];
  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let block = 0; block < blocks.byteLength; block += 64) {
    let [a, b, c, d] = state;
    for (let i = 0; i < 64; i++) {
      const round = i >> 4;
      const mix = [b & c | ~b & d, d & b | ~d & c, b ^ c ^ d, c ^ (b | ~d)][round];
      const word = [i, 5 * i + 1, 3 * i + 5, 7 * i][round] % 16;
      const sum = a + mix + Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32)
        + blocks.getUint32(block + word * 4, true) | 0;
      const shift = shifts[round][i % 4];
      [a, d, c, b] = [d, c, b, b + (sum << shift | sum >>> 32 - shift) | 0];
    }
    [a, b, c, d].forEach((value, i) => state[i] = state[i] + value | 0);
  }
  const out = new DataView(new ArrayBuffer(16));
  state.forEach((value, i) => out.setInt32(i * 4, value, true));
  return Array.from(new Uint8Array(out.buffer), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Sends a change.  The header is that of an HTTP digest login: a hash of the password and of this very
// request, never the password itself.  The browser's own login would do the same, but a phone's sign-in
// page can't show it.  ESPHome doesn't keep track of nonces, so there's no need to ask it for one.
async function post(path, body) {
  const { pathname, search } = new URL(path, location);
  const uri = pathname + search;
  const realm = "lxp", nc = "00000001", qop = "auth";
  const random = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16)).join("");
  const nonce = random(), cnonce = random();
  const response = md5([md5(`admin:${realm}:${password}`), nonce, nc, cnonce, qop, md5(`POST:${uri}`)].join(":"));
  return fetch(uri, {
    method: "POST",
    headers: {
      // The device takes a form as a whole, and anything else in pieces.
      "Content-Type": body ? "application/octet-stream" : "application/x-www-form-urlencoded",
      Authorization: `Digest username="admin", realm="${realm}", nonce="${nonce}", uri="${uri}", `
        + `qop=${qop}, nc=${nc}, cnonce="${cnonce}", response="${response}"`,
    },
    body,
    signal: AbortSignal.timeout(10000),
  });
}

// ---- Page ----
function html(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children);
  return element;
}
function svg(tag, attributes = {}, ...children) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children);
  return element;
}
const swatch = s => svg("svg", { viewBox: "0 0 18 4" }, svg("line", {
  class: `s-${SERIES[s].key}`, x1: 1, x2: 17, y1: 2, y2: 2, "stroke-dasharray": SERIES[s].dash ?? "none",
}));

const cards = html("div", { class: "cards" });
const status = html("span", { class: "status", role: "status" });
const legend = html("div", { class: "legend" });
const chart = svg("svg", { class: "chart", role: "img", "aria-label": "Power and battery SOC over the last 24 hours", tabindex: 0 });
const tip = html("div", { class: "tip", hidden: "" });
const note = html("p", { class: "note" });
const table = html("div", { class: "scroll", hidden: "" });
const tableButton = html("button", { type: "button", "aria-expanded": "false" }, "Show table");
const clockButton = html("button", { type: "button", hidden: "" }, "Set clock");
const panel = html("section", { class: "panel" },
  html("div", { class: "top" }, html("h2", {}, "Input & output power, last 24 hours"), status, clockButton, tableButton),
  legend, chart, tip, note, table);
const overview = html("section", { id: "overview" }, cards, panel);

tableButton.onclick = () => {
  table.hidden = !table.hidden;
  tableButton.textContent = table.hidden ? "Show table" : "Hide table";
  tableButton.setAttribute("aria-expanded", String(!table.hidden));
  drawTable();
};

clockButton.onclick = async () => {
  const done = await ask(() => `Set the ${GRIDBOSS ? "GridBOSS" : "inverter"}'s clock from this device, to ${clock(Date.now())}?`, "Set clock",
    () => `/webui/clock?epoch=${Math.round(Date.now() / 1000)}`);
  if (done) refreshLive();
};

const legendItems = SERIES.map((series, s) => {
  const name = html("span");
  const value = html("b");
  const way = html("small");
  const button = html("button", { type: "button", "aria-pressed": "true" }, swatch(s), name, value, way);
  button.onclick = () => {
    hidden.has(s) ? hidden.delete(s) : hidden.add(s);
    button.setAttribute("aria-pressed", String(!hidden.has(s)));
    drawChart();
  };
  if (used(s)) legend.append(button);
  return { button, name, value, way };
});

const BATTERY_ICONS = {
  charging: "mdi:battery-arrow-up", discharging: "mdi:battery-arrow-down", "": "mdi:battery-high",
};
// Not swapped by mistake: mdi names these from the tower's side.  -import has the arrow into the
// tower, -export out of it (MAPPING.md rule 22).
const GRID_ICONS = {
  exporting: "mdi:transmission-tower-import", importing: "mdi:transmission-tower-export", "": "mdi:transmission-tower",
};

// Labels are the entity names (MAPPING.md rule 7), so a value has the same name everywhere.
// icons: by direction, which the icon says instead of words.  "" is for neither.
// look: which of the card titles' colors it has.  rows: a table's.
function card({ title, icons, color, look, value, way = "", rows, alert, hint }) {
  const icon = icons[way] ?? icons[""];
  return html("article", { class: `card t-${look}` }, html("h2", {}, title), html("div", { class: "body" },
    html("iconify-icon", {
      icon, style: `color:var(--icon-${color}, var(--${color}, var(--muted)))`, role: "img", title: way, "aria-label": way || title,
    }),
    html("div", { class: "now" }, html("b", {}, value)),
    html("table", {}, ...rows),
    ...(alert || hint ? [html("p", { class: alert ? "alert" : "hint" }, alert || hint)] : [])));
}
// [label, key of today's kWh, key of the lifetime kWh]
function energyRows(...rows) {
  const energy = key => html("td", {}, known(live?.[key]) ? number(live[key], 1) : "–");
  return [
    html("tr", {}, html("th", {}, "kWh"), html("th", {}, "Today"), html("th", {}, "Lifetime")),
    ...rows.map(([label, today, total]) => html("tr", {}, html("th", {}, label), energy(today), energy(total)))];
}

function drawCards() {
  cards.replaceChildren(...(GRIDBOSS ? gridbossCards() : inverterCards()));
}

function inverterCards() {
  const values = liveValues();
  const power = (title, icons, color, s, ...rows) => card({
    title, icons, color, look: color, value: format(s, values[s]), way: direction(s, values[s]), rows: energyRows(...rows),
  });
  // Models that can't sell back have no export sensors.
  const exports = live && "export_today" in live;
  return [
    power("PV", { "": "mdi:solar-power-variant" }, "pv", 0, ["Energy", "pv_today", "pv_lifetime"]),
    power("Battery", BATTERY_ICONS, "battery", 1,
      ["Discharged", "battery_discharged_today", "battery_discharged_lifetime"],
      ["Charged", "battery_charged_today", "battery_charged_lifetime"]),
    power("Grid", GRID_ICONS, "grid", 2,
      ...(exports ? [["Export to grid", "export_today", "export_lifetime"]] : []),
      ["Import from grid", "import_today", "import_lifetime"]),
    power("Load", { "": "mdi:home-lightning-bolt" }, "load", 3, ["Energy", "load_today", "load_lifetime"])];
}

function gridbossCards() {
  const values = liveValues();
  // Nothing old: a card shows no power while the GridBOSS doesn't answer, as the graph.
  const now = key => live?.online ? live[key] : null;
  const watts = value => known(value) ? `${number(value)} W` : "–";
  const power = (title, icon, color, look, key) => card({
    title, icons: { "": icon }, color, look, value: watts(now(`${key}_power`)),
    rows: energyRows(["Energy", `${key}_today`, `${key}_lifetime`]),
  });
  const way = direction(0, values[0]);
  const row = (label, value) => html("tr", {}, html("th", {}, label), html("td", {}, value));
  const volts = now("battery_voltage");
  const ports = [1, 2, 3, 4].flatMap(n => {
    const use = ["load", "ac"].find(use => live && `port${n}_${use}_power` in live);
    // An unused port only shows when the GridBOSS uses it after all.
    const differs = live?.[`port${n}_differs`];
    if (!use && !differs) return [];
    return [card({
      title: `Smart port ${n}: ${{ load: "smart load", ac: "AC couple" }[use] ?? "unused"}`,
      icons: { "": use === "ac" ? "mdi:swap-horizontal" : "mdi:power-socket" },
      color: use === "ac" ? "pv" : "battery", look: use === "ac" ? "pv" : "battery",
      value: use ? watts(now(`port${n}_${use}_power`)) : "–",
      rows: use ? energyRows(["Energy", `port${n}_${use}_today`, `port${n}_${use}_lifetime`]) : [],
      alert: differs && `The GridBOSS uses this port for something else. Set smart_port_${n} in dongle.yaml to match, and flash again.`,
    })];
  });
  return [
    card({
      title: "Grid", icons: GRID_ICONS, color: "grid", look: "grid", value: format(0, values[0]), way,
      rows: energyRows(["Export to grid", "export_today", "export_lifetime"], ["Import from grid", "import_today", "import_lifetime"]),
    }),
    power("Backup load", "mdi:power-plug-battery", "load", "load", "backup"),
    power("Non-backup load", "mdi:home-lightning-bolt", "nonbackup", "load", "nonbackup"),
    power("Generator", "mdi:engine", "ac", "grid", "generator"),
    card({
      title: "Battery and PV, from the inverter", icons: BATTERY_ICONS, color: "soc", look: "battery",
      value: `SOC ${format(SOC, values[SOC])}`,
      rows: [row("Battery voltage", known(volts) ? `${number(volts, 1)} V` : "–"), row("PV power", watts(now("pv_power")))],
      hint: live?.online && ["battery_soc", "battery_voltage", "pv_power"].every(key => !known(live[key])) &&
        "Not read yet, or not available: only IAAB-13 to IAAB-16 firmware is supported for these.",
    }),
    ...ports];
}

function drawStatus() {
  // The device's codes and, on an inverter, the battery's.  null: not read yet; undefined: not on this one.
  const faults = [live?.fault, live?.battery_fault], warnings = [live?.warning, live?.battery_warning];
  const state = !live?.online ? "Offline" : faults.some(Boolean) ? "Fault" : warnings.some(Boolean) ? "Warning" :
    [...faults, ...warnings].includes(null) ? "Waiting for data" : "Normal";
  if (status.dataset.state === state) return;
  status.dataset.state = state;
  status.title = live && !live.online ? `The ${GRIDBOSS ? "GridBOSS" : "inverter"} isn't answering` : "";
  status.replaceChildren(html("i"), state);
}

// Only where the device can't get the time itself: on a hotspot, or while no time server has answered.
function drawClockButton() {
  clockButton.hidden = !live || !globalThis.LXP_SET_CLOCK || !(globalThis.LXP_HOTSPOT || live.clock === false);
}

// A phone that joins the hotspot opens the page in its small sign-in window, which closes as soon as you
// switch to something else.  Android's says "wv", and an iPhone's is the only one there without "Safari".
function signInNote() {
  const agent = navigator.userAgent;
  const android = /Android.*; wv\)/.test(agent);
  const apple = /iPhone|iPad|Macintosh/.test(agent) && /AppleWebKit/.test(agent) && !/Safari/.test(agent);
  if (!globalThis.LXP_HOTSPOT || !(android || apple)) return "";
  const address = html("b", {}, location.origin);
  // Android has no way to open the browser from here, but for a link it doesn't know, it offers to.
  return html("p", { class: "topic-note" }, "This sign-in window closes when you leave it. To keep the page open, ",
    ...(android ? [html("a", { href: "open-in-browser:" }, "continue in your browser"), ", at ", address, "."]
      : ["choose to use this network without internet, then open ", address, " in Safari."]));
}

function drawLegend() {
  if (!GRIDBOSS) SERIES[4].name = live && "generator_power" in live ? "AC couple/Generator" : "AC couple";
  legendItems[SOC].button.hidden = !hasSoc();
  liveValues().forEach((value, s) => {
    legendItems[s].name.textContent = SERIES[s].name;
    legendItems[s].value.textContent = format(s, value);
    legendItems[s].way.textContent = direction(s, value);
  });
}

// ---- Graph ----
// Power on top and SOC in its own strip below, sharing one time axis.
const LEFT = 46, RIGHT = 12, POWER_TOP = 14, POWER_HEIGHT = 230, SOC_TOP = 278, SOC_HEIGHT = 70, HEIGHT = 372;
let scale = null; // set by drawChart: { start, x, y: one function per series }

function drawChart() {
  const width = Math.max(chart.clientWidth, 300);
  const plotBottom = hasSoc() ? SOC_TOP + SOC_HEIGHT : POWER_TOP + POWER_HEIGHT;
  const height = plotBottom + HEIGHT - SOC_TOP - SOC_HEIGHT;
  const end = Date.now(), start = end - DAY;
  const x = time => LEFT + (time - start) / DAY * (width - LEFT - RIGHT);
  const shown = SERIES.map((_, s) => s).filter(drawn);

  // Power range: round steps, always with 0 in it.
  const all = points.flatMap(p => shown.filter(s => s !== SOC).map(s => p.values[s])).filter(known);
  const low = Math.min(0, ...all), high = Math.max(1000, ...all);
  const step = [250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000, 100000].find(n => (high - low) / n <= 6) ?? 200000;
  const bottom = Math.floor(low / step) * step, top = Math.ceil(high / step) * step;
  const yPower = w => POWER_TOP + (top - w) / (top - bottom) * POWER_HEIGHT;
  const ySoc = percent => SOC_TOP + (100 - percent) / 100 * SOC_HEIGHT;
  scale = { x, y: SERIES.map((_, s) => s === SOC ? ySoc : yPower) };

  const grid = svg("g");
  const label = (text, px, py, anchor) => grid.append(svg("text", { x: px, y: py, "text-anchor": anchor }, text));
  const rule = (y, zero) => grid.append(svg("line", { class: zero ? "zero" : "tick", x1: LEFT, x2: width - RIGHT, y1: y, y2: y }));
  for (let w = bottom; w <= top; w += step) {
    rule(yPower(w), w === 0);
    label(`${number(w / 1000, step % 1000 ? (step % 500 ? 2 : 1) : 0)} kW`, LEFT - 6, yPower(w) + 4, "end");
  }
  for (const percent of hasSoc() ? [0, 50, 100] : []) {
    rule(ySoc(percent), percent === 0);
    label(`${percent} %`, LEFT - 6, ySoc(percent) + 4, "end");
  }
  // Local clock hours, further apart on a narrow screen.
  const hours = width < 520 ? 6 : 3;
  const tick = new Date(start);
  tick.setMinutes(0, 0, 0);
  for (tick.setHours(tick.getHours() + 1); tick <= end; tick.setHours(tick.getHours() + 1)) {
    if (tick.getHours() % hours) continue;
    const px = x(tick.getTime());
    grid.append(svg("line", { class: "tick", x1: px, x2: px, y1: plotBottom, y2: plotBottom + 4 }));
    if (px > LEFT + 14 && px < width - RIGHT - 14) label(clock(tick, { hour: "numeric" }), px, height - 6, "middle");
  }

  const lines = shown.map(s => {
    let d = "", pen = false;
    for (const point of points) {
      const value = point.values[s];
      if (!known(value) || point.time < start) { pen = false; continue; }
      const at = `${x(point.time).toFixed(1)} ${scale.y[s](value).toFixed(1)}`;
      // "h0" after a move draws a dot, so a lone point between two gaps still shows.
      d += pen ? `L${at}` : `M${at}h0`;
      pen = true;
    }
    return svg("path", { class: `s-${SERIES[s].key}`, d, "stroke-dasharray": SERIES[s].dash ?? "none" });
  });
  const cross = svg("line", { class: "cross", y1: POWER_TOP, y2: plotBottom, visibility: "hidden" });
  chart.setAttribute("viewBox", `0 0 ${width} ${height}`);
  chart.setAttribute("height", height);
  chart.replaceChildren(grid, ...lines, cross);
  if (focused) showTip(focused);
}

function drawNote() {
  const text = [];
  if (points.length < Math.floor(DAY / interval)) {
    text.push(points.length ? "History starts when the device last restarted." :
      `The first point appears about ${interval / 60000} minutes after the device starts.`);
  }
  if (GRIDBOSS) text.push("Grid is above zero when exporting. Power under 80 W on a leg reads as 0.");
  else text.push("Battery is above zero when discharging.",
    live && "export_power" in live ? "Grid is above zero when exporting." : "Grid is below zero when importing.");
  note.textContent = text.join(" ");
}

function drawTable() {
  if (table.hidden) return;
  const rows = points.filter((_, i) => (points.length - 1 - i) % Math.round(3600e3 / interval) === 0).reverse();
  table.replaceChildren(html("table", {},
    html("thead", {}, html("tr", {}, html("th", {}, "Time"), ...SERIES.filter((_, s) => used(s)).map(series =>
      html("th", {}, `${series.name} (${series.key === "soc" ? "%" : "W"})`)))),
    html("tbody", {}, ...rows.map(point => html("tr", {}, html("td", {}, clock(point.time)),
      ...point.values.filter((_, s) => used(s)).map(value => html("td", {}, known(value) ? number(value) : "–")))))));
}

// Crosshair and tooltip: the nearest point to the mouse, or the arrow keys.
let focused = null;
function showTip(point) {
  const cross = chart.querySelector(".cross");
  focused = point && scale ? point : null;
  tip.hidden = !focused;
  cross?.setAttribute("visibility", focused ? "visible" : "hidden");
  if (!focused) return;
  const px = scale.x(point.time);
  cross.setAttribute("x1", px);
  cross.setAttribute("x2", px);
  tip.replaceChildren(html("b", {}, clock(point.time)), ...SERIES.map((_, s) => s).filter(drawn).map(s =>
    html("div", {}, swatch(s), html("b", {}, format(s, point.values[s])),
      html("span", {}, [SERIES[s].name, direction(s, point.values[s])].filter(Boolean).join(", ")))));
  const inPanel = chart.getBoundingClientRect(), outer = panel.getBoundingClientRect();
  const left = inPanel.left - outer.left + px;
  const flip = left + tip.offsetWidth + 24 > panel.clientWidth;
  tip.style.left = `${Math.max(4, flip ? left - tip.offsetWidth - 12 : left + 12)}px`;
  tip.style.top = `${inPanel.top - outer.top + POWER_TOP}px`;
}
chart.addEventListener("pointermove", event => {
  if (!scale || !points.length) return;
  const px = event.clientX - chart.getBoundingClientRect().left;
  showTip(points.reduce((a, b) => Math.abs(scale.x(b.time) - px) < Math.abs(scale.x(a.time) - px) ? b : a));
});
chart.addEventListener("pointerleave", () => showTip(null));
chart.addEventListener("blur", () => showTip(null));
chart.addEventListener("keydown", event => {
  const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!move || !points.length) return;
  event.preventDefault();
  const from = focused ? points.indexOf(focused) : points.length - (move < 0 ? 0 : 1);
  showTip(points[Math.min(points.length - 1, Math.max(0, from + move))]);
});

// ---- Tabs ----
// Overview is this file's part.  Advanced is ESPHome's list of every entity, one topic (sorting
// group) at a time.  The address keeps the choice: nothing or "#" is Overview, "#PV" a topic.
const ALL = "All";
const tabs = html("nav", { class: "tabs", "aria-label": "Views" });
const topics = html("nav", { class: "topics", "aria-label": "Topics" });
const chosen = () => decodeURIComponent(location.hash.slice(1));
const BACKUP = "Backup"; // the page of webui/backup.js, if it's built in
const UPDATE = "Update"; // the same for webui/update.js
let backup = null;
let update = null; // the same for the Update page
let lastTopic = null; // where Advanced opens again
const entityOf = new WeakMap(); // by row
// The settings, when built with settings_read_only.  The one button left, for the clock, still works.
const locked = entity => Boolean(globalThis.LXP_READ_ONLY) && !["button", "binary_sensor"].includes(entity.domain);
const readOnly = html("p", { class: "topic-note" },
  "Settings are read-only here. To change them, set settings_read_only to false in dongle.yaml and flash again.");

// The setting that picks SOC or voltage for AC couple and smart load is a battery discharge
// setting, so it's under another topic.  Say so where people look for it.
const BASIS = "Battery discharge control based on";
const basisNote = html("p", { class: "topic-note", hidden: "" });
function drawBasis(list, topic) {
  const basis = list.entities.find(entity => entity.name === BASIS);
  // Only proven where it's HR 120, on the 12000XP and 6000XP (topics/ac-couple-smart-load.md).
  const shown = basis && /^HR 120\b/.test(globalThis.LXP_REGISTERS?.[BASIS] ?? "") &&
    topic === list.entities.find(entity => entity.name === "AC couple")?.sorting_group;
  basisNote.hidden = !shown;
  if (!shown) return;
  // Only when it changed, or its link can't be clicked while the page loads (drawLinks).
  const state = JSON.stringify([basis.value, basis.sorting_group]);
  if (basisNote.dataset.state === state) return;
  basisNote.dataset.state = state;
  basisNote.replaceChildren("AC couple and smart load start and end by ",
    html("b", {}, unknown(basis.value) ? "SOC or voltage" : basis.value), ", as set by ",
    link(BASIS, basis.sorting_group), " under ", basis.sorting_group,
    ". It also picks which of the battery's discharge limits apply.");
}

const link = (name, target) => html("a", { href: `#${encodeURIComponent(target)}` }, name);

// links: [name, target, current].  Keeps the elements that are already there and only touches what
// changed: a click only counts if the element is still the same when the button is released.
function drawLinks(nav, links) {
  const old = new Map([...nav.children].map(element => [element.textContent, element]));
  const elements = links.map(([name, target, current]) => {
    const element = old.get(name) ?? link(name, target);
    old.delete(name);
    const { hash } = link(name, target);
    if (element.hash !== hash) element.href = hash || "#";
    if (current !== element.hasAttribute("aria-current")) {
      current ? element.setAttribute("aria-current", "page") : element.removeAttribute("aria-current");
    }
    return element;
  });
  for (const element of old.values()) element.remove();
  elements.forEach((element, i) => {
    if (nav.children[i] !== element) nav.insertBefore(element, nav.children[i] ?? null);
  });
}

function drawTabs(app) {
  const main = app.shadowRoot.querySelector("main");
  const list = main.querySelector("esp-entity-table");
  const headers = [...list.shadowRoot.querySelectorAll(".tab-header")];
  const names = headers.map(header => header.textContent.trim());
  // Every topic from the start, though the entities arrive one by one: LXP_TOPICS is from the build.
  // Any other is of entities that webui.yaml has no topic for.
  const built = globalThis.LXP_TOPICS ?? [];
  const all = [...built, ...names.filter(name => !built.includes(name))];
  const topic = chosen();
  const onBackup = Boolean(backup) && topic === BACKUP;
  if (backup) backup.hidden = !onBackup;
  const onUpdate = Boolean(update) && topic === UPDATE;
  if (update) update.hidden = !onUpdate;
  const onPage = onBackup || onUpdate;
  // An unknown topic, such as an old bookmark, shows everything.
  const current = topic && (all.includes(topic) ? topic : ALL);
  if (current && !onPage) lastTopic = current;
  overview.hidden = Boolean(current);
  main.hidden = topics.hidden = !current || onPage;
  drawBasis(list, onPage ? null : current);
  readOnly.hidden = !current || onPage || !globalThis.LXP_READ_ONLY;
  drawLinks(tabs, [
    ["Overview", "", !current], ["Advanced", lastTopic ?? all[0] ?? ALL, Boolean(current) && !onPage],
    ...(backup ? [["Backup", BACKUP, onBackup]] : []), ...(update ? [["Update", UPDATE, onUpdate]] : [])]);
  drawLinks(topics, [...all, ALL].map(name => [name, name, name === current]));

  for (const entity of list.entities) {
    if (entity.has_action && locked(entity)) {
      entity.has_action = false; // shown as a value, not as a field
      list.requestUpdate();
    }
  }
  const entities = new Map(list.entities.map(e => [`${e.device ? `[${e.device}] ` : ""}${e.name}`, e]));
  headers.forEach((header, i) => {
    const box = header.nextElementSibling;
    header.hidden = box.hidden = current !== ALL && names[i] !== current;
    let section = "";
    for (const row of box.querySelectorAll(".entity-row")) {
      const label = row.children[1];
      const entity = entityOf.get(row) ?? entities.get(label.textContent.trim());
      if (!entity) continue;
      entityOf.set(row, entity);
      const name = entity.device ? `[${entity.device}] ${entity.name}` : entity.name;
      if (entity.device) {
        // Only on the screen: the section title already says it.
        for (const node of label.childNodes) if (node.data === `[${entity.device}] `) node.data = "";
      }
      // Shown by webui.css.  Attributes, because the list redraws its own content.
      const registers = globalThis.LXP_REGISTERS?.[name];
      if (registers) label.dataset.registers = registers;
      label.title = [name, registers].filter(Boolean).join(": ");
      // A heading where a new section starts.
      const title = entity.device ?? globalThis.LXP_SECTIONS?.[entity.name] ?? "";
      if (title && title !== section) row.dataset.section = title;
      else delete row.dataset.section;
      section = title;
    }
  });
}

function startTabs(app) {
  let queued = false;
  const draw = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      drawTabs(app);
    });
  };
  addEventListener("hashchange", draw);
  // Entities arrive one by one.
  new MutationObserver(draw).observe(
    app.shadowRoot.querySelector("esp-entity-table").shadowRoot, { childList: true, subtree: true });
  drawTabs(app);
}

// ---- Confirming changes ----
const unknown = value => value == null || ["", "NA", "nan"].includes(String(value));
const sent = new Map(); // times just set, by entity: the device reports them up to a minute later

function current(entity) {
  if (entity.domain === "switch") return entity.state;
  const time = sent.get(entity);
  return time && time.before === entity.value ? time.value : entity.value;
}

// On a sub-device, such as a smart port, the name alone doesn't say which one.
const fullName = entity => entity.device ? `${entity.device}: ${entity.name}` : entity.name;

function describe(entity, value) {
  if (unknown(value)) return "unknown";
  if (entity.domain === "switch") return value.toLowerCase();
  if (entity.domain === "time") return value.slice(0, 5);
  return entity.uom ? `${value} ${entity.uom}` : String(value);
}

// Asks, along with the password if it isn't known yet, and sends the change to the address that path()
// gives.  Stays open until the device has accepted it (true) or it's cancelled (false).
function ask(question, yes, path) {
  const text = question();
  const field = html("input", { type: "password", autocomplete: "current-password" });
  const login = html("label", {}, "Password", field);
  const problem = html("p", { class: "problem", role: "alert", hidden: "" });
  const cancel = html("button", { type: "button", value: "" }, "Cancel");
  const confirm = html("button", {}, yes);
  // Browsers want a user name to save a password with.
  const user = html("input", { autocomplete: "username", value: "admin", hidden: "", readonly: "" });
  // Cancel comes first, so without a password to type it has the focus.
  const form = html("form", {}, user, login, problem, html("div", {}, cancel, confirm));
  const dialog = html("dialog", { "aria-label": text }, html("p", {}, text), form);
  const needPassword = needed => {
    login.hidden = field.disabled = !needed;
    if (needed && dialog.open) field.focus();
  };
  needPassword(password === null);

  return new Promise(resolve => {
    let done = false;
    cancel.onclick = () => dialog.close();
    form.onsubmit = async event => {
      event.preventDefault();
      if (confirm.disabled) return;
      if (!field.disabled) {
        if (!field.value) return field.focus();
        password = field.value;
      }
      confirm.disabled = true;
      problem.hidden = true;
      let error = "The device didn't answer. Check that you're still connected.";
      try {
        const { ok, status } = await post(path());
        done = ok;
        error = status === 401 ? "Wrong password." : `The device refused it (${status}).`;
        if (status === 401) {
          password = null;
          field.value = "";
          needPassword(true);
        }
      } catch (failure) {
        console.error("Not sent:", failure);
      }
      if (done) return dialog.close();
      confirm.disabled = false;
      problem.textContent = error;
      problem.hidden = false;
    };
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(done);
    });
    overview.parentNode.append(dialog);
    dialog.showModal();
    if (!field.disabled) field.focus();
  });
}

function startConfirming(list) {
  const root = list.shadowRoot;
  let control = null; // used last
  let edited = null; // a field with something typed that isn't sent yet
  const typed = field => ["number", "time"].includes(field.type);

  // Back to what the device has.  The list doesn't do it, because for it nothing changed.
  const restore = (field, entity) => {
    if (field?.localName === "esp-switch") {
      field.shadowRoot.querySelector("input").checked = entity.state === "ON";
    } else if (field && "value" in field) field.value = current(entity) ?? "";
  };

  // Every change goes through here: restAction is the list's only way to send one.
  const send = list.restAction;
  // It can't add the password, and ignores the answer.  So only have it work out the address.
  const address = (entity, action) => {
    const fetch = window.fetch;
    let path;
    window.fetch = async url => { path = url; };
    try {
      send.call(list, entity, action);
    } finally {
      window.fetch = fetch;
    }
    return path;
  };
  list.restAction = async (entity, action) => {
    const field = control;
    if (locked(entity)) return restore(field, entity);
    const [, key, value] = action.match(/^set\?(\w+)=(.*)$/s) ?? [];
    const to = key ? decodeURIComponent(value) : { turn_on: "ON", turn_off: "OFF" }[action];
    if (to === undefined) {
      await ask(() => `${fullName(entity)}: are you sure?`, "Yes", () => address(entity, action));
      return;
    }
    const from = current(entity);
    const same = entity.domain === "number" ? Number(to) === Number(from) && !unknown(from)
      : describe(entity, to) === describe(entity, from);
    if (to === "" || same) return restore(field, entity);
    const question = () =>
      `${fullName(entity)}: change from ${describe(entity, from)} to ${describe(entity, to)}?`;
    if (!await ask(question, "Change", () => address(entity, action))) return restore(field, entity);
    if (entity.domain === "time") sent.set(entity, { before: entity.value, value: to });
  };

  root.addEventListener("click", event => control = event.target, true);
  root.addEventListener("input", event => {
    if (typed(event.target)) edited = event.target;
  }, true);
  // Browsers report a change for every arrow key or part of a time.  Ask once, when leaving the
  // field.  Not for Android's time picker, which keeps the field focused after it closes.
  root.addEventListener("change", event => {
    control = event.target;
    const picker = control.type === "time" && /Android/.test(navigator.userAgent);
    if (event.isTrusted && typed(control) && !picker) event.stopImmediatePropagation();
    else edited = null;
  }, true);
  root.addEventListener("focusout", event => {
    const field = event.target;
    if (field !== edited) return;
    edited = null;
    // The device would refuse it: webui.css marks it red, above the limits.
    if (field.validity.rangeUnderflow || field.validity.rangeOverflow) return;
    field.dispatchEvent(new Event("change"));
  });
  root.addEventListener("keydown", event => {
    if (event.key !== "Enter" || !typed(event.target)) return;
    event.preventDefault(); // or the same key press answers the question
    event.target.blur();
  });

  // Once a drop-down has been used, browsers ignore the way the list updates it.
  new MutationObserver(changes => {
    for (const { target } of changes) if (target.hasAttribute("selected")) target.selected = true;
  }).observe(root, { subtree: true, attributeFilter: ["selected"] });
}

// ---- Updates ----
async function get(path) {
  const response = await fetch(path, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error(`${path}: ${response.status}`);
  return response;
}
async function refreshLive() {
  try {
    live = await (await get("/webui/live")).json();
  } catch {
    live = null;
  }
  drawCards();
  drawStatus();
  drawClockButton();
  drawLegend();
  drawNote();
}
async function refreshHistory() {
  try {
    const time = focused?.time;
    parseHistory(await (await get("/webui/history")).arrayBuffer());
    // Keep the tooltip on the same moment.
    if (time) focused = points.find(p => Math.abs(p.time - time) < interval / 2) ?? null;
  } catch (error) {
    console.error("No history:", error);
  }
  drawChart();
  drawNote();
  drawTable();
}
// Not while the page is in a background tab, and again as soon as it's back.
const every = (ms, refresh) => {
  setInterval(() => document.hidden || refresh(), ms);
  document.addEventListener("visibilitychange", () => document.hidden || refresh());
};

// ---- Start ----
await import("/webui/app.js"); // ESPHome's v3 interface
const app = document.querySelector("esp-app");
await app.updateComplete;
app.shadowRoot.querySelector("main").before(tabs, signInNote(), overview, topics, readOnly, basisNote);
if (globalThis.LXP_VERSION) {
  app.shadowRoot.append(html("footer", { class: "version" }, `lxp-esphome ${globalThis.LXP_VERSION}`));
}
if (globalThis.LXP_BACKUP) {
  try {
    const { startBackup } = await import("/webui/backup.js");
    backup = startBackup({
      html, post, readOnly: globalThis.LXP_READ_ONLY, version: globalThis.LXP_VERSION,
      // Job 0 is none: this only checks the password.
      signIn: async () => password !== null || ask(() => "Reading and writing registers needs the password.", "Continue",
        () => "/webui/job?job=0"),
    });
    overview.after(backup);
  } catch (error) {
    console.error("No backup page:", error);
  }
}
if (globalThis.LXP_UPDATE) {
  try {
    const { startUpdate } = await import("/webui/update.js");
    update = startUpdate({
      html, post, readOnly: globalThis.LXP_READ_ONLY,
      signIn: async () => password !== null || ask(() => "Updating the firmware needs the password.", "Continue",
        () => "/webui/update/login"),
    });
    overview.after(update);
  } catch (error) {
    console.error("No update page:", error);
  }
}
const list = app.shadowRoot.querySelector("esp-entity-table");
await list.updateComplete;
startConfirming(list);
startTabs(app);
new ResizeObserver(() => { if (chart.clientWidth) drawChart(); }).observe(panel);
await refreshLive();
await refreshHistory();
every(15e3, refreshLive);
every(60e3, refreshHistory);
every(5e3, () => drawBasis(list, chosen()));
