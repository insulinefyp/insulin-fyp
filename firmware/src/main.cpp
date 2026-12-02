// Insulin delivery research prototype — device firmware.
//
// Stage 8.2: networking, temperature, display, motor and the delivery
// endpoint. Commands arrive in units; this device converts them to steps
// and re-validates against its own limit before actuating.
//
// The device never pushes to the backend. All communication is the backend
// polling or commanding this device.

#include "soc/soc.h"
#include "soc/rtc_cntl_reg.h"
#include <WiFi.h>
#include <WebServer.h>
#include <ESPmDNS.h>
#include <ArduinoJson.h>
#include <Adafruit_NeoPixel.h>

#include "secrets.h"
#include "temperature.h"
#include "display.h"
#include "motor.h"
#include "delivery.h"

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

static const char* FIRMWARE_VERSION = "0.8.2";
static const uint16_t HTTP_PORT = 80;

#define RGB_LED_PIN 48
#define NUM_LEDS 1
static const uint8_t LED_BRIGHTNESS = 10;

#define I2C_SDA_PIN 4
#define I2C_SCL_PIN 14

#define MOTOR_IN1_PIN 5
#define MOTOR_IN2_PIN 6
#define MOTOR_IN3_PIN 7
#define MOTOR_IN4_PIN 15

static const int WIFI_MAX_ATTEMPTS = 30;
static const uint16_t WIFI_ATTEMPT_DELAY_MS = 500;
static const uint32_t WIFI_CHECK_INTERVAL_MS = 5000;
static const uint32_t WIFI_RECONNECT_COOLDOWN_MS = 10000;

static const bool TEST_CONTROLS_ENABLED = true;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

Adafruit_NeoPixel rgbLed(NUM_LEDS, RGB_LED_PIN, NEO_GRB + NEO_KHZ800);
WebServer server(HTTP_PORT);

static uint32_t bootMillis = 0;
static uint32_t lastWifiCheck = 0;
static uint32_t lastReconnectAttempt = 0;
static uint32_t pollCount = 0;
static bool serverStarted = false;

// ---------------------------------------------------------------------------
// LED status
//
// Priority: critical temperature, then delivery in progress, then warning,
// then normal. Critical outranks delivery because it means the insulin may
// already be compromised.
// ---------------------------------------------------------------------------

enum DeviceState {
  STATE_BOOTING,
  STATE_CONNECTING,
  STATE_READY,
  STATE_WIFI_FAILED
};

static DeviceState deviceState = STATE_BOOTING;

void setColor(uint8_t r, uint8_t g, uint8_t b) {
  rgbLed.setPixelColor(0, rgbLed.Color(r, g, b));
  rgbLed.show();
}

void applyStateColor() {
  if (deviceState == STATE_READY) {
    TemperatureReading t = temperatureGet();

    if (t.available &&
        (t.status == TEMP_CRITICAL_HOT || t.status == TEMP_CRITICAL_COLD)) {
      setColor(255, 0, 0);
      return;
    }

    if (deliveryActive() || motorBusy()) {
      setColor(255, 0, 255);   // magenta while delivering
      return;
    }

    if (t.available && t.status == TEMP_WARNING_HOT) {
      setColor(255, 90, 0);
      return;
    }

    setColor(0, 255, 0);
    return;
  }

  switch (deviceState) {
    case STATE_BOOTING:     setColor(0, 0, 0);   break;
    case STATE_CONNECTING:  setColor(0, 0, 255); break;
    case STATE_WIFI_FAILED: setColor(255, 0, 0); break;
    default: break;
  }
}

void setState(DeviceState next) {
  deviceState = next;
  applyStateColor();
}

const char* stateName() {
  switch (deviceState) {
    case STATE_BOOTING:     return "booting";
    case STATE_CONNECTING:  return "connecting";
    case STATE_READY:       return "ready";
    case STATE_WIFI_FAILED: return "wifi_failed";
  }
  return "unknown";
}

