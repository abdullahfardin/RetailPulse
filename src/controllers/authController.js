const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { db } = require('../config/database');
const { JWT_SECRET } = require('../middleware/auth');

// Email validation helper regex
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Brute-force protection: lock an email out of login after repeated wrong passwords
const MAX_FAILED_LOGINS = 3;
const LOGIN_LOCK_MS = 2 * 60 * 1000;
const failedLogins = new Map(); // email -> { count, lockedUntil }

function getLockRemainingMs(email) {
  const entry = failedLogins.get(email);
  if (!entry || !entry.lockedUntil) return 0;
  const remaining = entry.lockedUntil - Date.now();
  if (remaining <= 0) {
    failedLogins.delete(email);
    return 0;
  }
  return remaining;
}

function recordFailedLogin(email) {
  const entry = failedLogins.get(email) || { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= MAX_FAILED_LOGINS) {
    entry.lockedUntil = Date.now() + LOGIN_LOCK_MS;
  }
  failedLogins.set(email, entry);
  return entry;
}

function lockedResponse(res, remainingMs) {
  const seconds = Math.ceil(remainingMs / 1000);
  res.set('Retry-After', String(seconds));
  return res.status(429).json({
    success: false,
    error: `Too many failed login attempts. Try again in ${seconds} seconds.`,
    retry_after: seconds
  });
}

/**
 * Register a new shop owner and shop profile
 * Validates inputs, hashes password, saves to DB, returns JWT token
 */
async function register(req, res) {
  try {
    const { name, email, password, shop_name, address, phone } = req.body;

    // 1. Input Validation
    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, error: 'Full name is required.' });
    }
    if (!email || !EMAIL_REGEX.test(email.trim().toLowerCase())) {
      return res.status(400).json({ success: false, error: 'A valid email address is required.' });
    }
    if (!password || password.length < 6) {
      return res.status(400).json({ success: false, error: 'Password must be at least 6 characters long.' });
    }
    if (!shop_name || !shop_name.trim()) {
      return res.status(400).json({ success: false, error: 'Shop name is required.' });
    }

    const cleanEmail = email.trim().toLowerCase();

    // 2. Check if user already exists
    const existing = await db.getAsync('SELECT id FROM users WHERE email = ?', [cleanEmail]);
    if (existing) {
      return res.status(409).json({ success: false, error: 'An account with this email already exists.' });
    }

    // 3. Secure Password Hashing with bcrypt (Salt rounds = 10)
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    // 4. Create the shop and its owner together (no orphan shop if the user insert fails)
    const { shopId, userId } = await db.transaction(async () => {
      const shopResult = await db.runAsync(`
        INSERT INTO shops (name, address, phone, currency)
        VALUES (?, ?, ?, 'BDT')
      `, [shop_name.trim(), address ? address.trim() : '', phone ? phone.trim() : '']);

      const userResult = await db.runAsync(`
        INSERT INTO users (shop_id, name, email, password_hash, role)
        VALUES (?, ?, ?, ?, 'owner')
      `, [shopResult.lastID, name.trim(), cleanEmail, passwordHash]);

      return { shopId: shopResult.lastID, userId: userResult.lastID };
    });

    // 6. Generate JWT Token
    const tokenPayload = {
      id: userId,
      name: name.trim(),
      email: cleanEmail,
      role: 'owner',
      shop_id: shopId,
      shop_name: shop_name.trim()
    };

    const token = jwt.sign(tokenPayload, JWT_SECRET, { expiresIn: '7d' });

    return res.status(201).json({
      success: true,
      message: 'Account and shop registered successfully.',
      token,
      user: {
        id: userId,
        name: name.trim(),
        email: cleanEmail,
        role: 'owner'
      },
      shop: {
        id: shopId,
        name: shop_name.trim(),
        currency: 'BDT'
      }
    });
  } catch (error) {
    if (error && error.code === '23505') {
      // Unique violation: the same email registered concurrently
      return res.status(409).json({ success: false, error: 'An account with this email already exists.' });
    }
    console.error('[Auth Register Error]:', error);
    return res.status(500).json({ success: false, error: 'Internal server error during registration.' });
  }
}

/**
 * Authenticate existing user with email and password
 * Validates credentials using bcrypt comparison, returns JWT token
 */
