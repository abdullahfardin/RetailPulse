const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'retailpulse_capstone_jwt_super_secret_key_2026';

function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Format: Bearer <token>

  if (!token) {
    return res.status(401).json({
      success: false,
      error: 'Access denied. No authentication token provided.'
    });
  }

  jwt.verify(token, JWT_SECRET, (err, decodedUser) => {
    if (err) {
      return res.status(403).json({
        success: false,
        error: 'Invalid or expired authentication token. Please log in again.'
      });
    }

    // Attach user payload to request for downstream handlers
    req.user = decodedUser;
    next();
  });
}

/**
 * Role-Based Access Control (RBAC) Middleware (Task T-2.5 - Nazrin)
 * Authorizes request based on user roles (e.g. 'owner', 'cashier')
 *
 * @param  {...string} allowedRoles - List of permitted roles
 */
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !req.user.role) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required with valid role assignment.'
      });
    }

    const userRole = (req.user.role || '').toLowerCase();
    const normalizedAllowed = allowedRoles.map(r => r.toLowerCase());

    if (!normalizedAllowed.includes(userRole)) {
      return res.status(403).json({
        success: false,
        error: `Access forbidden: Insufficient permissions. Required role: [${allowedRoles.join(', ')}]. Current role: '${req.user.role}'.`,
        required_roles: allowedRoles,
        user_role: req.user.role
      });
    }

    next();
  };
}

const requireOwner = requireRole('owner');

module.exports = {
  authenticateToken,
  requireRole,
  requireOwner,
  JWT_SECRET
};
