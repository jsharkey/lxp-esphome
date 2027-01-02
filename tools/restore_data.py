#!/usr/bin/env python3
"""Write common/webui/restore/<model>.json: what the web interface's backup page knows about each setting.

    python3 tools/restore_data.py ../lxp-firmware            write the files
    python3 tools/restore_data.py ../lxp-firmware --check    fail if they are out of date

Everything comes from lxp-firmware's registers.json (names, units, options, write order, warnings, what changed with the
firmware) and from docs/entities.yaml, which decides what may be restored: only a setting that we publish as editable.
So run it after tools/entities.py --update.  Needs PyYAML.

A file is {"rows": [...], "limits": {...}}.  A row, with what is empty left out:
  r, m    holding register and bit mask         l      number of registers, if more than one
  n       name: the entity's, or the analysis's if it isn't restorable
  s       stage, 1-5 (STAGES in backup.js)      o      order in the stage
  u, k, d unit, scale and decimals              e      options, by value
  t       "time" (minute in the high byte), or "bool"
  i       1: a switch that is on when the bit is 0     z      1: signed
  q       [register, mask, value]: only means something while that is so
  g       the linked group (write-order.md)     c      the topic it's shown under
  x       why it can't be restored              w      warnings, which have to be ticked off one by one
  b       1: the inverter may restart           y      1: refused unless the inverter is in standby
  f       firmware versions ["a" or "d", n] from which it is another setting: a = HR 9 high byte, d = HR 10 low byte
  a       the same, but before them it doesn't exist
  v       [first, last, why]: not written on these versions of HR 9's high byte, as the firmware gets it wrong
limits: {register: [["min" or "max", other register, offset, from App version, margin register], ...]}, the last two
only where it has them: the margin register's value is then the least distance, on top of the offset
"""

import json
import pathlib
import re
import sys

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "common" / "webui" / "restore"
MODELS = {"12000xp": "12000XP", "6000xp": "6000XP", "18kpv": "18kPV", "xr60": "XR 60"}
INVERTERS = "inverters"

# Never written, whatever else says so: (models, register, mask, why).
NEVER = [
    (MODELS, range(2, 7), 0xFFFF, "The serial number"),
    (MODELS, range(7, 11), 0xFFFF, "The firmware version"),
    (MODELS, [11], 0xFFFF, "A command, not a setting"),
    (MODELS, range(12, 15), 0xFFFF, "The clock"),
    (MODELS, [15], 0xFFFF, "The Modbus address: changing it cuts the dongle off"),
    (MODELS, [0], 0x00E0, "The power rating"),
    (["xr60"], [133], 0xFFFF, "Writing it ruins the battery voltages"),
    (MODELS, [170], 0xFFFF, "A factory relay test"),
    (["18kpv", "xr60"], [233], 0x0001, "Starts a quick charge"),
    (MODELS, [234], 0xFFFF, "Starts a quick charge, or is its time left"),
    (["18kpv"], range(248, 252), 0xFFFF, "The grid meter's CTs: set them under Advanced"),
]
# The stage of each tranche of write-order.md, by its whole number.
STAGE = {"1": 1, "2": 2, "3": 3, "4": 4, "5": 4, "6": 5}
# Where the order needs more than write-order.md's tranche: (models, register, mask, stage, order), and maybe the group.
MOVED = [
    # A new grid frequency reloads the grid protection limits (behavior.md, HR 91), which are in stage 4.
    (["18kpv", "xr60"], 91, 0xFFFF, 2, 2.5),
    # With the 208 V grid type, so does the nominal EPS voltage: to its own scale, also the curves that we don't publish.
    (["18kpv"], 90, 0xFFFF, 2, 2.55),
    # The system type is refused while the inverter runs, like HR 0 and 1.  So before HR 0, which restarts it, as a restart
    # ends standby.
    (["18kpv", "xr60"], 112, 0xFFFF, 1, 1.05),
    # Refused while HR 103 is 0, which itself waits for HR 21 bit 15.
    (["xr60"], 179, 0x0008, 4, 5.5),
    # HR 144 can't be above it, and is in tranche 5, but this is in 6 as nothing limits it.
    (["12000xp", "6000xp"], 99, 0xFFFF, 4, 4.9),
    # Last of all: some earlier settings are only taken in standby, so don't leave it in between.
    (MODELS, 21, 0x0200, 5, 99.0),
]
# What the firmware gets wrong: (model, register): [first, last, why], by HR 9's high byte.  The entities refuse the same, with the
# substitutions that end in _write_garbled and _broken.
BROKEN = {
    ("12000xp", 228): [0x00, 0x06, "This inverter firmware would store a wrong limit and stop charging"],
    ("6000xp", 228): [0x0D, 0x10, "This inverter firmware would store a wrong limit and stop charging"],
    ("18kpv", 201): [0x1E, 0x20, "PV charge priority doesn't work by voltage on this inverter firmware"],
    ("18kpv", 202): [0x1E, 0x20, "Forced discharge doesn't stop at a voltage on this inverter firmware"],
}

