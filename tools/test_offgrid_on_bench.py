#!/usr/bin/env python3
"""Run common/offgrid_simulation.h against the 18kPV's own firmware, in lxp-firmware's emulator.

    python3 tools/test_offgrid_on_bench.py ../lxp-firmware                   App 1B, DSP 1C, two EG4 batteries
    python3 tools/test_offgrid_on_bench.py ../lxp-firmware ARM=2A DSP=2B     other versions, and BATTERIES=0 for lead-acid
    python3 tools/test_offgrid_on_bench.py ../lxp-firmware factory_times     only the tests with that in their name

The real header plays the dongle: it is compiled, called once a second, and its reads and writes go to the inverter's Modbus port.  The
inverter's ARM, DSP and batteries all run the factory's code.  The grid is 240 V and 60 Hz in every 2 ms step, or the test fails.  So
whenever the grid relay opens, it's our doing.  Not covered: what ESPHome does around the header, in experimental_offgrid_simulation.yaml.

Needs g++, lxp-firmware with its patched Unicorn (tools/dsp_unicorn/install.sh), and the private images.  Takes 1 to 2 minutes.  With
"factory_times" in the arguments it instead waits for the inverter's default 300 s, twice, which takes some minutes more.
"""

import cmath
import ctypes
import math
import os
import pathlib
import subprocess
import sys
import tempfile

HEADER = pathlib.Path(__file__).resolve().parent.parent / "common" / "offgrid_simulation.h"
CODE = r"""
#include "%s"
#include <cstring>
using Sim = lxp::OffgridSimulation;
extern "C" {
Sim *sim_new(void (*read)(), void (*write)(int), int (*save)(const void *), void (*log)(const char *)) {
  auto *s = new Sim();
  s->read = read;
  s->write = [write](uint16_t v) { write(v); };
  s->save = [save](const Sim::Record &r) { return save(&r) != 0; };
  s->log = [log](bool, const char *t) { log(t); };
  return s;
}
int record_size() { return sizeof(Sim::Record); }
void sim_setup(Sim *s, const void *r, uint32_t now) { Sim::Record x; memcpy(&x, r, sizeof(x)); s->setup(x, now); }
void sim_start(Sim *s, uint32_t now) { s->start(now); }
void sim_stop(Sim *s, uint32_t now) { s->stop(now); }
void sim_keepalive(Sim *s, uint32_t now) { s->keepalive(now); }
void sim_tick(Sim *s, uint32_t now) { s->tick(now); }
void sim_on_read(Sim *s, int lf1, int hf1, uint32_t now) { s->on_read(lf1, hf1, now); }
int sim_is_on(Sim *s) { return s->is_on(); }
int sim_phase(Sim *s) { return s->record().phase; }
int sim_blocks(Sim *s, int reg, int word) { return s->blocks(reg, word); }
}
"""
STEP = 2                # ms between two looks at the relay, the inverter and the grid
W016 = 1 << 16          # the inverter's "no grid"
READ, WRITE, SAVE, LOG = (ctypes.CFUNCTYPE(None), ctypes.CFUNCTYPE(None, ctypes.c_int),
                          ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_void_p), ctypes.CFUNCTYPE(None, ctypes.c_char_p))


