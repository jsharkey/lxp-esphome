#!/usr/bin/env python3
"""Check that every write to the inverter goes through the write_holding or write_holding_bits script.

settings_read_only is enforced in write_holding (common/core.yaml), which the other one uses too, so an
entity that writes any other way would still change settings.  The easy one to miss is a number or select
with no write_lambda: ESPHome then writes the register itself.

It also finds writes of a word put together from an hrNNN_internal copy.  That copy can be old, so they
need write_holding_bits.  Run from anywhere: python3 tools/check_writes.py
"""

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
WRITABLE = ("number", "select", "switch", "output")
# Writes that go around the scripts.  core.yaml's one modbus_client write is the scripts' own.
DIRECT = re.compile(r"\bwrite_(single|multiple)_\w+|\bqueue_pdu\b|\bpayload\.push_back\b")

CALL = re.compile(r"id\(write_holding(_bits)?\)\.execute\(")
# Masking or adding bits to a copy of a register.
STALE = re.compile(r"_internal\)\.state (& ~|\| )")

problems = []
checked = 0
for path in sorted(ROOT.glob("*/*.yaml")) + sorted(ROOT.glob("dongle*.yaml")):
    name = path.relative_to(ROOT)
    text = path.read_text()
    for number, line in enumerate(text.split("\n"), 1):
        code = line.split("#")[0]
        if DIRECT.search(code) and not (
            str(name) == "common/core.yaml"
            and code.strip() == "- modbus_client.write_single_register:"
        ):
            problems.append(f"{name}:{number}: writes directly: {line.strip()}")

    for lambda_ in re.split(r"(?m)^ *(?:- )?\w*(?:lambda|action): *", text):
        if STALE.search(lambda_) and "id(write_holding).execute(" in lambda_:
            line = text[: text.index(lambda_)].count("\n") + 1
            problems.append(f"{name}:{line}: writes a word made from an old copy: use write_holding_bits")

    for section in re.split(r"(?m)^(?=[a-z_]+:)", text):
        if section.split(":")[0] not in WRITABLE:
            continue
        for item in re.split(r"(?m)^  (?=- )", section)[1:]:
            if not re.search(r"platform: modbus_controller\b", item):
                continue
            checked += 1
            entity = re.search(r"\bid: (\w+)", item)
            entity = entity[1] if entity else "an entity without an id"
            code = item.split("write_lambda:", 1)[1] if "write_lambda:" in item else ""
            if not CALL.search(code):
                problems.append(f"{name}: {entity}: no write_lambda that calls write_holding or write_holding_bits")
            # Anything else returned makes ESPHome write the register itself.
            elif any(r != "{}" for r in re.findall(r"\breturn ([^;]+);", code)):
                problems.append(f"{name}: {entity}: write_lambda has to return {{}}")

print("\n".join(problems) or f"OK: {checked} writable entities all use write_holding or write_holding_bits")
sys.exit(bool(problems))
