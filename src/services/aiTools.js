const { db, localDate, LOCAL_TODAY } = require('../config/database');
const { createPendingConfirmation } = require('./confirmationManager');
const storeActions = require('./storeActions');
const { generateProductForecast } = require('./forecastingEngine');

/**
 * Gemini Function Calling Declarations - Core Retail Tools Catalog
 * Complies with Google Gemini REST API v1beta Schema
 */
const retailToolDeclarations = [
  {
    name: 'searchProduct',
    description: 'Search the store inventory for products matching a name, SKU, or category.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'The search term, product name, or SKU code (e.g., "Coca-Cola", "BEV-001", "Chips").'
        }
      },
      required: ['query']
    }
  },
  {
    name: 'checkStock',
    description: 'Check real-time stock levels, price, and threshold for a specific product by SKU or name.',
    parameters: {
      type: 'OBJECT',
      properties: {
        identifier: {
          type: 'STRING',
          description: 'Product name or exact SKU code.'
        }
      },
      required: ['identifier']
    }
  },
  {
    name: 'getSalesSummary',
    description: 'Get aggregated sales totals, revenue in BDT, and order count for today or recent period.',
    parameters: {
      type: 'OBJECT',
      properties: {
        period: {
          type: 'STRING',
          description: 'Timeframe for the sales report: "today", "7days", or "30days". Defaults to "today".'
        }
      }
    }
  },
  {
    name: 'getLowStockProducts',
    description: 'Retrieve all products that have depleted below their minimum safety stock threshold and require reordering.',
    parameters: {
      type: 'OBJECT',
      properties: {
        limit: {
          type: 'NUMBER',
          description: 'Maximum number of low-stock alert items to retrieve. Defaults to 5.'
        }
      }
    }
  },
  {
    name: 'getTopSellingProducts',
    description: 'Retrieve the top best-selling products ranked by units sold and generated revenue.',
    parameters: {
      type: 'OBJECT',
      properties: {
        limit: {
          type: 'NUMBER',
          description: 'Number of top sellers to retrieve. Defaults to 5.'
        }
      }
    }
  },
  {
    name: 'getLatestReceipt',
    description: 'Retrieve a sales receipt: items, customer, cashier, totals. Without invoiceNumber it returns the most recent sale.',
    parameters: {
      type: 'OBJECT',
      properties: {
        invoiceNumber: {
          type: 'STRING',
          description: 'Optional invoice number such as "INV-123456-789".'
        }
      }
    }
  },
  {
    name: 'getSalesHistory',
    description: 'List recent sales (invoice, time, customer, cashier, items, total, payment). Use for "recent sales", "sales to <customer>", "last 5 orders".',
    parameters: {
      type: 'OBJECT',
      properties: {
        period: { type: 'STRING', description: '"today", "7days", "30days" or "all". Defaults to "all".' },
        customer: { type: 'STRING', description: 'Optional customer name to filter by (partial match).' },
        limit: { type: 'NUMBER', description: 'How many sales to return (default 10, max 50).' }
      }
    }
  },
  {
    name: 'getDemandForecast',
    description: 'Forecast how many units of a product will sell in the next 7, 14 or 30 days and whether current stock covers it.',
    parameters: {
      type: 'OBJECT',
      properties: {
        identifier: { type: 'STRING', description: 'Product SKU or name.' },
        horizonDays: { type: 'NUMBER', description: '7, 14 or 30. Defaults to 7.' }
      },
      required: ['identifier']
    }
  }
];

/**
 * Owner-only read tools (profit and valuation figures are hidden from cashiers)
 */
const ownerReadToolDeclarations = [
  {
    name: 'getBusinessOverview',
    description: 'Store KPIs: today\'s revenue and orders, all-time revenue, inventory units, stock value at cost and at retail, potential profit, low/out-of-stock counts.',
    parameters: { type: 'OBJECT', properties: {} }
  }
];

/**
 * Sensitive State-Changing Declarations (Protected by Explicit Confirmation Gate)
 */
