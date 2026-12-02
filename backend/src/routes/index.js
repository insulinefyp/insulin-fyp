const express = require('express');
const healthRoutes = require('./health.routes');
const authRoutes = require('./auth.routes');
const profileRoutes = require('./profile.routes');
const treatmentRoutes = require('./treatment.routes');
const glucoseRoutes = require('./glucose.routes');
const deviceRoutes = require('./device.routes');
const deliveryRoutes = require('./delivery.routes');

const router = express.Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/patient/profile', profileRoutes);
router.use('/treatment-parameters', treatmentRoutes);
router.use('/glucose', glucoseRoutes);
router.use('/device', deviceRoutes);
router.use('/delivery', deliveryRoutes);

module.exports = router;
