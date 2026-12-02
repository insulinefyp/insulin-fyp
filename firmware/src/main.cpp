// Insulin delivery research prototype — device firmware.
//
// Stage 8.1: networking, temperature, display and motor control. The motor
// is driven here only through a test endpoint; the validated delivery
// command path arrives at 8.2.
//
// The device never pushes to the backend. All communication is the backend
// polling this device.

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

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

static const char* FIRMWARE_VERSION = "0.8.1";
static const uint16_t HTTP_PORT = 80;

#define RGB_LED_PIN 48
#define NUM_LEDS 1
static const uint8_t LED_BRIGHTNESS = 10;

// Shared I2C bus: BME280 and SSD1306.
#define I2C_SDA_PIN 4
#define I2C_SCL_PIN 14

// ULN2003 driver inputs.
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
// Priority: critical temperature, then motor running, then warning, then
// normal. Critical outranks everything because it means the insulin may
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

    if (motorBusy()) {
      setColor(255, 0, 255);   // magenta while the motor is turning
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
  // Skipped while the motor runs: a 20 ms delay here would stall stepping
  // and the magenta state is more useful than the poll blink.
  if (motorBusy()) return;

  setColor(255, 255, 255);
  delay(20);
  applyStateColor();
}

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------

void refreshDisplay() {
  DisplayState s;
  s.deviceState = stateName();
  s.wifiConnected = (WiFi.status() == WL_CONNECTED);
  s.rssi = WiFi.RSSI();
  s.ipAddress = WiFi.localIP().toString();
  s.uptimeSeconds = (millis() - bootMillis) / 1000;
  s.temperature = temperatureGet();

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

void addMotor(JsonDocument& doc) {
  MotorState m = motorGet();

  JsonObject motor = doc["motor"].to<JsonObject>();
  motor["present"] = m.present;
  motor["busy"] = m.busy;
  motor["energised"] = m.energised;
  motor["stepsRemaining"] = m.stepsRemaining;
  motor["stepsCompleted"] = m.stepsCompleted;
  motor["totalStepsForward"] = m.totalStepsForward;
  motor["totalStepsReverse"] = m.totalStepsReverse;
  motor["halfStepsPerRevolution"] = MOTOR_HALF_STEPS_PER_REV;
  motor["maxStepsPerCommand"] = MOTOR_MAX_STEPS_PER_COMMAND;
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
  addMotor(doc);

  JsonObject display = doc["display"].to<JsonObject>();
  display["present"] = displayPresent();
  display["address"] = displayAddress();

  JsonObject subsystems = doc["subsystems"].to<JsonObject>();
  subsystems["temperature"] =
      temperatureSensorPresent() ? "ready" : "not_available";
  // Honest about scope: the motor turns, but no validated delivery path
  // exists yet. That arrives at 8.2.
  subsystems["delivery"] = "test_only";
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
    doc["detail"] = "Temperature must be between -40 and 125 C";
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

// Test only. POST /test/motor?steps=4096 runs the motor; a negative value
// reverses. DELETE stops immediately. This endpoint does no validation
// beyond the firmware step limit — the validated path arrives at 8.2.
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
    doc["detail"] = "Supply a step count as ?steps=<n>, negative to reverse";
    sendJson(400, doc);
    return;
  }

  int32_t steps = server.arg("steps").toInt();

  if (motorBusy()) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["error"] = "motor_busy";
    doc["stepsRemaining"] = motorGet().stepsRemaining;
    sendJson(409, doc);
    return;
  }

  if (!motorStart(steps)) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["error"] = "rejected";
    doc["detail"] = "Step count is zero or exceeds the firmware limit";
    doc["maxStepsPerCommand"] = MOTOR_MAX_STEPS_PER_COMMAND;
    sendJson(400, doc);
    return;
  }

  applyStateColor();

  JsonDocument doc;
  doc["ok"] = true;
  doc["steps"] = steps;
  doc["estimatedSeconds"] =
      (abs(steps) * MOTOR_STEP_INTERVAL_US) / 1000000.0f;
  sendJson(200, doc);
}