const sensitiveToolDeclarations = [
  {
    name: 'deleteProduct',
    description: 'Request permanent deletion of a product from store inventory. Protected by Explicit Confirmation Protocol.',
    parameters: {
      type: 'OBJECT',
      properties: {
        identifier: {
          type: 'STRING',
          description: 'Product SKU or exact name to delete.'
        },
        reason: {
          type: 'STRING',
          description: 'Reason for deletion (e.g., discontinued, expired).'
        }
      },
      required: ['identifier']
    }
  },
  {
    name: 'updateStock',
    description: 'Request adjusting stock quantity (restock or damage deduction). Protected by Explicit Confirmation Protocol.',
    parameters: {
      type: 'OBJECT',
      properties: {
        identifier: {
          type: 'STRING',
          description: 'Product SKU or exact name.'
        },
        actionType: {
          type: 'STRING',
          description: 'Either "RESTOCK" (add inventory) or "DEDUCT" (spoilage/damage deduction).'
        },
        quantity: {
          type: 'NUMBER',
          description: 'Number of units to adjust.'
        },
        reason: {
          type: 'STRING',
          description: 'Operational justification for stock adjustment.'
        }
      },
      required: ['identifier', 'actionType', 'quantity']
    }
  },
  {
    name: 'recordSale',
    description: 'Stage a customer sale (sell products, ring up an order). Checks stock and prices, then returns a confirmation token; the sale is recorded when the user confirms. Protected by Explicit Confirmation Protocol.',
    parameters: {
      type: 'OBJECT',
      properties: {
        items: {
          type: 'ARRAY',
          description: 'Products being sold.',
          items: {
            type: 'OBJECT',
            properties: {
              identifier: { type: 'STRING', description: 'Product SKU or name.' },
              quantity: { type: 'NUMBER', description: 'Units sold (positive whole number).' }
            },
            required: ['identifier', 'quantity']
          }
        },
        customerName: { type: 'STRING', description: 'Customer name. Defaults to "Walk-in Customer".' },
        paymentMethod: { type: 'STRING', description: '"cash", "card", "bkash", "nagad" or "mfs". Defaults to "cash".' },
        discount: { type: 'NUMBER', description: 'Discount in Taka for the whole bill. Defaults to 0.' }
      },
      required: ['items']
    }
  },
  {
    name: 'addProduct',
    description: 'Stage adding a new product to the catalog. Returns a confirmation token. Protected by Explicit Confirmation Protocol.',
    parameters: {
      type: 'OBJECT',
      properties: {
        name: { type: 'STRING', description: 'Product name, e.g. "Pran Mango Juice (250ml)".' },
        category: { type: 'STRING', description: 'Category, e.g. "Beverages".' },
        sellingPrice: { type: 'NUMBER', description: 'Retail price in Taka.' },
        costPrice: { type: 'NUMBER', description: 'Purchase cost in Taka (optional).' },
        stockQuantity: { type: 'NUMBER', description: 'Opening stock (optional, default 0).' },
        minStockThreshold: { type: 'NUMBER', description: 'Low-stock alert level (optional, default 5).' },
        unit: { type: 'STRING', description: 'Unit such as pcs, bottle, pack, kg (optional).' },
        sku: { type: 'STRING', description: 'SKU code (optional; generated when omitted).' }
      },
      required: ['name', 'category', 'sellingPrice']
    }
  },
  {
    name: 'updateProduct',
    description: 'Stage editing an existing product: price, cost, name, category, unit, SKU or low-stock threshold. Only pass the fields that change. Stock levels are changed with updateStock instead. Protected by Explicit Confirmation Protocol.',
    parameters: {
      type: 'OBJECT',
      properties: {
        identifier: { type: 'STRING', description: 'Current product SKU or name.' },
        sellingPrice: { type: 'NUMBER', description: 'New retail price in Taka.' },
        costPrice: { type: 'NUMBER', description: 'New purchase cost in Taka.' },
        name: { type: 'STRING', description: 'New product name.' },
        category: { type: 'STRING', description: 'New category.' },
        unit: { type: 'STRING', description: 'New unit.' },
        sku: { type: 'STRING', description: 'New SKU.' },
        minStockThreshold: { type: 'NUMBER', description: 'New low-stock alert level.' }
      },
      required: ['identifier']
    }
  }
];