void blinkActivity() {
  // Skipped mid-delivery: a 20 ms delay would stall stepping, and magenta
  // is more informative than the poll blink.
  if (deliveryActive() || motorBusy()) return;

  setColor(255, 255, 255);
  delay(20);
  applyStateColor();
}

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------

void refreshDisplay() {
  DeliveryStatus d = deliveryGet();

  DisplayState s;
  s.deviceState = stateName();
  s.wifiConnected = (WiFi.status() == WL_CONNECTED);
  s.rssi = WiFi.RSSI();
  s.ipAddress = WiFi.localIP().toString();
  s.uptimeSeconds = (millis() - bootMillis) / 1000;
  s.temperature = temperatureGet();
  s.deliveryActive = (d.state == DELIVERY_RUNNING);
  s.deliveryRequestedUnits = d.requestedUnits;
  s.deliveryDeliveredUnits = d.deliveredUnits;

  displayUpdate(s);
}

// ---------------------------------------------------------------------------
// HTTP handlers
// ---------------------------------------------------------------------------

void sendJson(int code, JsonDocument& doc) {
  String out;
  serializeJson(doc, out);
  server.send(code, "application/json", out);
}

void addTemperature(JsonDocument& doc) {
  TemperatureReading t = temperatureGet();

  JsonObject temp = doc["temperature"].to<JsonObject>();
  temp["available"] = t.available;
  temp["status"] = temperatureStatusName(t.status);
  temp["simulated"] = t.simulated;
  temp["sensorPresent"] = temperatureSensorPresent();
  temp["chip"] = temperatureChipName();

  if (t.available) {
    temp["celsius"] = roundf(t.celsius * 10.0f) / 10.0f;
    temp["ageSeconds"] = t.ageMillis / 1000;
  } else {
    temp["celsius"] = nullptr;
    temp["ageSeconds"] = nullptr;
  }

  JsonObject limits = temp["thresholds"].to<JsonObject>();
  limits["criticalLowC"] = TEMP_CRITICAL_LOW_C;
  limits["warningHighC"] = TEMP_WARNING_HIGH_C;
  limits["criticalHighC"] = TEMP_CRITICAL_HIGH_C;
}

void addDelivery(JsonDocument& doc) {
  DeliveryStatus d = deliveryGet();
  MotorState m = motorGet();

  JsonObject del = doc["delivery"].to<JsonObject>();
  del["state"] = deliveryStateName(d.state);
  del["active"] = (d.state == DELIVERY_RUNNING);
  del["commandId"] = d.commandId.length() ? d.commandId : String("");
  del["requestedUnits"] = roundf(d.requestedUnits * 100.0f) / 100.0f;
  del["deliveredUnits"] = roundf(d.deliveredUnits * 100.0f) / 100.0f;
  del["requestedSteps"] = d.requestedSteps;
  del["completedSteps"] = d.completedSteps;
  del["durationMillis"] = d.durationMillis;
  del["totalUnitsDelivered"] = roundf(d.totalUnitsDelivered * 100.0f) / 100.0f;
  del["commandCount"] = d.commandCount;

  // The firmware's own limits, reported so the backend can verify they are
  // what it expects rather than assuming.
  JsonObject lim = del["firmwareLimits"].to<JsonObject>();
  lim["maxUnitsPerCommand"] = DELIVERY_MAX_UNITS_PER_COMMAND;
  lim["minUnitsPerCommand"] = DELIVERY_MIN_UNITS_PER_COMMAND;
  lim["stepsPerUnit"] = DELIVERY_STEPS_PER_UNIT;
  lim["maxStepsPerCommand"] = MOTOR_MAX_STEPS_PER_COMMAND;

  JsonObject mot = del["motor"].to<JsonObject>();
  mot["busy"] = m.busy;
  mot["energised"] = m.energised;
  mot["stepsRemaining"] = m.stepsRemaining;
  mot["halfStepsPerRevolution"] = MOTOR_HALF_STEPS_PER_REV;
}

