const express = require('express');
const router = express.Router();
const agentController = require('../controllers/agentController');
const { authenticateToken, requireOwner } = require('../middleware/auth');

// Public or authenticated status check
router.get('/status', agentController.getAgentStatus);

// Protected conversational AI chat endpoint (Available to all staff: Owner & Cashier)
router.post('/chat', authenticateToken, agentController.processChat);

// Explicit Confirmation Protocol endpoints (Safety Gate - Task T-1.3)
router.get('/confirmations', authenticateToken, agentController.listConfirmations);
router.get('/confirm/:token', authenticateToken, agentController.getConfirmation);
// Executing destructive mutations restricted to Store Owner (Task T-2.5 - Nazrin)
router.post('/confirm', authenticateToken, requireOwner, agentController.confirmAction);

// Observability & AI Action Audit Trail endpoints restricted to Store Owner
router.get('/logs', authenticateToken, requireOwner, agentController.getAgentLogs);
router.get('/logs/:id', authenticateToken, requireOwner, agentController.getAgentLogDetails);
router.get('/analytics', authenticateToken, requireOwner, agentController.getAgentAnalytics);

module.exports = router;