class Bench:
    """The emulated inverter `k`, and a dongle with our header on its Modbus port, which asks one thing at a time as the real one does."""

    def __init__(self, k, lib):
        self.k, self.lib = k, lib
        self.queue, self.active, self.seen, self.log = [], None, [], []
        self.flash, self.ahead = bytes(lib.record_size()), 0
        self.keepalives = True
        self.lf1, self.hf1 = self.ask(3, 42, 2)
        self.calls = READ(self.read), WRITE(self.write), SAVE(self.save), LOG(lambda t: self.log.append(t.decode()))
        self.boot()

    # The dongle
    @property
    def now(self):
        return self.k.ms + self.ahead & 0xFFFFFFFF

    def boot(self):
        """Power for the dongle, with what is in its flash.  Requests on their way are lost."""
        self.queue, self.next_tick, self.next_keepalive = [], self.k.ms, self.k.ms + 60000
        self.sim = self.lib.sim_new(*self.calls)
        self.lib.sim_setup(self.sim, self.flash, self.now)

    def read(self):
        self.queue.append((3, 42, 2, lambda words: self.lib.sim_on_read(self.sim, *words, self.now)))

    def write(self, value):
        assert not self.lib.sim_blocks(self.sim, 43, value), "the header's own veto refuses its write of %d" % value
        self.queue.append((6, 43, value, lambda _: None))

    def save(self, record):
        self.flash = ctypes.string_at(record, self.lib.record_size())
        return 1

    def on(self):
        self.lib.sim_start(self.sim, self.now)

    def off(self):
        self.lib.sim_stop(self.sim, self.now)

    # Time
    def step(self):
        k, d = self.k, self.k.dsp
        if k.ms >= self.next_tick:
            self.next_tick += 1000
            self.lib.sim_tick(self.sim, self.now)
        if self.keepalives and k.ms >= self.next_keepalive:
            self.next_keepalive += 60000
            self.lib.sim_keepalive(self.sim, self.now)
        port = k.arm.ports["usart3"]
        if self.active is None and self.queue:
            self.active = *self.queue.pop(0), k.ms
            port.tx.clear()
            func, reg, value, *_ = self.active
            k.arm.send(k.mw.req(func, reg, value), "usart3")
        k.run(STEP)
        assert d.grid == 240 and d.hz == 60, "the grid isn't good: %s V, %s Hz" % (d.grid, d.hz)
        self.seen.append((k.ms, d.bypass, d.switching, d.out1 - d.out2, d.angle))    # on grid these two agree on this model
        del self.seen[:-100]
        if self.active:
            func, reg, value, done, since = self.active
            if port.tx and k.arm.ticks - port.tx[-1][0] > 12:
                got = k.mw.parse(k.arm.heard("usart3"))
                self.active = None
                assert got and (func == 3 or func == 4 or got.get("value") == value), "HR %d = %d was refused: %s" % (reg, value, got)
                done(got.get("words"))
            elif k.ms - since > k.WAIT:                 # the dongle asks again, as ESPHome does
                self.active = None
                self.queue.insert(0, (func, reg, value, done))

    def run(self, seconds):
        end = self.k.ms + seconds * 1000
        while self.k.ms < end:
            self.step()

    def until(self, what, seconds):
        """Seconds until what() is true."""
        start = self.k.ms
        while not what():
            assert self.k.ms - start < seconds * 1000, "nothing for %d s.  Log: %s" % (seconds, self.log)
            self.step()
        return (self.k.ms - start) / 1000

    # The inverter
    def ask(self, func, reg, n=1):
        """A read that isn't the header's.  Before boot() it goes directly."""
        if not hasattr(self, "sim"):
            return self.k.read(func, reg, n)
        got = []
        self.queue.append((func, reg, n, got.extend))
        self.until(lambda: got, 10)
        return got

    def set(self, reg, value):
        assert self.k.write(reg, value), "HR %d = %d was refused" % (reg, value)

    @property
    def relay(self):
        return self.k.dsp.bypass

    def state(self):
        """What the inverter says over Modbus: on or off grid, its faults and warnings, and the grid and output that it measures."""
        ir = self.ask(4, 0, 21)
        e0, e1, w0, w1 = self.ask(4, 60, 4)
        legs = self.ask(4, 127, 2)
        return dict(mode=self.k.MODES.get(ir[0], ir[0]), faults=e1 << 16 | e0, warnings=w1 << 16 | w0, grid=ir[12] / 10, hz=ir[15] / 100,
                    legs=[v / 10 for v in legs], load=self.ask(4, 24)[0])

    def leaves(self, seconds):
        """Wait for it to leave the grid.  Returns (seconds until the relay opened, ms in the next second that nothing feeds the loads)."""
        took = self.until(lambda: not self.relay, seconds)
        gap, start = 0, self.k.ms
        while self.k.ms - start < 1000:         # all of it, as the inverter may stop and start
            was = self.k.ms
            self.step()
            gap += 0 if self.relay or self.k.dsp.switching else self.k.ms - was
        assert gap <= 60, "the output was dead for %d ms" % gap
        self.run(2)
        s = self.state()
        assert s["mode"] == "off grid" and not self.relay and self.k.dsp.switching, s
        assert s["faults"] == 0 and not s["warnings"] & W016, s     # it still sees a grid, and only refuses it
        assert abs(s["grid"] - 240) < 3 and abs(s["hz"] - 60) < 0.1, s
        assert all(abs(v - 120) < 3 for v in s["legs"]), s
        return took, gap

    def returns(self, seconds):
        """Wait for it to come back.  Returns (seconds until the relay closed, degrees between output and grid just before)."""
        was_dark = False
        start = self.k.ms
        while not self.relay:
            was_dark = was_dark or not self.k.dsp.switching
            assert self.k.ms - start < seconds * 1000, "not back after %d s.  Log: %s" % (seconds, self.log)
            self.step()
        assert not was_dark, "the output stopped before the relay closed"
        took = (self.k.ms - start) / 1000
        last = [(v, a) for ms, relay, _, v, a in self.seen if not relay][-25:]                          # 50 ms, three cycles
        angle = math.degrees(cmath.phase(1j * sum(v * cmath.exp(-2j * math.pi * a) for v, a in last)))
        assert abs(angle) < 15, "closed %.0f degrees apart" % angle
        self.run(6)
        s = self.state()
        assert s["mode"] == "on grid" and self.relay, s
        assert s["faults"] == s["warnings"] == 0, s
        return took, round(angle, 1)

    def clean(self):
        """HF1 is back, and the dongle has nothing saved."""
        self.until(lambda: self.lib.sim_phase(self.sim) == 0, 60)
        assert self.ask(3, 42, 2) == [self.lf1, self.hf1] and not self.lib.sim_is_on(self.sim) and self.flash[0] == 0, self.log