void handleStatus() {
  pollCount++;

  JsonDocument doc;
  doc["deviceId"] = DEVICE_HOSTNAME;
  doc["firmwareVersion"] = FIRMWARE_VERSION;
  doc["state"] = stateName();
  doc["ready"] = (deviceState == STATE_READY);
  doc["uptimeSeconds"] = (millis() - bootMillis) / 1000;
  doc["freeHeapBytes"] = ESP.getFreeHeap();
  doc["pollCount"] = pollCount;

  JsonObject wifi = doc["wifi"].to<JsonObject>();
  wifi["connected"] = (WiFi.status() == WL_CONNECTED);
  wifi["ssid"] = WiFi.SSID();
  wifi["ip"] = WiFi.localIP().toString();
  wifi["rssi"] = WiFi.RSSI();

  addTemperature(doc);
  addDelivery(doc);

  JsonObject display = doc["display"].to<JsonObject>();
  display["present"] = displayPresent();
  display["address"] = displayAddress();

  JsonObject subsystems = doc["subsystems"].to<JsonObject>();
  subsystems["temperature"] =
      temperatureSensorPresent() ? "ready" : "not_available";
  subsystems["delivery"] = motorGet().present ? "ready" : "not_available";
  subsystems["display"] = displayPresent() ? "ready" : "not_available";

  blinkActivity();
  sendJson(200, doc);
}

void handleHealth() {
  JsonDocument doc;
  doc["ok"] = true;
  doc["uptimeSeconds"] = (millis() - bootMillis) / 1000;
  sendJson(200, doc);
}

// POST /deliver  { "commandId": "...", "units": 2.5 }
//
// The second validation layer. The backend has already checked this dose
// against the patient's parameters; this checks it against the firmware's
// own absolute limit, which knows nothing about the patient.
void handleDeliver() {
  String body = server.arg("plain");

  JsonDocument req;
  DeserializationError err = deserializeJson(req, body);

  if (err) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["error"] = "invalid_json";
    doc["detail"] = err.c_str();
    sendJson(400, doc);
    return;
  }

  if (!req["units"].is<float>() && !req["units"].is<int>()) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["error"] = "missing_units";
    doc["detail"] = "Body must contain a numeric units field";
    sendJson(400, doc);
    return;
  }

  String commandId = req["commandId"].is<const char*>()
                         ? String((const char*)req["commandId"])
                         : String("");
  float units = req["units"].as<float>();

  DeliveryResult result = deliveryStart(commandId, units);

  if (result == DELIVERY_DUPLICATE) {
    // Not an error. The backend retried after a lost response; it gets the
    // original outcome instead of a second delivery.
    DeliveryStatus d = deliveryGet();

    JsonDocument doc;
    doc["ok"] = true;
    doc["accepted"] = false;
    doc["duplicate"] = true;
    doc["commandId"] = commandId;
    doc["state"] = deliveryStateName(d.state);
    doc["deliveredUnits"] = roundf(d.deliveredUnits * 100.0f) / 100.0f;
    sendJson(200, doc);
    return;
  }

  if (result != DELIVERY_ACCEPTED) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["accepted"] = false;
    doc["error"] = deliveryResultName(result);
    doc["commandId"] = commandId;
    doc["requestedUnits"] = units;
    doc["maxUnitsPerCommand"] = DELIVERY_MAX_UNITS_PER_COMMAND;
    doc["minUnitsPerCommand"] = DELIVERY_MIN_UNITS_PER_COMMAND;

    int code = (result == DELIVERY_REJECTED_BUSY) ? 409 : 400;
    sendJson(code, doc);
    return;
  }

  applyStateColor();
  refreshDisplay();

  DeliveryStatus d = deliveryGet();

  Serial.print("[delivery] accepted ");
  Serial.print(units, 2);
  Serial.print(" U = ");
  Serial.print(d.requestedSteps);
  Serial.print(" steps, id=");
  Serial.println(commandId);

  JsonDocument doc;
  doc["ok"] = true;
  doc["accepted"] = true;
  doc["commandId"] = commandId;
  doc["units"] = units;
  doc["steps"] = d.requestedSteps;
  doc["estimatedSeconds"] =
      (d.requestedSteps * MOTOR_STEP_INTERVAL_US) / 1000000.0f;
  sendJson(202, doc);
}

