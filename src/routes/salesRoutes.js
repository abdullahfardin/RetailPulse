const express = require('express');
const router = express.Router();
const salesController = require('../controllers/salesController');
const importController = require('../controllers/importController');
const { authenticateToken, requireOwner } = require('../middleware/auth');

// All sales routes require authentication
router.use(authenticateToken);

// Sales checkout & receipt retrieval accessible to both Cashier & Owner
router.post('/', salesController.createSale);
router.get('/', salesController.getSalesHistory);
router.get('/:id', salesController.getSaleById);

// Bulk historical sales import restricted to Store Owner (Task T-2.5 - Nazrin)
router.post('/bulk-import', requireOwner, importController.bulkImportSales);

module.exports = router;
