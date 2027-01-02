#pragma once
// The firmware update itself: the prepared file, the checks on it and on the inverter, and the sending.  Nothing in here
// needs ESPHome, so tools/test_updater.py builds it on a computer and tries it against a simulated inverter.
//
// The protocol is EG4's own, on the same RS485 port and at the same speed as Modbus: 0x21 starts, 0x22 is one packet and 0x23
// says that was all.  The inverter's ARM keeps the file aside meanwhile.  Only after 0x23 does it install it, or pass it on to
// the DSP.  See lxp-firmware/docs/43-firmware-update-bootloader.md.
//
// A battery's file goes the same way.  The inverter then passes it on over CAN, to the battery that it's connected to.  It keeps no
// check on what kind of battery that is, so we ask the battery first (check_battery).

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <functional>
#include <string>
#include <vector>

namespace lxp_update {

// ---- What each model takes ----
enum Core : uint8_t { ARM = 0, DSP = 1, BATTERY = 2 };

/// One kind of file.  Addresses are the wire's: bytes for the ARM, 16-bit words for the DSP.  update.js has the same table.
/// A battery's file has no addresses, so they count from its start, and `from` is the first ARM version that takes it.
struct Layout {
  const char *model;
  Core core;
  const char *tag;     // in the 0x21 frame, and in the file at both marks
  const char *family;  // as in HR 7-8.  For the 18kPV's DSP the case of its first letter tells the chip, in the tag too
  uint32_t first, end;
  uint32_t split;  // a packet never crosses this (0: none).  Between the DSP's bootloader and its App on the XPs
  uint32_t marks[2];
  uint8_t from, to;  // the ARM versions that belong to this layout
  // The maker's HEX files always leave something out.  One without gaps came from a .bin, which has them filled with zeros, and those
  // could overwrite something that the inverter keeps there.
  bool gaps = false;
};

static constexpr Layout LAYOUTS[] = {
    {"12000xp", ARM, "SNEC", "ceaa", 0x08005000, 0x0807F800, 0, {0x08005800, 0x0807F7FC}, 0x00, 0xFF},
    {"12000xp", DSP, "EDSN", "ceaa", 0x80000, 0xA0000, 0x90000, {0x81FFC, 0x9FFFC}, 0x00, 0xFF},
    {"6000xp", ARM, "SNCC", "ccaa", 0x08005000, 0x0803F800, 0, {0x08005800, 0x0803F7FC}, 0x00, 0xFF},
    {"6000xp", DSP, "CDSN", "ccaa", 0x3E8000, 0x3F7FF8, 0x3F0000, {0x3F7F7C, 0x3F7F7C}, 0x00, 0xFF},
    // From 0x1E the App is at another place, and going there takes a new bootloader first.  0xCC is a unit halfway.
    {"18kpv", ARM, "EAA1", "FAAB", 0x0800C800, 0x0803F800, 0, {0x0800D000, 0x0803F7FC}, 0x01, 0x1C},
    {"18kpv", ARM, "EAA1", "FAAB", 0x08010000, 0x0807C000, 0, {0x0803F7FC, 0x0807BFFC}, 0x1E, 0xCB, true},
    {"18kpv", DSP, "A2EA", "FAAB", 0x80000, 0xC0000, 0, {0xBFFFE, 0xBFFFE}, 0x00, 0xFF},
    {"18kpv", DSP, "a2ea", "fAAB", 0x80000, 0xC0000, 0, {0xBFFFE, 0xBFFFE}, 0x00, 0xFF},
    {"xr60", ARM, "FCA1", "FCAA", 0x0800C800, 0x0807F800, 0, {0x0800D000, 0x0807F7FC}, 0x00, 0xFF, true},
    {"xr60", DSP, "A2FC", "FCAA", 0x80000, 0xC0000, 0, {0xBFFFE, 0xBFFFE}, 0x00, 0xFF},
    {"gridboss", ARM, "IAA1", "IAAB", 0x0800C800, 0x0803F800, 0, {0x0800D000, 0x0803F7FC}, 0x00, 0xFF},
    // The end is the 96 KB that some of the batteries erase for a new file.  Their mark is somewhere from the first to the second
    // place.  The XR 60's battery is of another kind.
    {"12000xp", BATTERY, "atez", "ceaa", 0, 0x18000, 0, {0x2000, 0x2008}, 0x06, 0xFF},
    {"6000xp", BATTERY, "atez", "ccaa", 0, 0x18000, 0, {0x2000, 0x2008}, 0x14, 0xFF},
    {"18kpv", BATTERY, "atez", "FAAB", 0, 0x18000, 0, {0x2000, 0x2008}, 0x17, 0xFF},
};

/// A DSP from `dsp` on stays in standby with an ARM older than `arm` (lxp-firmware/docs/changelog).  Newest first.
struct Pair {
  const char *model;
  uint8_t dsp, arm;
};
static constexpr Pair PAIRS[] = {
    {"12000xp", 0x09, 0x07}, {"12000xp", 0x07, 0x05}, {"6000xp", 0x14, 0x14}, {"6000xp", 0x12, 0x12},
};

// ---- The prepared file ----
// The page makes this from the vendor's file: a header, then one slot of the same size for each packet.
static constexpr size_t BLOCK = 768;  // the most that one packet may hold

struct Header {
  char magic[4];  // "LXPU"
  uint8_t format;
  Core core;
  uint8_t version;  // of the firmware in the file.  For a battery the number after the T, as in Z02T19
  uint8_t battery;  // which kind of battery: the number after the Z, and LARGE.  0 for the inverter's own files
  char tag[4];
  uint32_t count;     // packets
  // CRC-32 of all the slots, without their own CRCs: with them, it would be the same for any two files of one size.  The inverter
  // compares it between 0x21 and 0x23, and goes on with a half-sent file if it's the same.
  uint32_t checksum;
  uint32_t crc;  // CRC-32 of the header up to here
};
static_assert(sizeof(Header) == 24);
static constexpr uint8_t LARGE = 0x80;             // 280 or 314 Ah, and not 100
static constexpr uint16_t LARGE_CAPACITY_AH = 200;  // from here on

struct Slot {
  uint32_t address;
  uint8_t data[BLOCK];
  uint16_t size;
  uint16_t reserved;
  uint32_t crc;  // CRC-32 of the packet's number (4 bytes) and the slot up to here
};
static_assert(sizeof(Slot) == 780);

/// Where the prepared file is kept.
class Storage {
 public:
  virtual ~Storage() = default;
  virtual size_t size() = 0;
  virtual bool read(size_t at, void *to, size_t size) = 0;
};

inline uint32_t crc32(const void *data, size_t size, uint32_t crc = 0) {
  crc = ~crc;
  for (const auto *p = static_cast<const uint8_t *>(data); size-- != 0; p++) {
    crc ^= *p;
    for (int bit = 0; bit < 8; bit++)
      crc = crc >> 1 ^ (crc & 1 ? 0xEDB88320 : 0);
  }
  return ~crc;
}

inline uint16_t crc16(const uint8_t *data, size_t size) {
  uint16_t crc = 0xFFFF;
  while (size-- != 0) {
    crc ^= *data++;
    for (int bit = 0; bit < 8; bit++)
      crc = crc >> 1 ^ (crc & 1 ? 0xA001 : 0);
  }
  return crc;
}

inline bool read_slot(Storage &storage, uint32_t number, Slot &slot) {
  return storage.read(sizeof(Header) + (number - 1) * sizeof(Slot), &slot, sizeof(slot)) &&
         slot.crc == crc32(&slot, offsetof(Slot, crc), crc32(&number, sizeof(number)));
}

/// The first packet of a battery's file: where its App starts tells which of the two kinds it is.
inline bool starts_like_battery(const Header &header, const Slot &slot) {
  uint32_t stack, entry;
  memcpy(&stack, slot.data, 4);
  memcpy(&entry, slot.data + 4, 4);
  const uint8_t series = header.battery & ~LARGE;
  return stack >> 18 == 0x20000000 >> 18 && (entry & 1) != 0 && ((series == 2 && entry >> 16 == 2) || (series == 3 && entry >> 16 == 1));
}

/// Everything about the file that can be told without the inverter.  nullptr if it's fine, or what's wrong with it.  The page
/// has checked all this too: this is so that nothing else than a file for this model can ever be sent.
inline const char *check_file(Storage &storage, const char *model, Header &header, const Layout *&layout, Slot &slot,
                              const std::function<void()> &pause = nullptr) {
  layout = nullptr;
  if (!storage.read(0, &header, sizeof(header)) || memcmp(header.magic, "LXPU", 4) != 0 || header.format != 1 ||
      header.crc != crc32(&header, offsetof(Header, crc)))
    return "there is no complete file";
  if (header.version == 0 || header.count == 0 || header.count > 0xFFFF ||
      sizeof(Header) + header.count * sizeof(Slot) > storage.size())
    return "the file is damaged";
  if (!read_slot(storage, 1, slot))
    return "the file is damaged";
  for (const Layout &one : LAYOUTS) {
    if (strcmp(one.model, model) == 0 && one.core == header.core && memcmp(one.tag, header.tag, 4) == 0 &&
        slot.address == one.first)
      layout = &one;
  }
  if (layout == nullptr)
    return "the file is for another model";
  const uint32_t unit = header.core == DSP ? 2 : 1;
  const bool battery = header.core == BATTERY;
  if (battery ? !starts_like_battery(header, slot) : header.battery != 0)
    return "the file doesn't start like battery firmware";
  bool marked[2] = {};
  uint32_t next = layout->first, checksum = 0;
  for (uint32_t number = 1; number <= header.count; number++) {
    if (!read_slot(storage, number, slot))
      return "the file is damaged";
    checksum = crc32(&slot, offsetof(Slot, crc), checksum);
    const uint32_t end = slot.address + slot.size / unit;
    if (slot.size == 0 || slot.size > BLOCK || slot.size % 16 != 0 || slot.address < next || end > layout->end ||
        (layout->split != 0 && slot.address < layout->split && end > layout->split))
      return "the file has addresses that don't belong to this model";
    // The inverter puts a battery's packets one after the other, whatever their address.
    if (battery && (slot.address != next || (number < header.count && slot.size != BLOCK)))
      return "the file has a gap";
    next = end;
    if (battery) {
      for (uint32_t mark = layout->marks[0]; mark <= layout->marks[1]; mark++) {
        if (mark >= slot.address && mark + 4 <= end && memcmp(slot.data + mark - slot.address, "zeta", 4) == 0)
          marked[0] = marked[1] = true;
      }
      continue;
    }
    for (int i = 0; i < 2; i++) {
      const uint32_t mark = layout->marks[i];
      if (mark >= slot.address && mark + 4 / unit <= end)
        marked[i] = memcmp(slot.data + (mark - slot.address) * unit, layout->tag, 4) == 0;
    }
    if (pause && number % 16 == 0)
      pause();
  }
  if (checksum != header.checksum)
    return "the file is damaged";
  if (!marked[0] || !marked[1])
    return "the file doesn't have this model's marks";
  if (layout->gaps && header.count >= (layout->end - layout->first + BLOCK - 1) / BLOCK)
    return "the file has its gaps filled, which could overwrite memory that it should leave alone";
  if (header.core == ARM && (header.version < layout->from || header.version > layout->to))
    return "the file's version doesn't belong to where it goes in memory";
  return nullptr;
}

// ---- The inverter ----
struct Inverter {
  uint8_t serial[10];
  char family[5];
  uint8_t arm, dsp;
  bool gridboss_on;  // HR 226 bit 10, only read where it matters
};

/// The first battery, which is the one on the inverter's CAN port, as it describes itself.  All 0 if it doesn't.
struct Pack {
  uint16_t version;   // Z in the high byte, T in the low one
  uint16_t capacity;  // Ah
};

/// Whether this file may go to this battery: nullptr, or why not.
inline const char *check_battery(const Header &header, const Pack &pack) {
  if (pack.version == 0 || pack.capacity == 0)
    return "the battery doesn't say which version it has, so we can't tell whether the file is for it";
  if (pack.version >> 8 != (header.battery & ~LARGE))
    return "the file is for another kind of battery than the one that is connected";
  if ((pack.capacity >= LARGE_CAPACITY_AH) != ((header.battery & LARGE) != 0))
    return "the file is for a battery of another size than the one that is connected";
  if (header.version < (pack.version & 0xFF))
    return "the file is older than what the battery has";
  return nullptr;
}

/// Whether this file may go to this inverter: nullptr, or why not.  update.js has the same rules, in more words.
inline const char *check_inverter(const Layout &layout, uint8_t version, const Inverter &now) {
  char family[5];
  memcpy(family, now.family, 5);
  // The same firmware, with another first letter (lxp-firmware/docs/wiring/ARM-UART5-dongle/topics/identity.md).
  if (strcmp(layout.model, "18kpv") == 0 && strcmp(family + 1, "AAB") == 0 && (family[0] == 'E' || family[0] == 'e'))
    family[0]++;
  bool same = true;
  for (int i = 0; i < 4; i++)
    same = same && toupper(family[i]) == toupper(layout.family[i]);
  if (!same)
    return "the inverter is another model than the file is for";
  if (layout.core == BATTERY)
    return now.arm < layout.from ? "the inverter's ARM version is too old to update an EG4 battery" : nullptr;
  if (strcmp(layout.model, "18kpv") == 0) {
    if (layout.core == DSP && family[0] != layout.family[0])
      return "the file is for the other of the two DSP chips";
    if (layout.core == ARM && (now.arm < layout.from || now.arm > layout.to))
      return "this step needs the maker's own app, which changes the bootloader first";
    if (now.gridboss_on && (now.arm < 0x1D || now.dsp < 0x1D))
      return "with this firmware and a GridBOSS, use the maker's own app";
  }
  // 0 is a DSP that waits in its bootloader after an update was cut off.  Sending the file again is what helps.
  if (version < (layout.core == ARM ? now.arm : now.dsp))
    return "the file is older than what the inverter has";
  if (layout.core == DSP) {
    for (const Pair &pair : PAIRS) {
      if (strcmp(pair.model, layout.model) == 0 && version >= pair.dsp) {
        if (now.arm < pair.arm)
          return "this DSP version needs a newer ARM version first, or the inverter stays in standby";
        break;
      }
    }
  }
  return nullptr;
}

// ---- Sending ----
enum class Phase : uint8_t { IDLE, WAITING, CHECKING, STARTING, SENDING, COMMITTING, INSTALLING, DONE, UNCONFIRMED, FAILED, STOPPED };

struct Progress {
  Phase phase{Phase::IDLE};
  uint32_t packet{0}, count{0};
  uint32_t repeats{0};  // packets sent more than once
  int installed{-1};    // percent, where the inverter says so
  bool committed{false};
  Core core{ARM};
  uint8_t version{0};        // the file's
  uint32_t checksum{0};
  uint8_t before[2]{};       // the inverter's ARM and DSP, before and now
  uint8_t now[2]{};
  Pack pack_before{}, pack_now{};
  bool delivered{false};     // the inverter says that the battery has all of its file
  const char *why{nullptr};  // for FAILED
};

/// The serial port, and time.  Only used by the sender's own task.
class Port {
 public:
  virtual ~Port() = default;
  virtual void write(const uint8_t *data, size_t size) = 0;  // returns when all has been sent
  virtual size_t read(uint8_t *to, size_t size) = 0;         // what there is, without waiting
  virtual uint32_t now() = 0;                                // ms
  virtual void sleep(uint32_t ms) = 0;
};

class Sender {
 public:
  Sender(Port &port, Storage &storage, const char *model, uint8_t address)
      : port_(port), storage_(storage), model_(model), address_(address) {}