// DELETE /deliver — halt mid-delivery. The partial amount is retained and
// reported, because the system must know what actually went in.
void handleDeliverAbort() {
  DeliveryStatus before = deliveryGet();
  bool wasRunning = (before.state == DELIVERY_RUNNING);

  deliveryAbort();
  applyStateColor();
  refreshDisplay();

  DeliveryStatus after = deliveryGet();

  if (wasRunning) {
    Serial.print("[delivery] aborted after ");
    Serial.print(after.deliveredUnits, 2);
    Serial.println(" U");
  }

  JsonDocument doc;
  doc["ok"] = true;
  doc["wasRunning"] = wasRunning;
  doc["state"] = deliveryStateName(after.state);
  doc["deliveredUnits"] = roundf(after.deliveredUnits * 100.0f) / 100.0f;
  doc["requestedUnits"] = roundf(after.requestedUnits * 100.0f) / 100.0f;
  sendJson(200, doc);
}

void handleTestTemperature() {
  if (server.method() == HTTP_DELETE) {
    temperatureClearOverride();
    applyStateColor();
    refreshDisplay();

    JsonDocument doc;
    doc["ok"] = true;
    doc["overrideActive"] = false;
    sendJson(200, doc);
    return;
  }

  if (!server.hasArg("c")) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["error"] = "missing_parameter";
    doc["detail"] = "Supply a temperature as ?c=<celsius>";
    sendJson(400, doc);
    return;
  }

  float celsius = server.arg("c").toFloat();

  if (celsius < -40.0f || celsius > 125.0f) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["error"] = "out_of_range";
    sendJson(400, doc);
    return;
  }

  temperatureSetOverride(celsius);
  applyStateColor();
  refreshDisplay();

  JsonDocument doc;
  doc["ok"] = true;
  doc["overrideActive"] = true;
  doc["celsius"] = celsius;
  doc["status"] = temperatureStatusName(classifyTemperature(celsius));
  sendJson(200, doc);
}

// Raw step control, kept for mechanical testing and calibration. It bypasses
// the units layer entirely, which is why it sits behind TEST_CONTROLS_ENABLED.
void handleTestMotor() {
  if (server.method() == HTTP_DELETE) {
    motorStop();
    applyStateColor();

    JsonDocument doc;
    doc["ok"] = true;
    doc["stopped"] = true;
    sendJson(200, doc);
    return;
  }

  if (!server.hasArg("steps")) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["error"] = "missing_parameter";
    sendJson(400, doc);
    return;
  }

  if (deliveryActive()) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["error"] = "delivery_in_progress";
    sendJson(409, doc);
    return;
  }

  int32_t steps = server.arg("steps").toInt();

  if (!motorStart(steps)) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["error"] = "rejected";
    doc["maxStepsPerCommand"] = MOTOR_MAX_STEPS_PER_COMMAND;
    sendJson(400, doc);
    return;
  }

  applyStateColor();

  JsonDocument doc;
  doc["ok"] = true;
  doc["steps"] = steps;
  doc["estimatedSeconds"] = (abs(steps) * MOTOR_STEP_INTERVAL_US) / 1000000.0f;
  sendJson(200, doc);
}

