#!/usr/bin/env python3
"""Rewrite icons.json with every mdi: icon the YAMLs and the web interface use.

Run it after an entity gets a new icon (a build with web_interface: true warns when one is
missing).  It needs the icon set, Material Design Icons (Apache 2.0), from npm:

    npm pack @iconify-json/mdi && tar xzf iconify-json-mdi-*.tgz
    python3 common/components/lxp_webui/update_icons.py package/icons.json
"""

import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).parent
REPO = HERE.parents[2]
# Used by ESPHome's v3 interface itself.
V3_ICONS = {
    "checkbox-blank-circle-outline",
    "checkbox-marked-circle",
    "circle",
    "circle-off-outline",
    "theme-light-dark",
}


def icons_in(paths) -> set[str]:
    return {n for path in paths for n in re.findall(r"mdi:([a-z0-9-]+)", path.read_text("utf-8"))}


collection = json.loads(Path(sys.argv[1]).read_text("utf-8"))
interface = V3_ICONS | icons_in([REPO / "common/webui/webui.js"])
names = interface | icons_in(REPO.glob("*/*.yaml"))


def body(name: str) -> dict:
    while name in collection.get("aliases", {}):
        name = collection["aliases"][name]["parent"]
    return {"body": collection["icons"][name]["body"]}


if unknown := sorted(n for n in names if n not in collection["icons"] and n not in collection.get("aliases", {})):
    print("No such icon, so it shows nowhere:", ", ".join(f"mdi:{name}" for name in unknown))
    names -= set(unknown)

output = {
    "about": "Material Design Icons by Pictogrammers, Apache License 2.0. Written by update_icons.py.",
    "interface": sorted(interface),
    "icons": {name: body(name) for name in sorted(names)},
}
(HERE / "icons.json").write_text(json.dumps(output, indent=1) + "\n", "utf-8")
print(f"{len(names)} icons")