  std::function<void(const Progress &)> report;
  /// Asked before every packet, and last before 0x23.  After that, stopping would do nothing.
  std::function<bool()> stop;
  /// The checksum of a battery's file that was sent before, without the battery ever saying that it runs it.  That one may go again
  /// to a battery that says nothing any more: it may be waiting for it.
  uint32_t unfinished{0};

  /// From the first check until the inverter runs the new version, or something went wrong.
  void run() {
    this->p_ = {};
    this->p_.phase = Phase::CHECKING;
    this->tell_();
    Header &header = this->header_;
    const char *why = check_file(this->storage_, this->model_, header, this->layout_, this->slot_, [this]() { this->port_.sleep(1); });
    if (why == nullptr) {
      this->p_.core = header.core;
      this->p_.version = header.version;
      this->p_.checksum = header.checksum;
      this->p_.count = header.count;
      why = this->identify_() ? check_inverter(*this->layout_, header.version, this->inverter_) : "the inverter doesn't answer";
      if (why == nullptr && header.core == BATTERY)
        why = this->find_battery_();
      if (why == nullptr)
        why = this->transfer_();
      if (why == nullptr && header.core == BATTERY)
        why = this->watch_battery_();
    }
    if (why != nullptr) {
      this->p_.phase = why == STOPPED_ ? Phase::STOPPED : Phase::FAILED;
      this->p_.why = why;
    } else if (this->p_.core != BATTERY) {
      this->watch_();
    }
    this->tell_();
  }