void handleRoot() {
  TemperatureReading t = temperatureGet();
  DeliveryStatus d = deliveryGet();

  String tempLine = t.available
                        ? String(t.celsius, 1) + " &deg;C (" +
                              String(temperatureStatusName(t.status)) + ")" +
                              (t.simulated ? " <b>SIMULATED</b>" : "")
                        : "unavailable";

  String html = "<!DOCTYPE html><html><head><meta charset='utf-8'>"
                "<title>Insulin Pump Device</title></head><body>"
                "<h2>Insulin delivery prototype &mdash; device</h2>"
                "<p>Firmware " + String(FIRMWARE_VERSION) + "</p>"
                "<p>State: <b>" + String(stateName()) + "</b></p>"
                "<p>IP: " + WiFi.localIP().toString() + "</p>"
                "<p>Uptime: " + String((millis() - bootMillis) / 1000) + " s</p>"
                "<hr>"
                "<p>Temperature: " + tempLine + "</p>"
                "<p>Delivery: <b>" + String(deliveryStateName(d.state)) +
                "</b>, " + String(d.deliveredUnits, 2) + " / " +
                String(d.requestedUnits, 2) + " U</p>"
                "<p>Total delivered: " + String(d.totalUnitsDelivered, 2) +
                " U over " + String(d.commandCount) + " commands</p>"
                "<p>Firmware limit: " +
                String(DELIVERY_MAX_UNITS_PER_COMMAND, 1) + " U per command, " +
                String(DELIVERY_STEPS_PER_UNIT) + " steps per unit</p>"
                "<hr>"
                "<p><a href='/status'>/status</a> (JSON, polled by backend)</p>"
                "<p><a href='/health'>/health</a> (JSON, liveness)</p>"
                "<hr><p><small>Academic research prototype. "
                "Not for clinical use. This rig pumps water.</small></p>"
                "</body></html>";
  server.send(200, "text/html", html);
}

void handleNotFound() {
  JsonDocument doc;
  doc["ok"] = false;
  doc["error"] = "not_found";
  doc["path"] = server.uri();
  sendJson(404, doc);
}

// ---------------------------------------------------------------------------
// Wi-Fi
// ---------------------------------------------------------------------------

bool connectWifi() {
  setState(STATE_CONNECTING);
  displayBootMessage("Connecting WiFi...");

  WiFi.mode(WIFI_STA);
  WiFi.setHostname(DEVICE_HOSTNAME);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  Serial.print("Connecting to WiFi");

  int attempts = 0;
  while (WiFi.status() != WL_CONNECTED && attempts < WIFI_MAX_ATTEMPTS) {
    delay(WIFI_ATTEMPT_DELAY_MS);
    Serial.print(".");
    attempts++;
  }
  Serial.println();

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("Failed to connect to WiFi.");
    setState(STATE_WIFI_FAILED);
    displayBootMessage("WiFi FAILED");
    return false;
  }

  Serial.println("WiFi connected.");
  Serial.print("  SSID: ");
  Serial.println(WiFi.SSID());
  Serial.print("  IP address: ");
  Serial.println(WiFi.localIP());
  Serial.print("  Signal: ");
  Serial.print(WiFi.RSSI());
  Serial.println(" dBm");

  for (int i = 0; i < 3; i++) {
    setColor(0, 255, 0);
    delay(300);
    setColor(0, 0, 0);
    delay(300);
  }

  setState(STATE_READY);
  return true;
}

void startServices() {
  if (MDNS.begin(DEVICE_HOSTNAME)) {
    MDNS.addService("http", "tcp", HTTP_PORT);
    Serial.print("  Also reachable at http://");
    Serial.print(DEVICE_HOSTNAME);
    Serial.println(".local");
  } else {
    Serial.println("  mDNS failed to start (IP address still works)");
  }

  if (!serverStarted) {
    server.on("/", handleRoot);
    server.on("/status", handleStatus);
    server.on("/health", handleHealth);
    server.on("/deliver", HTTP_POST, handleDeliver);
    server.on("/deliver", HTTP_DELETE, handleDeliverAbort);

    if (TEST_CONTROLS_ENABLED) {
      server.on("/test/temperature", HTTP_POST, handleTestTemperature);
      server.on("/test/temperature", HTTP_DELETE, handleTestTemperature);
      server.on("/test/motor", HTTP_POST, handleTestMotor);
      server.on("/test/motor", HTTP_DELETE, handleTestMotor);
      Serial.println("  Test controls enabled");
    }

    server.onNotFound(handleNotFound);
    server.begin();
    serverStarted = true;
    Serial.println("HTTP server started.");
  }
}

