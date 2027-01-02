// update_core.h as a library for Python: tools/test_updater.py builds it.
#include "../common/components/lxp_updater/update_core.h"

using namespace lxp_update;

extern "C" {
struct Calls {
  void (*write)(const uint8_t *data, size_t size);
  size_t (*read)(uint8_t *to, size_t size);
  uint32_t (*now)();
  void (*sleep)(uint32_t ms);
  void (*report)(int phase, uint32_t packet, uint32_t count, int committed, uint32_t repeats);
  int (*stop)();
};
struct Result {
  int phase, committed;
  uint32_t repeats;
  uint8_t before[2], now[2];
  const char *why;
  uint16_t pack_before, pack_now;
  int delivered;
};
}

namespace {
struct Memory : Storage {
  const uint8_t *data;
  size_t length;
  size_t size() override { return this->length; }
  bool read(size_t at, void *to, size_t size) override {
    if (at + size > this->length)
      return false;
    memcpy(to, this->data + at, size);
    return true;
  }
};
struct Wire : Port {
  Calls calls;
  void write(const uint8_t *data, size_t size) override { this->calls.write(data, size); }
  size_t read(uint8_t *to, size_t size) override { return this->calls.read(to, size); }
  uint32_t now() override { return this->calls.now(); }
  void sleep(uint32_t ms) override { this->calls.sleep(ms); }
};
}  // namespace

extern "C" {
const char *host_check_file(const uint8_t *data, size_t size, const char *model) {
  Memory memory;
  memory.data = data;
  memory.length = size;
  Header header;
  Slot slot;
  const Layout *layout;
  return check_file(memory, model, header, layout, slot);
}

/// layout: its place in LAYOUTS.
const char *host_check_inverter(int layout, int version, const char *family, int arm, int dsp, int gridboss) {
  Inverter now{};
  memcpy(now.family, family, 4);
  now.arm = arm;
  now.dsp = dsp;
  now.gridboss_on = gridboss != 0;
  return check_inverter(LAYOUTS[layout], version, now);
}

void host_run(const uint8_t *data, size_t size, const char *model, int address, Calls calls, Result *result, uint32_t unfinished) {
  Memory memory;
  memory.data = data;
  memory.length = size;
  Wire wire;
  wire.calls = calls;
  Sender sender(wire, memory, model, address);
  sender.unfinished = unfinished;
  Progress last;
  sender.report = [&](const Progress &p) {
    last = p;
    calls.report((int) p.phase, p.packet, p.count, p.committed, p.repeats);
  };
  sender.stop = [&]() { return calls.stop() != 0; };
  sender.run();
  *result = {(int) last.phase, last.committed, last.repeats, {last.before[0], last.before[1]}, {last.now[0], last.now[1]}, last.why,
             last.pack_before.version, last.pack_now.version, last.delivered};
}
}
