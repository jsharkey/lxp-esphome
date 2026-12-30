#pragma once
// The logic behind experimental_prepeak_topup.yaml, the same for every model: when solar won't fill the battery by a deadline
// that the owner set, start one quick charge from the grid, as late as possible.  Nothing here knows the model or needs
// ESPHome, so tools/test_prepeak_topup.py can run it against pretend inverters.  What differs by model is in
// experimental_prepeak_topup_18kpv.yaml and experimental_prepeak_topup_xp.yaml.  Keep it that way: no model checks here.
//
// The deadline is a marker: a window that starts when it ends, such as 17:00 to 17:00.  To the inverter that is no window.
//
// The rules that keep it safe:
// - It writes only the minutes of a quick charge.  They never go past the deadline, and the inverter counts them down by
//   itself, so the charge ends even if the dongle dies.
// - A quick charge that it didn't start, or that someone changed since, isn't touched.
// - At most one per deadline.  Which one it was is in flash, so a reboot doesn't start another.

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <string>

namespace lxp {

/// A daily time window as its two registers have it: the hour in the low byte, the minute in the high byte.
struct DailyWindow {
  uint16_t start;
  uint16_t end;

  static int minute_of(uint16_t word) {
    const int hour = word & 0xFF, minute = word >> 8;
    return hour > 23 || minute > 59 ? -1 : hour * 60 + minute;
  }
  bool contains(int minute) const {
    const int from = minute_of(this->start), to = minute_of(this->end);
    if (from < 0 || to < 0 || from == to)
      return false;
    return from < to ? minute >= from && minute < to : minute >= from || minute < to;
  }
  /// The minute of the day that this window marks as a deadline, or -1.  0:00 to 0:00 is just an empty window.
  int marker() const { return this->start == this->end && this->start != 0 ? minute_of(this->start) : -1; }
};
using DailyWindows = std::array<DailyWindow, 3>;

/// Minutes until the next marker, 1 to 1440, or 0 without one.
inline int minutes_to_deadline(const DailyWindows &windows, int now) {
  int out = 0;
  for (const auto &window : windows) {
    const int at = window.marker();
    if (at < 0)
      continue;
    const int left = at > now ? at - now : at - now + 1440;
    if (out == 0 || left < out)
      out = left;
  }
  return out;
}

/// The average of the last half hour.
class HalfHour {
 public:
  void add(float value, uint32_t now) {
    const uint32_t minute = now / 60000;
    Bucket &b = this->buckets_[minute % SIZE];
    if (b.count == 0 || b.minute != minute)
      b = {minute, 0, 0.0f};
    b.count++;
    b.sum += value;
  }
  /// NAN with less than 10 minutes to go by.
  float average(uint32_t now) const {
    const uint32_t minute = now / 60000;
    float sum = 0;
    uint32_t oldest = 0;
    int n = 0;
    for (const Bucket &b : this->buckets_) {
      const uint32_t age = minute - b.minute;
      if (b.count == 0 || age >= SIZE)
        continue;
      oldest = std::max(oldest, age);
      sum += b.sum / b.count;
      n++;
    }
    return n < 2 || oldest < 10 ? NAN : sum / n;
  }

 protected:
  static constexpr uint32_t SIZE = 30;
  struct Bucket {
    uint32_t minute;
    uint32_t count;
    float sum;
  };
  std::array<Bucket, SIZE> buckets_{};
};

class PrepeakTopup {
 public:
  enum State : uint8_t { BOOT, IDLE, CHECKING, STARTING, RUNNING, STOPPING };
  enum Phase : uint8_t { NONE, BEGUN, CHARGING, DONE };

  /// What is kept in flash.  A change here needs a new preference key in the YAML.
  struct Record {
    int64_t deadline;  // the one it was for, Unix time
    int64_t phase;
  };

  /// Everything it goes by.  NAN is unknown, or doesn't apply.
  struct Inputs {
    int64_t time;            // Unix time, 0 while the clock isn't set
    int minute;              // of the day, local time
    bool enabled;            // the switch: false charges nothing
    bool fresh;              // the readings are recent
    const char *blocked;     // why it can't run, and a running one has to stop, or nullptr
    const char *busy;        // why it can't start right now, or nullptr
    DailyWindows windows;    // where the marker can be
    float target, soc;       // %
    float limit_soc;         // %, where the inverter itself stops the charge
    float capacity;          // Ah
    float battery_volts;
    float battery_amps;      // the most that the battery and its settings take
    float grid_kw;           // the speed of a charge from the grid
    float import_kw;         // the most that may come from the grid, loads included
    float load_watts;        // now, for add_sample()
    float battery_first_kw;  // solar up to this goes to the battery before the loads
  };

