// Store actions shared by the HTTP controllers and the AI agent, so a sale or product change
// made from chat goes through exactly the same validation and transactions as the UI.
const { db } = require('../config/database');

class StoreActionError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.name = 'StoreActionError';
    this.status = status;
    this.details = details;
  }
}

const PAYMENT_METHODS = ['cash', 'card', 'mfs', 'bkash', 'nagad'];

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Validate a cart against live stock without writing anything.
 * Returns the priced lines and totals; throws StoreActionError on any problem.
 */
async function previewSale({ shopId, items, discount, paymentMethod, customerName }) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new StoreActionError(400, 'Cannot process sale: Cart is empty. Please add at least one product.');
  }

  const parsedDiscount = parseFloat(discount);
  if (discount !== undefined && discount !== null && discount !== '' && (!Number.isFinite(parsedDiscount) || parsedDiscount < 0)) {
    throw new StoreActionError(400, 'Discount must be a non-negative amount.');
  }
  const discountAmount = parsedDiscount > 0 ? round2(parsedDiscount) : 0;
  const method = paymentMethod && PAYMENT_METHODS.includes(String(paymentMethod).toLowerCase())
    ? String(paymentMethod).toLowerCase()
    : 'cash';
  const customer = (customerName && String(customerName).trim()) ? String(customerName).trim() : 'Walk-in Customer';

  // Merge repeated lines for the same product so stock is checked against the combined quantity
  const merged = new Map();
  for (const item of items) {
    const qty = parseInt(item.quantity, 10);
    if (!item.product_id || isNaN(qty) || qty <= 0) {
      throw new StoreActionError(400, 'Invalid cart item: Each product must have a valid ID and quantity greater than zero.');
    }
    merged.set(Number(item.product_id), (merged.get(Number(item.product_id)) || 0) + qty);
  }

  const lines = [];
  let subtotal = 0;
  for (const [productId, qty] of merged) {
    const product = await db.getAsync(
      `SELECT id, name, sku, selling_price, cost_price, stock_quantity, unit
       FROM products WHERE id = ? AND shop_id = ?`,
      [productId, shopId]
    );
    if (!product) {
      throw new StoreActionError(404, `Product with ID #${productId} does not exist in your store catalog.`);
    }
    if (product.stock_quantity < qty) {
      throw new StoreActionError(400,
        `Insufficient stock for '${product.name}'. Requested: ${qty} ${product.unit}, Available: ${product.stock_quantity} ${product.unit}.`);
    }
    const lineTotal = round2(product.selling_price * qty);
    subtotal += lineTotal;
    lines.push({ product, quantity: qty, unitPrice: product.selling_price, lineTotal });
  }
  subtotal = round2(subtotal);

  // A discount larger than the bill would record a fake discount figure in reports
  if (discountAmount > subtotal) {
    throw new StoreActionError(400,
      `Discount (৳${discountAmount.toFixed(2)}) cannot exceed the subtotal (৳${subtotal.toFixed(2)}).`);
  }

  return {
    lines,
    subtotal,
    discount: discountAmount,
    total: round2(Math.max(0, subtotal - discountAmount)),
    paymentMethod: method,
    customerName: customer
  };
}

/**
 * Record a sale atomically: sale header, line items, stock decrement and inventory audit log.
 * Stock is decremented with a conditional UPDATE so concurrent checkouts cannot oversell.
 */
