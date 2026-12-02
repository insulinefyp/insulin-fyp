#include "motor.h"

// Half-step sequence, carried over unchanged from the working Arduino bench
// test. Eight phases give smoother motion and double the resolution of the
// four-phase full-step sequence.
static const uint8_t STEP_SEQUENCE[8][4] = {
  {1, 0, 0, 0},
  {1, 1, 0, 0},
  {0, 1, 0, 0},
  {0, 1, 1, 0},
  {0, 0, 1, 0},
  {0, 0, 1, 1},
  {0, 0, 0, 1},
  {1, 0, 0, 1}
};

static uint8_t pins[4];
static bool initialised = false;

static int8_t direction = 1;
static uint8_t sequenceIndex = 0;
static int32_t stepsRemaining = 0;
static int32_t stepsCompleted = 0;
static int32_t totalForward = 0;
static int32_t totalReverse = 0;
static bool energised = false;
static uint32_t lastStepMicros = 0;

static void writePhase(uint8_t index) {
  for (uint8_t i = 0; i < 4; i++) {
    digitalWrite(pins[i], STEP_SEQUENCE[index][i]);
  }
  energised = true;
}

static void deEnergise() {
  for (uint8_t i = 0; i < 4; i++) {
    digitalWrite(pins[i], LOW);
  }
  energised = false;
}

void motorBegin(uint8_t in1, uint8_t in2, uint8_t in3, uint8_t in4) {
  pins[0] = in1;
  pins[1] = in2;
  pins[2] = in3;
  pins[3] = in4;

  for (uint8_t i = 0; i < 4; i++) {
    pinMode(pins[i], OUTPUT);
    digitalWrite(pins[i], LOW);
  }

  initialised = true;
  energised = false;
}

bool motorStart(int32_t steps) {
  if (!initialised) return false;
  if (stepsRemaining != 0) return false;   // already running
  if (steps == 0) return false;

  int32_t magnitude = steps > 0 ? steps : -steps;
  if (magnitude > MOTOR_MAX_STEPS_PER_COMMAND) return false;

  direction = steps > 0 ? 1 : -1;
  stepsRemaining = magnitude;
  stepsCompleted = 0;
  lastStepMicros = micros();

  return true;
}

void motorStop() {
  stepsRemaining = 0;
  deEnergise();
}

void motorUpdate() {
  if (!initialised || stepsRemaining == 0) return;

  uint32_t now = micros();
  // Unsigned subtraction handles the ~70 minute micros() rollover correctly.
  if ((now - lastStepMicros) < MOTOR_STEP_INTERVAL_US) return;

  lastStepMicros = now;

  sequenceIndex = (sequenceIndex + (direction > 0 ? 1 : 7)) % 8;
  writePhase(sequenceIndex);

  stepsRemaining--;
  stepsCompleted++;

  if (direction > 0) totalForward++;
  else totalReverse++;

  // Coils released as soon as the move finishes. Holding them wastes power
  // and heats both the motor and the air around the temperature sensor.
  if (stepsRemaining == 0) {
    deEnergise();
  }
}

bool motorBusy() {
  return stepsRemaining != 0;
}

MotorState motorGet() {
  MotorState s;
  s.present = initialised;
  s.busy = stepsRemaining != 0;
  s.energised = energised;
  s.stepsRemaining = stepsRemaining;
  s.stepsCompleted = stepsCompleted;
  s.totalStepsForward = totalForward;
  s.totalStepsReverse = totalReverse;
  return s;
}