const allToolDeclarations = [...retailToolDeclarations, ...ownerReadToolDeclarations, ...sensitiveToolDeclarations];

/** Roles allowed to use each tool (tools not listed are available to every signed-in user). */
const TOOL_ROLES = {
  getBusinessOverview: ['owner', 'admin'],
  deleteProduct: ['owner', 'admin'],
  updateStock: ['owner', 'admin'],
  addProduct: ['owner', 'admin'],
  updateProduct: ['owner', 'admin'],
  recordSale: ['owner', 'admin', 'cashier']
};

function canUseTool(name, role) {
  const allowed = TOOL_ROLES[name];
  return !allowed || allowed.includes(String(role || 'owner').toLowerCase());
}

/** Tool declarations offered to the model for a given role. */
function toolsForRole(role) {
  return allToolDeclarations.filter(t => canUseTool(t.name, role));
}

/**
 * Resolve a product from a free-text identifier, most specific match first:
 * exact SKU -> exact name -> single partial match.
 * Several partial matches are reported as ambiguous instead of silently
 * picking one (critical for delete / stock mutations).
 */
async function resolveProduct(identifier, shopId, columns) {
  const clean = String(identifier || '').trim();
  if (!clean) {
    return { product: null, candidates: [] };
  }

  const bySku = await db.getAsync(
    `SELECT ${columns} FROM products WHERE shop_id = ? AND UPPER(sku) = UPPER(?) LIMIT 1`,
    [shopId, clean]
  );
  if (bySku) {
    return { product: bySku, candidates: [] };
  }

  // Several products can share a name (e.g. same item imported twice) — that is ambiguous too
  const byName = await db.allAsync(
    `SELECT ${columns} FROM products WHERE shop_id = ? AND LOWER(name) = LOWER(?) LIMIT 6`,
    [shopId, clean]
  );
  if (byName.length === 1) {
    return { product: byName[0], candidates: [] };
  }
  if (byName.length > 1) {
    return { product: null, candidates: byName };
  }

  const partial = await db.allAsync(
    `SELECT ${columns} FROM products
     WHERE shop_id = ? AND (name ILIKE ? OR sku ILIKE ?)
     ORDER BY LENGTH(name) ASC
     LIMIT 6`,
    [shopId, `%${clean}%`, `%${clean}%`]
  );
  if (partial.length === 1) {
    return { product: partial[0], candidates: [] };
  }
  return { product: null, candidates: partial };
}

function notFoundOrAmbiguous(identifier, candidates, extra = {}) {
  if (candidates.length > 1) {
    return {
      found: false,
      ambiguous: true,
      ...extra,
      error: `"${identifier}" matches ${candidates.length} products. Ask the user which one they mean (by SKU).`,
      candidates: candidates.map(c => ({ sku: c.sku, name: c.name, stock_quantity: c.stock_quantity }))
    };
  }
  return {
    found: false,
    ...extra,
    error: `Product matching "${identifier}" was not found in catalog.`,
    message: `Product matching "${identifier}" was not found in catalog.`
  };
}