async function recordSale({ shopId, userId, items, discount, paymentMethod, customerName }) {
  const preview = await previewSale({ shopId, items, discount, paymentMethod, customerName });
  const invoiceNumber = `INV-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

  const { saleId, createdAt, processedItems } = await db.transaction(async () => {
    const sale = await db.getAsync(
      `INSERT INTO sales (shop_id, invoice_number, customer_name, subtotal, discount, total_amount, payment_method, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING id, created_at`,
      [shopId, invoiceNumber, preview.customerName, preview.subtotal, preview.discount, preview.total, preview.paymentMethod, userId]
    );

    const processed = [];
    for (const line of preview.lines) {
      const p = line.product;
      await db.runAsync(
        `INSERT INTO sale_items (sale_id, product_id, product_name, unit_price, quantity, total_price)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [sale.id, p.id, p.name, line.unitPrice, line.quantity, line.lineTotal]
      );

      const updated = await db.getAsync(
        `UPDATE products
         SET stock_quantity = stock_quantity - ?, updated_at = now()
         WHERE id = ? AND shop_id = ? AND stock_quantity >= ?
         RETURNING stock_quantity`,
        [line.quantity, p.id, shopId, line.quantity]
      );
      if (!updated) {
        // Another checkout took the stock between validation and now -> roll everything back
        throw new StoreActionError(409, `Insufficient stock for '${p.name}': it was just sold elsewhere. Please try again.`);
      }
      const newStock = updated.stock_quantity;

      await db.runAsync(
        `INSERT INTO inventory_logs (shop_id, product_id, change_type, quantity_change, previous_stock, new_stock, reason, user_id)
         VALUES (?, ?, 'SALE', ?, ?, ?, ?, ?)`,
        [shopId, p.id, -line.quantity, newStock + line.quantity, newStock, `Sale Invoice #${invoiceNumber}`, userId]
      );

      processed.push({
        product_id: p.id,
        product_name: p.name,
        sku: p.sku,
        unit_price: line.unitPrice,
        quantity: line.quantity,
        total_price: line.lineTotal,
        remaining_stock: newStock
      });
    }
    return { saleId: sale.id, createdAt: sale.created_at, processedItems: processed };
  });

  return {
    id: saleId,
    invoice_number: invoiceNumber,
    customer_name: preview.customerName,
    payment_method: preview.paymentMethod,
    subtotal: preview.subtotal,
    discount: preview.discount,
    total_amount: preview.total,
    created_at: createdAt,
    items: processedItems
  };
}

/** Validate and normalise new-product input (no writes). */
async function validateNewProduct({ shopId, sku, name, category, costPrice, sellingPrice, stockQuantity, minStockThreshold, unit }) {
  if (!name || !String(name).trim()) throw new StoreActionError(400, 'Product name is required.');
  if (!category || !String(category).trim()) throw new StoreActionError(400, 'Product category is required.');

  const price = parseFloat(sellingPrice);
  if (isNaN(price) || price < 0) throw new StoreActionError(400, 'Selling price must be a valid positive number.');

  const cost = costPrice !== undefined && costPrice !== null && costPrice !== '' ? parseFloat(costPrice) : 0;
  if (isNaN(cost) || cost < 0) throw new StoreActionError(400, 'Cost price must be a valid positive number.');

  const initialStock = stockQuantity !== undefined && stockQuantity !== null && stockQuantity !== '' ? parseInt(stockQuantity, 10) : 0;
  if (isNaN(initialStock) || initialStock < 0) throw new StoreActionError(400, 'Stock quantity cannot be negative.');

  const parsedMin = minStockThreshold !== undefined && minStockThreshold !== null && minStockThreshold !== '' ? parseInt(minStockThreshold, 10) : 5;
  const minThreshold = isNaN(parsedMin) || parsedMin < 0 ? 5 : parsedMin;

  const productSku = (sku && String(sku).trim()) ? String(sku).trim().toUpperCase() : `PRD-${Date.now().toString().slice(-6)}`;
  const existing = await db.getAsync('SELECT id FROM products WHERE shop_id = ? AND sku = ?', [shopId, productSku]);
  if (existing) throw new StoreActionError(409, `SKU '${productSku}' already exists in your shop inventory.`);

  return {
    sku: productSku,
    name: String(name).trim(),
    category: String(category).trim(),
    costPrice: cost,
    sellingPrice: price,
    stockQuantity: initialStock,
    minStockThreshold: minThreshold,
    unit: (unit && String(unit).trim()) ? String(unit).trim() : 'pcs'
  };
}

