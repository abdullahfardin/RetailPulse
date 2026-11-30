const jwt = require('jsonwebtoken');

require('dotenv').config({ quiet: true });

const IS_PRODUCTION = Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production';
if (!process.env.JWT_SECRET && IS_PRODUCTION) {
  // A secret that is public in the source code would let anyone forge login tokens
  throw new Error('JWT_SECRET must be set in production.');
}
const JWT_SECRET = process.env.JWT_SECRET || 'retailpulse_local_dev_only_secret';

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
