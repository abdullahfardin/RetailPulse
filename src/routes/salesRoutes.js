const express = require('express');
const router = express.Router();
const salesController = require('../controllers/salesController');
const importController = require('../controllers/importController');
const { authenticateToken, requireOwner } = require('../middleware/auth');

// All sales routes require authentication
router.use(authenticateToken);

// Reject non-numeric ids before they reach Postgres (which would raise a 500)
router.param('id', (req, res, next, id) => {
  if (!/^[1-9][0-9]{0,9}$/.test(String(id))) {
    return res.status(400).json({ success: false, error: 'Invalid id.' });
  }
  next();
});

// Sales checkout & receipt retrieval accessible to both Cashier & Owner
router.post('/', salesController.createSale);
router.get('/', salesController.getSalesHistory);
router.get('/:id', salesController.getSaleById);

// Bulk historical sales import restricted to Store Owner (Task T-2.5 - Nazrin)
router.post('/bulk-import', requireOwner, importController.bulkImportSales);

module.exports = router;
