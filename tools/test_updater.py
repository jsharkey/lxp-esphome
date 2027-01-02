#!/usr/bin/env python3
"""Tries the sender of experimental_firmware_update against a simulated inverter.  Needs g++, no ESPHome and no vendor files.

It builds common/components/lxp_updater/update_core.h for this computer, makes up a file for each model, and checks that:
- a file arrives whole, also when replies get lost or damaged, the inverter restarts halfway, or it still has a first part
- 0x23 (which starts the install) is never sent after a stop, a gap, a refusal or a changed file
- files and inverters that don't belong together are refused before anything is sent
- a battery's file only goes to a battery of the right kind, size and version, and how it went is told right
- update.js has the same table of models as update_core.h

--files DIR also checks the files in DIR that update.js prepared: node tools/test_update.mjs --write DIR

The simulated inverter does what the factory firmware did in emulation (lxp-firmware/docs/43-firmware-update-bootloader.md).
"""

import ctypes as C
import json
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
import zlib

HERE = Path(__file__).resolve().parent
PHASES = "IDLE WAITING CHECKING STARTING SENDING COMMITTING INSTALLING DONE UNCONFIRMED FAILED STOPPED".split()
BLOCK, SLOT = 768, 780

WRITE = C.CFUNCTYPE(None, C.POINTER(C.c_uint8), C.c_size_t)
READ = C.CFUNCTYPE(C.c_size_t, C.POINTER(C.c_uint8), C.c_size_t)
NOW = C.CFUNCTYPE(C.c_uint32)
SLEEP = C.CFUNCTYPE(None, C.c_uint32)
REPORT = C.CFUNCTYPE(None, C.c_int, C.c_uint32, C.c_uint32, C.c_int, C.c_uint32)
STOP = C.CFUNCTYPE(C.c_int)


class Calls(C.Structure):
    _fields_ = [("write", WRITE), ("read", READ), ("now", NOW), ("sleep", SLEEP), ("report", REPORT), ("stop", STOP)]


class Result(C.Structure):
    _fields_ = [("phase", C.c_int), ("committed", C.c_int), ("repeats", C.c_uint32), ("before", C.c_uint8 * 2),
                ("now", C.c_uint8 * 2), ("why", C.c_char_p), ("pack_before", C.c_uint16), ("pack_now", C.c_uint16), ("delivered", C.c_int)]


def build():
    out = Path(tempfile.mkdtemp()) / "updater.so"
    subprocess.run(["g++", "-std=c++20", "-O1", "-Wall", "-Wextra", "-Werror", "-shared", "-fPIC", "-o", out,
                    HERE / "updater_host.cpp"], check=True)
    lib = C.CDLL(str(out))
    lib.host_check_file.restype = lib.host_check_inverter.restype = C.c_char_p
    return lib


LIB = build()


def layouts():
    """LAYOUTS of update_core.h, and check that update.js has the same."""
    number = r"(0x[0-9A-Fa-f]+|\d+)"
    text = (HERE / "../common/components/lxp_updater/update_core.h").read_text()
    cpp = []
    for m in re.finditer(r'\{"(\w+)", (ARM|DSP|BATTERY), "(\w+)", "(\w+)", ' + ", ".join([number] * 3)
                         + r", \{" + number + ", " + number + r"\}, " + number + ", " + number + r"(, true)?\}", text):
        g = m.groups()
        cpp.append((g[0], g[1].lower(), g[2], g[3], *(int(x, 0) for x in g[4:11]), bool(g[11])))
    js = []
    for line in re.findall(r"^  \{ model: .*\},$", (HERE / "../common/webui/update.js").read_text(), re.M):
        value = {k: v.strip('"') for k, v in re.findall(r"(\w+): (\"\w+\"|0x\w+|\d+)", line)}
        marks = [int(x, 0) for x in re.search(r"marks: \[(.*?)\]", line)[1].split(", ")]
        js.append((value["model"], value["core"], value["tag"], value["family"], int(value["first"], 0), int(value["end"], 0),
                   int(value.get("split", "0"), 0), marks[0], marks[-1], int(value.get("from", "0"), 0), int(value.get("to", "255"), 0), "gaps: true" in line))
    assert len(cpp) == 14 and cpp == js, "update.js and update_core.h don't have the same models"
    return cpp


LAYOUTS = layouts()
BATTERIES = [one for one in LAYOUTS if one[1] == "battery"]
LAYOUTS = [one for one in LAYOUTS if one[1] != "battery"]


