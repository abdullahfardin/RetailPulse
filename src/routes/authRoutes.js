const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { authenticateToken, requireOwner } = require('../middleware/auth');

// Public authentication routes
router.post('/register', authController.register);
router.post('/login', authController.login);

// Protected routes (Any authenticated staff)
router.get('/me', authenticateToken, authController.getMe);

// Shop Owner Team & Staff Management (Task T-2.5 - Nazrin)
router.post('/cashier', authenticateToken, requireOwner, authController.createCashier);
router.get('/users', authenticateToken, requireOwner, authController.listShopUsers);

module.exports = router;
