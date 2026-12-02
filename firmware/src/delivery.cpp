#include "delivery.h"
#include "motor.h"

static DeliveryState state = DELIVERY_IDLE;
static String currentCommandId = "";
static String lastCommandId = "";
static float requestedUnits = 0.0f;
static int32_t requestedSteps = 0;
static uint32_t startedAtMillis = 0;
static uint32_t durationMillis = 0;
static int32_t completedStepsAtEnd = 0;
static float totalUnitsDelivered = 0.0f;
static uint32_t commandCount = 0;

static int32_t unitsToSteps(float units) {
  return (int32_t)lroundf(units * DELIVERY_STEPS_PER_UNIT);
}

static float stepsToUnits(int32_t steps) {
  return (float)steps / (float)DELIVERY_STEPS_PER_UNIT;
}

void deliveryBegin() {
  state = DELIVERY_IDLE;
  currentCommandId = "";
  lastCommandId = "";
}

DeliveryResult deliveryStart(const String& commandId, float units) {
  // A repeated id means the backend did not see our reply and retried. The
  // original outcome is returned unchanged rather than delivering again.
  if (commandId.length() > 0 && commandId == lastCommandId) {
    return DELIVERY_DUPLICATE;
  }

  if (state == DELIVERY_RUNNING || motorBusy()) {
    return DELIVERY_REJECTED_BUSY;
  }

  if (!isfinite(units)) return DELIVERY_REJECTED_TOO_SMALL;
  if (units < DELIVERY_MIN_UNITS_PER_COMMAND) return DELIVERY_REJECTED_TOO_SMALL;
  if (units > DELIVERY_MAX_UNITS_PER_COMMAND) return DELIVERY_REJECTED_TOO_LARGE;

  int32_t steps = unitsToSteps(units);
  if (steps <= 0) return DELIVERY_REJECTED_TOO_SMALL;

  // motorStart applies its own step ceiling. Both checks stay: this one is
  // about dose, that one is about mechanism.
  if (!motorStart(steps)) return DELIVERY_REJECTED_NOT_READY;

  state = DELIVERY_RUNNING;
  currentCommandId = commandId;
  lastCommandId = commandId;
  requestedUnits = units;
  requestedSteps = steps;
  startedAtMillis = millis();
  durationMillis = 0;
  completedStepsAtEnd = 0;
  commandCount++;

  return DELIVERY_ACCEPTED;
}

void deliveryAbort() {
  if (state != DELIVERY_RUNNING) return;

  // Captured before stopping: what actually went in is not the same as what
  // was asked for, and the record must reflect reality.
  completedStepsAtEnd = motorGet().stepsCompleted;
  motorStop();

  totalUnitsDelivered += stepsToUnits(completedStepsAtEnd);
  durationMillis = millis() - startedAtMillis;
  state = DELIVERY_ABORTED;
}

void deliveryUpdate() {
  if (state != DELIVERY_RUNNING) return;
  if (motorBusy()) return;

  completedStepsAtEnd = motorGet().stepsCompleted;
  totalUnitsDelivered += stepsToUnits(completedStepsAtEnd);
  durationMillis = millis() - startedAtMillis;
  state = DELIVERY_COMPLETE;
}

bool deliveryActive() {
  return state == DELIVERY_RUNNING;
}

DeliveryStatus deliveryGet() {
  DeliveryStatus s;
  s.state = state;
  s.commandId = currentCommandId;
  s.requestedUnits = requestedUnits;
  s.requestedSteps = requestedSteps;

  if (state == DELIVERY_RUNNING) {
    s.completedSteps = motorGet().stepsCompleted;
    s.durationMillis = millis() - startedAtMillis;
  } else {
    s.completedSteps = completedStepsAtEnd;
    s.durationMillis = durationMillis;
  }

  s.deliveredUnits = stepsToUnits(s.completedSteps);
  s.startedAtMillis = startedAtMillis;
  s.totalUnitsDelivered = totalUnitsDelivered;
  s.commandCount = commandCount;

  return s;
}

const char* deliveryStateName(DeliveryState s) {
  switch (s) {
    case DELIVERY_IDLE:     return "idle";
    case DELIVERY_RUNNING:  return "running";
    case DELIVERY_COMPLETE: return "complete";
    case DELIVERY_ABORTED:  return "aborted";
  }
  return "unknown";
}

const char* deliveryResultName(DeliveryResult r) {
  switch (r) {
    case DELIVERY_ACCEPTED:            return "accepted";
    case DELIVERY_REJECTED_BUSY:       return "busy";
    case DELIVERY_REJECTED_TOO_LARGE:  return "exceeds_firmware_limit";
    case DELIVERY_REJECTED_TOO_SMALL:  return "below_minimum";
    case DELIVERY_REJECTED_NOT_READY:  return "motor_not_ready";
    case DELIVERY_DUPLICATE:           return "duplicate_command";
  }
  return "unknown";
}
