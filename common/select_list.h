#pragma once
// Selects whose options depend on the inverter: which ones it takes, and the number each one has.  core.yaml
// includes this, and docs/MAPPING.md (Which firmware has what) says when to use it.

#include <algorithm>
#include <string>
#include <vector>
#include "esphome/components/select/select.h"

namespace lxp {

/// The options of one select.  `number` is a function from an option's place in the full list, from 0, to its
/// number in the register, or -1 when this inverter doesn't have it.
///
/// Don't use the values of the optionsmap, or return {} from the lambda: ESPHome finds those by place in the
/// list it was built with, which is wrong once some options are left out.
class SelectList {
 public:
  /// Offer only the options that have a number.  Returns true if the list changed.
  template<typename F> bool offer(esphome::select::Select *select, F number) {
    this->remember_(select);
    std::vector<const char *> now;
    for (size_t i = 0; i < this->all_.size(); i++) {
      if (number(i) >= 0)
        now.push_back(this->all_[i]);
    }
    if (now.size() == select->size() && std::equal(now.begin(), now.end(), select->traits.get_options().data()))
      return false;
    // The state is a place in the old list, so it goes too.  The caller publishes the right one next.
    select->set_has_state(false);
    esphome::FixedVector<const char *> options;
    options.init(now.size());
    for (const char *option : now)
      options.push_back(option);
    select->traits.set_options(options);
    return true;
  }

  /// The option with this number, or "", which shows nothing.
  template<typename F> std::string option(int value, F number) const {
    for (size_t i = 0; i < this->all_.size(); i++) {
      if (number(i) == value)
        return this->all_[i];
    }
    return "";
  }

  /// The number of this option, or -1.
  template<typename F> int number(esphome::select::Select *select, const std::string &option, F number) {
    this->remember_(select);
    for (size_t i = 0; i < this->all_.size(); i++) {
      if (option == this->all_[i])
        return number(i);
    }
    return -1;
  }

 protected:
  void remember_(esphome::select::Select *select) {
    if (!this->all_.empty())
      return;
    for (size_t i = 0; i < select->size(); i++)
      this->all_.push_back(select->option_at(i));
  }
  std::vector<const char *> all_;
};

inline SelectList grid_regulation_list, grid_type_list, ct_ratio_list;

/// HR 203 GridRegulation on the 18kPV.  `firmware` is the high byte of HR 9, and `us` is HR 1 bit 3.
struct GridRegulation {
  int firmware;
  bool us;
  int operator()(int place) const {
    const int NEW_ENGLAND = 26;  // the last one: 0-25 are in the order of the inverter's own list
    if (place == NEW_ENGLAND)
      return us && firmware >= 0x27 ? 7 : -1;
    if (place <= 2 || place == 5)
      return us ? place : -1;
    if (place == 6)
      return us && firmware >= 0x0E ? 6 : -1;
    if (us)
      return -1;
    if (place <= 4)
      return place;
    if (firmware < 0x0E)
      return place - 1;  // KIUC wasn't in the list yet
    if (place == 10 && firmware >= 0x1F)
      return -1;  // CGC: loads the limits of G99 from 1F on, and is refused from 27 on
    if (place == 7 && firmware >= 0x27)
      return -1;  // VDE 0126: refused
    return place;
  }
};

/// HR 205 GridType on the 18kPV.
struct GridType {
  int firmware;
  bool us;
  int operator()(int place) const {
    if (place <= 1)
      return us ? place : -1;
    if (us || (place == 2 && firmware < 0x25))
      return -1;
    return place;
  }
};

/// HR 110 FunctionEn1_CTSampleRatio.  `wide` is whether bits 12-13 are part of it.
struct CTSampleRatio {
  bool wide;
  int operator()(int place) const { return place < 3 || wide ? place : -1; }
};

}  // namespace lxp
