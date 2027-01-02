#!/usr/bin/env python3
"""An emulated inverter for tools/test_backup_bench.mjs, which starts this: one of lxp-firmware's benches, with the factory's own firmware.

    python3 tools/backup_bench.py ../lxp-firmware 18kpv [ARM DSP]

Takes one JSON request a line, and answers each with a line.  read and write do what backup_read and backup_write in
common/experimental_backup_restore.yaml do, and answer the same.  When the firmware asks for a restart, it gets one: the
XPs reset their processor, which stops here.  The 18kPV goes to standby and has its board do it, which the bench doesn't
have, so there the writes that ask for it are listed here (lxp-firmware, generated/behavior.md).
"""

import json
import pathlib
import re
import sys

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
BENCHES = {"12000xp": "classic", "18kpv": "18kpv", "6000xp": "6000xp"}


# The 18kPV's writes that end in a restart: {register: the bits that have to change, or None for every write}.
RESTARTS = {"18kpv": {0: None, 203: None, 205: None, 110: 0x8060}}


class Inverter:
    def __init__(self, model, arm="", dsp=""):
        import bench

        self.model, self.restarts, self.asked = model, 0, False
        self.link = bench.BENCHES[BENCHES[model]].but(arm=arm, dsp=dsp).on_grid()
        self.hz = self.link.dsp.hz

    def restart(self):
        """Off and on again, with what is in its settings chip by now."""
        self.restarts, self.asked = self.restarts + 1, False
        self.link = self.link.restarted()
        self.link.dsp.hz = self.hz
        if self.model == "12000xp":  # the same two pins as in dsp_link.on_grid()
            for pin in ("PC13", "PD8"):
                self.link.arm.sim.set_input(pin, 1)

    def step(self, what):
        """what(), or None if the firmware reset its processor meanwhile."""
        try:
            return what()
        except RuntimeError as error:
            if "the App has stopped" not in str(error):
                raise
            self.restart()

    def settle(self):
        if self.asked:
            self.step(lambda: self.link.run(3000))
            self.restart()

    def run(self, ms):
        self.settle()
        end = self.link.ms + ms
        self.step(lambda: self.link.run(end - self.link.ms))

    def ask(self, func, reg, value):
        """(exception code or 0, reply), or (-1, None) without one.  The dongle sends a request up to 5 times."""
        for _ in range(5):
            reply = self.step(lambda: self.link.ask(self.link.mw.req(func, reg, value)))
            if reply and reply.get("crc"):
                return reply.get("exception", 0), reply
        return -1, None

    def store(self, reg, before, after):
        code, _ = self.ask(6, reg, after)
        bits = RESTARTS.get(self.model, {}).get(reg, 0)
        if code == 0 and (bits is None or (before ^ after) & bits):
            self.asked = True
        return code

    def read(self, space, start, count, again=False):
        if not again:
            self.settle()
        code, reply = self.ask(3 if space == "holding" else 4, start, count)
        if code:
            return {"code": code, "why": "no reply" if code < 0 else "", "words": []}
        words = reply["words"]
        return {"code": 0, "why": "", "words": words} if len(words) == count else {"code": -1, "why": "the reply was cut off", "words": words}

    def write(self, reg, before, after):
        answer = self.read("holding", reg, 1)
        if answer["code"]:
            return answer if answer["code"] < 0 else {"code": -1, "why": "it can't be read", "words": []}
        if answer["words"][0] != before:
            return {"code": -1, "why": "changed", "words": answer["words"]}
        code = self.store(reg, before, after)
        if code:
            return {"code": code, "why": "no reply" if code < 0 else "", "words": []}
        return self.read("holding", reg, 1, again=True)

    def put(self, reg, before, after):
        """A plain write, without a look before and after."""
        self.settle()
        return {"code": self.store(reg, before, after)}

    def state(self):
        return {"mode": self.link.mode, "restarts": self.restarts}


def ranges(model):
    """{"HR n/name": [low, high]} of what we publish as a number, in the entity's unit."""
    out = {}
    for versions in yaml.safe_load((ROOT / "docs/entities.yaml").read_text("utf-8"))["number"].values():
        for models, entity in versions.items():
            if {model, "inverters", "all"} & set(re.split(r",\s*", models)):
                if found := re.match(r"(-?[\d.]+) to (-?[\d.]+)", entity.get("range", "")):
                    out[entity["name"]] = [float(found[1]), float(found[2])]
    return out


def main():
    firmware, model, *versions = sys.argv[1:]
    sys.path.insert(0, str(pathlib.Path(firmware).resolve() / "tools"))
    answers, sys.stdout = sys.stdout, sys.stderr  # whatever the emulator prints
    inverter = Inverter(model, *versions)
    print(json.dumps(inverter.state() | {"ranges": ranges(model)}), file=answers, flush=True)
    for line in sys.stdin:
        request = json.loads(line)
        answer = getattr(inverter, request.pop("op"))(**request)
        print(json.dumps(answer or inverter.state()), file=answers, flush=True)


if __name__ == "__main__":
    main()
