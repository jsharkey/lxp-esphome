#include "lxp_updater.h"

#include <cctype>
#include <cinttypes>
#include <cmath>
#include <cstdlib>
#include <new>

#include <esp_ota_ops.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

#include "esphome/core/hal.h"
#include "esphome/core/log.h"

namespace esphome::lxp_updater {

using ::lxp_update::Phase;
using ::lxp_update::Progress;

static const char *const TAG = "lxp_updater";

void LxpUpdater::setup() {
  this->battery_pref_ = global_preferences->make_preference<uint32_t>(fnv1_hash("lxp_updater_battery"), true);
  if (!this->battery_pref_.load(&this->unfinished_battery_))
    this->unfinished_battery_ = 0;
  this->base_->add_handler(this);
}

// After lxp_webui, which refuses every POST without the password, and before web_server.
float LxpUpdater::get_setup_priority() const { return setup_priority::WIFI - 0.75f; }

void LxpUpdater::dump_config() {
  ESP_LOGCONFIG(TAG,
                "Firmware update (experimental):\n"
                "  Model: %s\n"
                "  Sending: %s",
                this->model_, this->read_only_ ? "off, settings_read_only is on" : "on");
}

// ---- Main loop ----
void LxpUpdater::loop() {
  if (!this->busy_) {
    if (millis() - this->last_look_ < 1000)
      return;
    this->last_look_ = millis();
    // The web server's task can't read these itself, as the main loop may be changing them.
    Versions now{};
    const std::string &family = this->code_->state;
    if (family.size() == 4 && std::all_of(family.begin(), family.end(), [](unsigned char c) { return isalnum(c); }) &&
        std::isfinite(this->arm_->state) && std::isfinite(this->dsp_->state)) {
      memcpy(now.family, family.c_str(), 5);
      now.arm = static_cast<int>(this->arm_->state) >> 8;
      now.dsp = static_cast<int>(this->dsp_->state) & 0xFF;
    }
    LockGuard guard(this->lock_);
    this->versions_ = now;
    return;
  }
  if (!this->paused_) {
    if (this->waiting_since_ == 0)
      this->waiting_since_ = std::max<uint32_t>(millis(), 1);
    // Let what is queued finish first, such as a setting that someone just changed.
    if (millis() - this->waiting_since_ > QUIET_LIMIT_MS)
      this->hub_->clear_tx_queue_for_address(this->address_);
    if (!this->hub_->tx_buffer_empty() || this->hub_->tx_blocked())
      return;
    this->waiting_since_ = 0;
    // From here on only the sender uses the serial port.  Requests may still be queued, but nothing sends them.
    this->hub_->disable_loop();
    this->paused_ = true;
    this->sent_ = false;
    if (xTaskCreate(sender_task, "lxp_updater", SENDER_STACK, this, 6, nullptr) != pdPASS) {
      Progress progress;
      progress.phase = Phase::FAILED;
      progress.why = "this device has too little memory free: restart it and try again";
      this->set_progress_(progress);
      this->sent_ = true;
    }
    return;
  }
  const bool sent = this->sent_;  // before the last look at how it went
  this->remember_battery_();
  if (!sent)
    return;
  // A setting changed meanwhile must not arrive now, much later than expected: its write ends as "not sent".
  this->hub_->clear_tx_queue_for_address(this->address_);
  this->hub_->enable_loop();
  this->paused_ = false;
  this->busy_ = false;
  this->finished_trigger_.trigger();
}

void LxpUpdater::remember_battery_() {
  uint32_t checksum;
  {
    LockGuard guard(this->lock_);
    const Phase phase = this->progress_.phase;
    if (this->progress_.core != ::lxp_update::BATTERY || (phase != Phase::INSTALLING && phase != Phase::DONE))
      return;
    checksum = phase == Phase::DONE ? 0 : this->progress_.checksum;
  }
  if (checksum == this->unfinished_battery_)
    return;
  this->unfinished_battery_ = checksum;
  this->battery_pref_.save(&this->unfinished_battery_);
  global_preferences->sync();
}

// ---- The sender's task ----
void LxpUpdater::sender_task(void *arg) {
  auto *self = static_cast<LxpUpdater *>(arg);
  {
    auto sender = std::unique_ptr<::lxp_update::Sender>(
        new (std::nothrow)::lxp_update::Sender(*self, *self, self->model_, self->address_));
    if (sender != nullptr) {
      sender->stop = [self]() { return self->stop_.load(); };
      sender->report = [self](const Progress &progress) { self->set_progress_(progress); };
      sender->unfinished = self->unfinished_battery_;
      sender->run();
    } else {
      Progress progress;
      progress.phase = Phase::FAILED;
      progress.why = "this device has too little memory free: restart it and try again";
      self->set_progress_(progress);
    }
  }
  self->sent_ = true;
  vTaskDelete(nullptr);
}

void LxpUpdater::set_progress_(const Progress &progress) {
  LockGuard guard(this->lock_);
  if (progress.phase != this->progress_.phase) {
    if (progress.phase == Phase::FAILED) {
      ESP_LOGE(TAG, "Firmware update failed: %s", progress.why);
    } else {
      static const char *const NAMES[] = {"idle",       "waiting", "checking",      "starting", "sending", "committing",
                                          "installing", "done",    "not confirmed", "failed",   "stopped"};
      ESP_LOGW(TAG, "Firmware update: %s", NAMES[static_cast<int>(progress.phase)]);
    }
  }
  this->progress_ = progress;
}

void LxpUpdater::write(const uint8_t *data, size_t size) {
  this->hub_->write_array(data, size);
  this->hub_->flush();
}
size_t LxpUpdater::read(uint8_t *to, size_t size) {
  size = std::min(size, static_cast<size_t>(this->hub_->available()));
  return size != 0 && this->hub_->read_array(to, size) ? size : 0;
}
uint32_t LxpUpdater::now() { return millis(); }
void LxpUpdater::sleep(uint32_t ms) { vTaskDelay(std::max<TickType_t>(pdMS_TO_TICKS(ms), 1)); }

// ---- The stored file ----
// It goes where this device's own next update would: nothing else needs that place meanwhile.
size_t LxpUpdater::size() { return this->room_ == nullptr ? 0 : this->room_->size; }
bool LxpUpdater::read(size_t at, void *to, size_t size) {
  return this->room_ != nullptr && esp_partition_read(this->room_, at, to, size) == ESP_OK;
}

/// nullptr if the file may be stored, or why not.
const char *LxpUpdater::find_room_() {
  const esp_partition_t *running = esp_ota_get_running_partition();
  esp_ota_img_states_t state;
  // This device was just updated itself.  Until that has proved to work, the other place holds the way back.
  if (esp_ota_get_state_partition(running, &state) == ESP_OK && state == ESP_OTA_IMG_PENDING_VERIFY)
    return "This device was just updated. Wait a few minutes.";
  if (esp_ota_get_boot_partition() != running)
    return "This device is about to restart into an update of its own. Try again after that.";
  this->room_ = esp_ota_get_next_update_partition(nullptr);
  return this->room_ == nullptr || this->room_ == running ? "This device has no room for the file." : nullptr;
}

const char *LxpUpdater::store_(size_t at, uint32_t crc) {
  if (const char *why = this->find_room_())
    return why;
  if (at % CHUNK != 0 || this->received_ == 0 || at + CHUNK > this->room_->size)
    return "This device can't store that part of the file.";
  if (::lxp_update::crc32(this->chunk_.get(), this->received_) != crc)
    return "Part of the file was damaged on the way.";
  if (esp_partition_erase_range(this->room_, at, CHUNK) != ESP_OK ||
      esp_partition_write(this->room_, at, this->chunk_.get(), this->received_) != ESP_OK ||
      esp_partition_read(this->room_, at, this->chunk_.get(), this->received_) != ESP_OK ||
      ::lxp_update::crc32(this->chunk_.get(), this->received_) != crc)
    return "This device's flash didn't keep the file.";
  return nullptr;
}

const char *LxpUpdater::check_() {
  if (const char *why = this->find_room_())
    return why;
  // Not on the stack: the web server's is small.
  auto slot = std::make_unique<::lxp_update::Slot>();
  ::lxp_update::Header header;
  const ::lxp_update::Layout *layout;
  return ::lxp_update::check_file(*this, this->model_, header, layout, *slot, []() { vTaskDelay(1); });
}

// ---- The web server's task ----
bool LxpUpdater::canHandle(AsyncWebServerRequest *request) const {
  char buffer[AsyncWebServerRequest::URL_BUF_SIZE];
  StringRef url = request->url_to(buffer);
  if (request->method() == HTTP_GET)
    return url == "/webui/update.js" || url == "/webui/update/status";
  return request->method() == HTTP_POST &&
         (url == "/webui/update/data" || url == "/webui/update/check" || url == "/webui/update/start" ||
          url == "/webui/update/stop" || url == "/webui/update/login");
}

void LxpUpdater::handleBody(AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) {
  if (index == 0) {
    this->received_ = 0;
    if (this->chunk_ == nullptr && total <= CHUNK)
      this->chunk_.reset(new (std::nothrow) uint8_t[CHUNK]);
  }
  // Out of step or too long: received_ stays behind, and the CRC won't fit.
  if (this->chunk_ != nullptr && total <= CHUNK && index == this->received_ && index + len <= total) {
    memcpy(this->chunk_.get() + index, data, len);
    this->received_ += len;
  }
}

void LxpUpdater::handleRequest(AsyncWebServerRequest *request) {
  char buffer[AsyncWebServerRequest::URL_BUF_SIZE];
  StringRef url = request->url_to(buffer);
  if (url == "/webui/update.js") {
    this->webui_->send_gzip(request, "text/javascript", LXP_UPDATER_SCRIPT, LXP_UPDATER_SCRIPT_SIZE);
    return;
  }
  if (url == "/webui/update/status") {
    this->send_status_(request);
    return;
  }
  // lxp_webui has already refused the ones without the password.  This is in case it ever doesn't.
  if (!this->webui_->is_allowed(request)) {
    request->send(401);
    return;
  }
  if (url == "/webui/update/login") {  // only checks the password
    request->send(200);
    return;
  }
  if (url == "/webui/update/stop") {
    this->stop_ = true;
    request->send(200);
    return;
  }
  const char *why = nullptr;
  if (this->busy_) {
    why = "An update is already running.";
  } else if (url == "/webui/update/data") {
    if (this->chunk_ == nullptr) {
      why = "This device has too little memory free. Restart it and try again.";
    } else {
      why = this->store_(strtoul(request->arg("at").c_str(), nullptr, 10), strtoul(request->arg("crc").c_str(), nullptr, 10));
    }
    this->received_ = 0;
  } else if (url == "/webui/update/check") {
    this->chunk_.reset();
    why = this->check_();
  } else {
    this->start_(request);
    return;
  }
  request->send(why == nullptr ? 200 : 409, "text/plain", why == nullptr ? "OK" : why);
}

// ?checksum=<the prepared file's>, so that it's the same one that the page showed.  The sender checks everything again.
void LxpUpdater::start_(AsyncWebServerRequest *request) {
  if (this->read_only_) {
    request->send(403, "text/plain", "Settings are read-only here (settings_read_only in dongle.yaml).");
    return;
  }
  const char *why = this->find_room_();
  ::lxp_update::Header header;
  if (why == nullptr && (!this->read(0, &header, sizeof(header)) ||
                         std::to_string(header.checksum) != request->arg("checksum").c_str()))
    why = "This device doesn't have that file any more. Pick it again.";
  if (why != nullptr) {
    request->send(409, "text/plain", why);
    return;
  }
  this->chunk_.reset();
  this->stop_ = false;
  Progress progress;
  progress.phase = Phase::WAITING;
  progress.core = header.core;
  progress.version = header.version;
  progress.count = header.count;
  {
    LockGuard guard(this->lock_);
    progress.before[0] = progress.now[0] = this->versions_.arm;
    progress.before[1] = progress.now[1] = this->versions_.dsp;
  }
  this->set_progress_(progress);
  this->busy_ = true;  // the main loop takes it from here
  request->send(200);
}

void LxpUpdater::send_status_(AsyncWebServerRequest *request) {
  Progress progress;
  Versions versions;
  {
    LockGuard guard(this->lock_);
    progress = this->progress_;
    versions = this->versions_;
  }
  static const char *const PHASES[] = {"idle",       "waiting", "checking",    "starting", "sending", "committing",
                                       "installing", "done",    "unconfirmed", "failed",   "stopped"};
  char now[48] = "null";
  if (versions.family[0] != 0)
    snprintf(now, sizeof(now), R"({"family":"%s","arm":%u,"dsp":%u})", versions.family, versions.arm, versions.dsp);
  static const char *const CORES[] = {"arm", "dsp", "battery"};
  char json[640];
  // why is always one of our own texts, without quotes.
  snprintf(json, sizeof(json),
           R"({"phase":"%s","core":"%s","version":%u,"packet":%)" PRIu32 R"(,"count":%)" PRIu32 R"(,"repeats":%)" PRIu32
           R"(,"installed":%d,"committed":%s,"delivered":%s,"battery":{"before":%u,"reached":%u},"checksum":%)" PRIu32 R"(,"before":{"arm":%u,"dsp":%u},"reached":{"arm":%u,"dsp":%u},"why":"%s","now":%s})",
           PHASES[static_cast<int>(progress.phase)], CORES[progress.core], progress.version,
           progress.packet, progress.count, progress.repeats, progress.installed, progress.committed ? "true" : "false",
           progress.delivered ? "true" : "false", progress.pack_before.version, progress.pack_now.version, progress.checksum,
           progress.before[0], progress.before[1], progress.now[0], progress.now[1],
           progress.why == nullptr ? "" : progress.why, now);
  auto *response = request->beginResponse(200, "application/json", std::string(json));
  response->addHeader("Cache-Control", "no-store");
  request->send(response);
}

}  // namespace esphome::lxp_updater
