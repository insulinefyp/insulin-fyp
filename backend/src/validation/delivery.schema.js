const { z } = require('zod');

// Shape and type only. Dose limits come from deliveryRules against the
// patient's own parameters, so there is one definition of them.
const createDeliverySchema = z
  .object({
    units: z.number({ message: 'Dose must be a number' }).positive(),
    note: z.string().trim().max(200).optional(),
    // Required only when the cartridge temperature is critical. The request
    // is refused without it rather than silently proceeding.
    acknowledgeTemperature: z.boolean().optional(),
  })
  .strict();

module.exports = { createDeliverySchema };
