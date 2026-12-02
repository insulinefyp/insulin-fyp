const mongoose = require('mongoose');

// Written BEFORE the command is sent, as `pending`, then reconciled by the
// poller. A send-first design would leave a delivery that happened with no
// record if the response were lost.
const deliveryRecordSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    // Sent to the device so a retry cannot deliver twice.
    commandId: { type: String, required: true, unique: true },

    requestedUnits: { type: Number, required: true },
    deliveredUnits: { type: Number, default: null },

    status: {
      type: String,
      enum: ['pending', 'confirmed', 'partial', 'failed', 'rejected'],
      default: 'pending',
      index: true,
    },

    // Which version of the treatment parameters authorised this. The whole
    // reason parameters are versioned and immutable: any past delivery can
    // be traced to the limits in force when it happened.
    parametersVersion: { type: Number, required: true },
    maxBolusAtCommand: { type: Number, required: true },
    maxDailyDoseAtCommand: { type: Number, required: true },

    // Conditions at the moment of commanding, for the audit trail.
    glucoseMgdlAtCommand: { type: Number, default: null },
    temperatureCelsiusAtCommand: { type: Number, default: null },
    temperatureStatusAtCommand: { type: String, default: null },
    temperatureAcknowledged: { type: Boolean, default: false },

    // manual now; scheduled and advisory arrive at stages 10 and 11.
    source: {
      type: String,
      enum: ['manual', 'scheduled', 'advisory'],
      default: 'manual',
    },

    note: { type: String, trim: true, maxlength: 200 },

    requestedAt: { type: Date, required: true },
    settledAt: { type: Date, default: null },
    durationMillis: { type: Number, default: null },

    errorCode: { type: String, default: null },
    errorMessage: { type: String, default: null },
  },
  { versionKey: false }
);

deliveryRecordSchema.index({ userId: 1, requestedAt: -1 });

deliveryRecordSchema.methods.toSafeObject = function toSafeObject() {
  return {
    id: this._id.toString(),
    commandId: this.commandId,
    status: this.status,
    requestedUnits: this.requestedUnits,
    deliveredUnits: this.deliveredUnits,
    source: this.source,
    note: this.note || null,
    parametersVersion: this.parametersVersion,
    maxBolusAtCommand: this.maxBolusAtCommand,
    glucoseMgdlAtCommand: this.glucoseMgdlAtCommand,
    temperatureCelsiusAtCommand: this.temperatureCelsiusAtCommand,
    temperatureStatusAtCommand: this.temperatureStatusAtCommand,
    temperatureAcknowledged: this.temperatureAcknowledged,
    requestedAt: this.requestedAt,
    settledAt: this.settledAt,
    durationMillis: this.durationMillis,
    errorCode: this.errorCode,
    errorMessage: this.errorMessage,
  };
};

module.exports = mongoose.model('DeliveryRecord', deliveryRecordSchema);
