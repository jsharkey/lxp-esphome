#include "lxp_webui.h"

#include <algorithm>
#include <cstdlib>
#include <ctime>
#include <string>

#include <esp_http_server.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <sys/socket.h>
#include <sys/time.h>

#include "esphome/core/hal.h"
#include "esphome/core/log.h"

namespace esphome::lxp_webui {

static const char *const TAG = "lxp_webui";
// webui.js sends the same name.  Nobody has to type it.
static const char *const USERNAME = "admin";
// Before this, late 2023, a clock hasn't been set yet.
static constexpr time_t CLOCK_SET = 1700000000;

void LxpWebUi::setup() {
  this->last_sample_ms_ = millis();
  this->base_->init();
  this->base_->add_handler(this);
}

// Before web_server (WIFI - 1) and its firmware upload: the first handler that wants a request gets it, so
// this is what makes canHandle() see every POST before they do.
float LxpWebUi::get_setup_priority() const { return setup_priority::WIFI - 0.5f; }

void LxpWebUi::dump_config() {
  ESP_LOGCONFIG(TAG,
                "LXP web interface:\n"
                "  History: %u samples of %u s\n"
                "  App: %u bytes",
                (unsigned) SAMPLE_COUNT, (unsigned) SAMPLE_SECONDS, (unsigned) LXP_WEBUI_APP_SIZE);
}

void LxpWebUi::update() {
  this->accumulate_();
  if (millis() - this->last_sample_ms_ >= SAMPLE_SECONDS * 1000)
    this->store_sample_();
}

void LxpWebUi::accumulate_() {
  // The sensors keep their last values when the inverter stops answering.  Leave a gap instead.
  if (this->controller_->get_module_offline())
    return;
  std::array<float, SERIES_COUNT> now{};
  std::array<bool, SERIES_COUNT> used{};
  for (const Term &term : this->terms_) {
    now[term.series] += term.sign * term.sensor->state;  // NAN, "no value yet", carries through
    used[term.series] = true;
  }
  for (size_t i = 0; i < SERIES_COUNT; i++) {
    if (used[i] && !std::isnan(now[i])) {
      this->sums_[i] += now[i];
      this->counts_[i]++;
    }
  }
}

void LxpWebUi::store_sample_() {
  Sample sample;
  for (size_t i = 0; i < SERIES_COUNT; i++) {
    if (this->counts_[i] == 0) {
      sample[i] = NO_DATA;
    } else {
      float mean = this->sums_[i] / this->counts_[i] / (i == SOC_SERIES ? 1.0f : 10.0f);
      sample[i] = static_cast<int16_t>(std::lround(std::clamp(mean, -32767.0f, 32767.0f)));
    }
  }
  this->sums_ = {};
  this->counts_ = {};

  LockGuard guard(this->lock_);
  this->samples_[this->next_] = sample;
  this->next_ = (this->next_ + 1) % SAMPLE_COUNT;
  this->stored_ = std::min(this->stored_ + 1, SAMPLE_COUNT);
  // Step by the exact interval, so the times of older samples don't drift.
  this->last_sample_ms_ += SAMPLE_SECONDS * 1000;
}

// The page sends the header of an HTTP digest login, which proves the password without showing it.
bool LxpWebUi::is_allowed(AsyncWebServerRequest *request) const {
  return request->authenticate(USERNAME, this->password_);
}

bool LxpWebUi::canHandle(AsyncWebServerRequest *request) const {
  char buffer[AsyncWebServerRequest::URL_BUF_SIZE];
  StringRef url = request->url_to(buffer);
  // web_server only changes something on a POST.  Take the ones without the password, to refuse them,
  // and leave it the rest.
  if (request->method() == HTTP_POST)
#ifdef LXP_WEBUI_BACKUP
    return url == "/webui/clock" || url == "/webui/registers" || url == "/webui/job" || !this->is_allowed(request);
#else
    return url == "/webui/clock" || !this->is_allowed(request);
#endif
  if (request->method() != HTTP_GET)
    return false;
#ifdef LXP_WEBUI_BACKUP
  if (url == "/webui/backup.js")
    return true;
#endif
  return url == "/webui/app.js" || url == "/webui/webui.js" || url == "/webui/colors.css" || url == "/webui/live" ||
         url == "/webui/history";
}

void LxpWebUi::handleRequest(AsyncWebServerRequest *request) {
  char buffer[AsyncWebServerRequest::URL_BUF_SIZE];
  StringRef url = request->url_to(buffer);
  if (request->method() == HTTP_POST) {
    if (!this->is_allowed(request)) {
      // Not requestAuthentication(): the browser would then show a login of its own over the page's.
      request->send(401);
#ifdef LXP_WEBUI_BACKUP
    } else if (url == "/webui/registers") {
      this->start_job_(request);
    } else if (url == "/webui/job") {
      this->send_job_(request);
#endif
    } else {
      this->set_clock_(request);
    }
    return;
  }
#ifdef LXP_WEBUI_BACKUP
  if (url == "/webui/backup.js") {
    this->send_gzip(request, "text/javascript", LXP_WEBUI_BACKUP_SCRIPT, LXP_WEBUI_BACKUP_SCRIPT_SIZE);
    return;
  }
#endif
  if (url == "/webui/app.js") {
    this->send_gzip(request, "text/javascript", LXP_WEBUI_APP, LXP_WEBUI_APP_SIZE);
  } else if (url == "/webui/webui.js") {
    this->send_gzip(request, "text/javascript", LXP_WEBUI_SCRIPT, LXP_WEBUI_SCRIPT_SIZE);
  } else if (url == "/webui/colors.css") {
    this->send_gzip(request, "text/css", LXP_WEBUI_COLORS, LXP_WEBUI_COLORS_SIZE);
  } else if (url == "/webui/live") {
    this->send_live_(request);
  } else {
    this->send_history_(request);
  }
}

// Runs in a task of its own, for one response.
void LxpWebUi::send_task(void *arg) {
  auto *send = static_cast<GzipSend *>(arg);
  // After a partial response, the browser has to start over on a new connection.  The web server closes
  // this one itself as soon as it has the request back.
  if (httpd_resp_send(send->request, reinterpret_cast<const char *>(send->data), send->size) != ESP_OK)
    shutdown(httpd_req_to_sockfd(send->request), SHUT_RDWR);
  httpd_req_async_handler_complete(send->request);
  delete send;  // NOLINT(cppcoreguidelines-owning-memory)
  vTaskDelete(nullptr);
}

void LxpWebUi::send_gzip(AsyncWebServerRequest *request, const char *type, const uint8_t *data, size_t size) {
  // The web server has only one task, and sending waits for the browser to take the data.  The scripts are
  // bigger than the socket's buffer, so one browser that drops off the Wi-Fi halfway would keep every other
  // request waiting until the send times out: 10 seconds or more.  So send it from another task.
  httpd_req_t *req = *request;
  httpd_resp_set_type(req, type);
  httpd_resp_set_hdr(req, "Content-Encoding", "gzip");
  httpd_req_t *copy = nullptr;
  if (httpd_req_async_handler_begin(req, &copy) == ESP_OK) {
    auto *send = new GzipSend{copy, data, size};  // NOLINT(cppcoreguidelines-owning-memory)
    if (xTaskCreate(send_task, "webui_send", SEND_TASK_STACK, send, uxTaskPriorityGet(nullptr), nullptr) == pdPASS)
      return;
    delete send;  // NOLINT(cppcoreguidelines-owning-memory)
    httpd_req_async_handler_complete(copy);
  }
  // Not enough memory for a task: send it from here after all.
  httpd_resp_send(req, reinterpret_cast<const char *>(data), size);
}

// {"online":true,"fault":false,...,"pv_power":1234,...}, with null for a value not read yet.
void LxpWebUi::send_live_(AsyncWebServerRequest *request) {
  std::string json;
  json.reserve(1024);
  json += this->controller_->get_module_offline() ? "{\"online\":false" : "{\"online\":true";
  json += ::time(nullptr) > CLOCK_SET ? ",\"clock\":true" : ",\"clock\":false";
  char item[64];
  for (const Flag &flag : this->flags_) {
    snprintf(item, sizeof(item), ",\"%s\":%s", flag.key,
             !flag.sensor->has_state() ? "null" : (flag.sensor->state ? "true" : "false"));
    json += item;
  }
  for (const Value &value : this->values_) {
    float state = value.sensor->state;
    if (std::isfinite(state)) {
      snprintf(item, sizeof(item), ",\"%s\":%.1f", value.key, state);
    } else {
      snprintf(item, sizeof(item), ",\"%s\":null", value.key);
    }
    json += item;
  }
  json += '}';
  auto *response = request->beginResponse(200, "application/json", json);
  response->addHeader("Cache-Control", "no-store");
  request->send(response);
}

// The browser's time, as ?epoch=<seconds since 1970, UTC>.  Without internet there's no other way to get it.
void LxpWebUi::set_clock_(AsyncWebServerRequest *request) {
  const time_t epoch = strtoll(request->arg("epoch").c_str(), nullptr, 10);
  if (epoch < CLOCK_SET || epoch > UINT32_MAX) {
    request->send(400);
    return;
  }
  // The automation has to run in the main loop.
  this->defer([this, epoch]() {
    const timeval now{.tv_sec = epoch, .tv_usec = 0};
    settimeofday(&now, nullptr);
    ESP_LOGI(TAG, "Clock set from the web interface");
    this->set_clock_trigger_.trigger();
  });
  request->send(200);
}

#ifdef LXP_WEBUI_BACKUP
// ?job=<number>&op=read&space=<holding or input>&start=&count=, or ?job=<number>&op=write&reg=&from=&to=.  The page picks
// the number.  The same one again is the same job, sent twice because the first answer got lost.
void LxpWebUi::start_job_(AsyncWebServerRequest *request) {
  // -1 for anything but a number up to max.
  auto number = [request](const char *name, uint32_t max) -> int64_t {
    const std::string text = request->arg(name).c_str();
    if (text.empty() || text.size() > 10 || text.find_first_not_of("0123456789") != std::string::npos)
      return -1;
    const uint64_t value = strtoull(text.c_str(), nullptr, 10);
    return value <= max ? static_cast<int64_t>(value) : -1;
  };
  const int64_t id = number("job", UINT32_MAX);
  const std::string op = request->arg("op").c_str(), space = request->arg("space").c_str();
  const bool write = op == "write";
  const int64_t start = number("start", 0xFFFF), count = number("count", 125);
  const int64_t reg = number("reg", 0xFFFF), from = number("from", 0xFFFF), to = number("to", 0xFFFF);
  const bool valid = write ? reg >= 0 && from >= 0 && to >= 0
                           : op == "read" && (space == "holding" || space == "input") && start >= 0 && count >= 1 &&
                                 start + count <= 0x10000;
  if (id < 1 || !valid) {
    request->send(400);
    return;
  }
  bool ours, busy;
  {
    LockGuard guard(this->lock_);
    ours = this->job_.id == id;
    busy = this->job_.busy && millis() - this->job_.started < JOB_TIMEOUT_MS;
    if (!ours && !busy) {
      this->job_ = Job{};
      this->job_.id = id;
      this->job_.busy = true;
      this->job_.started = millis();
    }
  }
  if (!ours && busy) {
    request->send(409);
    return;
  }
  if (!ours) {
    // The automations have to run in the main loop.
    const bool holding = space == "holding";
    this->defer([this, write, holding, start, count, reg, from, to]() {
      if (write) {
        this->write_trigger_.trigger(reg, from, to);
      } else {
        this->read_trigger_.trigger(holding, start, count);
      }
    });
  }
  request->send(200);
}

void LxpWebUi::finish_job(int code, const char *why, const std::vector<uint16_t> &words) {
  LockGuard guard(this->lock_);
  if (!this->job_.busy)
    return;
  this->job_.code = code;
  this->job_.why = why == nullptr ? "" : why;
  this->job_.words = words;
  this->job_.busy = false;
}

// {"state":"busy"}, {"state":"none"} for a number that isn't the last job's, such as after a reboot, or
// {"state":"done","code":0,"why":"","words":[...]}.
void LxpWebUi::send_job_(AsyncWebServerRequest *request) {
  const uint32_t id = strtoul(request->arg("job").c_str(), nullptr, 10);
  Job job;
  {
    LockGuard guard(this->lock_);
    job = this->job_;
  }
  std::string json;
  if (id == 0 || job.id != id) {
    json = "{\"state\":\"none\"}";
  } else if (job.busy) {
    json = "{\"state\":\"busy\"}";
  } else {
    json.reserve(64 + job.why.size() + job.words.size() * 6);
    // why is always one of our own texts, without quotes.
    json = "{\"state\":\"done\",\"code\":" + std::to_string(job.code) + ",\"why\":\"" + job.why + "\",\"words\":[";
    for (size_t i = 0; i < job.words.size(); i++) {
      if (i != 0)
        json += ',';
      json += std::to_string(job.words[i]);
    }
    json += "]}";
  }
  auto *response = request->beginResponse(200, "application/json", json);
  response->addHeader("Cache-Control", "no-store");
  request->send(response);
}
#endif

// Little-endian: uint32 seconds since the newest sample, uint16 seconds per sample, uint16 number of
// samples, then the samples, oldest first.  No clock is needed: the browser counts back from now.
void LxpWebUi::send_history_(AsyncWebServerRequest *request) {
  struct {
    uint32_t age;
    uint16_t interval;
    uint16_t count;
  } header{};
  std::string body;
  body.reserve(sizeof(header) + sizeof(this->samples_));
  {
    LockGuard guard(this->lock_);
    header = {(millis() - this->last_sample_ms_) / 1000, SAMPLE_SECONDS, static_cast<uint16_t>(this->stored_)};
    body.append(reinterpret_cast<const char *>(&header), sizeof(header));
    size_t first = (this->next_ + SAMPLE_COUNT - this->stored_) % SAMPLE_COUNT;
    for (size_t i = 0; i < this->stored_; i++) {
      const Sample &sample = this->samples_[(first + i) % SAMPLE_COUNT];
      body.append(reinterpret_cast<const char *>(sample.data()), sizeof(Sample));
    }
  }
  auto *response = request->beginResponse(200, "application/octet-stream", body);
  response->addHeader("Cache-Control", "no-store");
  request->send(response);
}

}  // namespace esphome::lxp_webui