  static constexpr uint32_t INSTALL_LIMIT_MS = 25 * 60 * 1000;
  // After the battery has its file.  The inverter asks it for its version once a minute.
  static constexpr uint32_t RESTART_LIMIT_MS = 10 * 60 * 1000;

 protected:
  static constexpr const char *STOPPED_ = "stopped";
  static constexpr int STARTS = 6;           // 0x21 without a good answer
  static constexpr int TRIES = 10;           // of one packet, as in the maker's app
  static constexpr int SILENT = 3;           // packets without an answer before asking with 0x21 where we were
  static constexpr int INTERRUPTIONS = 5;    // of those, in all
  // After 0x21 the inverter answers at once, and then erases the memory for the file.  Meanwhile it's silent: 12 s in emulation, and
  // a real chip can be slower.  Another 0x21 would make it start over, so the first packet after one just gets more tries.
  static constexpr int FIRST_TRIES = 24;

  void tell_() {
    if (this->report)
      this->report(this->p_);
  }

  // Waits for a frame that `length` accepts at its start (it returns the size, or 0) and whose CRC is right.  Anything else on the
  // line is skipped, such as an echo of what we sent.
  template<typename F> bool receive_(uint32_t wait, uint8_t *frame, size_t max, F &&length) {
    this->in_.clear();
    uint8_t chunk[64];
    for (const uint32_t start = this->port_.now(); this->port_.now() - start < wait;) {
      const size_t got = this->port_.read(chunk, sizeof(chunk));
      if (got == 0) {
        this->port_.sleep(2);
        continue;
      }
      this->in_.insert(this->in_.end(), chunk, chunk + got);
      size_t keep = this->in_.size();
      for (size_t at = 0; at + 4 <= this->in_.size(); at++) {
        const size_t size = length(this->in_.data() + at);
        if (size == 0 || size > max)
          continue;
        if (at + size > this->in_.size()) {
          keep = std::min(keep, at);
          continue;
        }
        const uint16_t crc = this->in_[at + size - 2] | this->in_[at + size - 1] << 8;
        if (crc16(this->in_.data() + at, size - 2) == crc) {
          memcpy(frame, this->in_.data() + at, size);
          return true;
        }
      }
      if (this->in_.size() > 1200)  // only noise
        this->in_.erase(this->in_.begin(), this->in_.begin() + std::min<size_t>(keep, this->in_.size() - 16));
    }
    return false;
  }

