const { db } = require('../config/database');
const { recordSale, StoreActionError } = require('../services/storeActions');

/**
 * Record a new sale with Atomic Database Transaction
 * 1. Validates all cart items and verifies stock levels
 * 2. Deducts product inventory atomically
 * 3. Records immutable audit trails in inventory_logs
 * 4. Inserts sale header and sale_items
 * 5. Rolls back completely if any product is out of stock
 */
async function createSale(req, res) {
  const { customer_name, payment_method, discount, items } = req.body || {};
  try {
    const sale = await recordSale({
      shopId: req.user.shop_id,
      userId: req.user.id,
      items,
      discount,
      paymentMethod: payment_method,
      customerName: customer_name
    });

    return res.status(201).json({
      success: true,
      message: 'Sale completed successfully and inventory stock updated.',
      sale
    });
  } catch (error) {
    if (error instanceof StoreActionError) {
      return res.status(error.status).json({ success: false, error: error.message });
    }
    // recordSale runs inside db.transaction(), which has already rolled back every write
    console.error('[Sales Transaction Failed - Rolled Back]:', error);
    return res.status(500).json({
      success: false,
      error: 'Transaction failed during checkout. Database rolled back cleanly with no stock lost.'
    });
  }
}

/**
 * Retrieve Sales History for the current store
 * Supports search by invoice number or customer name, and pagination
 */
async function getSalesHistory(req, res) {
  try {
    const shopId = req.user.shop_id;
    const { search, limit, offset } = req.query;

    let sql = `
      SELECT s.id, s.invoice_number, s.customer_name, s.subtotal, s.discount,
             s.total_amount, s.payment_method, s.created_at,
             u.name as cashier_name,
             COUNT(si.id) as total_items,
             SUM(si.quantity) as total_units_sold
      FROM sales s
      LEFT JOIN users u ON s.user_id = u.id
      LEFT JOIN sale_items si ON s.id = si.sale_id
      WHERE s.shop_id = ?
    `;
    const params = [shopId];

    if (search && search.trim()) {
      sql += ` AND (s.invoice_number ILIKE ? OR s.customer_name ILIKE ?)`;
      const term = `%${search.trim()}%`;
      params.push(term, term);
    }

    sql += ` GROUP BY s.id, u.name ORDER BY s.created_at DESC`;

    const parsedLimit = parseInt(limit, 10);
    if (Number.isFinite(parsedLimit) && parsedLimit > 0) {
      sql += ` LIMIT ?`;
      params.push(Math.min(parsedLimit, 500));
      const parsedOffset = parseInt(offset, 10);
      if (Number.isFinite(parsedOffset) && parsedOffset > 0) {
        sql += ` OFFSET ?`;
        params.push(parsedOffset);
      }
    }

    const sales = await db.allAsync(sql, params);

    return res.json({
      success: true,
      count: sales.length,
      sales
    });
  } catch (error) {
    console.error('[Sales Controller - getSalesHistory Error]:', error);
    return res.status(500).json({ success: false, error: 'Failed to retrieve sales history.' });
  }
}

/**
 * Retrieve single sale details with full itemized breakdown (for Receipt generation)
 */
async function getSaleById(req, res) {
  try {
    const shopId = req.user.shop_id;
    const { id } = req.params;

    const sale = await db.getAsync(`
      SELECT s.id, s.invoice_number, s.customer_name, s.subtotal, s.discount,
             s.total_amount, s.payment_method, s.created_at,
             u.name as cashier_name,
             sh.name as shop_name, sh.address as shop_address, sh.phone as shop_phone, sh.currency
      FROM sales s
      JOIN shops sh ON s.shop_id = sh.id
      LEFT JOIN users u ON s.user_id = u.id
      WHERE s.id = ? AND s.shop_id = ?
    `, [id, shopId]);

    if (!sale) {
      return res.status(404).json({ success: false, error: 'Sale record not found.' });
    }

    const items = await db.allAsync(`
      SELECT si.id, si.product_id, si.product_name, si.unit_price, si.quantity, si.total_price,
             p.sku, p.unit
      FROM sale_items si
      LEFT JOIN products p ON si.product_id = p.id
      WHERE si.sale_id = ?
    `, [id]);

    return res.json({
      success: true,
      sale: {
        ...sale,
        items
      }
    });
  } catch (error) {
    console.error('[Sales Controller - getSaleById Error]:', error);
    return res.status(500).json({ success: false, error: 'Failed to retrieve sale details.' });
  }
}

module.exports = {
  createSale,
  getSalesHistory,
  getSaleById
};