def quick(b):
    """Trip after 3 s (HR 45) and reconnect after 5 s (HR 24), not the usual 300 s."""
    b.set(45, 300)
    b.set(24, 5)


def test_leaves_and_returns(b):
    quick(b)
    b.run(10)                                   # the control: with our feature there, but off, it stays
    assert b.relay and b.state()["mode"] == "on grid"
    before = b.ask(3, 20, 34)
    b.on()
    left = b.leaves(10)
    assert b.ask(3, 42, 2) == [b.lf1, b.lf1 - 1]
    assert [i for i, (x, y) in enumerate(zip(before, b.ask(3, 20, 34)), 20) if x != y] == [43]
    for _ in range(4):
        b.run(10)
        assert not b.relay and b.k.dsp.switching, "didn't stay off grid"
    b.off()
    back = b.returns(20)
    b.clean()
    assert b.ask(3, 20, 34) == before
    b.run(10)
    assert b.relay
    return "left after %.1f s with a gap of %d ms, back after %.1f s, %s degrees apart" % (*left, *back)


def test_without_keepalives_it_returns(b):
    quick(b)
    b.keepalives = False
    b.on()
    b.leaves(10)
    b.ahead += 560 * 1000                       # only the dongle's clock jumps.  10 minutes are up in about 30 s
    b.run(15)
    assert not b.relay and b.lib.sim_is_on(b.sim)
    back = b.returns(40)
    b.clean()
    assert any("no keepalive" in t for t in b.log), b.log
    return "back after %.1f s" % back[0]


def test_dongle_reboots(b):
    """It stays off grid over a reboot with keepalives, and comes back from a reboot while HF1 is being restored."""
    quick(b)
    b.on()
    b.leaves(10)
    b.boot()
    b.lib.sim_keepalive(b.sim, b.now)
    b.run(15)
    assert not b.relay and b.lib.sim_is_on(b.sim), b.log
    b.off()
    b.boot()                                    # before its first read or write
    assert b.lib.sim_phase(b.sim) == 2
    b.returns(30)
    b.clean()


