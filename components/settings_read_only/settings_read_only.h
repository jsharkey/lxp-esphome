#pragma once

#include <string>
#include <vector>

#include "esphome/core/component.h"
#include "esphome/core/defines.h"
#include "esphome/core/entity_base.h"
#include "esphome/core/time.h"
#ifdef USE_NUMBER
#include "esphome/components/number/number.h"
#endif
#ifdef USE_SELECT
#include "esphome/components/select/select.h"
#endif
#ifdef USE_SWITCH
#include "esphome/components/switch/switch.h"
#endif
#ifdef USE_DATETIME_TIME
#include "esphome/components/datetime/time_entity.h"
#endif

namespace esphome::settings_read_only {

/// Snaps a control back to its real value after an edit in Home Assistant.
///
/// Publishing the real value again isn't enough: Home Assistant never changed its own state, so
/// it ignores an update that matches it, and the control can go on showing the edit.  So the edit
/// is published first, then the real value REVERT_DELAY_MS later.  Nothing goes to the inverter.
class SettingsReadOnly : public Component {
 public:
  SettingsReadOnly() { instance = this; }
  void dump_config() override;

  // An entity's value as 32 bits, whatever its type.
  struct Ops {
    uint32_t (*get)(EntityBase *entity);
    void (*publish)(EntityBase *entity, uint32_t value);
  };
  void reject(EntityBase *entity, uint32_t edit, const Ops &ops);

  static SettingsReadOnly *instance;  // NOLINT(cppcoreguidelines-avoid-non-const-global-variables)

 protected:
  // An edit that is showing and hasn't been taken back yet.
  struct Pending {
    EntityBase *entity;
    uint32_t real;
    uint32_t edit;
  };
  void revert_(EntityBase *entity, const Ops &ops);

  std::vector<Pending> pending_;
};

// What the replaced write_lambda and set_action call: the entity, and the value it was set to.
#ifdef USE_NUMBER
void reject(number::Number *entity, float value);
#endif
#ifdef USE_SELECT
void reject(select::Select *entity, const std::string &option);
#endif
#ifdef USE_SWITCH
void reject(switch_::Switch *entity, bool state);
#endif
#ifdef USE_DATETIME_TIME
void reject(datetime::TimeEntity *entity, const ESPTime &time);
#endif

}  // namespace esphome::settings_read_only