function clampLimit(value, fallback = 5, max = 20) {
  const n = parseInt(value, 10);
  if (isNaN(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

/**
 * Tool Execution Handlers (Database Queries scoped to authenticated shopId)
 */
const toolExecutors = {
  /**
   * Search products in catalog
   */
  async searchProduct({ query }, shopId) {
    const clean = `%${(query || '').trim()}%`;
    const rows = await db.allAsync(
      `SELECT id, sku, name, category, selling_price, stock_quantity, min_stock_threshold, unit
       FROM products
       WHERE shop_id = ? AND (name ILIKE ? OR sku ILIKE ? OR category ILIKE ?)
       LIMIT 10`,
      [shopId, clean, clean, clean]
    );

    return {
      query,
      found_count: rows.length,
      products: rows.map(r => ({
        sku: r.sku,
        name: r.name,
        category: r.category,
        price: `৳${r.selling_price}`,
        stock: `${r.stock_quantity} ${r.unit}`,
        status: r.stock_quantity <= 0 ? 'OUT_OF_STOCK' : (r.stock_quantity <= r.min_stock_threshold ? 'LOW_STOCK' : 'IN_STOCK')
      }))
    };
  },

  /**
   * Check stock of specific item
   */
  async checkStock({ identifier }, shopId) {
    const { product, candidates } = await resolveProduct(
      identifier, shopId,
      'id, sku, name, category, cost_price, selling_price, stock_quantity, min_stock_threshold, unit'
    );

    if (!product) {
      return notFoundOrAmbiguous(identifier, candidates);
    }

    return {
      found: true,
      sku: product.sku,
      name: product.name,
      category: product.category,
      selling_price: `৳${product.selling_price}`,
      cost_price: `৳${product.cost_price}`,
      stock_quantity: product.stock_quantity,
      unit: product.unit,
      min_threshold: product.min_stock_threshold,
      status: product.stock_quantity <= 0 ? 'CRITICAL_OUT_OF_STOCK' : (product.stock_quantity <= product.min_stock_threshold ? 'WARNING_LOW_STOCK' : 'IN_STOCK'),
      deficit: Math.max(0, product.min_stock_threshold - product.stock_quantity)
    };
  },

  /**
   * Sales totals and summary
   */
  async getSalesSummary({ period = 'today' }, shopId) {
    let dateCondition = `${localDate('created_at')} = ${LOCAL_TODAY}`;
    if (period === '7days') {
      dateCondition = `${localDate('created_at')} >= ${LOCAL_TODAY} - 6`;
    } else if (period === '30days') {
      dateCondition = `${localDate('created_at')} >= ${LOCAL_TODAY} - 29`;
    }

    const row = await db.getAsync(
      `SELECT COUNT(*) as total_orders,
              COALESCE(SUM(total_amount), 0) as total_revenue,
              COALESCE(SUM(discount), 0) as total_discounts
       FROM sales
       WHERE shop_id = ? AND ${dateCondition}`,
      [shopId]
    );

    return {
      period,
      total_orders: row.total_orders,
      total_revenue: `৳${row.total_revenue}`,
      total_discounts: `৳${row.total_discounts}`
    };
  },

  /**
   * Low stock alerts and reorder hints
   */
  async getLowStockProducts({ limit = 5 }, shopId) {
    limit = clampLimit(limit);
    const rows = await db.allAsync(
      `SELECT sku, name, category, stock_quantity, min_stock_threshold, cost_price, unit,
              (min_stock_threshold - stock_quantity) as deficit,
              GREATEST(10, ((min_stock_threshold * 2) - stock_quantity + 5)) as suggested_reorder_qty
       FROM products
       WHERE shop_id = ? AND stock_quantity <= min_stock_threshold
       ORDER BY stock_quantity ASC, deficit DESC
       LIMIT ?`,
      [shopId, limit]
    );

    return {
      alert_count: rows.length,
      items: rows.map(r => ({
        sku: r.sku,
        name: r.name,
        current_stock: `${r.stock_quantity} ${r.unit}`,
        threshold: `${r.min_stock_threshold} ${r.unit}`,
        suggested_reorder: `${r.suggested_reorder_qty} ${r.unit}`,
        estimated_cost: `৳${r.suggested_reorder_qty * r.cost_price}`
      }))
    };
  },

  /**
   * Best selling products
   */
  async getTopSellingProducts({ limit = 5 }, shopId) {
    limit = clampLimit(limit);
    const rows = await db.allAsync(
      `SELECT p.sku, p.name, p.category, p.unit,
              COALESCE(SUM(si.quantity), 0) as units_sold,
              COALESCE(SUM(si.total_price), 0) as gross_revenue
       FROM products p
       JOIN sale_items si ON p.id = si.product_id
       JOIN sales s ON si.sale_id = s.id
       WHERE s.shop_id = ?
       GROUP BY p.id
       ORDER BY units_sold DESC
       LIMIT ?`,
      [shopId, limit]
    );

    return {
      top_count: rows.length,
      top_sellers: rows.map((r, i) => ({
        rank: i + 1,
        sku: r.sku,
        name: r.name,
        units_sold: `${r.units_sold} ${r.unit}`,
        gross_revenue: `৳${r.gross_revenue}`
      }))
    };
  },

  /**
   * Latest Sales Receipt / Invoice
   */
  async getLatestReceipt(args, shopId) {
    const invoice = args && args.invoiceNumber ? String(args.invoiceNumber).trim().toUpperCase() : null;
    const sale = await db.getAsync(
      `SELECT s.*, u.name as cashier_name
       FROM sales s
       LEFT JOIN users u ON s.user_id = u.id
       WHERE s.shop_id = ? ${invoice ? 'AND UPPER(s.invoice_number) = ?' : ''}
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT 1`,
      invoice ? [shopId, invoice] : [shopId]
    );

    if (!sale) {
      return {
        found: false,
        message: invoice ? `No sale found with invoice number ${invoice}.` : 'No sales transactions recorded yet for this shop.'
      };
    }

    const items = await db.allAsync(
      `SELECT product_name, quantity, unit_price, total_price
       FROM sale_items
       WHERE sale_id = ?`,
      [sale.id]
    );

    return {
      found: true,
      invoice_number: sale.invoice_number,
      created_at: sale.created_at,
      customer_name: sale.customer_name || 'Walk-in Customer',
      cashier: sale.cashier_name || 'Cashier',
      payment_method: sale.payment_method,
      subtotal: `৳${sale.subtotal.toFixed(2)}`,
      discount: `৳${(sale.discount || 0).toFixed(2)}`,
      total_amount: `৳${sale.total_amount.toFixed(2)}`,
      items: items.map(it => ({
        product: it.product_name,
        quantity: it.quantity,
        unit_price: `৳${it.unit_price.toFixed(2)}`,
        line_total: `৳${it.total_price.toFixed(2)}`
      }))
    };
  },

  /**
   * Explicit Confirmation Tool: deleteProduct
   * Stages action into pending confirmations instead of direct execution
   */
  async deleteProduct({ identifier, reason }, shopId, userId = null) {
    const { product, candidates } = await resolveProduct(identifier, shopId, 'id, sku, name, stock_quantity');

    if (!product) {
      return notFoundOrAmbiguous(identifier, candidates, { success: false, requires_confirmation: false });
    }

    const summary = `Permanently delete product "${product.name}" (${product.sku}, On-hand: ${product.stock_quantity})${reason ? ` - Reason: ${reason}` : ''}`;
    const pending = await createPendingConfirmation(shopId, userId, 'deleteProduct', { productId: product.id, sku: product.sku }, summary);

    return {
      requires_confirmation: true,
      token: pending.token,
      action: 'deleteProduct',
      summary: pending.summary,
      warning: pending.warning,
      expires_in_seconds: pending.expires_in_seconds,
      product: {
        id: product.id,
        name: product.name,
        sku: product.sku,
        stock_quantity: product.stock_quantity
      }
    };
  },

  /**
   * Explicit Confirmation Tool: updateStock
   * Stages adjustment into pending confirmations instead of direct execution
   */
  async updateStock({ identifier, actionType, quantity, reason }, shopId, userId = null) {
    const { product, candidates } = await resolveProduct(identifier, shopId, 'id, sku, name, stock_quantity');

    if (!product) {
      return notFoundOrAmbiguous(identifier, candidates, { success: false, requires_confirmation: false });
    }

    const qty = parseInt(quantity, 10);
    if (isNaN(qty) || qty <= 0) {
      return {
        success: false,
        requires_confirmation: false,
        error: 'Quantity must be a positive integer.'
      };
    }

    const act = String(actionType || 'RESTOCK').trim().toUpperCase();
    const isDeduct = ['DEDUCT', 'REMOVE', 'SUBTRACT', 'REDUCE', 'DAMAGE', 'DAMAGED', 'WRITE_OFF'].includes(act);
    const summary = `${isDeduct ? 'Deduct' : 'Restock'} ${qty} units for "${product.name}" (Current stock: ${product.stock_quantity})${reason ? ` - Reason: ${reason}` : ''}`;

    const pending = await createPendingConfirmation(shopId, userId, 'updateStock', {
      productId: product.id,
      sku: product.sku,
      actionType: isDeduct ? 'DEDUCT' : 'ADD',
      quantity: qty,
      reason
    }, summary);

    return {
      requires_confirmation: true,
      token: pending.token,
      action: 'updateStock',
      summary: pending.summary,
      warning: pending.warning,
      expires_in_seconds: pending.expires_in_seconds,
      product: {
        id: product.id,
        name: product.name,
        sku: product.sku,
        current_stock: product.stock_quantity
      }
    };
  },

  /**
   * Recent sales list with optional period / customer filter
   */
  async getSalesHistory({ period = 'all', customer, limit = 10 } = {}, shopId) {
    const max = clampLimit(limit, 10, 50);
    const conditions = ['s.shop_id = ?'];
    const params = [shopId];
    if (period === 'today') conditions.push(`${localDate('s.created_at')} = ${LOCAL_TODAY}`);
    if (period === '7days') conditions.push(`${localDate('s.created_at')} >= ${LOCAL_TODAY} - 6`);
    if (period === '30days') conditions.push(`${localDate('s.created_at')} >= ${LOCAL_TODAY} - 29`);
    if (customer && String(customer).trim()) {
      conditions.push('s.customer_name ILIKE ?');
      params.push(`%${String(customer).trim()}%`);
    }

    const rows = await db.allAsync(
      `SELECT s.id, s.invoice_number, s.created_at, s.customer_name, s.total_amount, s.discount, s.payment_method,
              u.name AS cashier_name,
              (SELECT COALESCE(SUM(si.quantity), 0) FROM sale_items si WHERE si.sale_id = s.id) AS units
       FROM sales s
       LEFT JOIN users u ON s.user_id = u.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT ?`,
      [...params, max]
    );

    const total = rows.reduce((sum, r) => sum + r.total_amount, 0);
    return {
      period,
      customer: customer || null,
      count: rows.length,
      shown_total: `৳${total.toFixed(2)}`,
      sales: rows.map(r => ({
        invoice_number: r.invoice_number,
        created_at: r.created_at,
        customer: r.customer_name,
        cashier: r.cashier_name || 'Cashier',
        units: r.units,
        total: `৳${r.total_amount.toFixed(2)}`,
        payment: (r.payment_method || 'cash').toUpperCase()
      }))
    };
  },

  /**
   * Owner KPIs
   */
  async getBusinessOverview(args, shopId) {
    const today = await db.getAsync(
      `SELECT COUNT(*) AS orders, COALESCE(SUM(total_amount), 0) AS revenue
       FROM sales WHERE shop_id = ? AND ${localDate('created_at')} = ${LOCAL_TODAY}`,
      [shopId]
    );
    const allTime = await db.getAsync(
      'SELECT COUNT(*) AS orders, COALESCE(SUM(total_amount), 0) AS revenue FROM sales WHERE shop_id = ?',
      [shopId]
    );
    const inv = await db.getAsync(
      `SELECT COUNT(*) AS products,
              COALESCE(SUM(stock_quantity), 0) AS units,
              COALESCE(SUM(stock_quantity * cost_price), 0) AS cost_value,
              COALESCE(SUM(stock_quantity * selling_price), 0) AS retail_value,
              COALESCE(SUM(CASE WHEN stock_quantity = 0 THEN 1 ELSE 0 END), 0) AS out_of_stock,
              COALESCE(SUM(CASE WHEN stock_quantity > 0 AND stock_quantity <= min_stock_threshold THEN 1 ELSE 0 END), 0) AS low_stock
       FROM products WHERE shop_id = ?`,
      [shopId]
    );
    const money = n => `৳${Number(n).toFixed(2)}`;
    return {
      today: { orders: today.orders, revenue: money(today.revenue) },
      all_time: { orders: allTime.orders, revenue: money(allTime.revenue) },
      inventory: {
        products: inv.products,
        units: inv.units,
        value_at_cost: money(inv.cost_value),
        value_at_retail: money(inv.retail_value),
        potential_profit: money(inv.retail_value - inv.cost_value),
        low_stock_items: inv.low_stock,
        out_of_stock_items: inv.out_of_stock
      }
    };
  },

  /**
   * Demand forecast for one product (computed, not persisted)
   */
  async getDemandForecast({ identifier, horizonDays = 7 }, shopId) {
    const { product, candidates } = await resolveProduct(identifier, shopId, 'id, sku, name, stock_quantity, unit');
    if (!product) return notFoundOrAmbiguous(identifier, candidates);

    const horizon = [7, 14, 30].includes(parseInt(horizonDays, 10)) ? parseInt(horizonDays, 10) : 7;
    const f = await generateProductForecast(shopId, product.id, { horizonDays: horizon, persist: false });
    const predicted = Math.round(f.predicted_demand * 10) / 10;
    const shortfall = Math.max(0, Math.ceil(f.predicted_demand - product.stock_quantity));
    return {
      found: true,
      sku: product.sku,
      name: product.name,
      horizon_days: horizon,
      predicted_units: predicted,
      confidence_interval: f.confidence_interval,
      current_stock: `${product.stock_quantity} ${product.unit}`,
      covers_demand: shortfall === 0,
      suggested_reorder: shortfall > 0 ? `${shortfall} ${product.unit}` : null,
      model: f.model_used,
      data_quality: f.historical_metrics && f.historical_metrics.data_sufficiency
    };
  },

  /**
   * Explicit Confirmation Tool: recordSale
   */
  async recordSale({ items, customerName, paymentMethod, discount }, shopId, userId = null) {
    if (!Array.isArray(items) || items.length === 0) {
      return { success: false, requires_confirmation: false, error: 'Which products and how many? Give at least one item to sell.' };
    }

    const cart = [];
    for (const item of items) {
      const qty = parseInt(item && item.quantity, 10);
      if (isNaN(qty) || qty <= 0) {
        return { success: false, requires_confirmation: false, error: `Quantity for "${item && item.identifier}" must be a positive whole number.` };
      }
      const { product, candidates } = await resolveProduct(item.identifier, shopId, 'id, sku, name, stock_quantity');
      if (!product) {
        return notFoundOrAmbiguous(item.identifier, candidates, { success: false, requires_confirmation: false, item: item.identifier });
      }
      cart.push({ product_id: product.id, quantity: qty });
    }

    let preview;
    try {
      preview = await storeActions.previewSale({ shopId, items: cart, discount, paymentMethod, customerName });
    } catch (err) {
      if (err instanceof storeActions.StoreActionError) {
        return { success: false, requires_confirmation: false, error: err.message };
      }
      throw err;
    }

    const lineText = preview.lines
      .map(l => `${l.quantity} × ${l.product.name} @ ৳${l.unitPrice} = ৳${l.lineTotal.toFixed(2)}`)
      .join('; ');
    const summary = `Sell ${lineText}. Subtotal ৳${preview.subtotal.toFixed(2)}` +
      (preview.discount > 0 ? `, discount ৳${preview.discount.toFixed(2)}` : '') +
      `, total ৳${preview.total.toFixed(2)} (${preview.paymentMethod.toUpperCase()}) for ${preview.customerName}`;

    const pending = await createPendingConfirmation(shopId, userId, 'recordSale', {
      items: preview.lines.map(l => ({ product_id: l.product.id, quantity: l.quantity })),
      discount: preview.discount,
      paymentMethod: preview.paymentMethod,
      customerName: preview.customerName
    }, summary);

    return {
      requires_confirmation: true,
      token: pending.token,
      action: 'recordSale',
      summary: pending.summary,
      warning: pending.warning,
      expires_in_seconds: pending.expires_in_seconds,
      lines: preview.lines.map(l => ({ name: l.product.name, sku: l.product.sku, quantity: l.quantity, line_total: `৳${l.lineTotal.toFixed(2)}`, stock_after: l.product.stock_quantity - l.quantity })),
      total: `৳${preview.total.toFixed(2)}`
    };
  },

  /**
   * Explicit Confirmation Tool: addProduct
   */
  async addProduct(args, shopId, userId = null) {
    let product;
    try {
      product = await storeActions.validateNewProduct({ shopId, ...args });
    } catch (err) {
      if (err instanceof storeActions.StoreActionError) {
        return { success: false, requires_confirmation: false, error: err.message };
      }
      throw err;
    }

    const summary = `Add "${product.name}" (${product.sku}) in ${product.category}: price ৳${product.sellingPrice}, cost ৳${product.costPrice}, ` +
      `opening stock ${product.stockQuantity} ${product.unit}, low-stock alert at ${product.minStockThreshold}`;
    const pending = await createPendingConfirmation(shopId, userId, 'addProduct', product, summary);

    return {
      requires_confirmation: true,
      token: pending.token,
      action: 'addProduct',
      summary: pending.summary,
      warning: pending.warning,
      expires_in_seconds: pending.expires_in_seconds,
      product
    };
  },

  /**
   * Explicit Confirmation Tool: updateProduct (only the fields provided change)
   */
  async updateProduct({ identifier, ...fields }, shopId, userId = null) {
    const { product, candidates } = await resolveProduct(identifier, shopId, 'id, sku, name');
    if (!product) {
      return notFoundOrAmbiguous(identifier, candidates, { success: false, requires_confirmation: false });
    }

    const keys = ['name', 'category', 'sellingPrice', 'costPrice', 'unit', 'sku', 'minStockThreshold'];
    const changes = {};
    for (const key of keys) {
      if (fields[key] !== undefined && fields[key] !== null && fields[key] !== '') changes[key] = fields[key];
    }
    if (Object.keys(changes).length === 0) {
      return { success: false, requires_confirmation: false, error: 'No changes given. Say what to change (price, cost, name, category, unit, SKU or low-stock level).' };
    }

    let checked;
    try {
      checked = await storeActions.validateProductUpdate({ shopId, productId: product.id, changes });
    } catch (err) {
      if (err instanceof storeActions.StoreActionError) {
        return { success: false, requires_confirmation: false, error: err.message };
      }
      throw err;
    }

    const labels = { name: 'name', category: 'category', sellingPrice: 'price', costPrice: 'cost', unit: 'unit', sku: 'SKU', minStockThreshold: 'low-stock alert' };
    const before = {
      name: checked.existing.name, category: checked.existing.category, sellingPrice: checked.existing.selling_price,
      costPrice: checked.existing.cost_price, unit: checked.existing.unit, sku: checked.existing.sku,
      minStockThreshold: checked.existing.min_stock_threshold
    };
    const diff = Object.keys(changes)
      .map(k => `${labels[k]} ${before[k]} → ${checked.next[k]}`)
      .join(', ');
    const summary = `Update "${checked.existing.name}" (${checked.existing.sku}): ${diff}`;

    const pending = await createPendingConfirmation(shopId, userId, 'updateProduct', { productId: product.id, changes }, summary);
    return {
      requires_confirmation: true,
      token: pending.token,
      action: 'updateProduct',
      summary: pending.summary,
      warning: pending.warning,
      expires_in_seconds: pending.expires_in_seconds
    };
  }

};

/**
 * Execute tool call with parameter and shop isolation
 */
async function executeRetailTool(name, args = {}, shopId, userId = null) {
  const executor = toolExecutors[name];
  if (!executor) {
    throw new Error(`Unknown retail tool: "${name}"`);
  }

  return await executor(args || {}, shopId, userId);
}

module.exports = {
  retailToolDeclarations,
  ownerReadToolDeclarations,
  sensitiveToolDeclarations,
  allToolDeclarations,
  TOOL_ROLES,
  canUseTool,
  toolsForRole,
  toolExecutors,
  executeRetailTool
};
