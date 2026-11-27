const express = require('express');
const router = express.Router();
const forecastController = require('../controllers/forecastController');
const { authenticateToken, requireOwner } = require('../middleware/auth');

// All forecast endpoints require authenticated tenant session
router.use(authenticateToken);

// Time-series inspection endpoints (Task T-3.2)
router.get('/time-series/:productId', forecastController.getProductTimeSeries);
router.get('/category-series/:category', forecastController.getCategoryTimeSeries);

// Demand Forecasting Engine endpoints restricted to Store Owner (Task T-2.5 - Nazrin)
router.post('/generate/:productId', requireOwner, forecastController.generateForecast);
router.post('/generate-all', requireOwner, forecastController.generateAllForecasts);
router.get('/product/:productId', forecastController.getProductForecastHistory);
router.get('/latest', forecastController.getLatestCatalogForecasts);

module.exports = router;
