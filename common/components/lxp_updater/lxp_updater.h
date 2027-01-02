#pragma once

#include <atomic>
#include <memory>

#include <esp_partition.h>

#include "esphome/components/lxp_webui/lxp_webui.h"
#include "esphome/components/modbus/modbus.h"
#include "esphome/components/sensor/sensor.h"
#include "esphome/components/text_sensor/text_sensor.h"
#include "esphome/components/web_server_base/web_server_base.h"
#include "esphome/core/automation.h"
#include "esphome/core/component.h"
#include "esphome/core/helpers.h"
#include "esphome/core/preferences.h"

#include "update_core.h"

// Defined in main.cpp by __init__.py: update.js, gzipped.
extern const uint8_t LXP_UPDATER_SCRIPT[];
extern const size_t LXP_UPDATER_SCRIPT_SIZE;

namespace esphome::lxp_updater {

/// Takes a prepared firmware file from the Update page, and sends it to the inverter.  Three tasks meet here:
/// - The web server's stores the file and answers the page.
/// - The main loop stops ordinary Modbus traffic before the sending, and starts it again afterwards.
/// - The sender's own, only while an update runs, has the serial port and reads the stored file.
/// busy_ says whose turn it is: while it's set, the web server's task leaves the stored file alone.
class LxpUpdater final : public Component, public AsyncWebHandler, protected ::lxp_update::Storage, protected ::lxp_update::Port {
 public:
  LxpUpdater(web_server_base::WebServerBase *base, lxp_webui::LxpWebUi *webui, modbus::ModbusClientHub *hub, const char *model,
             uint8_t address, bool read_only)
      : base_(base), webui_(webui), hub_(hub), model_(model), address_(address), read_only_(read_only) {}

  void set_versions(text_sensor::TextSensor *code, sensor::Sensor *arm, sensor::Sensor *dsp) {
    this->code_ = code;
    this->arm_ = arm;
    this->dsp_ = dsp;
  }
  Trigger<> *get_finished_trigger() { return &this->finished_trigger_; }

  void setup() override;
  void loop() override;
  void dump_config() override;
  float get_setup_priority() const override;

  // On the web server's task.
  bool canHandle(AsyncWebServerRequest *request) const override;
  void handleBody(AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) override;
  void handleRequest(AsyncWebServerRequest *request) override;

 protected:
  static constexpr size_t CHUNK = 4096;  // one sector of the flash
  static constexpr uint32_t SENDER_STACK = 6144;
  static constexpr uint32_t QUIET_LIMIT_MS = 20000;  // for what is already queued to finish

  // Storage, for whoever's turn it is.
  size_t size() override;
  bool read(size_t at, void *to, size_t size) override;
  // The serial port, for the sender's task.
  void write(const uint8_t *data, size_t size) override;
  size_t read(uint8_t *to, size_t size) override;
  uint32_t now() override;
  void sleep(uint32_t ms) override;

  const char *find_room_();
  const char *store_(size_t at, uint32_t crc);
  const char *check_();
  void start_(AsyncWebServerRequest *request);
  void send_status_(AsyncWebServerRequest *request);
  void remember_battery_();
  void set_progress_(const ::lxp_update::Progress &progress);
  static void sender_task(void *arg);

  web_server_base::WebServerBase *base_;
  lxp_webui::LxpWebUi *webui_;
  modbus::ModbusClientHub *hub_;
  const char *model_;
  uint8_t address_;
  bool read_only_;
  text_sensor::TextSensor *code_{nullptr};
  sensor::Sensor *arm_{nullptr};
  sensor::Sensor *dsp_{nullptr};
  Trigger<> finished_trigger_;

  // The web server's task only: the piece being received.
  std::unique_ptr<uint8_t[]> chunk_;
  size_t received_{0};

  const esp_partition_t *room_{nullptr};
  std::atomic<bool> busy_{false};
  std::atomic<bool> stop_{false};
  std::atomic<bool> sent_{false};  // the sender's task is done

  // The main loop only.
  bool paused_{false};
  uint32_t waiting_since_{0};
  uint32_t last_look_{0};
  // The checksum of a battery's file that went out, until the battery says that it runs it.  Kept through a restart.  The sender only
  // reads it before it reports INSTALLING, and only after that it changes.
  ESPPreferenceObject battery_pref_;
  uint32_t unfinished_battery_{0};

  // For everyone, under lock_.
  struct Versions {
    char family[5];
    uint8_t arm, dsp;
  };
  Mutex lock_;
  ::lxp_update::Progress progress_;
  Versions versions_{};  // as last read, with an empty family before that
};

}  // namespace esphome::lxp_updater
