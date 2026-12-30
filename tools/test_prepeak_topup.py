#!/usr/bin/env python3
"""Test common/prepeak_topup.h against a pretend 18kPV and a pretend 12000XP / 6000XP, with a battery and the sun.

    python3 tools/test_prepeak_topup.py                      # a few seconds; needs g++
    python3 tools/test_prepeak_topup.py HISTORY.json [SOC]   # also replay a day of the EG4 Monitor Center's history: a list
                                                             # of rows, or {"rows": [...]}

Every test runs on both, as the logic has to be the same for all models.  A replay starts at 9:00 with the battery at SOC (default
40) and a deadline at 17:00, with the day's PV at 100, 30, 10 and 0 %, as in winter, and prints what the top-up decides.  Such a file can have
a serial number in it: keep it out of this repo.
"""

import json
import pathlib
import subprocess
import sys
import tempfile

HEADER = pathlib.Path(__file__).resolve().parent.parent / "common" / "prepeak_topup.h"

CODE = r"""
#include "HEADER"
#include <cstring>
#include <random>
#include <vector>

using namespace lxp;
using T = PrepeakTopup;
static long checks = 0;
static std::string context;
#define CHECK(x) do { checks++; if (!(x)) { printf("FAILED: %s\n  %s, line %d\n", context.c_str(), #x, __LINE__); exit(1); } } while (0)

static uint16_t hm(int hour, int minute = 0) { return hour | minute << 8; }
static DailyWindow mark(int hour, int minute = 0) { return {hm(hour, minute), hm(hour, minute)}; }

static bool xp;  // which inverter to pretend

struct World {
  // The inverter
  bool answers = true, takes_writes = true;
  int minutes = 0;      // of the quick charge, 0 while it's off
  float soc = 70, pv = 1000, load = 500;
  int starts = 0;
  bool ours = false, late = false;  // our charge, and whether it ran past the deadline
  int deadline = 17 * 60;
  // The clock, and what is kept in flash
  int64_t second;
  int64_t booted = 0;
  T::Record flash{};
  int saves = 0;
  T *topup = nullptr;
  T::Inputs in{};
  std::vector<std::string> said, plans;
  std::function<void()> sun;
  static constexpr int64_t EPOCH = 1767225600;  // a midnight

  explicit World(int hour, int minute = 0) : second(hour * 3600 + minute * 60) {
    in.windows = {{{0, 0}, {0, 0}, mark(17)}};
    in.enabled = in.fresh = true;
    in.target = 95; in.limit_soc = 101; in.capacity = 560; in.battery_volts = 53; in.battery_amps = 250; in.grid_kw = 5; in.import_kw = 100;
    this->boot();
  }
  World(const World &) = delete;
  ~World() { delete topup; }
  uint32_t ms() const { return (uint32_t) ((second - booted) * 1000); }
  int minute() const { return second / 60 % 1440; }

  void boot() {
    delete topup;
    topup = new T();
    booted = second;
    topup->read = [this] { if (answers) topup->on_read(minutes, ms()); };
    topup->write = [this](int now, int wanted) {
      CHECK(wanted >= 0 && wanted <= T::HORIZON);
      if (!answers || !takes_writes) return;
      if (wanted > 0 && minutes == 0) { starts++; ours = true; }
      if (xp || wanted == 0) minutes = wanted;
      else if (now == 0) minutes = minutes ? minutes : 60;  // the switch: the time comes with the next write
      else if (minutes > 0) minutes = wanted;               // refused while it's off
    };
    topup->save = [this](const T::Record &r) { flash = r; saves++; };
    topup->decided = [this](const char *text) { said.push_back(T::clock(minute()) + " " + text); CHECK(strlen(text) < 250); };
    topup->planned = [this](const char *text) { plans.push_back(text); CHECK(strlen(text) < 250); };
    topup->setup(flash);
  }

  void step() {
    second++;
    if (sun) sun();
    const float limit = xp ? 100 : in.limit_soc;  // only the 18kPV stops by itself
    const float in_kw = pv / 1000 + (minutes > 0 && soc < limit ? in.grid_kw : 0);
    soc = std::min(100.0f, soc + in_kw / 3600 / (560 * 51.2f / 1000) * 100);
    if (minutes > 0 && second % 60 == 0) minutes--;
    if (minutes == 0) ours = false;
    if (second % 60 == 30) topup->add_sample(pv, load, ms());
    in.time = EPOCH + second; in.minute = minute(); in.soc = std::floor(soc);
    topup->tick(in, ms());
    if (ours && minute() > deadline + 1 && minute() < deadline + 180) late = true;
  }
  void until(int hour, int min = 0) { const int64_t end = hour * 3600 + min * 60; while (second < end) step(); }
  void running() { while (topup->state() != T::RUNNING) { step(); CHECK(second < 48 * 3600); } }
  bool has(const char *what) const { for (auto &s : said) if (s.find(what) != std::string::npos) return true; return false; }
  bool planned(const char *what) const { for (auto &s : plans) if (s.find(what) != std::string::npos) return true; return false; }
};

static void windows() {
  context = "windows";
  auto left = [](DailyWindow a, DailyWindow b, DailyWindow c, int hour, int minute = 0) { return minutes_to_deadline({{a, b, c}}, hour * 60 + minute); };
  const DailyWindow none{0, 0}, day{hm(10), hm(15)};
  CHECK(left(none, none, none, 12) == 0);
  CHECK(left(day, none, none, 12) == 0);
  CHECK(left(none, none, mark(17), 12) == 300);
  CHECK(left(day, mark(17), none, 12) == 300);
  CHECK(left(none, none, mark(17), 16, 59) == 1 && left(none, none, mark(17), 17) == 1440 && left(none, none, mark(17), 18) == 23 * 60);
  CHECK(left(mark(6), day, mark(17), 3) == 180 && left(mark(6), day, mark(17), 7) == 600 && left(mark(6), day, mark(17), 18) == 720);
  CHECK(left(none, none, mark(0, 30), 23) == 90);
  CHECK(left(none, {0xFFFF, 0xFFFF}, mark(24), 12) == 0 && left(none, none, mark(12, 60), 12) == 0);
  const DailyWindow night{hm(22), hm(6)};
  CHECK(day.contains(600) && day.contains(899) && !day.contains(900) && !day.contains(0));
  CHECK(night.contains(1320) && night.contains(0) && night.contains(359) && !night.contains(360));
  for (int m = 0; m < 1440; m++) CHECK(!mark(17).contains(m) && !none.contains(m));
}

static void scenarios() {
  { context = "enough sun"; World w(9); w.pv = 3000; w.until(23); CHECK(w.starts == 0 && w.said.empty() && w.saves == 0 && w.planned("No top-up needed")); }

  { context = "no deadline"; World w(9); w.pv = 0; w.in.windows[2] = {hm(12), hm(17)}; w.until(23); CHECK(w.starts == 0 && w.said.empty() && w.planned("No deadline set")); }

  { context = "a dull day"; World w(9); w.pv = 200; w.until(23);
    CHECK(w.starts == 1 && w.said.size() == 2 && w.minutes == 0 && !w.late && w.saves == 3 && w.has("started") && w.has("stopped: SOC 95% reached"));
    CHECK(w.said[1] > "16:3" && w.said[1] < "17:00" && w.plans.size() < 20); }

  { context = "too slow to finish"; World w(9); w.pv = 0; w.soc = 20; w.in.grid_kw = 1.5; w.until(23);
    CHECK(w.starts == 1 && w.said[0].substr(0, 5) == "13:00" && w.said.size() == 2 && w.minutes == 0 && !w.late); }

  { context = "a morning deadline"; World w(0, 10); w.in.windows[0] = mark(6); w.deadline = 360; w.pv = 0; w.until(12, 59); CHECK(w.starts == 1 && !w.late && w.has("by 06:00")); }

  { context = "the inverter's limit is lower"; World w(9); w.pv = 0; w.in.limit_soc = 80; w.until(23); CHECK(w.has("SOC 80% reached") && w.soc < 81); }

  { context = "the switch is off"; World w(9); w.pv = 0; w.in.enabled = false; w.until(23); CHECK(w.starts == 0 && w.said.size() == 1 && w.has("would start now") && w.saves == 0);
    w.until(24 + 23); CHECK(w.said.size() == 2); }

  { context = "switched on after that"; World w(9); w.pv = 0; w.in.enabled = false; while (w.said.empty()) w.step(); w.in.enabled = true; w.until(23); CHECK(w.starts == 1 && !w.late); }

  { context = "switched off while it charges"; World w(9); w.pv = 0; w.running(); w.in.enabled = false; for (int i = 0; i < 20; i++) w.step(); CHECK(w.minutes == 0);
    w.in.enabled = true; w.until(23); CHECK(w.starts == 1 && w.has("the switch was turned off")); }

  { context = "someone ends it"; World w(9); w.pv = 0; w.running(); for (int i = 0; i < 300; i++) w.step(); w.minutes = 0; w.until(23); CHECK(w.starts == 1 && w.has("someone switched it off")); }

  { context = "someone changes its time"; World w(9); w.pv = 0; w.running(); for (int i = 0; i < 300; i++) w.step(); w.minutes = 300; w.until(17, 30); CHECK(w.minutes > 0 && w.has("left alone from here")); }

  { context = "someone else's quick charge"; World w(14); w.pv = 0; w.soc = 20; w.minutes = 500; w.in.grid_kw = 1; w.until(17, 30);
    CHECK(w.minutes > 0 && w.starts == 0 && w.said.empty() && w.saves == 0 && w.planned("isn't ours")); }

  { context = "the deadline moves"; World w(9); w.pv = 0; w.running(); w.in.windows[2] = mark(19); w.deadline = 19 * 60; w.until(23); CHECK(w.starts == 2 && w.has("the deadline was changed") && !w.late); }

  { context = "the deadline goes"; World w(9); w.pv = 0; w.running(); w.in.windows[2] = {0, 0}; w.until(23); CHECK(w.starts == 1 && w.has("the deadline was changed") && w.minutes == 0); }

  { context = "the grid goes"; World w(9); w.pv = 0; w.running(); w.in.blocked = "there's no grid"; for (int i = 0; i < 20; i++) w.step(); CHECK(w.minutes == 0 && w.has("stopped: there's no grid")); }

  { context = "already charging"; World w(9); w.pv = 0; w.in.busy = "busy"; w.until(16); CHECK(w.starts == 0 && w.planned("Can't start now: busy")); w.in.busy = nullptr; w.until(23); CHECK(w.starts == 1 && !w.late); }

  { context = "the dongle dies"; World w(9); w.pv = 0; w.running(); CHECK(w.minutes <= 17 * 60 - w.minute() + 1); }

  { context = "a reboot while it charges"; World w(9); w.pv = 0; w.running(); for (int i = 0; i < 200; i++) w.step(); w.boot(); w.until(23);
    CHECK(w.starts == 1 && w.said.size() == 2 && w.has("SOC 95% reached") && !w.late); }

  { context = "a reboot before the time is set"; World w(9); w.pv = 0; w.soc = 90; while (w.topup->state() != T::STARTING) w.step();
    w.boot(); w.until(23); CHECK(w.starts == 1 && !w.late && w.minutes == 0); }

  { context = "a reboot after someone ended it"; World w(9); w.pv = 0; w.running(); w.minutes = 0; for (int i = 0; i < 100; i++) w.step(); w.boot(); w.until(23); CHECK(w.starts == 1); }

  { context = "a reboot into someone's longer charge"; World w(9); w.pv = 0; w.running(); w.minutes = 600; w.boot(); w.until(17, 30); CHECK(w.minutes > 0); }

  { context = "it takes no writes"; World w(9); w.pv = 0; w.takes_writes = false; w.until(23); CHECK(w.starts == 0 && w.has("didn't confirm the start") && w.said.size() == 2); }

  { context = "it doesn't answer"; World w(9); w.pv = 0; w.answers = false; w.until(23); CHECK(w.starts == 0 && w.said.empty()); }

  { context = "it goes silent"; World w(9); w.pv = 0; w.running(); w.answers = w.in.fresh = false; w.until(23); CHECK(w.minutes == 0 && !w.late && w.topup->state() == T::IDLE); }

  { context = "the next day too"; World w(9); w.pv = 0; w.until(23); w.soc = 50; w.until(24 + 23); CHECK(w.starts == 2 && w.minutes == 0); }

  { context = "who gets the solar"; World w(9); w.soc = 60; w.pv = w.load = 1500; w.until(13, 5); CHECK(!w.planned("No top-up needed") && w.planned("Solar should reach 8"));
    World v(9); v.soc = 60; v.pv = v.load = 1500; v.in.battery_first_kw = INFINITY; v.until(13, 5); CHECK(v.planned("No top-up needed")); }

  for (float bad : {0.0f, NAN}) {
    context = "no power, or no capacity"; World w(9); w.pv = 0; w.in.grid_kw = bad; w.until(23); CHECK(w.starts == 0);
    World v(9); v.pv = 0; v.in.capacity = bad; v.until(23); CHECK(v.starts == 0);
  }
}

static void anything() {
  std::mt19937 random(1);
  for (int n = 0; n < 200; n++) {
    context = "random day " + std::to_string(n);
    World w(12); w.soc = 20 + random() % 75; w.in.grid_kw = 0.5f + random() % 100 / 10.0f; w.pv = random() % 4000; w.until(13);
    while (w.second < 23 * 3600) {
      switch (random() % 9) {
        case 0: w.boot(); break;
        case 1: w.answers = !w.answers; break;
        case 2: w.in.enabled = !w.in.enabled; break;
        case 3: w.pv = random() % 6000; break;
        case 4: w.takes_writes = !w.takes_writes; break;
        case 5: if (w.topup->state() == T::RUNNING) w.minutes = 0; break;
        case 6: w.in.blocked = random() % 3 ? nullptr : "a test"; break;
        default: break;
      }
      const int steps = random() % 1200;
      for (int i = 0; i < steps; i++) w.step();
    }
    CHECK(w.starts <= 1 && w.minutes == 0);
    // The one gap: an 18kPV that takes the switch but not the time has the factory's 60 minutes.
    if (xp) CHECK(!w.late);
  }
}

static void replay(const char *path, float soc) {
  FILE *file = fopen(path, "r");
  std::vector<std::array<float, 3>> rows;
  std::array<float, 3> r;
  while (fscanf(file, "%f %f %f", &r[0], &r[1], &r[2]) == 3) rows.push_back(r);
  fclose(file);
  for (float part : {1.0f, 0.3f, 0.1f, 0.0f}) {
    context = "replay";
    World w(9); w.soc = soc;
    size_t i = 0;
    w.sun = [&] { while (i + 1 < rows.size() && rows[i + 1][0] <= w.second) i++; w.pv = rows[i][1] * part; w.load = rows[i][2]; };
    w.until(17, 5);
    printf("\nPV at %.0f %%, from %.0f %% at 9:00: %.0f %% at 17:05\n", part * 100, soc, w.soc);
    for (auto &s : w.said) printf("  %s\n", s.c_str());
    CHECK(w.minutes == 0);
  }
}

int main(int argc, char **argv) {
  windows();
  for (bool which : {false, true}) {
    xp = which;
    scenarios();
    anything();
  }
  printf("OK: %ld checks\n", checks);
  if (argc > 2) replay(argv[1], atof(argv[2]));
}
"""


def main():
    args = []
    with tempfile.TemporaryDirectory() as tmp:
        if len(sys.argv) > 1:
            rows = json.loads(pathlib.Path(sys.argv[1]).read_text())
            rows = rows["rows"] if isinstance(rows, dict) else rows
            points = []
            for r in rows:
                hour, minute, second = map(int, r["time"].split()[1].split(":"))
                pv = sum(float(r.get(k) or 0) for k in ("ppv1", "ppv2", "ppv3"))
                points.append((hour * 3600 + minute * 60 + second, pv, float(r.get("pLoad") or 0)))
            day = pathlib.Path(tmp, "day.txt")
            day.write_text("".join("%d %g %g\n" % p for p in sorted(points)))
            args = [day, sys.argv[2] if len(sys.argv) > 2 else "40"]
        source, program = pathlib.Path(tmp, "test.cpp"), pathlib.Path(tmp, "test")
        source.write_text(CODE.replace("HEADER", str(HEADER)))
        build = ["g++", "-std=c++20", "-O2", "-Wall", "-Wextra", "-Werror", "-fsanitize=undefined,address", "-o", program, source]
        return subprocess.run(build).returncode or subprocess.run([program, *args]).returncode


sys.exit(main())