void handleRoot() {
  TemperatureReading t = temperatureGet();
  MotorState m = motorGet();

  String tempLine;
  if (t.available) {
    tempLine = String(t.celsius, 1) + " &deg;C (" +
               String(temperatureStatusName(t.status)) + ")" +
               (t.simulated ? " <b>SIMULATED</b>" : "");
  } else {
    tempLine = "unavailable";
  }

  String html = "<!DOCTYPE html><html><head><meta charset='utf-8'>"
                "<title>Insulin Pump Device</title></head><body>"
                "<h2>Insulin delivery prototype &mdash; device</h2>"
                "<p>Firmware " + String(FIRMWARE_VERSION) + "</p>"
                "<p>State: <b>" + String(stateName()) + "</b></p>"
                "<p>IP: " + WiFi.localIP().toString() + "</p>"
                "<p>Uptime: " + String((millis() - bootMillis) / 1000) + " s</p>"
                "<p>Polls served: " + String(pollCount) + "</p>"
                "<hr>"
                "<p>Sensor: " + String(temperatureChipName()) +
                (temperatureSensorPresent()
                     ? " at 0x" + String(temperatureAddress(), HEX)
                     : "") + "</p>"
                "<p>Temperature: " + tempLine + "</p>"
                "<p>Display: " +
                (displayPresent()
                     ? "SSD1306 at 0x" + String(displayAddress(), HEX)
                     : "not detected") + "</p>"
                "<p>Motor: " + String(m.busy ? "running" : "idle") +
                ", " + String(m.totalStepsForward) + " fwd / " +
                String(m.totalStepsReverse) + " rev steps total</p>"
                "<hr>"
                "<p><a href='/status'>/status</a> (JSON, polled by backend)</p>"
                "<p><a href='/health'>/health</a> (JSON, liveness)</p>"
                "<hr><p><small>Academic research prototype. "
                "Not for clinical use.</small></p>"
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

    if (TEST_CONTROLS_ENABLED) {
      server.on("/test/temperature", HTTP_POST, handleTestTemperature);
      server.on("/test/temperature", HTTP_DELETE, handleTestTemperature);
      server.on("/test/motor", HTTP_POST, handleTestMotor);
      server.on("/test/motor", HTTP_DELETE, handleTestMotor);
      Serial.println("  Test controls enabled (/test/temperature, /test/motor)");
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

    // Losing the network while the motor runs leaves nothing able to stop
    // it. The safe response is to halt.
    if (motorBusy()) {
      Serial.println("  Motor halted: network lost mid-move.");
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

  // Motor first, so its pins are driven LOW before anything else runs. A
  // floating ULN2003 input can energise a coil.
  motorBegin(MOTOR_IN1_PIN, MOTOR_IN2_PIN, MOTOR_IN3_PIN, MOTOR_IN4_PIN);
  Serial.print("Motor on IN1=");
  Serial.print(MOTOR_IN1_PIN);
  Serial.print(" IN2=");
  Serial.print(MOTOR_IN2_PIN);
  Serial.print(" IN3=");
  Serial.print(MOTOR_IN3_PIN);
  Serial.print(" IN4=");
  Serial.print(MOTOR_IN4_PIN);
  Serial.print(", ");
  Serial.print(MOTOR_HALF_STEPS_PER_REV);
  Serial.println(" half-steps per revolution");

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
    TemperatureReading t = temperatureGet();
    if (t.available) {
      Serial.print("  Reading: ");
      Serial.print(t.celsius, 1);
      Serial.print(" C (");
      Serial.print(temperatureStatusName(t.status));
      Serial.println(")");
    }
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
  // Stepping first and every pass: it is the only time-critical work here.
  motorUpdate();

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