/** Create a product (and its initial-stock audit log) in one transaction. */
async function addProduct({ shopId, userId, ...input }) {
  const p = await validateNewProduct({ shopId, ...input });
  return db.transaction(async () => {
    const result = await db.runAsync(
      `INSERT INTO products (shop_id, sku, name, category, cost_price, selling_price, stock_quantity, min_stock_threshold, unit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [shopId, p.sku, p.name, p.category, p.costPrice, p.sellingPrice, p.stockQuantity, p.minStockThreshold, p.unit]
    );
    if (p.stockQuantity > 0) {
      await db.runAsync(
        `INSERT INTO inventory_logs (shop_id, product_id, change_type, quantity_change, previous_stock, new_stock, reason, user_id)
         VALUES (?, ?, 'INITIAL', ?, 0, ?, 'Product initial intake', ?)`,
        [shopId, result.lastID, p.stockQuantity, p.stockQuantity, userId]
      );
    }
    return db.getAsync('SELECT * FROM products WHERE id = ?', [result.lastID]);
  });
}

/**
 * Validate a partial product update against the current row (no writes).
 * Only the fields provided change; stock is changed via stock adjustments, not here.
 */
async function validateProductUpdate({ shopId, productId, changes }) {
  const existing = await db.getAsync('SELECT * FROM products WHERE id = ? AND shop_id = ?', [productId, shopId]);
  if (!existing) throw new StoreActionError(404, 'Product not found.');

  const has = key => changes[key] !== undefined && changes[key] !== null && changes[key] !== '';
  const next = {
    sku: has('sku') ? String(changes.sku).trim().toUpperCase() : existing.sku,
    name: has('name') ? String(changes.name).trim() : existing.name,
    category: has('category') ? String(changes.category).trim() : existing.category,
    costPrice: has('costPrice') ? parseFloat(changes.costPrice) : existing.cost_price,
    sellingPrice: has('sellingPrice') ? parseFloat(changes.sellingPrice) : existing.selling_price,
    minStockThreshold: has('minStockThreshold') ? parseInt(changes.minStockThreshold, 10) : existing.min_stock_threshold,
    unit: has('unit') ? String(changes.unit).trim() : existing.unit
  };

  if (!next.name) throw new StoreActionError(400, 'Product name cannot be empty.');
  if (isNaN(next.sellingPrice) || next.sellingPrice < 0) throw new StoreActionError(400, 'Selling price must be a valid positive number.');
  if (isNaN(next.costPrice) || next.costPrice < 0) throw new StoreActionError(400, 'Cost price must be a valid positive number.');
  if (isNaN(next.minStockThreshold) || next.minStockThreshold < 0) throw new StoreActionError(400, 'Low-stock threshold must be zero or more.');

  if (next.sku !== existing.sku) {
    const duplicate = await db.getAsync('SELECT id FROM products WHERE shop_id = ? AND sku = ? AND id != ?', [shopId, next.sku, productId]);
    if (duplicate) throw new StoreActionError(409, `SKU '${next.sku}' is already used by another product.`);
  }

  return { existing, next };
}

async function updateProduct({ shopId, productId, changes }) {
  const { next } = await validateProductUpdate({ shopId, productId, changes });
  await db.runAsync(
    `UPDATE products
     SET sku = ?, name = ?, category = ?, cost_price = ?, selling_price = ?,
         min_stock_threshold = ?, unit = ?, updated_at = now()
     WHERE id = ? AND shop_id = ?`,
    [next.sku, next.name, next.category, next.costPrice, next.sellingPrice, next.minStockThreshold, next.unit, productId, shopId]
  );
  return db.getAsync('SELECT * FROM products WHERE id = ?', [productId]);
}

module.exports = {
  StoreActionError,
  PAYMENT_METHODS,
  previewSale,
  recordSale,
  validateNewProduct,
  addProduct,
  validateProductUpdate,
  updateProduct
};