  static constexpr int HORIZON = 4 * 60;  // it never starts longer ahead: before sunrise it sees no solar
  static constexpr int MARGIN = 15;
  static constexpr int SHORTEST = 5;
  static constexpr float SMALLEST_GAP = 2.0f;  // %
  static constexpr float PACK_VOLTS = 51.2f;   // 16 lithium cells
  static constexpr uint32_t STEP_MS = 5 * 1000;
  static constexpr uint32_t MINUTE_MS = 60 * 1000;
  static constexpr uint8_t MAX_TRIES = 8;

  // Set these before setup().
  std::function<void()> read;                      // ask for the quick charge's minutes, then call on_read()
  std::function<void(int now, int wanted)> write;  // a step from `now` minutes to `wanted`; 0 is off
  std::function<void(const Record &)> save;
  std::function<void(const char *)> decided;       // a charge starts, ends, or would have started
  std::function<void(const char *)> planned;       // the plan, or why there is none, when it changes

  bool is_ready() const { return this->ready_; }
  State state() const { return this->state_; }

  void setup(const Record &record) {
    this->ready_ = true;
    this->record_ = record;
  }

  void add_sample(float pv_watts, float load_watts, uint32_t now) {
    if (std::isfinite(pv_watts))
      this->pv_.add(pv_watts, now);
    if (std::isfinite(load_watts))
      this->load_.add(load_watts, now);
  }

  /// About once a second.
  void tick(const Inputs &in, uint32_t now) {
    if (!this->ready_ || in.time == 0)
      return;
    this->time_ = in.time;
    this->soc_ = in.soc;
    if (this->state_ == BOOT) {
      // It was charging before the reboot: see whether it still is.
      this->resuming_ = (this->record_.phase == BEGUN || this->record_.phase == CHARGING) && in.time < this->record_.deadline;
      this->enter(this->resuming_ ? CHECKING : IDLE, now);
    }
    if (this->state_ == STARTING || this->state_ == RUNNING)
      this->watch(in, now);
    if (this->state_ != IDLE) {
      if (now - this->last_read_ >= (this->state_ == RUNNING ? MINUTE_MS : STEP_MS))
        this->ask(now);
    } else if (!this->looked_ || now - this->last_look_ >= MINUTE_MS) {
      this->looked_ = true;
      this->last_look_ = now;
      this->look(in, now);
    }
  }

  /// The minutes that the inverter's quick charge has left, 0 while it's off.
  void on_read(int minutes, uint32_t now) {
    switch (this->state_) {
      case CHECKING:
        if (this->resuming_)
          this->resume(minutes, now);
        else if (minutes > 0)
          this->leave_alone(now);
        else
          this->begin(now);
        break;
      case STARTING:
        if (minutes == 0 && this->seen_on_) {
          this->say("ended: someone switched it off, so not again for this deadline");
          this->finish(now);
        } else if (minutes > 0 && std::abs(minutes - this->left()) <= 1) {
          this->accept(minutes, now);
        } else {
          this->seen_on_ = minutes > 0;
          this->write(minutes, this->left());
        }
        break;
      case RUNNING:
        this->check(minutes, now);
        break;
      case STOPPING:
        if (minutes == 0)
          this->finish(now);
        else
          this->write(minutes, 0);
        break;
      default:
        break;
    }
  }

  static std::string clock(int minute) {
    char text[8];
    snprintf(text, sizeof(text), "%02d:%02d", (minute / 60) % 24, minute % 60);
    return text;
  }

 protected:
  /// Minutes to the deadline of the charge that is under way.
  int left() const { return std::max<int>((this->record_.deadline - this->time_ + 59) / 60, 1); }

  void enter(State state, uint32_t now) {
    this->state_ = state;
    this->tries_ = 0;
    this->last_read_ = now - (state == CHECKING ? STEP_MS : 0);
  }

