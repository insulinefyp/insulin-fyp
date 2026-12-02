#pragma once

#include <Arduino.h>
#include "temperature.h"

// Display subsystem.
//
// The display is driven from state rather than written to directly: callers
// hand it what the device currently knows and it renders a whole frame. No
// code path can leave half the screen showing something stale.

struct DisplayState {
  const char* deviceState;
  bool wifiConnected;
  int32_t rssi;
  String ipAddress;
  uint32_t uptimeSeconds;
  TemperatureReading temperature;

  // While a delivery runs, the bottom row shows its progress instead of the
  // address: during a delivery that is what someone watching needs to see.
  bool deliveryActive;
  float deliveryRequestedUnits;
  float deliveryDeliveredUnits;
};

bool displayBegin();
bool displayPresent();
uint8_t displayAddress();
void displayUpdate(const DisplayState& state);
void displayBootMessage(const char* line);
