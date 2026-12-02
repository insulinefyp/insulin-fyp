#pragma once

#include <Arduino.h>

// Delivery subsystem — the policy layer above the motor.
//
// Owns the units-to-steps conversion and the firmware's own dose limit.
// motor.cpp knows nothing about insulin; this module knows nothing about
// coil sequences. Changing the pump hardware touches motor.cpp only.

// CALIBRATION CONSTANT — must be measured, not assumed.
//
// Set by running a known number of steps and measuring the volume actually
// moved. Until the pump is built and measured, this is a placeholder chosen
// so a dose is visible on the bench: 8 U (the test patient's max bolus)
// turns the shaft half a revolution over about six seconds.
static const int32_t DELIVERY_STEPS_PER_UNIT = 256;

// INDEPENDENT FIRMWARE LIMIT — the second validation layer.
//
// Deliberately NOT the patient's max bolus. The firmware has no knowledge of
// patient parameters; if it fetched them it would no longer be independent.
// This is an absolute ceiling that catches gross failures: a unit-conversion
// bug, a corrupted value, a runaway loop. Subtler errors are the backend's
// responsibility, and the two layers are meant to fail differently.
static const float DELIVERY_MAX_UNITS_PER_COMMAND = 25.0f;
static const float DELIVERY_MIN_UNITS_PER_COMMAND = 0.05f;

enum DeliveryState {
  DELIVERY_IDLE,
  DELIVERY_RUNNING,
  DELIVERY_COMPLETE,
  DELIVERY_ABORTED
};

enum DeliveryResult {
  DELIVERY_ACCEPTED,
  DELIVERY_REJECTED_BUSY,
  DELIVERY_REJECTED_TOO_LARGE,
  DELIVERY_REJECTED_TOO_SMALL,
  DELIVERY_REJECTED_NOT_READY,
  DELIVERY_DUPLICATE
};

struct DeliveryStatus {
  DeliveryState state;
  String commandId;
  float requestedUnits;
  float deliveredUnits;     // derived from steps actually completed
  int32_t requestedSteps;
  int32_t completedSteps;
  uint32_t startedAtMillis;
  uint32_t durationMillis;  // of the last completed or aborted delivery
  float totalUnitsDelivered;
  uint32_t commandCount;
};

void deliveryBegin();

// Call from loop(). Watches the motor and closes out a finished delivery.
void deliveryUpdate();

// Returns ACCEPTED, DUPLICATE, or a rejection reason. A repeated commandId
// returns DUPLICATE without moving the motor: a backend retry after a lost
// response must never deliver twice.
DeliveryResult deliveryStart(const String& commandId, float units);

// Halts mid-delivery. The partial amount already delivered is retained and
// reported, because the system must know what actually went in.
void deliveryAbort();

DeliveryStatus deliveryGet();
bool deliveryActive();

const char* deliveryStateName(DeliveryState state);
const char* deliveryResultName(DeliveryResult result);