  /// Ask the inverter for the quick charge.  Without a useful answer for long, give up.
  void ask(uint32_t now) {
    this->last_read_ = now;
    if (this->state_ != RUNNING && this->tries_++ >= MAX_TRIES) {
      this->tries_ = 0;
      if (this->state_ == STARTING) {
        this->stop("the inverter didn't confirm the start", now);
        return;
      }
      if (this->state_ == STOPPING) {
        this->say("the inverter didn't confirm the stop. Its own countdown ends the charge");
        this->finish(now);
        return;
      }
      // Nothing was written.  After a reboot keep asking, as it may be ours.
      if (!this->resuming_ || this->time_ >= this->record_.deadline) {
        this->resuming_ = false;
        this->enter(IDLE, now);
        this->plan("Waiting: the inverter doesn't answer");
        return;
      }
    }
    this->read();
  }

  void resume(int minutes, uint32_t now) {
    this->resuming_ = false;
    if (minutes == 0 || (this->record_.phase == CHARGING && minutes > this->left() + 2)) {
      this->finish(now);
    } else if (this->record_.phase == BEGUN) {
      // The time may not be set yet.
      this->seen_on_ = true;
      this->enter(STARTING, now);
    } else {
      this->accept(minutes, now);
    }
  }

  void leave_alone(uint32_t now) {
    this->enter(IDLE, now);
    this->plan("Waiting: a quick charge is already running, and it isn't ours");
  }

  void begin(uint32_t now) {
    this->record_ = {this->next_deadline_, BEGUN};
    this->save(this->record_);
    this->say("started, %d min at most. %s", this->left(), this->reason_.c_str());
    this->seen_on_ = false;
    this->enter(STARTING, now);
    this->write(0, this->left());
  }

  void accept(int minutes, uint32_t now) {
    if (this->record_.phase != CHARGING) {
      this->record_.phase = CHARGING;
      this->save(this->record_);
    }
    this->minutes_ = minutes;
    this->minutes_at_ = now;
    this->enter(RUNNING, now);
    this->plan("Charging");
  }

  /// Once a minute while it charges: is it still what we set?
  void check(int minutes, uint32_t now) {
    const int gone = (int) ((now - this->minutes_at_) / MINUTE_MS);
    if (minutes == 0 && this->minutes_ - gone <= 3) {
      this->say("ended: its time is up. SOC %.0f%%", this->soc_);
      this->finish(now);
    } else if (minutes == 0) {
      this->say("ended: someone switched it off, so not again for this deadline");
      this->finish(now);
    } else if (minutes > this->minutes_ + 1 || minutes < this->minutes_ - gone - gone / 4 - 3) {
      this->say("someone changed its time to %d min, so it's left alone from here", minutes);
      this->finish(now);
    } else {
      this->minutes_ = minutes;
      this->minutes_at_ = now;
    }
  }

  /// Does a charge that is under way have to stop?
  void watch(const Inputs &in, uint32_t now) {
    char text[80];
    const int next = minutes_to_deadline(in.windows, in.minute);
    if (in.time >= this->record_.deadline) {
      snprintf(text, sizeof(text), "the deadline is here. SOC %.0f%%", in.soc);
      this->stop(text, now);
    } else if (!in.enabled) {
      this->stop("the switch was turned off", now);
    } else if (in.blocked != nullptr) {
      this->stop(in.blocked, now);
    } else if (in.fresh && in.soc >= this->goal(in)) {
      snprintf(text, sizeof(text), "SOC %.0f%% reached", in.soc);
      this->stop(text, now);
    } else if (this->left() > 2 && std::abs(next - this->left()) > 2) {
      this->stop("the deadline was changed", now);
    }
  }

  void stop(const char *why, uint32_t now) {
    this->say("stopped: %s", why);
    this->enter(STOPPING, now);
    this->write(1, 0);
  }

  void finish(uint32_t now) {
    this->record_.phase = DONE;
    this->save(this->record_);
    this->enter(IDLE, now);
    this->looked_ = false;
  }

  /// The SOC to charge to: not above the inverter's own limit, where it stops by itself.
  static float goal(const Inputs &in) { return in.limit_soc > 0 ? std::min(in.target, in.limit_soc) : in.target; }