async function login(req, res) {
  try {
    const { email, password } = req.body;

    // 1. Input Validation
    if (!email || !password) {
      return res.status(400).json({ success: false, error: 'Email and password are required.' });
    }

    const cleanEmail = email.trim().toLowerCase();

    // 2. Refuse while this email is locked out
    const lockRemaining = getLockRemainingMs(cleanEmail);
    if (lockRemaining > 0) {
      return lockedResponse(res, lockRemaining);
    }

    // 3. Query user from database
    const user = await db.getAsync(`
      SELECT u.id, u.shop_id, u.name, u.email, u.password_hash, u.role,
             s.name as shop_name, s.currency, s.address, s.phone
      FROM users u
      JOIN shops s ON u.shop_id = s.id
      WHERE u.email = ?
    `, [cleanEmail]);

    if (!user) {
      const entry = recordFailedLogin(cleanEmail);
      if (entry.lockedUntil) return lockedResponse(res, LOGIN_LOCK_MS);
      return res.status(401).json({ success: false, error: 'Invalid email or password.' });
    }

    // 4. Compare password with stored bcrypt hash
    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      const entry = recordFailedLogin(cleanEmail);
      if (entry.lockedUntil) return lockedResponse(res, LOGIN_LOCK_MS);
      return res.status(401).json({ success: false, error: 'Invalid email or password.' });
    }

    // 5. Successful login clears the failure counter
    failedLogins.delete(cleanEmail);

    // 6. Generate JWT Token
    const tokenPayload = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      shop_id: user.shop_id,
      shop_name: user.shop_name
    };

    const token = jwt.sign(tokenPayload, JWT_SECRET, { expiresIn: '7d' });

    return res.status(200).json({
      success: true,
      message: 'Login successful.',
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role
      },
      shop: {
        id: user.shop_id,
        name: user.shop_name,
        currency: user.currency || 'BDT',
        address: user.address,
        phone: user.phone
      }
    });
  } catch (error) {
    console.error('[Auth Login Error]:', error);
    return res.status(500).json({ success: false, error: 'Internal server error during login.' });
  }
}

/**
 * Get current authenticated user profile and shop details
 */
async function getMe(req, res) {
  try {
    const user = await db.getAsync(`
      SELECT u.id, u.name, u.email, u.role, u.shop_id,
             s.name as shop_name, s.currency, s.address, s.phone
      FROM users u
      JOIN shops s ON u.shop_id = s.id
      WHERE u.id = ?
    `, [req.user.id]);

    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found.' });
    }

    return res.json({
      success: true,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role
      },
      shop: {
        id: user.shop_id,
        name: user.shop_name,
        currency: user.currency || 'BDT',
        address: user.address,
        phone: user.phone
      }
    });
  } catch (error) {
    console.error('[Auth Me Error]:', error);
    return res.status(500).json({ success: false, error: 'Internal server error fetching user profile.' });
  }
}

/**
 * Create a new Cashier account for the authenticated shop (Task T-2.5 - Nazrin)
 * Only shop owners can create cashiers for their shop.
 */
async function createCashier(req, res) {
  try {
    const { name, email, password } = req.body;
    const shopId = req.user.shop_id;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, error: 'Cashier name is required.' });
    }
    if (!email || !EMAIL_REGEX.test(email.trim().toLowerCase())) {
      return res.status(400).json({ success: false, error: 'A valid email address is required.' });
    }
    if (!password || password.length < 6) {
      return res.status(400).json({ success: false, error: 'Password must be at least 6 characters long.' });
    }

    const cleanEmail = email.trim().toLowerCase();

    // Check if user already exists
    const existing = await db.getAsync('SELECT id FROM users WHERE email = ?', [cleanEmail]);
    if (existing) {
      return res.status(409).json({ success: false, error: 'An account with this email already exists.' });
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    const result = await db.runAsync(`
      INSERT INTO users (shop_id, name, email, password_hash, role)
      VALUES (?, ?, ?, ?, 'cashier')
    `, [shopId, name.trim(), cleanEmail, passwordHash]);

    return res.status(201).json({
      success: true,
      message: 'Cashier account created successfully.',
      cashier: {
        id: result.lastID,
        shop_id: shopId,
        name: name.trim(),
        email: cleanEmail,
        role: 'cashier'
      }
    });
  } catch (error) {
    console.error('[Create Cashier Error]:', error);
    if (error && error.code === '23505') {
      return res.status(409).json({ success: false, error: 'An account with this email already exists.' });
    }
    return res.status(500).json({ success: false, error: 'Internal server error creating cashier.' });
  }
}

/**
 * List team members / cashiers for the current shop (Task T-2.5 - Nazrin)
 */
async function listShopUsers(req, res) {
  try {
    const shopId = req.user.shop_id;
    const users = await db.allAsync(`
      SELECT id, shop_id, name, email, role, created_at
      FROM users
      WHERE shop_id = ?
      ORDER BY id ASC
    `, [shopId]);

    return res.json({
      success: true,
      users
    });
  } catch (error) {
    console.error('[List Shop Users Error]:', error);
    return res.status(500).json({ success: false, error: 'Internal server error fetching users.' });
  }
}

module.exports = {
  _failedLogins: failedLogins, // exposed for tests
  register,
  login,
  getMe,
  createCashier,
  listShopUsers
};
