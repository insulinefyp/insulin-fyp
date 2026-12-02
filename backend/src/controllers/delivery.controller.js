const deliveryService = require('../services/delivery.service');

async function getStatus(req, res, next) {
  try {
    const data = await deliveryService.getStatus(req.user);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function create(req, res, next) {
  try {
    const data = await deliveryService.requestDelivery(req.user, req.body);
    res.status(202).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function getHistory(req, res, next) {
  try {
    const limit = parseInt(req.query.limit, 10) || 20;
    const data = await deliveryService.getHistory(req.user, limit);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function abort(req, res, next) {
  try {
    const data = await deliveryService.abort(req.user);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = { getStatus, create, getHistory, abort };