  /// Once a minute while there is no charge: is it time for one?
  void look(const Inputs &in, uint32_t now) {
    if (in.blocked != nullptr)
      return this->plan("Not possible: %s", in.blocked);
    const int left = minutes_to_deadline(in.windows, in.minute);
    if (left == 0)
      return this->plan("No deadline set. See Pre-peak top-up in docs/DETAILS.md");
    const int64_t deadline = in.time - in.time % 60 + (int64_t) left * 60;
    const std::string at = clock(in.minute + left);
    if (this->record_.phase != NONE && std::abs(deadline - this->record_.deadline) < 30 * 60)
      return this->plan("Done for the deadline at %s", at.c_str());
    if (left > HORIZON)
      return this->plan("Waiting for the last %d hours before %s", HORIZON / 60, at.c_str());
    if (!in.fresh || !std::isfinite(in.soc))
      return this->plan("Waiting for the battery's SOC");
    const float pv = this->pv_.average(now) / 1000, load = this->load_.average(now) / 1000;
    if (!std::isfinite(pv) || !std::isfinite(load))
      return this->plan("Waiting for 10 minutes of solar and load power");
    if (!(in.capacity > 0))
      return this->plan("Not possible: the battery doesn't report its capacity");

    // Solar's part, then the grid's, both in what the battery takes.
    const float room = in.battery_volts > 0 && std::isfinite(in.battery_amps) ? in.battery_amps * in.battery_volts / 1000 : 1000;
    const float solar = std::min(room, std::max(pv - load, std::min(pv, in.battery_first_kw)));
    float grid = std::min(in.grid_kw, room - solar);
    if (std::isfinite(in.import_kw))
      grid = std::min(grid, in.import_kw - load);

    const float percent_per_kwh = 100 / (in.capacity * PACK_VOLTS / 1000), hours = left / 60.0f, target = goal(in);
    const float reach = std::min(in.soc + solar * hours * percent_per_kwh, 100.0f);
    if (in.soc >= target || target - reach < SMALLEST_GAP)
      return this->plan("No top-up needed: solar should reach %.0f%% by %s", std::max(reach, in.soc), at.c_str());
    if (!(grid >= 0.1f))
      return this->plan("Not possible: the charge or import limits leave no room for charging from the grid");
    const float minutes = (target - reach) / percent_per_kwh / grid * 60;
    const int start_in = (int) std::floor(left - minutes - MARGIN);
    if (start_in > 0)  // in steps of 10 minutes, as every change is a line in the log
      return this->plan("Solar should reach %.0f%% by %s. Top-up planned at about %s", reach, at.c_str(),
                        clock((in.minute + start_in) / 10 * 10).c_str());
    if (left < SHORTEST)
      return this->plan("Too late for a top-up before %s", at.c_str());
    if (in.busy != nullptr)
      return this->plan("Can't start now: %s", in.busy);

    char text[160];
    snprintf(text, sizeof(text), "SOC %.0f%%, by %s solar alone would reach %.0f%%, with %.1f kW from the grid %.0f%%", in.soc, at.c_str(),
             reach, grid, std::min(target, reach + grid * hours * percent_per_kwh));
    this->reason_ = text;
    this->next_deadline_ = deadline;
    if (in.enabled) {
      this->enter(CHECKING, now);
      return;
    }
    this->plan("Would charge now, but the switch is off");
    if (std::abs(deadline - this->told_) >= 30 * 60)
      this->say("would start now, but the switch is off. %s", text);
    this->told_ = deadline;
  }

  template<typename... Args> static std::string format(const char *format, Args... args) {
    char text[256];
    if constexpr (sizeof...(args) == 0)
      snprintf(text, sizeof(text), "%s", format);
    else
      snprintf(text, sizeof(text), format, args...);
    return text;
  }
  template<typename... Args> void say(const char *format, Args... args) { this->decided(this->format(format, args...).c_str()); }
  template<typename... Args> void plan(const char *format, Args... args) {
    const std::string text = this->format(format, args...);
    if (text == this->plan_)
      return;
    this->plan_ = text;
    this->planned(text.c_str());
  }

  HalfHour pv_, load_;
  Record record_{};
  int64_t next_deadline_{0};
  int64_t told_{0};
  int64_t time_{0};
  std::string plan_, reason_;
  uint32_t last_read_{0};
  uint32_t last_look_{0};
  uint32_t minutes_at_{0};
  int minutes_{0};
  float soc_{NAN};
  State state_{BOOT};
  uint8_t tries_{0};
  bool ready_{false};
  bool looked_{false};
  bool resuming_{false};
  bool seen_on_{false};
};

/// The ones of this device.  Not globals in the YAML, as ESPHome declares those before it includes this file.
inline PrepeakTopup prepeak_topup;
inline PrepeakTopup::Inputs prepeak_topup_inputs;

}  // namespace lxp
