#pragma once

#include <array>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

#include "esphome/components/binary_sensor/binary_sensor.h"
#include "esphome/components/modbus_controller/modbus_controller.h"
#include "esphome/components/sensor/sensor.h"
#include "esphome/components/web_server_base/web_server_base.h"
#include "esphome/core/automation.h"
#include "esphome/core/component.h"
#include "esphome/core/defines.h"
#include "esphome/core/helpers.h"

// Defined in main.cpp by __init__.py: the gzipped v3 interface with icons, webui.js and color scheme.
extern const uint8_t LXP_WEBUI_APP[];
extern const size_t LXP_WEBUI_APP_SIZE;
extern const uint8_t LXP_WEBUI_SCRIPT[];
extern const size_t LXP_WEBUI_SCRIPT_SIZE;
extern const uint8_t LXP_WEBUI_COLORS[];
extern const size_t LXP_WEBUI_COLORS_SIZE;
#ifdef LXP_WEBUI_BACKUP
extern const uint8_t LXP_WEBUI_BACKUP_SCRIPT[];
extern const size_t LXP_WEBUI_BACKUP_SCRIPT_SIZE;
#endif

namespace esphome::lxp_webui {

// Powers in units of 10 W, and the SOC (%) last.  Which ones is up to the overview: OVERVIEWS in
// __init__.py and in webui.js.
static constexpr size_t SERIES_COUNT = LXP_WEBUI_SERIES;
static constexpr size_t SOC_SERIES = SERIES_COUNT - 1;
// One sample is the average over 5 minutes, and 288 of them are 24 hours: about 4 KB of RAM.
static constexpr uint32_t SAMPLE_SECONDS = 300;
static constexpr size_t SAMPLE_COUNT = 24 * 3600 / SAMPLE_SECONDS;
static constexpr int16_t NO_DATA = INT16_MIN;

using Sample = std::array<int16_t, SERIES_COUNT>;

/// Keeps the last 24 hours in RAM (so a restart clears them), serves /webui/*, and asks for the password
/// before anything is changed.
class LxpWebUi final : public PollingComponent, public AsyncWebHandler {
 public:
  LxpWebUi(web_server_base::WebServerBase *base, modbus_controller::ModbusController *controller)
      : base_(base), controller_(controller) {}

  void add_value(const char *key, sensor::Sensor *sensor) { this->values_.push_back({key, sensor}); }
  void add_flag(const char *key, binary_sensor::BinarySensor *sensor) { this->flags_.push_back({key, sensor}); }
  void add_term(size_t series, sensor::Sensor *sensor, int sign) {
    this->terms_.push_back({static_cast<uint8_t>(series), static_cast<int8_t>(sign), sensor});
  }

  void set_password(const char *password) { this->password_ = password; }
  Trigger<> *get_set_clock_trigger() { return &this->set_clock_trigger_; }
#ifdef LXP_WEBUI_BACKUP
  Trigger<bool, int32_t, int32_t> *get_read_trigger() { return &this->read_trigger_; }
  Trigger<int32_t, int32_t, int32_t> *get_write_trigger() { return &this->write_trigger_; }
  /// How the read or write of the backup page ended, from the main loop: 0 and the registers, the inverter's exception
  /// code, or -1 and why.  Registers can come with the last one too.
  void finish_job(int code, const char *why, const std::vector<uint16_t> &words);
#endif

  void setup() override;
  void update() override;
  void dump_config() override;
  float get_setup_priority() const override;

  // On the web server's task, not the main loop.
  bool canHandle(AsyncWebServerRequest *request) const override;
  void handleRequest(AsyncWebServerRequest *request) override;
  // lxp_updater uses these two as well.
  bool is_allowed(AsyncWebServerRequest *request) const;
  void send_gzip(AsyncWebServerRequest *request, const char *type, const uint8_t *data, size_t size);

 protected:
  struct Value {
    const char *key;
    sensor::Sensor *sensor;
  };
  struct Flag {
    const char *key;
    binary_sensor::BinarySensor *sensor;
  };
  struct Term {
    uint8_t series;
    int8_t sign;
    sensor::Sensor *sensor;
  };

  struct GzipSend {
    httpd_req_t *request;
    const uint8_t *data;
    size_t size;
  };
  static constexpr uint32_t SEND_TASK_STACK = 3072;

  void accumulate_();
  void store_sample_();
  static void send_task(void *arg);
  void send_live_(AsyncWebServerRequest *request);
  void send_history_(AsyncWebServerRequest *request);
  void set_clock_(AsyncWebServerRequest *request);
#ifdef LXP_WEBUI_BACKUP
  void start_job_(AsyncWebServerRequest *request);
  void send_job_(AsyncWebServerRequest *request);
#endif

  web_server_base::WebServerBase *base_;
  modbus_controller::ModbusController *controller_;
  const char *password_{""};
  Trigger<> set_clock_trigger_;
#ifdef LXP_WEBUI_BACKUP
  // One read or write at a time for the backup page.  The answer can take seconds, and the web server has only one
  // task, so the page starts a job and then asks for it by its number.  Shared with that task, under lock_.
  struct Job {
    uint32_t id{0};
    bool busy{false};
    uint32_t started{0};
    int code{0};
    std::string why;
    std::vector<uint16_t> words;
  };
  // Longer than all the retries take.  After this, another job may start.
  static constexpr uint32_t JOB_TIMEOUT_MS = 120000;
  Job job_;
  Trigger<bool, int32_t, int32_t> read_trigger_;
  Trigger<int32_t, int32_t, int32_t> write_trigger_;
#endif
  std::vector<Value> values_;
  std::vector<Flag> flags_;
  std::vector<Term> terms_;

  // Main loop only: the sample being averaged.
  std::array<float, SERIES_COUNT> sums_{};
  std::array<uint16_t, SERIES_COUNT> counts_{};

  // Shared with the web server's task, under lock_.
  Mutex lock_;
  std::array<Sample, SAMPLE_COUNT> samples_{};
  size_t next_{0};
  size_t stored_{0};
  uint32_t last_sample_ms_{0};
};

}  // namespace esphome::lxp_webui