void maintainWifi() {
  uint32_t now = millis();

  if (now - lastWifiCheck < WIFI_CHECK_INTERVAL_MS) return;
  lastWifiCheck = now;

  if (WiFi.status() == WL_CONNECTED) {
    if (deviceState != STATE_READY) {
      Serial.println("WiFi recovered.");
      Serial.print("  IP address: ");
      Serial.println(WiFi.localIP());
      setState(STATE_READY);
      startServices();
    }
    return;
  }

  if (deviceState == STATE_READY) {
    Serial.println("WiFi connection lost.");
    setState(STATE_WIFI_FAILED);

    // Nothing can stop a delivery once the network is gone, so it stops
    // itself. The partial amount is recorded and reported on reconnection.
    if (deliveryActive()) {
      Serial.println("  Delivery aborted: network lost mid-delivery.");
      deliveryAbort();
    } else if (motorBusy()) {
      motorStop();
    }
  }

  if (now - lastReconnectAttempt < WIFI_RECONNECT_COOLDOWN_MS) return;
  lastReconnectAttempt = now;

  Serial.println("Attempting to reconnect...");
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

// ---------------------------------------------------------------------------

void setup() {
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0);

  bootMillis = millis();

  Serial.begin(115200);
  delay(2000);

  rgbLed.begin();
  rgbLed.setBrightness(LED_BRIGHTNESS);
  setState(STATE_BOOTING);

  Serial.println();
  Serial.println("=====================================");
  Serial.print("Insulin delivery prototype — firmware ");
  Serial.println(FIRMWARE_VERSION);
  Serial.println("Academic research prototype. Not for clinical use.");
  Serial.println("=====================================");

  motorBegin(MOTOR_IN1_PIN, MOTOR_IN2_PIN, MOTOR_IN3_PIN, MOTOR_IN4_PIN);
  deliveryBegin();

  Serial.print("Delivery: ");
  Serial.print(DELIVERY_STEPS_PER_UNIT);
  Serial.print(" steps/unit, firmware limit ");
  Serial.print(DELIVERY_MAX_UNITS_PER_COMMAND, 1);
  Serial.println(" U per command");

  Serial.print("I2C bus on SDA=");
  Serial.print(I2C_SDA_PIN);
  Serial.print(" SCL=");
  Serial.println(I2C_SCL_PIN);

  if (temperatureBegin(I2C_SDA_PIN, I2C_SCL_PIN)) {
    Serial.print("  Sensor: ");
    Serial.print(temperatureChipName());
    Serial.print(" at 0x");
    Serial.println(temperatureAddress(), HEX);
    temperatureUpdate();
  } else {
    Serial.println("  Sensor: none found, temperature reports unavailable");
  }

  if (displayBegin()) {
    Serial.print("  Display: SSD1306 at 0x");
    Serial.println(displayAddress(), HEX);
    displayBootMessage("Starting...");
  } else {
    Serial.println("  Display: none found, continuing without it");
  }

  if (connectWifi()) {
    startServices();
  }

  refreshDisplay();
}

void loop() {
  motorUpdate();
  deliveryUpdate();

  server.handleClient();
  maintainWifi();
  temperatureUpdate();
  refreshDisplay();

  static uint32_t lastLedRefresh = 0;
  if (millis() - lastLedRefresh > 500) {
    lastLedRefresh = millis();
    applyStateColor();
  }
}