  void send_(std::vector<uint8_t> &frame) {
    const uint16_t crc = crc16(frame.data(), frame.size());
    frame.push_back(crc & 0xFF);
    frame.push_back(crc >> 8);
    // The inverter takes a pause for the end of a frame.
    this->port_.sleep(20);
    uint8_t old[64];
    while (this->port_.read(old, sizeof(old)) != 0) {
    }
    this->port_.write(frame.data(), frame.size());
  }

  /// Ordinary Modbus: function 3 or 4.
  bool read_(uint8_t function, uint16_t start, uint16_t count, uint16_t *words, int tries = 5) {
    while (tries-- > 0) {
      this->frame_ = {this->address_,          function,
                      uint8_t(start >> 8),     uint8_t(start & 0xFF),
                      uint8_t(count >> 8),     uint8_t(count & 0xFF)};
      this->send_(this->frame_);
      uint8_t reply[64];
      if (this->receive_(1500, reply, sizeof(reply), [&](const uint8_t *at) -> size_t {
            return at[0] == this->address_ && at[1] == function && at[2] == count * 2 ? count * 2 + 5 : 0;
          })) {
        for (int i = 0; i < count; i++)
          words[i] = reply[3 + 2 * i] << 8 | reply[4 + 2 * i];
        return true;
      }
    }
    return false;
  }

