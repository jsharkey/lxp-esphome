#!/usr/bin/env python3
"""Keep the entities' names, icons and settings from changing by accident.

    python3 tools/entities.py                 check the YAMLs against docs/entities.yaml
    python3 tools/entities.py --update        write docs/entities.yaml again, after a change you meant
    python3 tools/entities.py --compare DIR   compare everything ESPHome makes of this checkout and of
                                              another one in DIR, and the comments above the entities

It runs `esphome config` for every model, so it sees what is really built, substitutions included.
Home Assistant knows an entity by its type and name: changing either there loses its history.
Set ESPHOME to use another esphome than the one on the PATH.  Needs PyYAML, which ESPHome brings.
"""

import base64
import concurrent.futures
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
RECORD = ROOT / "docs" / "entities.yaml"
MODELS = ("12000xp", "6000xp", "18kpv", "xr60", "gridboss")
INVERTERS = MODELS[:-1]
# The GridBOSS has the entities of what its smart ports are used for, so record both uses.
PORTS = {"smart_port_1": "smart_load", "smart_port_2": "ac_couple"}
TYPES = ("sensor", "binary_sensor", "text_sensor", "number", "select", "switch", "datetime", "button")
# What dongle.yaml can turn on and off, for --compare.
VARIANTS = (
    {"total_battery_packs": 2},
    {"total_battery_packs": 0},
    {"settings_read_only": "true"},
    {"settings_read_only": "true", "sync_inverter_clock": "false"},
    {"web_interface": "false"},
    {"wifi_mode": "hotspot"},
)
HEADER = """\
# Every published entity: its type, ID, name, icon, category, unit, range, options and register.
# Written by tools/entities.py --update, never by hand.  tools/entities.py checks it, so a name or an
# icon can't change by accident: Home Assistant knows an entity by its type and name.
#
# "all" is every model, and "inverters" all but the GridBOSS.  Battery packs are shown once, as pack 1.
# The GridBOSS's smart ports are as a smart load (port 1), an AC couple (port 2) and unused (3 and 4).
"""


class Loader(yaml.SafeLoader):
    """Reads `esphome config` output, with !lambda and the like as plain text."""


Loader.add_multi_constructor(
    "!", lambda loader, suffix, node: loader.construct_scalar(node) if isinstance(node, yaml.ScalarNode) else None
)


def resolve(root, model, settings):
    """What ESPHome makes of one model's YAML, as a dict."""
    with tempfile.TemporaryDirectory() as tmp:
        tree = pathlib.Path(tmp) / "tree"
        shutil.copytree(root, tree, ignore=shutil.ignore_patterns(".git", ".esphome", "secrets.yaml", "__pycache__"))
        key = base64.b64encode(bytes(range(32))).decode()
        (tree / "secrets.yaml").write_text(
            f'api_key: "{key}"\nwifi_ssid: "x"\nwifi_password: "xxxxxxxx1"\nweb_password: "xxxxxxxx2"\n'
        )
        # Never the user's own dongle.yaml.  A checkout from before the example, for --compare, has only that.
        example = tree / "dongle.yaml.example"
        text = (example if example.exists() else tree / "dongle.yaml").read_text()
        for name, value in {"model": model, **(PORTS if model == "gridboss" else {}), **settings}.items():
            # The first one: packages: below has a model: too.
            text, found = re.subn(rf"(?m)^  {name}:.*$", f"  {name}: {value}", text, count=1)
            if not found:
                sys.exit(f"dongle.yaml.example: no {name}:")
        (tree / "dongle.yaml").write_text(text)
        run = subprocess.run(
            [os.environ.get("ESPHOME", "esphome"), "config", "dongle.yaml"], cwd=tree, capture_output=True, text=True
        )
        if run.returncode or "is undefined" in run.stderr:
            sys.exit(f"{model} {settings}: esphome config failed\n{run.stdout[-3000:]}\n{run.stderr[-3000:]}")
        return yaml.load(run.stdout.replace(str(tree), "."), Loader)


def resolve_all(jobs):
    with concurrent.futures.ThreadPoolExecutor(os.cpu_count()) as pool:
        return list(pool.map(lambda job: resolve(*job), jobs))


# --- the record


def describe(entity):
    """The parts of an entity that people see, and its register."""
    out = {"name": entity["name"]}
    for key, ours in (
        ("icon", "icon"),
        ("entity_category", "category"),
        ("device_class", "class"),
        ("unit_of_measurement", "unit"),
        ("accuracy_decimals", "decimals"),
    ):
        if entity.get(key) not in (None, ""):
            out[ours] = entity[key]
    if "min_value" in entity:
        out["range"] = f"{entity['min_value']:g} to {entity['max_value']:g}, step {entity['step']:g}"
    if "optionsmap" in entity:
        out["options"] = entity["optionsmap"]
    if "address" in entity:
        space = "HR" if entity["modbus_controller_id"].endswith("_hold") else "IR"
        mask = entity.get("bitmask", 0xFFFFFFFF)
        out["register"] = f"{space} {entity['address']}" + (f" & 0x{mask:X}" if mask != 0xFFFFFFFF else "")
    return out