def test_someone_else_restores_hf1(b):
    quick(b)
    b.on()
    b.leaves(10)
    b.run(12)                                   # until the header has seen its own value
    b.set(43, b.hf1 - 10)
    b.returns(20)
    b.hf1 -= 10                                 # theirs stays
    b.until(lambda: not b.lib.sim_is_on(b.sim), 70)
    b.clean()


def test_inverter_restarts(b):
    """HF1 is kept, but only trips a unit that is connected.  So it takes the grid, and leaves it again after HR 45."""
    quick(b)
    b.on()
    b.leaves(10)
    b.run(5)                                    # until the settings are in its chip
    was = b.k.ms
    b.k, b.active, b.queue = b.k.restarted(), None, []
    b.ahead += was - b.k.ms                     # the dongle stays on
    b.next_tick = b.next_keepalive = b.k.ms
    b.until(lambda: b.relay, 30)
    held = b.until(lambda: not b.relay, 10)
    b.until(lambda: b.k.dsp.switching, 30)
    b.run(30)
    s = b.state()
    assert not b.relay and s["mode"] == "off grid" and s["faults"] == 0, s
    b.off()
    b.returns(30)
    b.clean()
    return "on the grid for %.1f s after the restart" % held


def test_factory_times(b):
    """HR 45 as the factory has it, and HR 24 at 300 s."""
    assert b.ask(3, 45) == [30000]
    b.set(24, 300)
    b.on()
    left = b.leaves(330)
    b.off()
    back = b.returns(330)
    b.clean()
    return "left after %.1f s with a gap of %d ms, back after %.1f s, %s degrees apart" % (*left, *back)


def main():
    args = sys.argv[1:]
    if not args or not pathlib.Path(args[0], "tools", "bench.py").exists():
        sys.exit(__doc__)
    os.environ.update(a.split("=", 1) for a in args if "=" in a)
    words = [a for a in args[1:] if "=" not in a]
    sys.path.insert(0, str(pathlib.Path(args[0], "tools").resolve()))
    import bench
    import bms_sim
    import dsp_link
    asked = bench.BENCHES["18kpv"].but(**bench.changes())
    why = dsp_link.available(*[asked.images.get(c, r) for c, r in zip(("arm", "dsp"), asked.reference)]) or (bms_sim.available() if asked.batteries else None)
    if why:
        sys.exit("Can't run: %s" % why)
    tests = {n[5:]: f for n, f in globals().items() if n.startswith("test_")
             and (any(w in n for w in words) if words else n != "test_factory_times")}
    if not tests:
        sys.exit("No such test")
    with tempfile.TemporaryDirectory() as tmp:
        source, library = pathlib.Path(tmp, "sim.cpp"), pathlib.Path(tmp, "sim.so")
        source.write_text(CODE % HEADER)
        subprocess.run(["g++", "-std=c++20", "-O2", "-Wall", "-Wextra", "-Werror", "-shared", "-fPIC", "-o", library, source], check=True)
        lib = ctypes.CDLL(str(library))
        u32, ptr = ctypes.c_uint32, ctypes.c_void_p
        lib.sim_new.restype = ptr
        for name, *types in (("setup", ctypes.c_char_p, u32), ("start", u32), ("stop", u32), ("keepalive", u32), ("tick", u32),
                             ("on_read", ctypes.c_int, ctypes.c_int, u32), ("is_on",), ("phase",), ("blocks", ctypes.c_int, ctypes.c_int)):
            getattr(lib, "sim_" + name).argtypes = [ptr, *types]
        print("Booting: %s" % asked, flush=True)
        k = asked.on_grid()
        print("HR 9, 10: %04X %04X" % tuple(k.read(3, 9, 2)), flush=True)
        results = dsp_link.forked(k, {n: lambda k, f=f: f(Bench(k, lib)) for n, f in tests.items()})
    for name, (seconds, got, error) in results.items():
        print("%s %s, %.0f s%s" % ("FAIL" if error else "ok  ", name, seconds, ": %s" % (error or got) if error or got else ""))
    sys.exit(any(error for _, _, error in results.values()))


if __name__ == "__main__":
    main()
