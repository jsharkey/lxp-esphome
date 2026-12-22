#include "settings_read_only.h"

#include <algorithm>

#include "esphome/core/helpers.h"
#include "esphome/core/log.h"

namespace esphome::settings_read_only {

static const char *const TAG = "settings_read_only";

// Has to be longer than the API's batch_delay (100ms by default): the API sends only the latest
// value in a batch, so a quicker revert would hide the edit and Home Assistant would see no change.
static constexpr uint32_t REVERT_DELAY_MS = 250;

SettingsReadOnly *SettingsReadOnly::instance = nullptr;  // NOLINT(cppcoreguidelines-avoid-non-const-global-variables)

void SettingsReadOnly::dump_config() {
  ESP_LOGCONFIG(TAG, "Settings are read-only: only the inverter's clock is ever written");
}

void SettingsReadOnly::reject(EntityBase *entity, uint32_t edit, const Ops &ops) {
  ESP_LOGW(TAG, "'%s' not changed: settings are read-only", LOG_STR_ARG(entity->get_log_name()));
  // Not read from the inverter yet, so there's no real value to go back to.
  if (!entity->has_state())
    return;

  const uint32_t current = ops.get(entity);
  auto it = std::find_if(this->pending_.begin(), this->pending_.end(),
                         [entity](const Pending &p) { return p.entity == entity; });
  if (it == this->pending_.end()) {
    if (current == edit)
      return;
    this->pending_.push_back({entity, current, edit});
  } else {
    // Edited again before the revert.  What it shows now is the last edit, so keep the real value
    // from before that, unless a poll has just published a newer one.
    if (current != it->edit)
      it->real = current;
    it->edit = edit;
  }

  ops.publish(entity, edit);
  // One timer per entity: another edit restarts it.
  this->set_timeout(static_cast<uint32_t>(reinterpret_cast<uintptr_t>(entity)), REVERT_DELAY_MS,
                    [this, entity, &ops]() { this->revert_(entity, ops); });
}

void SettingsReadOnly::revert_(EntityBase *entity, const Ops &ops) {
  auto it = std::find_if(this->pending_.begin(), this->pending_.end(),
                         [entity](const Pending &p) { return p.entity == entity; });
  if (it == this->pending_.end())
    return;
  const Pending pending = *it;
  this->pending_.erase(it);
  // If a poll has published the real value in the meantime, that one is newer than ours.
  if (ops.get(entity) == pending.edit)
    ops.publish(entity, pending.real);
}

#ifdef USE_NUMBER
static constexpr SettingsReadOnly::Ops NUMBER_OPS = {
    [](EntityBase *e) { return bit_cast<uint32_t>(static_cast<number::Number *>(e)->state); },
    [](EntityBase *e, uint32_t v) { static_cast<number::Number *>(e)->publish_state(bit_cast<float>(v)); },
};
void reject(number::Number *entity, float value) {
  SettingsReadOnly::instance->reject(entity, bit_cast<uint32_t>(value), NUMBER_OPS);
}
#endif

#ifdef USE_SELECT
static constexpr SettingsReadOnly::Ops SELECT_OPS = {
    [](EntityBase *e) { return static_cast<uint32_t>(static_cast<select::Select *>(e)->active_index().value_or(0)); },
    [](EntityBase *e, uint32_t v) { static_cast<select::Select *>(e)->publish_state(static_cast<size_t>(v)); },
};
void reject(select::Select *entity, const std::string &option) {
  auto index = entity->index_of(option);
  if (index.has_value())
    SettingsReadOnly::instance->reject(entity, *index, SELECT_OPS);
}
#endif

#ifdef USE_SWITCH
static constexpr SettingsReadOnly::Ops SWITCH_OPS = {
    [](EntityBase *e) { return static_cast<uint32_t>(static_cast<switch_::Switch *>(e)->state); },
    [](EntityBase *e, uint32_t v) {
      // publish_state() takes the value before inversion, and state is after it.
      auto *entity = static_cast<switch_::Switch *>(e);
      entity->publish_state((v != 0) != entity->is_inverted());
    },
};
void reject(switch_::Switch *entity, bool state) {
  // A write_lambda gets the value before inversion too.
  SettingsReadOnly::instance->reject(entity, state != entity->is_inverted(), SWITCH_OPS);
}
#endif

#ifdef USE_DATETIME_TIME
// TimeEntity has no public way to set its value without going through control(), which is the
// edit we're rejecting.
struct TimeFields : public datetime::TimeEntity {
  static void set(datetime::TimeEntity *entity, uint32_t v) {
    entity->*(&TimeFields::hour_) = (v >> 16) & 0xFF;
    entity->*(&TimeFields::minute_) = (v >> 8) & 0xFF;
    entity->*(&TimeFields::second_) = v & 0xFF;
  }
};
static constexpr uint32_t pack_time(uint8_t hour, uint8_t minute, uint8_t second) {
  return (uint32_t(hour) << 16) | (uint32_t(minute) << 8) | second;
}
static constexpr SettingsReadOnly::Ops TIME_OPS = {
    [](EntityBase *e) {
      auto *entity = static_cast<datetime::TimeEntity *>(e);
      return pack_time(entity->hour, entity->minute, entity->second);
    },
    [](EntityBase *e, uint32_t v) {
      auto *entity = static_cast<datetime::TimeEntity *>(e);
      TimeFields::set(entity, v);
      entity->publish_state();
    },
};
void reject(datetime::TimeEntity *entity, const ESPTime &time) {
  SettingsReadOnly::instance->reject(entity, pack_time(time.hour, time.minute, time.second), TIME_OPS);
}
#endif

}  // namespace esphome::settings_read_only