  bool identify_(int tries = 5) {
    uint16_t words[9];  // HR 2-10
    if (!this->read_(3, 2, 9, words, tries))
      return false;
    for (int i = 0; i < 5; i++) {
      this->inverter_.serial[2 * i] = words[i] & 0xFF;
      this->inverter_.serial[2 * i + 1] = words[i] >> 8;
    }
    for (int i = 0; i < 2; i++) {
      this->inverter_.family[2 * i] = words[5 + i] & 0xFF;
      this->inverter_.family[2 * i + 1] = words[5 + i] >> 8;
    }
    this->inverter_.family[4] = 0;
    this->inverter_.arm = words[7] >> 8;
    this->inverter_.dsp = words[8] & 0xFF;
    this->p_.now[0] = this->inverter_.arm;
    this->p_.now[1] = this->inverter_.dsp;
    if (this->p_.phase == Phase::CHECKING) {
      memcpy(this->p_.before, this->p_.now, 2);
      this->inverter_.gridboss_on = false;
      if (strcmp(this->model_, "18kpv") == 0 && (this->inverter_.arm < 0x1D || this->inverter_.dsp < 0x1D)) {
        uint16_t word = 0;
        // A version that doesn't have the register doesn't have the switch.
        this->inverter_.gridboss_on = this->read_(3, 226, 1, &word, 2) && (word & 1 << 10) != 0;
      }
    }
    return true;
  }