# The 18kPV's linked limits from App 0x2A (by-firmware.md): (low end, high end, offset, margin register, group).  The
# low end is refused above the high end, and the high end below the low end.
LINKED_2A = [
    *((100, high, 0, None, "volt-cutoff") for high in (202, 277, 278)),
    *((125, high, 0, None, "soc-cutoff") for high in (83, 279, 280)),
    *((low, high, 0, 254, "ac-chg-volt") for low, high in ((158, 159), (345, 347), (346, 348))),
    *((low, high, 1, None, "ac-chg-soc") for low, high in ((349, 351), (350, 352))),
]
for reg, group in {reg: link[4] for link in LINKED_2A for reg in (*link[:2], link[3]) if reg}.items():
    MOVED.append((["18kpv"], reg, 0xFFFF, 4, 4.0, group))
WARN = {
    ("12000xp", 179): "On firmware ceaa-07xx, this turns PV arc-fault protection off, and only the inverter's own screen "
    "can turn it on again.",
    ("18kpv", 1): "The inverter only saves this together with the next other setting that is written, so change one more "
    "before it restarts.",
}
# Warnings for one setting on every model, by register and mask: only when it's set to this value.
WARN_ALL = {
    (21, 0x0001): [0, "With EPS output off, the loads lose power when the grid does, or at once if they run off-grid."],
    (21, 0x0200): [0, "In standby the inverter stops, and its loads can lose power."],
}
# Selects whose options in entities.yaml are numbered by place in the list, not by what is in the register.
PLACES = {"GridRegulation", "GridType"}
# The 18kPV has the CT ratio in two pieces, which common/grid.yaml puts together: bits 5-6, and from DSP 0x1F also 12-13.
WIDE_CT = {"18kpv"}
WIDE_CT_OPTIONS = {"0": "1000:1", "1": "3000:1", "2": "2000:1", "3": "4000:1", "128": "6000:1"}
# Kinds of change after which an old value can mean something else.
OTHER_MEANING = {"scale", "meaning", "moved", "removed", "added"}
NOT_SERVED = re.compile(r"not served|reads? (as )?0|refused|exception|outside", re.I)


def numbers(text):
    """{register: mask} of a text such as "HR 0 b0-4, b6, 110 b3" or "HR 23-58"."""
    out, regs = {}, []
    for part in re.sub(r"^HR ", "", text).split(","):
        part = part.strip().removeprefix("HR ")
        found = re.fullmatch(r"(?:(\d+)(?:-(\d+))?)?\s*(?:b(\d+)(?:-(\d+))?)?", part)
        if not found:
            raise SystemExit(f"restore_data.py: can't read the register {text!r}")
        first, last, low, high = found.groups()
        if first:
            regs = range(int(first), int(last or first) + 1)
        mask = 0xFFFF if low is None else sum(1 << b for b in range(int(low), int(high or low) + 1))
        for reg in regs:
            out[reg] = out.get(reg, 0) | mask
    return out


def shift(mask):
    return (mask & -mask).bit_length() - 1


def editable(entities, model):
    """{id: entity} of what we publish as editable on this model."""
    out = {}
    for kind in ("number", "select", "switch", "datetime"):
        for id_, versions in entities[kind].items():
            for models, entity in versions.items():
                names = re.split(r",\s*", models)
                if model in names or INVERTERS in names or "all" in names:
                    out[id_] = {**entity, "kind": kind}
    return out


def inverted(model):
    """The switches that are on when their bit is 0."""
    found = set()
    for path in [*(ROOT / "common").glob("*.yaml"), *(ROOT / model).glob("*.yaml")]:
        for item in re.split(r"(?m)^  (?=- )", path.read_text("utf-8")):
            if "return !x;" in item and (id_ := re.search(r"\bid: (\w+)", item)):
                found.add(id_[1])
    return found


