const crypto = require('crypto');
const { db } = require('../config/database');
const storeActions = require('./storeActions');

/**
 * Two-phase confirmation store for AI-staged changes.
 * Tokens live in Postgres (pending_confirmations) rather than process memory, so a token
 * staged on one serverless instance can be confirmed on another. TTL: 5 minutes.
 */
const CONFIRMATION_TTL_MS = 5 * 60 * 1000;

/** Which roles may confirm (execute) each staged action. */
const ACTION_ROLES = {
  recordSale: ['owner', 'admin', 'cashier'],
  addProduct: ['owner', 'admin'],
  updateProduct: ['owner', 'admin'],
  updateStock: ['owner', 'admin'],
  deleteProduct: ['owner', 'admin']
};

function canPerform(action, role) {
  const allowed = ACTION_ROLES[action] || ['owner', 'admin'];
  return allowed.includes(String(role || 'owner').toLowerCase());
}

/**
 * Generate unique secure confirmation token (e.g., CONF-A1B2C3D4)
 */
function generateConfirmationToken() {
  return `CONF-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

async function cleanupExpiredTokens() {
  await db.runAsync('DELETE FROM pending_confirmations WHERE expires_at <= now()');
}

function toEntry(row) {
  if (!row) return null;
  return {
    token: row.token,
    shop_id: row.shop_id,
    user_id: row.user_id,
    action: row.action,
    payload: row.payload || {},
    summary: row.summary,
    created_at: new Date(row.created_at).getTime(),
    expires_at: new Date(row.expires_at).getTime()
  };
}

/**
 * Register a sensitive action requiring explicit user confirmation
 * @param {number} shopId
 * @param {number} userId
 * @param {string} action - 'recordSale', 'addProduct', 'updateProduct', 'updateStock', 'deleteProduct'
 * @param {Object} payload - arguments needed for final execution
 * @param {string} summary - human-readable description for UI prompt
 */
async function createPendingConfirmation(shopId, userId, action, payload, summary) {
  await cleanupExpiredTokens();

  const token = generateConfirmationToken();
  const now = Date.now();
  const expiresAt = new Date(now + CONFIRMATION_TTL_MS);

  await db.runAsync(
    `INSERT INTO pending_confirmations (token, shop_id, user_id, action, payload, summary, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?::jsonb, ?, ?, ?)
     RETURNING token`,
    [token, shopId, userId || null, action, JSON.stringify(payload || {}), summary, new Date(now).toISOString(), expiresAt.toISOString()]
  );

  return {
    token,
    action,
    summary,
    warning: 'Explicit confirmation required before executing this change.',
    expires_in_seconds: Math.floor(CONFIRMATION_TTL_MS / 1000),
    created_at: new Date(now).toISOString()
  };
}

/**
 * Retrieve pending confirmation ensuring shop tenant isolation (null when missing/expired/other shop)
 */
async function getPendingConfirmation(token, shopId) {
  if (!token) return null;
  const row = await db.getAsync(
    `SELECT * FROM pending_confirmations
     WHERE token = ? AND shop_id = ? AND expires_at > now()`,
    [String(token).toUpperCase(), shopId]
  );
  return toEntry(row);
}

/**
 * List all active pending confirmations for a shop
 */
async function listPendingConfirmations(shopId) {
  await cleanupExpiredTokens();
  const rows = await db.allAsync(
    'SELECT * FROM pending_confirmations WHERE shop_id = ? AND expires_at > now() ORDER BY created_at',
    [shopId]
  );
  const now = Date.now();
  return rows.map(toEntry).map(entry => ({
    token: entry.token,
    action: entry.action,
    summary: entry.summary,
    created_at: new Date(entry.created_at).toISOString(),
    expires_at: new Date(entry.expires_at).toISOString(),
    expires_in_seconds: Math.max(0, Math.floor((entry.expires_at - now) / 1000))
  }));
}

/**
 * Cancel a pending confirmation
 */
async function cancelPendingConfirmation(token, shopId) {
  if (!token) return false;
  const result = await db.runAsync(
    'DELETE FROM pending_confirmations WHERE token = ? AND shop_id = ? AND expires_at > now() RETURNING token',
    [String(token).toUpperCase(), shopId]
  );
  return result.changes > 0;
}

/**
 * Execute the confirmed action.
 * @param {string} token
 * @param {number} shopId
 * @param {number} userId
 * @param {string} [role] - role of the confirming user; checked against ACTION_ROLES
 */
async function executeConfirmedAction(token, shopId, userId, role = 'owner') {
  const entry = await getPendingConfirmation(token, shopId);
  if (!entry) {
    throw new Error('Invalid or expired confirmation token. Please request the action again.');
  }
  if (!canPerform(entry.action, role)) {
    // Leave the token in place so the store owner can still confirm it
    const error = new Error(`Permission denied: only the store owner can confirm this ${entry.action} request.`);
    error.status = 403;
    throw error;
  }

  // Consume the token atomically so it cannot be re-used (anti-replay guarantee)
  const consumed = await db.runAsync(
    'DELETE FROM pending_confirmations WHERE token = ? AND shop_id = ? RETURNING token',
    [entry.token, shopId]
  );
  if (consumed.changes === 0) {
    throw new Error('Invalid or expired confirmation token. Please request the action again.');
  }

  const { action, payload } = entry;

  switch (action) {
    case 'deleteProduct': {
      const { productId, sku } = payload;
      const product = await db.getAsync(
        'SELECT id, name, sku, stock_quantity FROM products WHERE (id = ? OR sku = ?) AND shop_id = ?',
        [productId || null, sku || null, shopId]
      );

      if (!product) {
        throw new Error('Product not found or already deleted in this shop.');
      }

      const hasSales = await db.getAsync('SELECT 1 AS used FROM sale_items WHERE product_id = ? LIMIT 1', [product.id]);
      if (hasSales) {
        throw new Error(`"${product.name}" has sales history and cannot be deleted. Set its stock to 0 instead.`);
      }

      await db.transaction(async () => {
        await db.runAsync('DELETE FROM products WHERE id = ? AND shop_id = ?', [product.id, shopId]);
      });

      return {
        action: 'deleteProduct',
        product_id: product.id,
        sku: product.sku,
        name: product.name,
        result: `Successfully deleted product "${product.name}" (${product.sku}).`
      };
    }

    case 'updateStock': {
      const { productId, sku, actionType, quantity, reason } = payload;
      const qty = parseInt(quantity, 10);
      if (isNaN(qty) || qty <= 0) {
        throw new Error('Quantity must be an integer greater than 0.');
      }
      const isDeduct = actionType === 'DEDUCT';

      const outcome = await db.transaction(async () => {
        // Lock the row so concurrent adjustments/sales cannot interleave
        const product = await db.getAsync(
          'SELECT id, name, sku, stock_quantity FROM products WHERE (id = ? OR sku = ?) AND shop_id = ? FOR UPDATE',
          [productId || null, sku || null, shopId]
        );
        if (!product) {
          throw new Error('Product not found in this shop.');
        }

        const previousStock = product.stock_quantity;
        if (isDeduct && previousStock < qty) {
          throw new Error(`Cannot deduct ${qty} units. Only ${previousStock} units currently available.`);
        }
        const newStock = isDeduct ? previousStock - qty : previousStock + qty;

        await db.runAsync(
          'UPDATE products SET stock_quantity = ?, updated_at = now() WHERE id = ? AND shop_id = ?',
          [newStock, product.id, shopId]
        );
        await db.runAsync(
          `INSERT INTO inventory_logs (shop_id, product_id, change_type, quantity_change, previous_stock, new_stock, reason, user_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            shopId,
            product.id,
            isDeduct ? 'DEDUCT' : 'ADD',
            isDeduct ? -qty : qty,
            previousStock,
            newStock,
            reason || `AI Confirmed Stock ${isDeduct ? 'Deduction' : 'Restock'}`,
            userId
          ]
        );
        return { product, previousStock, newStock };
      });

      return {
        action: 'updateStock',
        product_id: outcome.product.id,
        sku: outcome.product.sku,
        name: outcome.product.name,
        action_type: isDeduct ? 'DEDUCT' : 'ADD',
        quantity: qty,
        previous_stock: outcome.previousStock,
        new_stock: outcome.newStock,
        result: `Successfully ${isDeduct ? 'deducted' : 'restocked'} ${qty} units for "${outcome.product.name}". New stock: ${outcome.newStock}.`
      };
    }

    case 'recordSale': {
      const sale = await storeActions.recordSale({
        shopId,
        userId,
        items: payload.items,
        discount: payload.discount,
        paymentMethod: payload.paymentMethod,
        customerName: payload.customerName
      });
      const lines = sale.items.map(i => `${i.quantity} × ${i.product_name}`).join(', ');
      return {
        action: 'recordSale',
        sale,
        result: `Sale ${sale.invoice_number} recorded: ${lines}. Total ৳${sale.total_amount.toFixed(2)} (${sale.payment_method.toUpperCase()}).`
      };
    }

    case 'addProduct': {
      const product = await storeActions.addProduct({ shopId, userId, ...payload });
      return {
        action: 'addProduct',
        product,
        result: `Added "${product.name}" (${product.sku}) at ৳${product.selling_price} with ${product.stock_quantity} ${product.unit} in stock.`
      };
    }

    case 'updateProduct': {
      const product = await storeActions.updateProduct({ shopId, productId: payload.productId, changes: payload.changes || {} });
      return {
        action: 'updateProduct',
        product,
        result: `Updated "${product.name}" (${product.sku}): price ৳${product.selling_price}, cost ৳${product.cost_price}, low-stock alert at ${product.min_stock_threshold} ${product.unit}.`
      };
    }

    default:
      throw new Error(`Unsupported confirmed action: "${action}"`);
  }
}

module.exports = {
  ACTION_ROLES,
  canPerform,
  createPendingConfirmation,
  getPendingConfirmation,
  listPendingConfirmations,
  cancelPendingConfirmation,
  executeConfirmedAction,
  CONFIRMATION_TTL_MS
};