  /// The registers show up to four batteries at a time, and reading them can turn to the next four or to an empty page.
  bool read_pack_(Pack &pack, int tries) {
    while (tries-- > 0) {
      uint16_t words[27];  // IR 5000-5026: voltage at 8, and the battery's number, from 0, in the last one's high byte
      if (this->read_(4, 5000, 27, words, 1) && words[8] != 0 && words[18] != 0 && words[26] >> 8 == 0) {
        pack = {words[18], words[3]};
        return true;
      }
      this->port_.sleep(300);
    }
    return false;
  }

  const char *find_battery_() {
    const char *why = nullptr;
    // For one reading, the first battery can show the capacity of all of them together.
    for (int i = 0; i < 3; i++) {
      Pack pack{};
      this->read_pack_(pack, 12);
      this->p_.pack_before = this->p_.pack_now = pack;
      why = check_battery(this->header_, pack);
      if (why == nullptr || (pack.version == 0 && this->header_.checksum == this->unfinished))
        return nullptr;
      this->port_.sleep(1000);
    }
    return why;
  }

  /// One of the three update frames.  -1 without an answer, or its status byte, with the packet number in `number`.
  int ask_(uint8_t function, const uint8_t *body, size_t size, uint32_t wait, uint16_t &number, int expected = -1) {
    this->frame_.assign({0, function});
    this->frame_.insert(this->frame_.end(), this->inverter_.serial, this->inverter_.serial + 10);
    this->frame_.insert(this->frame_.end(), body, body + size);
    this->send_(this->frame_);
    uint8_t reply[17];
    if (!this->receive_(wait, reply, sizeof(reply), [&](const uint8_t *at) -> size_t {
          return at[0] == 0 && at[1] == function ? sizeof(reply) : 0;
        }))
      return -1;
    number = reply[13] | reply[14] << 8;
    // A late answer to the packet before.  This one gets its own, or it's sent again.
    if (expected >= 0 && reply[12] == 1 && number != expected)
      return -1;
    return reply[12];
  }

  static void put_(std::vector<uint8_t> &to, uint32_t value, int bytes) {
    for (; bytes-- > 0; value >>= 8)
      to.push_back(value & 0xFF);
  }

  /// 0x21.  Where to start: 1, or further on if the inverter still has the first part of this same file.  0 if it doesn't work.
  uint32_t start_() {
    this->p_.phase = Phase::STARTING;
    this->tell_();
    std::vector<uint8_t> body(this->header_.tag, this->header_.tag + 4);
    put_(body, this->header_.count, 2);
    put_(body, this->header_.checksum, 4);
    for (int i = 0; i < STARTS; i++) {
      if (this->stop && this->stop())
        return 0;
      uint16_t number = 0;
      const int status = this->ask_(0x21, body.data(), body.size(), 15000, number);
      // 0x41 is the same as 1, on the ones with more memory.
      if (status == 1 || status == 0x41)
        return number >= 1 && number <= this->header_.count + 1 ? number : 1;
      this->refused_ = status >= 0;
      this->port_.sleep(2000);
    }
    return 0;
  }