def record():
    found = {}
    for model, config in zip(MODELS, resolve_all([(ROOT, m, {"total_battery_packs": 1}) for m in MODELS])):
        for kind in TYPES:
            for entity in config.get(kind) or []:
                if not entity.get("internal"):
                    found.setdefault(kind, {}).setdefault(entity["id"], {})[model] = describe(entity)
    out = {}
    for kind in TYPES:
        for name, by_model in sorted(found.get(kind, {}).items(), key=lambda item: item[0].lower()):
            groups = {}
            for model, what in by_model.items():
                groups.setdefault(json.dumps(what), []).append(model)
            out.setdefault(kind, {})[name] = {
                "all" if len(models) == len(MODELS) else "inverters" if tuple(models) == INVERTERS else ", ".join(models): json.loads(what)
                for what, models in groups.items()
            }
    return out


def dump(data):
    lines = [HEADER]
    for kind, entities in data.items():
        lines.append(f"{kind}:")
        for name, groups in entities.items():
            lines.append(f"  {name}:")
            for models, what in groups.items():
                lines.append(f"    {models}: {json.dumps(what, ensure_ascii=False)}")
    return "\n".join(lines) + "\n"


def check():
    want, got = RECORD.read_text(), dump(record())
    if want == got:
        print("OK: every published entity is as docs/entities.yaml has it")
        return 0
    want, got = (
        {
            (kind, name, models): what
            for kind, entities in yaml.safe_load(text).items()
            for name, groups in entities.items()
            for models, what in groups.items()
        }
        for text in (want, got)
    )
    for key in sorted({*want, *got}):
        if want.get(key) != got.get(key):
            print(" ".join(key), "\n  recorded:", want.get(key), "\n  now:     ", got.get(key))
    print("If you meant it, run tools/entities.py --update and commit docs/entities.yaml.")
    return 1


# --- two checkouts


def tidy(value):
    """Drop what makes no difference to the firmware: indentation in lambdas, and empty settings."""
    if isinstance(value, dict):
        return {k: tidy(v) for k, v in value.items() if v not in (None, "") and (k, v) != ("internal", False)}
    if isinstance(value, list):
        return [tidy(v) for v in value]
    if isinstance(value, str):
        return "\n".join(line.strip() for line in value.strip().split("\n") if line.strip())
    return value


def by_id(config):
    """{(section, id): item}.  The order of a section's items doesn't matter, so lists go by ID."""
    out = {}
    for section, items in config.items():
        if section in ("substitutions", "packages"):
            continue
        for n, item in enumerate(items if isinstance(items, list) else [items]):
            name = item.get("id") if isinstance(item, dict) else None
            if name is None:
                name = json.dumps(tidy(item), sort_keys=True, default=str) if isinstance(items, list) else ""
            out[section, name] = tidy(item)
    return out


def comments(root):
    """{(id, what/via/note, text)} from the comment blocks above the entities."""
    out = set()
    for path in [*root.glob("common/*.yaml"), *root.glob("*/*xp*.yaml"), *root.glob("*/*kpv*.yaml")]:
        block = []
        for line in path.read_text().split("\n"):
            start = re.match(r"\s*#\s+(what|via|note): (.*)", line)
            more = re.match(r"\s*#\s{6,}(\S.*)", line)
            name = re.match(r"    id: (\S+)", line) or re.match(r"  - \{.*\bid: (\w+)", line)
            if start:
                block.append([start[1], start[2]])
            elif more and block:
                block[-1][1] += " " + more[1]
            elif name:
                # A note can gain or lose its "6000XP: " when copies for several models become one.
                out |= {(name[1], key, re.sub(r"^((12000XP|6000XP|18kPV)(, |: ))+", "", text)) for key, text in block}
                block = []
            elif re.match(r"  - |[a-z]", line):
                block = []
    return out


def compare(other):
    both = [m for m in MODELS if (other / m).is_dir()]
    print(f"Models compared: {', '.join(both)}")
    jobs = [(root, m, v) for v in VARIANTS for m in both for root in (other, ROOT)]
    results = resolve_all(jobs)
    changed, internal = {}, {}
    for (_, model, variant), old, new in zip(jobs[::2], results[::2], results[1::2]):
        old, new = by_id(old), by_id(new)
        for key in {*old, *new}:
            a, b = old.get(key), new.get(key)
            if a == b:
                continue
            hidden = all(x is None or isinstance(x, dict) and x.get("internal") is True for x in (a, b))
            if a is None or b is None:
                what = "added" if a is None else "gone"
            else:
                what = "; ".join(f"{k}: {a.get(k)!r} -> {b.get(k)!r}" for k in {*a, *b} if a.get(k) != b.get(k))
            (internal if hidden else changed).setdefault((*key, what), set()).add(model)
    print(f"Published or other settings that differ: {len(changed)}")
    for (section, name, what), models in sorted(changed.items()):
        print(f"  {section} {name} ({', '.join(sorted(models))}): {what}")
    print(f"Internal entities that differ: {len(internal)}")
    for (section, name, what), models in sorted(internal.items()):
        print(f"  {section} {name} ({', '.join(sorted(models))}): {what}")
    lost = comments(other) - comments(ROOT)
    print(f"Comment entries that are gone or reworded: {len(lost)}")
    for entry in sorted(lost):
        print("  {} {}: {}".format(*entry))
    return 1 if changed else 0


if __name__ == "__main__":
    args = sys.argv[1:]
    if not args:
        sys.exit(check())
    if args == ["--update"]:
        RECORD.write_text(dump(record()))
        sys.exit(0)
    if len(args) == 2 and args[0] == "--compare":
        sys.exit(compare(pathlib.Path(args[1]).resolve()))
    sys.exit(__doc__)
