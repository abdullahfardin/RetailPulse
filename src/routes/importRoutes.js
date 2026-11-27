const express = require('express');
const router = express.Router();
const importController = require('../controllers/importController');
const { authenticateToken, requireOwner } = require('../middleware/auth');

// Public CSV template downloads (Available to any user)
router.get('/template/products', importController.downloadProductTemplate);
router.get('/template/sales', importController.downloadSalesTemplate);

// Preview and validation endpoints restricted to Store Owner (Task T-2.5 - Nazrin)
router.post('/preview-products', authenticateToken, requireOwner, importController.previewProductCsv);
router.post('/preview-sales', authenticateToken, requireOwner, importController.previewSalesCsv);

// Transactional Bulk Import endpoints restricted to Store Owner
router.post('/products', authenticateToken, requireOwner, importController.bulkImportProducts);
router.post('/sales', authenticateToken, requireOwner, importController.bulkImportSales);

module.exports = router;