  const char *transfer_() {
    const char *no_start = "the inverter doesn't start an update";
    this->refused_ = false;
    uint32_t number = this->start_(), sent = 0;
    int tries = 0, silent = 0, interruptions = 0;
    bool erasing = true;
    std::vector<uint8_t> body;
    while (true) {
      if (this->stop && this->stop())
        return STOPPED_;
      if (number == 0)
        return !this->refused_                  ? no_start
               : this->p_.core == BATTERY ? "the inverter doesn't take a file for the battery that is connected or set in its battery settings"
                                          : "the inverter refuses to start with this file";
      this->p_.phase = Phase::SENDING;
      this->p_.packet = number - 1;
      this->tell_();
      if (number > this->header_.count)
        break;
      // Read and checked again each time, as an update of this device over the network writes to the same place.
      if (!read_slot(this->storage_, number, this->slot_))
        return "the stored file has changed: nothing was installed";
      body.clear();
      put_(body, number, 2);
      body.push_back(this->kind_());
      put_(body, this->slot_.size + 4, 2);
      put_(body, this->slot_.address, 4);
      body.insert(body.end(), this->slot_.data, this->slot_.data + this->slot_.size);
      uint16_t answered = 0;
      const int status = this->ask_(0x22, body.data(), body.size(), 5000, answered, number);
      // The 18kPV, from ARM 25 on, refuses a packet that it already has, and says which one it wants next.  So when the answer to
      // the first try got lost, this is the good answer to the second.
      const bool has_it = status == 0 && sent == number && answered == number + 1;
      sent = number;
      if (status == 1 || has_it) {
        number++;
        tries = silent = 0;
        erasing = false;
        continue;
      }
      if (erasing && status < 0) {
        if (++silent < FIRST_TRIES)
          continue;
        return "the inverter stopped answering: nothing was installed";
      }
      this->p_.repeats++;
      if (++tries >= TRIES)
        return status < 0 ? "the inverter stopped answering: nothing was installed" : "the inverter refused a packet: nothing was installed";
      if (status >= 0) {
        silent = 0;
        this->port_.sleep(500);
      } else if (++silent >= SILENT) {
        // It may have restarted, and forgotten what it had.  Some versions wouldn't notice the gap, so never just go on.
        if (++interruptions > INTERRUPTIONS)
          return "the inverter stopped answering: nothing was installed";
        silent = 0;
        const uint32_t before = number;
        number = this->start_();
        erasing = true;
        if (number > before + 1)  // it can't have more than we sent
          return "the inverter is taking another update";
        if (number != before)
          tries = 0;
      }
    }
    this->p_.phase = Phase::COMMITTING;
    this->tell_();
    if (this->stop && this->stop())
      return STOPPED_;
    body.assign({this->kind_()});
    put_(body, this->header_.count, 2);
    put_(body, this->header_.checksum, 4);
    uint16_t answered = 0;
    // Only once.  Without an answer it may well be installing.
    const int status = this->ask_(0x23, body.data(), body.size(), 20000, answered);
    if (status >= 0 && status != 1)
      return "the inverter checked the file and refused it: nothing was installed";
    this->p_.committed = status == 1;
    return nullptr;
  }

  /// The inverter goes by a packet's address (2), or puts them one after the other (1).  It only counts a battery's bytes with 1.
  uint8_t kind_() const { return this->header_.core == BATTERY ? 1 : 2; }

  /// For some 14 s after it gave up, the inverter would take the same file again but not pass it on.  So only say it after that.
  const char *battery_failed_() {
    this->port_.sleep(25000);
    return "the battery didn't take the whole file from the inverter";
  }