def packets_of(layout, count=None):
    """Made-up contents, with the marks."""
    model, core, tag, _, first, end, split, *marks = layout[:9]
    unit = 2 if core == "dsp" else 1
    out = []
    for at, to in ([(first, split), (split, end)] if split else [(first, end)]):
        while at < to:
            size = min(BLOCK, (to - at) * unit)
            data = bytearray(((at >> 4) * 31 + i * 7) & 0xFF for i in range(size))
            for mark in marks:
                if at <= mark and mark + 4 // unit <= at + size // unit:
                    data[(mark - at) * unit:][:4] = b""
                    data[(mark - at) * unit:(mark - at) * unit + 4] = tag.encode()
            out.append((at, bytes(data)))
            at += size // unit
    if layout[11] and not count:  # one of those that always leave something out
        del out[20:25]
    if count and len(out) > count:  # leave most of the middle out, as blank parts are
        keep = [p for p in out if any(p[0] <= m < p[0] + len(p[1]) // unit for m in marks)]
        out = sorted(set(out[:count] + keep))
    return out


def prepare(layout, packets, version, checksum=None, battery=0):
    slots, crc = b"", 0
    for number, (address, data) in enumerate(packets, 1):
        body = struct.pack("<I", address) + data.ljust(BLOCK, b"\xff") + struct.pack("<HH", len(data), 0)
        crc = zlib.crc32(body, crc)
        slots += body + struct.pack("<I", zlib.crc32(body, zlib.crc32(struct.pack("<I", number))))
    header = struct.pack("<4sBBBB4sII", b"LXPU", 1, ["arm", "dsp", "battery"].index(layout[1]), version, battery, layout[2].encode(), len(packets),
                         crc if checksum is None else checksum)
    return header + struct.pack("<I", zlib.crc32(header)) + slots


def crc16(data):
    crc = 0xFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = crc >> 1 ^ (0xA001 if crc & 1 else 0)
    return struct.pack("<H", crc)


class Inverter:
    """Time only passes when the sender waits.  faults: called with (function, number of the frame), and says what goes wrong."""

    kind = 2

    def __init__(self, layout, version, arm=0x20, dsp=0x20, family=None, faults=None, erase=12000, notices_gap=True):
        self.layout, self.target = layout, version
        self.family = (family or layout[3]).encode()
        self.versions = {"arm": arm, "dsp": dsp}
        self.faults = faults or (lambda function, n: None)
        self.erase, self.notices_gap = erase, notices_gap
        self.ms, self.out, self.log, self.frames = 0, [], [], 0
        self.session, self.got, self.ready = None, {}, 0
        self.committed = self.installing = None
        self.refuse_commit = self.never_installs = False
        self.serial = b"1234567890"

    # ---- the port ----
    def write(self, frame):
        self.ms += len(frame) * 10 // 19 + 1
        assert crc16(frame[:-2]) == frame[-2:], "a frame with a wrong CRC"
        self.frames += 1
        fault = self.faults(frame[1], self.frames)
        if fault == "restart":
            self.session, self.got = None, {}
            self.ready = self.ms + 8000
            return
        if fault == "deaf":  # the request never arrives
            return
        reply = self.answer(frame[:-2])
        if reply is None or fault == "mute":
            return
        reply += crc16(reply)
        if fault == "damage":
            reply = reply[:-3] + bytes([reply[-3] ^ 0x40]) + reply[-2:]
        if fault == "noise":
            reply = b"\x00\x22\xff\x00" + reply
        self.out += [(self.ms + 6 + i // 4, byte) for i, byte in enumerate(reply)]

    def read(self, size):
        out = bytes(byte for at, byte in self.out[:size] if at <= self.ms)
        del self.out[:len(out)]
        return out

    def sleep(self, ms):
        self.ms += ms

    # ---- the firmware ----
    def answer(self, frame):
        self.install()
        if frame[0] == 1:
            return self.registers(*struct.unpack(">BHH", frame[1:6]))
        function, body = frame[1], frame[12:]
        assert frame[2:12] == self.serial, "not the inverter's serial number"
        self.log.append((function, body))
        if self.ms < self.ready:
            return None
        if function == 0x21:
            start = (body[:4], struct.unpack("<HI", body[4:]))
            assert body[:4] == self.layout[2].encode()
            if self.session != start:
                self.session, self.got = start, {}
                self.ready = self.ms + self.erase
            return self.reply(function, 1, self.next_missing())
        if self.session is None:
            return None
        if function == 0x22:
            number, kind, size, address = struct.unpack("<HBHI", body[:9])
            data = body[9:]
            assert kind == self.kind and size == len(data) + 4 and len(data) <= BLOCK
            # The 18kPV, from ARM 25 on: a packet that it already has is refused too, and it says which one is next.
            if self.notices_gap == "next" and number != self.next_missing():
                return self.reply(function, 0, self.next_missing())
            if self.notices_gap and number > self.next_missing():
                return self.reply(function, 0, self.next_missing() - 1)
            self.got[number] = (address, data)
            return self.reply(function, 1, number)
        if function == 0x23:
            assert self.committed is None, "0x23 twice"
            assert struct.unpack("<HI", body[1:]) == self.session[1]
            assert sorted(self.got) == list(range(1, self.session[1][0] + 1)), "0x23 after a gap"
            if self.refuse_commit:
                return self.reply(function, 0, 0)
            self.committed = [self.got[n] for n in sorted(self.got)]
            self.installing = self.ms + 90000
            return self.reply(function, 1, 0)
        raise AssertionError(f"function {function:#x}")

    def next_missing(self):
        number = 1
        while number in self.got:
            number += 1
        return number

    def reply(self, function, status, number):
        return bytes([0, function]) + self.serial + bytes([status]) + struct.pack("<H", number)

    def install(self):
        if self.installing and self.ms > self.installing and not self.never_installs:
            self.versions[self.layout[1]] = self.target

    def registers(self, function, start, count):
        busy = self.installing and self.ms < self.installing
        if busy and self.layout[1] == "arm":
            return None
        words = {213: 0x8000 | 50 << 8 if busy else 0}
        if function == 3:
            words = {226: 0}
            packed = self.serial + self.family + bytes([0, self.versions["arm"], self.versions["dsp"], 0])
            for i in range(9):
                words[2 + i] = packed[2 * i] | packed[2 * i + 1] << 8
        if busy and function == 3:
            words[10] = 0
        body = b"".join(struct.pack(">H", words[start + i]) for i in range(count))
        return bytes([1, function, len(body)]) + body


def run(data, model, unit, stop=lambda: False, on_report=lambda phase, packet: None, unfinished=0):
    errors = []

    def safe(function, default=None):
        def call(*args):
            try:
                return function(*args)
            except BaseException as error:  # noqa: BLE001, raised again below
                errors.append(error)
                return default
        return call

    def read(to, size):
        got = unit.read(size)
        C.memmove(to, got, len(got))
        return len(got)

    buffer = C.create_string_buffer(bytes(data), len(data))
    unit.stored = buffer
    calls = Calls(WRITE(safe(lambda p, n: unit.write(bytes(p[:n])))), READ(safe(read, 0)), NOW(safe(lambda: unit.ms, 0)),
                  SLEEP(safe(unit.sleep)), REPORT(safe(lambda phase, packet, *_: on_report(PHASES[phase], packet))),
                  STOP(safe(lambda: 1 if errors or stop() else 0, 1)))
    result = Result()
    LIB.host_run(buffer, C.c_size_t(len(data)), model.encode(), 1, calls, C.byref(result), C.c_uint32(unfinished))
    if errors:
        raise errors[0]
    return PHASES[result.phase], (result.why or b"").decode(), result


LARGE = 0x80


def battery_packets(series=2, size=70016):
    data = bytearray(((i >> 8) * 31 + i * 7) & 0xFF for i in range(size))
    data[:8] = struct.pack("<II", 0x20001A40, (0x20000 if series == 2 else 0x10000) + 0x20D)
    at = 0x2000 if series == 2 else 0x2007
    data[at:at + 4] = b"zeta"
    return [(i, bytes(data[i:i + BLOCK])) for i in range(0, size, BLOCK)]


class WithBattery(Inverter):
    """One that passes the file on to a battery.  takes: how much of it the battery takes, in %.  pack: its version and capacity.
    pages: how many reads of IR 5000 show nothing in between."""

    kind = 1

    def __init__(self, layout, version, pack=(0x0212, 100), takes=100, pages=0, restarts=True, **options):
        super().__init__(layout, version, **options)
        self.pack, self.takes, self.pages, self.restarts, self.reads = pack, takes, pages, restarts, 0

    def install(self):
        # Once a minute the inverter asks for the version.
        if self.committed and self.takes >= 100 and self.restarts and self.ms > self.installing + 60000:
            self.pack = (self.pack[0] & 0xFF00 | self.target, self.pack[1])

    def registers(self, function, start, count):
        if function == 3:
            return super().registers(function, start, count)
        gone = self.ms - self.installing + 90000 if self.committed else -1  # since 0x23
        share = min(self.takes, gone * 100 // 90000)
        passing, after = 0 <= gone < 90000, 90000 <= gone < 101000
        if start == 105:
            words = {105: 0xF000 | (1 if passing else 0 if gone < 0 else 2 if self.takes >= 100 else 3)}
        elif start == 213:
            words = {213: 0x8004 | share << 8 | (0x30 if passing else 0x20) if passing or after else 0}
        else:
            assert (start, count) == (5000, 27)
            self.reads += 1
            words = {5000 + i: 0 for i in range(27)}
            if self.pack[0] and self.reads % (self.pages + 1) == 0:
                words |= {5003: self.pack[1], 5008: 5300, 5018: self.pack[0]}
        body = b"".join(struct.pack(">H", words[start + i]) for i in range(count))
        return bytes([1, function, len(body)]) + body


def test_batteries():
    packets = battery_packets()
    for layout in BATTERIES:
        model = layout[0]
        data = prepare(layout, packets, 19, battery=2)
        assert check_file(data, model) == "" and check_file(data, "xr60") and check_file(data, "gridboss")
        unit = WithBattery(layout, 19, pages=3)
        phase, why, result = run(data, model, unit)
        assert (phase, why, result.pack_before, result.pack_now, result.delivered) == ("DONE", "", 0x0212, 0x0213, 1), (model, phase, why)
        assert unit.committed == packets
        # The same version again: done once the battery has it all.
        phase, _, result = run(data, model, WithBattery(layout, 19, pack=(0x0213, 100)))
        assert (phase, result.delivered) == ("DONE", 1)
        # It gives up halfway, or never says that it runs the new version.
        phase, why, result = run(data, model, WithBattery(layout, 19, takes=40))
        assert phase == "FAILED" and "whole file" in why and result.committed and not result.delivered
        phase, _, result = run(data, model, WithBattery(layout, 19, restarts=False))
        assert (phase, result.delivered) == ("UNCONFIRMED", 1)
        # What it refuses, before anything is sent.
        for pack, text in (((0x0312, 100), "another kind"), ((0x0212, 280), "another size"), ((0x0214, 100), "older"), ((0, 0), "doesn't say")):
            unit = WithBattery(layout, 19, pack=pack)
            phase, why, _ = run(data, model, unit)
            assert phase == "FAILED" and text in why and not unit.log, (pack, phase, why)
        unit = WithBattery(layout, 19, arm=layout[9] - 1)
        phase, why, _ = run(data, model, unit)
        assert phase == "FAILED" and "too old" in why and not unit.log
        # A battery that waits for the rest of this same file says nothing.
        checksum = struct.unpack_from("<I", data, 16)[0]
        unit = WithBattery(layout, 19, pack=(0, 0))
        assert run(data, model, unit, unfinished=checksum)[2].delivered and unit.committed == packets
        unit = WithBattery(layout, 19, pack=(0, 0))
        assert run(data, model, unit, unfinished=checksum ^ 1)[0] == "FAILED" and not unit.log
        for fault in ("deaf", "mute", "damage", "noise"):
            unit = WithBattery(layout, 19, faults=lambda function, n: fault if function in (4, 0x22) and n % 3 == 0 else None)
            phase, why, _ = run(data, model, unit)
            assert phase == "DONE" and unit.committed == packets, (fault, phase, why)
        for stop_at in (0, 5, len(packets)):
            unit, state = WithBattery(layout, 19), {}
            phase, _, _ = run(data, model, unit, stop=lambda: state.get("packet", -1) >= stop_at,
                              on_report=lambda phase, packet: state.update(packet=packet) if phase in ("SENDING", "COMMITTING") else None)
            assert phase == "STOPPED" and not commits(unit)
    layout = BATTERIES[0]
    large = prepare(layout, battery_packets(3), 21, battery=3 | LARGE)
    assert run(large, "12000xp", WithBattery(layout, 21, pack=(0x0314, 314)))[0] == "DONE"
    assert "another size" in run(large, "12000xp", WithBattery(layout, 21, pack=(0x0314, 100)))[1]
    for bad, kind in ((packets, 3), (packets, 0), (packets, 4), (packets[1:], 2), (packets[:3] + packets[4:], 2), (battery_packets(size=0x18100), 2),
                      ([(at, part.replace(b"zeta", b"zetb")) for at, part in packets], 2), ([packets[0], (768, packets[1][1][:752]), *packets[2:]], 2)):
        assert check_file(prepare(layout, bad, 19, battery=kind), "12000xp"), kind
    assert check_file(prepare(LAYOUTS[0], packets_of(LAYOUTS[0], 6), 0x2A, battery=2), "12000xp"), "an ARM file that says it's a battery's"
    print("OK: batteries, and the ones that a file isn't for")


def check_file(data, model):
    return (LIB.host_check_file(bytes(data), C.c_size_t(len(data)), model.encode()) or b"").decode()


def check_inverter(layout, version, family, arm, dsp, gridboss=0):
    return (LIB.host_check_inverter(LAYOUTS.index(layout), version, family.encode(), arm, dsp, gridboss) or b"").decode()


def version_for(layout):
    return min(0x2A, layout[10])


def commits(unit):
    return [body for function, body in unit.log if function == 0x23]


def fresh(layout, **options):
    version = version_for(layout)
    old = {"arm": 0x20, "dsp": 0x20}
    old[layout[1]] = max(1, version - 1)
    return Inverter(layout, version, **{**old, **options})


def main():
    # ---- a whole file, on every model ----
    for layout in LAYOUTS:
        packets = packets_of(layout)
        data = prepare(layout, packets, version_for(layout))
        assert check_file(data, layout[0]) == "", layout
        unit = fresh(layout)
        phase, why, result = run(data, layout[0], unit)
        assert (phase, why, result.committed) == ("DONE", "", 1), (layout, phase, why)
        assert unit.committed == packets and len(commits(unit)) == 1 and result.repeats == 0
    print(f"OK: whole files arrive on all {len({one[0] for one in LAYOUTS})} models")

    arm, dsp = LAYOUTS[0], LAYOUTS[1]
    packets = packets_of(arm, 40)
    data = prepare(arm, packets, 0x2A)
    total = len(packets)

    # ---- a bad line ----
    def every(step, fault):
        return lambda function, n: fault if function >= 0x21 and function != 0x23 and n % step == 0 else None

    for notices_gap in (True, False, "next"):
        for fault in ("deaf", "mute", "damage", "noise"):
            for step in (2, 3, 7):
                unit = fresh(arm, faults=every(step, fault), notices_gap=notices_gap)
                phase, why, _ = run(data, "12000xp", unit)
                assert phase == "DONE" and unit.committed == packets, (fault, step, phase, why)
    unit = fresh(arm, faults=lambda function, n: "restart" if n == 25 else None)
    phase, why, _ = run(data, "12000xp", unit)
    assert phase == "DONE" and unit.committed == packets, (phase, why)
    print("OK: lost and damaged replies, noise, and a restart halfway")

    # It never goes on after a loss that it can't repair.
    for start in (1, 5, 30):
        unit = fresh(arm, faults=lambda function, n: "deaf" if n >= start else None)
        phase, why, _ = run(data, "12000xp", unit)
        assert phase == "FAILED" and why and not commits(unit)
    # No answer to 0x23: it may have worked, so watch, and don't send it again.
    unit = fresh(arm, faults=lambda function, n: "mute" if function == 0x23 else None)
    phase, _, result = run(data, "12000xp", unit)
    assert (phase, result.committed, len(commits(unit))) == ("DONE", 0, 1)
    unit = fresh(arm)
    unit.refuse_commit = True
    phase, why, _ = run(data, "12000xp", unit)
    assert phase == "FAILED" and "refused it" in why
    unit = fresh(arm)
    unit.never_installs = True
    assert run(data, "12000xp", unit)[0] == "UNCONFIRMED" and 24 * 60000 < unit.ms < 30 * 60000
    print("OK: an inverter that goes silent, refuses, or doesn't install")

    # ---- goes on where it was ----
    unit = fresh(arm)
    state = {}
    phase, _, _ = run(data, "12000xp", unit, stop=lambda: state.get("packet", 0) >= 20,
                      on_report=lambda phase, packet: state.update(packet=packet))
    # The packet that was about to go still goes.
    assert phase == "STOPPED" and not commits(unit) and len(unit.got) == 21
    before = len(unit.log)
    assert run(data, "12000xp", unit)[0] == "DONE" and unit.committed == packets
    assert sum(function == 0x22 for function, _ in unit.log[before:]) == total - 21
    for when in range(0, total + 1, 5):
        unit, state = fresh(arm), {}
        phase, _, _ = run(data, "12000xp", unit, stop=lambda: state.get("packet", -1) >= when,
                          on_report=lambda phase, packet: state.update(packet=packet) if phase in ("SENDING", "COMMITTING") else None)
        assert phase == "STOPPED" and not commits(unit)
    # This device's own update writes over the stored file halfway.
    unit = fresh(arm)

    def overwrite(phase, packet):
        if phase == "SENDING" and packet == 10:
            C.memset(C.byref(unit.stored, 24 + 15 * SLOT + 100), 0, 4096)

    phase, why, _ = run(data, "12000xp", unit, on_report=overwrite)
    assert phase == "FAILED" and "changed" in why and not commits(unit)
    print("OK: stopping, going on, and a stored file that changes")

    # ---- files that it refuses ----
    for layout in LAYOUTS:
        whole = prepare(layout, packets_of(layout, 6), version_for(layout))
        for model in {one[0] for one in LAYOUTS}:
            assert (check_file(whole, model) == "") == (model == layout[0]), (layout, model)
    assert check_file(b"", "12000xp") and check_file(data[:-1], "12000xp") and check_file(b"\xff" * len(data), "12000xp")
    for at in (0, 4, 6, 8, 12, 16, 20, 24, 100, 796, 800, len(data) - 1):
        broken = bytearray(data)
        broken[at] ^= 1
        assert check_file(broken, "12000xp"), at
    swapped = data[:24] + data[24 + SLOT:24 + 2 * SLOT] + data[24:24 + SLOT] + data[24 + 2 * SLOT:]
    assert check_file(swapped, "12000xp")
    assert check_file(prepare(arm, packets, 0x2A, checksum=1), "12000xp")
    for bad in (packets[1:], packets[:-1], [packets[0], packets[0], *packets[1:]], [*packets, (arm[5], b"x" * 16)],
                [(0x08000000, b"x" * 768), *packets], [(a, d.replace(b"SNEC", b"SNCC")) for a, d in packets]):
        assert check_file(prepare(arm, bad, 0x2A), "12000xp")
    for layout in LAYOUTS:
        if layout[11]:
            every_packet = packets_of((*layout[:11], False))
            assert "gaps" in check_file(prepare(layout, every_packet, version_for(layout)), layout[0]), "a file with its gaps filled"
    whole = packets_of(dsp)
    i = next(i for i, (address, _) in enumerate(whole) if address == dsp[6]) - 1
    over = [*whole[:i], (whole[i][0] + 16, whole[i][1]), *whole[i + 1:]]
    assert check_file(prepare(dsp, over, 0x09), "12000xp"), "across the bootloader's end"
    # Nothing at all is sent for them.
    unit = fresh(arm)
    phase, why, _ = run(prepare(arm, packets[:-1], 0x2A), "12000xp", unit)
    assert phase == "FAILED" and unit.frames == 0
    print("OK: refuses wrong, damaged and incomplete files")

    # ---- inverters that it refuses ----
    # Its place in LAYOUTS, the file's version, then the inverter: family, ARM, DSP, whether HR 226 bit 10 is on.  Last, may it.
    cases = json.loads((HERE / "test_update_cases.json").read_text())
    for layout, *case, may in cases:
        assert (check_inverter(LAYOUTS[layout], *case) == "") == may, (layout, case, check_inverter(LAYOUTS[layout], *case))
    unit = fresh(arm, family="ccaa")
    phase, why, _ = run(data, "12000xp", unit)
    assert phase == "FAILED" and "another model" in why and not unit.log
    print("OK: refuses other models, older versions, and versions that don't work together")

    test_batteries()

    # ---- files that the page prepared ----
    if "--files" in sys.argv:
        files = sorted(Path(sys.argv[sys.argv.index("--files") + 1]).glob("*.lxpu"))
        assert files, "no files there"
        for path in files:
            whole = path.read_bytes()
            fits = [model for model in dict.fromkeys(one[0] for one in LAYOUTS) if check_file(whole, model) == ""]
            assert len(fits) == (len(BATTERIES) if whole[5] == 2 else 1), (path.name, fits, [check_file(whole, model) for model in dict.fromkeys(one[0] for one in LAYOUTS)])
        print(f"OK: {len(files)} prepared files, each for the right models")


main()