def limits_of(data, model):
    """write-order.md's linked limits, without the fixed ends: those differ by firmware, and the inverter checks them."""
    out = {}
    for group in data["limits"].values():
        for reg, ends in group.items():
            if not isinstance(ends, dict):
                continue
            for end in ("min", "max"):
                terms = ends.get(end, [])
                for term in terms if isinstance(terms, list) else [terms]:
                    found = re.fullmatch(r"HR (\d+)(?: ([+-]) (\d+))?", str(term))
                    if found:
                        offset = int(found[3] or 0) * (-1 if found[2] == "-" else 1)
                        out.setdefault(str(reg), []).append([end, int(found[1]), offset])
    for low, high, offset, margin, _ in LINKED_2A if model == "18kpv" else []:
        more = [0x2A, *([margin] if margin else [])]
        out.setdefault(str(low), []).append(["max", high, -offset, *more])
        out.setdefault(str(high), []).append(["min", low, offset, *more])
    return out


def build(data, fields, entities, model):
    published = editable(entities, model)
    upside_down = inverted(model)
    # The time settings are one entity for two fields: ACChgStart1 is ACChgStartHour1 and ACChgStartMinute1.
    rows, used, times = [], set(), set()
    changes = []
    for change in data["versions"]["changes"]:
        if change["reg"].startswith("HR") and change["kind"] in OTHER_MEANING:
            at = change["at"]
            at = [["d", at["dsp"]]] if isinstance(at, dict) else [["a", at]]
            changes.append((numbers(change["reg"]), at, change))

    source = [r for r in data["registers"] if r["space"] == "HR"]
    known = {(r["register"], r.get("mask", 0xFFFF)) for r in source}
    for new in data.get("newer", {}).get("registers", []):
        if new["space"] == "HR":
            for reg in new["registers"]:
                if (reg, new.get("mask", 0xFFFF)) not in known:
                    source.append({**new, "register": reg})
    for reg in sorted(source, key=lambda r: (r["register"], shift(r.get("mask", 0xFFFF)))):
        number, mask, field = reg["register"], reg.get("mask", 0xFFFF), reg["field"]
        if 500 <= number <= 723 and model in ("18kpv", "xr60"):
            # The weekly schedule comes in another order than its numbers, so backup.js only says whether it differs.
            used.add(field)
            continue
        time = re.fullmatch(r"(.*?)(Hour|Minute)(\d*)", field)
        id_ = field
        if time and time[1] + time[3] in published:
            id_ = time[1] + time[3]
            if id_ in times:
                continue
            times.add(id_)
            mask = 0xFFFF
        if model in WIDE_CT and field == "CTSampleRatio_high":
            continue
        if model in WIDE_CT and field == "FunctionEn1_CTSampleRatio":
            mask |= 0x3000
        entity = published.get(id_)
        if entity and (m := re.match(r"HR (\d+)", entity.get("register", ""))) and int(m[1]) != number:
            raise SystemExit(f"restore_data.py: {model} {id_}: HR {number} here, {entity['register']} in entities.yaml")
        if entity:
            used.add(id_)
        row = {"r": number, "m": mask}
        if reg.get("words", 1) > 1:
            row["l"] = reg["words"]
        row["n"] = entity["name"] if entity else fields.get(field, {}).get("name") or field
        if when := reg.get("when"):
            only = re.fullmatch(r"HR (\d+) bits (\d+)-(\d+) = (\d+)", when)
            if not only:
                raise SystemExit(f"restore_data.py: {model} {field}: can't read the condition {when!r}")
            low, high = int(only[2]), int(only[3])
            row["q"] = [int(only[1]), (1 << high + 1) - (1 << low), int(only[4])]
        why = next((w for ms, rs, bits, w in NEVER if model in ms and number in rs and bits & mask), None)
        why = why or ("" if entity else "Not a setting that this firmware lets you change")
        if why:
            row["x"] = why
        if not why and reg.get("words", 1) > 1:
            raise SystemExit(f"restore_data.py: {model} HR {number}: more than one word")
        tranche = str(reg.get("tranche", 6))
        if tranche == "—" and entity:
            raise SystemExit(f"restore_data.py: {model} HR {number}: published, but not writable")
        if not why:
            major = tranche.split()[0].split(".")[0]
            row["s"], row["o"] = STAGE[major], float(tranche.split()[0])
            if tranche.startswith("4 "):
                row["g"] = tranche[2:]
            for models, r, bits, stage, order, *group in MOVED:
                if model in models and r == number and bits & mask:
                    row["s"], row["o"] = stage, order
                    if group:
                        row["g"] = group[0]
        if entity and entity["kind"] == "datetime":
            row["t"] = "time"
        elif entity and entity["kind"] == "switch" or reg.get("unit") == "bool":
            row["t"] = "bool"
            if id_ in upside_down:
                row["i"] = 1
        else:
            options = {str(k): v for k, v in (reg.get("options") or fields.get(field, {}).get("values") or {}).items()}
            if entity and entity.get("options") and id_ not in PLACES:
                options |= {str(v): k for k, v in entity["options"].items()}
            if mask & 0x3000 and field == "FunctionEn1_CTSampleRatio":
                options = WIDE_CT_OPTIONS
            if options:
                row["e"] = options
            if fields.get(field, {}).get("signed"):
                row["z"] = 1
            unit = (entity or {}).get("unit") or reg.get("unit")
            if unit and unit not in ("enum", "hex", "bool", "count", "bitfield"):
                row["u"] = unit
            if reg.get("scale", 1) != 1:
                row["k"] = reg["scale"]
            if reg.get("decimals"):
                row["d"] = reg["decimals"]
        if not entity or not why:
            row["c"] = reg.get("topic") or fields.get(field, {}).get("topic") or "other"
        if not why:
            warnings = []
            if (model, number) in WARN:
                warnings.append(WARN[model, number])
            if (number, mask) in WARN_ALL:
                warnings.append(WARN_ALL[number, mask])
            for effect in reg.get("behavior", []):
                if "while it runs" in effect.get("refused_when", "") or "while the inverter runs" in effect.get("refused_when", ""):
                    row["y"] = 1
                for write in effect.get("on_write", []):
                    if "inverter restarts" in write["changes"]:
                        row["b"] = 1
                    elif write.get("warn") and (model, number) not in WARN:
                        warnings.append(write["warn"])
            if warnings:
                row["w"] = [w for i, w in enumerate(warnings) if w not in warnings[:i]]
            other, added = [], [["a", reg["since"]]] if reg.get("since") and "registers" in reg else []
            for regs, at, change in changes:
                if regs.get(number, 0) & mask:
                    new = change["kind"] == "added" and NOT_SERVED.search(change["before"])
                    (added if new else other).extend(at)
            if other:
                row["f"] = other
            if added:
                row["a"] = [list(a) for a in dict.fromkeys(map(tuple, added))]
            if (model, number) in BROKEN:
                row["v"] = BROKEN[model, number]
        rows.append(row)
    # A register can be listed as a whole beside its parts.  Keep the parts, or a difference would show twice.
    parts = {}
    for row in rows:
        parts.setdefault(row["r"], []).append(row)
    rows = [
        row for row in rows
        if not ("x" in row and any(o is not row and o["m"] != row["m"] and o["m"] & ~row["m"] == 0 for o in parts[row["r"]]))
    ]
    return {"rows": rows, "limits": limits_of(data, model)}, sorted(id_ for id_ in set(published) - used if not id_.startswith("Week"))


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    path = pathlib.Path(sys.argv[1]) / "docs/wiring/ARM-UART5-dongle/generated/registers.json"
    analysis = json.loads(path.read_text("utf-8"))
    entities = yaml.safe_load((ROOT / "docs/entities.yaml").read_text("utf-8"))
    OUT.mkdir(exist_ok=True)
    stale = False
    for model, name in MODELS.items():
        found, missing = build(analysis["models"][name], analysis["fields"], entities, model)
        head = json.dumps(found["limits"], ensure_ascii=False)
        body = ",\n".join(json.dumps(row, ensure_ascii=False) for row in found["rows"])
        text = f'{{"limits": {head},\n"rows": [\n{body}\n]}}\n'
        file = OUT / f"{model}.json"
        old = file.read_text("utf-8") if file.exists() else ""
        if "--check" in sys.argv:
            if old != text:
                stale = True
                print(f"{file.relative_to(ROOT)} is out of date")
        else:
            file.write_text(text, "utf-8")
        can = sum("x" not in row for row in found["rows"])
        print(f"{model}: {can} restorable of {len(found['rows'])}; editable but not matched: {', '.join(missing) or 'none'}")
    sys.exit(stale)


if __name__ == "__main__":
    main()
