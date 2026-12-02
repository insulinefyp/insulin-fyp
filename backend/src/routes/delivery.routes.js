const express = require('express');
const deliveryController = require('../controllers/delivery.controller');
const validate = require('../middleware/validate');
const { protect, requireRole } = require('../middleware/protect');
const { createDeliverySchema } = require('../validation/delivery.schema');

const router = express.Router();

router.use(protect, requireRole('patient'));

router.get('/', deliveryController.getStatus);
router.get('/history', deliveryController.getHistory);
router.post('/', validate(createDeliverySchema), deliveryController.create);
router.delete('/active', deliveryController.abort);

// Deliberately absent: no PUT or DELETE on a record. Delivery history is
// append-only — a record of what went into a patient cannot be edited away.

module.exports = router;