  // After 0x23 the inverter passes the file on to the battery, in about 3 minutes.  If the battery goes silent it starts over twice.
  const char *watch_battery_() {
    static constexpr uint32_t BEGIN_LIMIT_MS = 2 * 60 * 1000;
    this->p_.phase = Phase::INSTALLING;
    this->tell_();
    const bool kpv = strcmp(this->model_, "18kpv") == 0;
    bool begun = false, over = false;
    const uint32_t start = this->port_.now();
    while (!over && this->port_.now() - start < INSTALL_LIMIT_MS) {
      this->port_.sleep(2000);
      uint16_t word = 0;
      if (!this->read_(4, kpv ? 105 : 213, 1, &word, 1))
        continue;
      if (kpv) {
        // 0 nothing, 1 under way, 2 done, 3 failed.  2 and 3 can be left from an earlier one.
        const int state = word & 3;
        begun = begun || state == 1;
        over = begun && state != 1;
        this->p_.committed = this->p_.committed || begun;
        this->p_.delivered = over && state == 2;
        if (over && state == 3)
          return this->battery_failed_();
      } else {
        // Bit 15 while there is an update, the target (4 is the battery) in bits 0-3, and the stage in bits 4-7: 3 while it's passed on.
        const bool ours = (word & 0x800F) == 0x8004;
        if (ours && (word >> 4 & 0xF) == 3) {
          begun = true;
          this->p_.installed = word >> 8 & 0x7F;
        } else if (begun) {
          // Right after it, for some 10 s, this has the stage 2 and how far it got.  Missing that, we don't know.
          over = true;
          if (ours) {
            this->p_.delivered = (word >> 8 & 0x7F) >= 100;
            if (!this->p_.delivered)
              return this->battery_failed_();
          }
        }
      }
      if (begun)
        this->p_.committed = true;  // also without an answer to 0x23
      else if (this->port_.now() - start > BEGIN_LIMIT_MS)
        break;
      this->tell_();
    }
    this->p_.installed = -1;
    this->tell_();
    const uint16_t target = (this->header_.battery & ~LARGE) << 8 | this->header_.version;
    if (this->p_.delivered && this->p_.pack_before.version == target) {
      this->p_.phase = Phase::DONE;  // the same version again: there is no more to see
      return nullptr;
    }
    for (const uint32_t since = this->port_.now(); this->port_.now() - since < RESTART_LIMIT_MS;) {
      this->port_.sleep(5000);
      Pack pack;
      if (!this->read_pack_(pack, 1))
        continue;
      this->p_.pack_now = pack;
      this->tell_();
      if (pack.version == target && this->p_.pack_before.version != target) {
        this->p_.phase = Phase::DONE;
        return nullptr;
      }
    }
    this->p_.phase = Phase::UNCONFIRMED;
    return nullptr;
  }

  // After 0x23 the inverter is on its own.  Only reads from here on, and few of them.
  void watch_() {
    this->p_.phase = Phase::INSTALLING;
    this->tell_();
    const bool dsp = this->p_.core == DSP;
    // The 18kPV and XR 60 don't have it.
    const bool has_progress = strcmp(this->model_, "18kpv") != 0 && strcmp(this->model_, "xr60") != 0;
    const uint8_t old = this->p_.before[dsp];
    bool busy = false, was_busy = false;
    int good = 0;
    for (const uint32_t start = this->port_.now(); this->port_.now() - start < INSTALL_LIMIT_MS;) {
      this->port_.sleep(5000);
      if (!this->identify_(1)) {
        // Restarting.
        was_busy = true;
        good = 0;
        this->tell_();
        continue;
      }
      if (has_progress) {
        uint16_t word = 0;
        busy = this->read_(4, 213, 1, &word, 1) && (word & 0x8000) != 0;
        this->p_.installed = busy ? word >> 8 & 0x7F : -1;
      }
      const uint8_t version = this->p_.now[dsp];
      if (busy || (dsp && version == 0))
        was_busy = true;
      // The same version again only shows by what happened in between.
      good = !busy && version == this->p_.version && (version != old || was_busy) ? good + 1 : 0;
      this->tell_();
      if (good >= 4) {
        this->p_.phase = Phase::DONE;
        return;
      }
    }
    this->p_.phase = Phase::UNCONFIRMED;
  }

  Port &port_;
  Storage &storage_;
  const char *model_;
  uint8_t address_;
  Header header_{};
  Slot slot_{};
  const Layout *layout_{nullptr};
  Inverter inverter_{};
  Progress p_;
  bool refused_{false};
  std::vector<uint8_t> frame_, in_;
};

}  // namespace lxp_update
