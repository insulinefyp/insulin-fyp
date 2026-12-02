#pragma once

#include <Arduino.h>

// Motor subsystem — 28BYJ-48 unipolar stepper via a ULN2003 driver.
//
// The sequence is driven from loop() rather than with delay(), so the HTTP
// server and sensor keep running while the motor turns. A blocking move
// would stop the device answering the backend mid-delivery, and the backend
// would mark it offline.
//
// Coils are de-energised the moment a move completes: the 28BYJ-48 draws
// current and heats up whenever coils are held, and an idle motor should
// draw nothing.

// 64 half-steps per internal rotor revolution x ~64:1 gearbox.
// The real ratio is 63.68395:1, so the true figure is nearer 4076. The
// conventional 4096 is used here and the discrepancy is absorbed by
// measuring actual volume during calibration.
static const int32_t MOTOR_HALF_STEPS_PER_REV = 4096;

// Independent firmware limit, the second of the two validation layers.
// At stage 8.2 this becomes a unit-derived cap; for now it is a plain
// ceiling so no test command can run the motor indefinitely.
static const int32_t MOTOR_MAX_STEPS_PER_COMMAND = 8192;  // two revolutions

// Microseconds between half-steps. 28BYJ-48 stalls below roughly 2 ms.
// 5 ms is the conservative value proven on the Arduino bench test.
static const uint32_t MOTOR_STEP_INTERVAL_US = 3000;

struct MotorState {
  bool present;
  bool busy;
  bool energised;
  int32_t stepsRemaining;
  int32_t stepsCompleted;    // in the current or most recent move
  int32_t totalStepsForward;
  int32_t totalStepsReverse;
};

void motorBegin(uint8_t in1, uint8_t in2, uint8_t in3, uint8_t in4);

// Call from loop(). Advances at most one step per call, when due.
void motorUpdate();

// Positive steps turn forward, negative reverse. Returns false if the motor
// is already running or the request exceeds the firmware limit.
bool motorStart(int32_t steps);

// Halts immediately and de-energises. Safe to call when idle.
void motorStop();

MotorState motorGet();
bool motorBusy();
