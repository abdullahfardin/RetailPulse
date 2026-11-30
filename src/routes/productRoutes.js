const express = require('express');
const router = express.Router();
const productController = require('../controllers/productController');
const importController = require('../controllers/importController');
const { authenticateToken, requireOwner } = require('../middleware/auth');

// All product routes require valid JWT authentication
router.use(authenticateToken);

// Reject non-numeric ids before they reach Postgres (which would raise a 500)
router.param('id', (req, res, next, id) => {
  if (!/^[1-9][0-9]{0,9}$/.test(String(id))) {
    return res.status(400).json({ success: false, error: 'Invalid id.' });
  }
  next();
});

// Read-only catalog endpoints (accessible to all authenticated staff: Owner & Cashier)
router.get('/stats', productController.getProductStats);
router.get('/categories', productController.getCategories);
router.get('/', productController.getProducts);
router.get('/:id', productController.getProductById);

// Administrative mutations restricted to Store Owner (Task T-2.5 - Nazrin)
router.post('/', requireOwner, productController.createProduct);
router.put('/:id', requireOwner, productController.updateProduct);
router.delete('/:id', requireOwner, productController.deleteProduct);

// Stock adjustment endpoint restricted to Store Owner
router.post('/:id/adjust-stock', requireOwner, productController.adjustStock);

// Transactional Bulk Import endpoint restricted to Store Owner
router.post('/bulk-import', requireOwner, importController.bulkImportProducts);

module.exports = router;
