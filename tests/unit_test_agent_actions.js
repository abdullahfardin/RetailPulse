// Agent action tools: selling, adding/editing products, lookups, role rules and token safety.
// Exercises the tools directly (no LLM) so results are deterministic.
const { initDatabase, db } = require('../src/config/database');
const { executeRetailTool, toolsForRole, canUseTool } = require('../src/services/aiTools');
const confirmationManager = require('../src/services/confirmationManager');
const agentController = require('../src/controllers/agentController');

let passed = 0;
let total = 0;
function assert(name, condition, detail = '') {
  total++;
  if (condition) {
    passed++;
    console.log(`[PASS] ${total}. ${name}`);
  } else {
    console.error(`[FAIL] ${total}. ${name}${detail ? `\n       ${detail}` : ''}`);
  }
}

function createMockRes() {
  return {
    statusCode: 200,
    data: null,
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.data = obj; return this; }
  };
}

async function run() {
  console.log('=== Running Agent Action Tools Test Suite ===');
  await initDatabase();

  const tag = Date.now().toString().slice(-6);
  const shop = await db.getAsync("INSERT INTO shops (name, currency) VALUES (?, 'BDT') RETURNING id", [`Agent Actions Mart ${tag}`]);
  const shopId = shop.id;
  const owner = await db.getAsync(
    "INSERT INTO users (shop_id, name, email, password_hash, role) VALUES (?, 'Owner', ?, 'x', 'owner') RETURNING id",
    [shopId, `owner_${tag}@test.local`]
  );
  const cashier = await db.getAsync(
    "INSERT INTO users (shop_id, name, email, password_hash, role) VALUES (?, 'Cashier', ?, 'x', 'cashier') RETURNING id",
    [shopId, `cashier_${tag}@test.local`]
  );
  const mkProduct = (sku, name, price, stock) => db.getAsync(
    `INSERT INTO products (shop_id, sku, name, category, cost_price, selling_price, stock_quantity, min_stock_threshold, unit)
     VALUES (?, ?, ?, 'Beverages', ?, ?, ?, 5, 'bottle') RETURNING id`,
    [shopId, sku, name, price * 0.8, price, stock]
  );
  const cola = await mkProduct(`AA-COLA-${tag}`, 'Test Cola 500ml', 45, 20);
  const water = await mkProduct(`AA-WATER-${tag}`, 'Test Water 1L', 25, 10);
  await mkProduct(`AA-TEA1-${tag}`, 'Test Tea', 30, 5);
  await mkProduct(`AA-TEA2-${tag}`, 'Test Tea', 30, 5);
  const stockOf = async id => (await db.getAsync('SELECT stock_quantity FROM products WHERE id = ?', [id])).stock_quantity;

  // 1-2. Tools offered per role
  const ownerTools = toolsForRole('owner').map(t => t.name);
  const cashierTools = toolsForRole('cashier').map(t => t.name);
  assert('Owner is offered every action tool',
    ['recordSale', 'addProduct', 'updateProduct', 'updateStock', 'deleteProduct', 'getBusinessOverview'].every(n => ownerTools.includes(n)));
  assert('Cashier can sell but not add/edit/delete/adjust or see profits',
    cashierTools.includes('recordSale') && !cashierTools.some(n => ['addProduct', 'updateProduct', 'updateStock', 'deleteProduct', 'getBusinessOverview'].includes(n)),
    cashierTools.join(','));

  // 3. Stage a multi-item sale (no writes yet)
  const staged = await executeRetailTool('recordSale', {
    items: [{ identifier: `AA-COLA-${tag}`, quantity: 3 }, { identifier: 'Test Water 1L', quantity: 2 }],
    paymentMethod: 'bkash', customerName: 'Rahim', discount: 15
  }, shopId, owner.id);
  assert('recordSale stages a token with correct totals and changes nothing yet',
    staged.requires_confirmation === true && staged.total === '৳170.00' && (await stockOf(cola.id)) === 20,
    JSON.stringify(staged));

  // 4. Token is stored in Postgres (works across serverless instances)
  const row = await db.getAsync('SELECT action, payload FROM pending_confirmations WHERE token = ?', [staged.token]);
  assert('Pending token is persisted in the database', row && row.action === 'recordSale' && row.payload.items.length === 2, JSON.stringify(row));

  // 5. Confirm -> sale recorded with stock + audit log
  const executed = await confirmationManager.executeConfirmedAction(staged.token, shopId, owner.id, 'owner');
  const sale = await db.getAsync('SELECT total_amount, payment_method, customer_name FROM sales WHERE id = ?', [executed.sale.id]);
  const logs = await db.getAsync("SELECT COUNT(*) AS n FROM inventory_logs WHERE reason = ?", [`Sale Invoice #${executed.sale.invoice_number}`]);
  assert('Confirming records the sale, decrements stock and writes audit logs',
    sale.total_amount === 170 && sale.payment_method === 'bkash' && sale.customer_name === 'Rahim' &&
    (await stockOf(cola.id)) === 17 && (await stockOf(water.id)) === 8 && logs.n === 2,
    JSON.stringify({ sale, logs, cola: await stockOf(cola.id), water: await stockOf(water.id) }));

  // 6. Replay is rejected
  let replayBlocked = false;
  try { await confirmationManager.executeConfirmedAction(staged.token, shopId, owner.id, 'owner'); } catch (e) { replayBlocked = true; }
  assert('A confirmed token cannot be used twice', replayBlocked);

  // 7. Two simultaneous confirms of one token -> exactly one sale
  const race = await executeRetailTool('recordSale', { items: [{ identifier: `AA-COLA-${tag}`, quantity: 1 }] }, shopId, owner.id);
  const salesBefore = (await db.getAsync('SELECT COUNT(*) AS n FROM sales WHERE shop_id = ?', [shopId])).n;
  const results = await Promise.allSettled([
    confirmationManager.executeConfirmedAction(race.token, shopId, owner.id, 'owner'),
    confirmationManager.executeConfirmedAction(race.token, shopId, owner.id, 'owner')
  ]);
  const salesAfter = (await db.getAsync('SELECT COUNT(*) AS n FROM sales WHERE shop_id = ?', [shopId])).n;
  assert('Concurrent confirms of the same token execute only once',
    results.filter(r => r.status === 'fulfilled').length === 1 && salesAfter === salesBefore + 1,
    JSON.stringify(results.map(r => r.status)));

  // 8. Insufficient stock is refused at staging
  const tooMany = await executeRetailTool('recordSale', { items: [{ identifier: `AA-WATER-${tag}`, quantity: 999 }] }, shopId, owner.id);
  assert('Selling more than in stock is refused before staging', tooMany.requires_confirmation === false && /Insufficient stock/.test(tooMany.error), JSON.stringify(tooMany));

  // 9. Ambiguous item name is not guessed
  const ambiguous = await executeRetailTool('recordSale', { items: [{ identifier: 'Test Tea', quantity: 1 }] }, shopId, owner.id);
  assert('Ambiguous product in a sale returns candidates instead of guessing', ambiguous.ambiguous === true && ambiguous.candidates.length === 2, JSON.stringify(ambiguous));

  // 10. Cashier can stage and confirm a sale
  const cashierSale = await executeRetailTool('recordSale', { items: [{ identifier: `AA-WATER-${tag}`, quantity: 1 }] }, shopId, cashier.id);
  const cashierExec = await confirmationManager.executeConfirmedAction(cashierSale.token, shopId, cashier.id, 'cashier');
  assert('Cashier can confirm a sale', cashierExec.action === 'recordSale' && (await stockOf(water.id)) === 7);

  // 11. Cashier cannot confirm an owner-only change, and the token survives for the owner
  const restock = await executeRetailTool('updateStock', { identifier: `AA-COLA-${tag}`, actionType: 'RESTOCK', quantity: 5 }, shopId, owner.id);
  let denied = null;
  try { await confirmationManager.executeConfirmedAction(restock.token, shopId, cashier.id, 'cashier'); } catch (e) { denied = e; }
  const stillPending = await confirmationManager.getPendingConfirmation(restock.token, shopId);
  assert('Cashier is refused (403) for an owner-only change; token stays valid', denied && denied.status === 403 && stillPending !== null, denied && denied.message);

  // 12. Same rule through the HTTP confirm endpoint
  const resDenied = createMockRes();
  await agentController.confirmAction({ user: { id: cashier.id, shop_id: shopId, role: 'cashier' }, body: { token: restock.token } }, resDenied);
  assert('POST /api/agent/confirm returns 403 to a cashier for stock changes', resDenied.statusCode === 403, JSON.stringify(resDenied.data));

  // 13. addProduct stages, then creates product with opening stock log
  const addStaged = await executeRetailTool('addProduct', {
    name: 'Test Mango Juice 250ml', category: 'Beverages', sellingPrice: 30, costPrice: 22, stockQuantity: 24, unit: 'pack', sku: `AA-MANGO-${tag}`
  }, shopId, owner.id);
  const addExec = await confirmationManager.executeConfirmedAction(addStaged.token, shopId, owner.id, 'owner');
  const mango = await db.getAsync('SELECT * FROM products WHERE shop_id = ? AND sku = ?', [shopId, `AA-MANGO-${tag}`]);
  assert('addProduct creates the product after confirmation',
    addStaged.requires_confirmation && addExec.action === 'addProduct' && mango && mango.stock_quantity === 24 && mango.selling_price === 30,
    JSON.stringify(mango));

  // 14. Duplicate SKU refused at staging
  const dup = await executeRetailTool('addProduct', { name: 'Dup', category: 'X', sellingPrice: 10, sku: `AA-MANGO-${tag}` }, shopId, owner.id);
  assert('addProduct refuses a duplicate SKU before staging', dup.requires_confirmation === false && /already exists/.test(dup.error), JSON.stringify(dup));

  // 15. updateProduct changes only the given fields
  const upd = await executeRetailTool('updateProduct', { identifier: `AA-COLA-${tag}`, sellingPrice: 50 }, shopId, owner.id);
  await confirmationManager.executeConfirmedAction(upd.token, shopId, owner.id, 'owner');
  const colaAfter = await db.getAsync('SELECT name, selling_price, cost_price FROM products WHERE id = ?', [cola.id]);
  assert('updateProduct changes the price and keeps other fields',
    /price 45 → 50/.test(upd.summary) && colaAfter.selling_price === 50 && colaAfter.name === 'Test Cola 500ml' && colaAfter.cost_price === 36,
    `${upd.summary} | ${JSON.stringify(colaAfter)}`);

  // 16. updateProduct with no changes is refused
  const noChange = await executeRetailTool('updateProduct', { identifier: `AA-COLA-${tag}` }, shopId, owner.id);
  assert('updateProduct with nothing to change does not stage a token', noChange.requires_confirmation === false, JSON.stringify(noChange));

  // 17-19. Lookups
  const history = await executeRetailTool('getSalesHistory', { customer: 'rahim', limit: 5 }, shopId, owner.id);
  assert('getSalesHistory filters by customer', history.count === 1 && history.sales[0].customer === 'Rahim', JSON.stringify(history));
  const receipt = await executeRetailTool('getLatestReceipt', { invoiceNumber: executed.sale.invoice_number.toLowerCase() }, shopId, owner.id);
  assert('getLatestReceipt finds a sale by invoice number', receipt.found && receipt.invoice_number === executed.sale.invoice_number, JSON.stringify(receipt).slice(0, 200));
  const overview = await executeRetailTool('getBusinessOverview', {}, shopId, owner.id);
  assert('getBusinessOverview reports today\'s revenue and inventory value',
    overview.today.orders >= 3 && overview.inventory.products === 5 && /^৳/.test(overview.inventory.potential_profit), JSON.stringify(overview));

  // 20. Forecast lookup
  const forecast = await executeRetailTool('getDemandForecast', { identifier: `AA-COLA-${tag}`, horizonDays: 7 }, shopId, owner.id);
  assert('getDemandForecast returns a forecast for the product', forecast.found && forecast.horizon_days === 7 && typeof forecast.predicted_units === 'number', JSON.stringify(forecast));

  // 21. Permission helper used by the agent loop
  assert('canUseTool blocks cashiers from owner-only tools', !canUseTool('addProduct', 'cashier') && canUseTool('recordSale', 'cashier'));

  // cleanup
  await db.runAsync('DELETE FROM sales WHERE shop_id = ?', [shopId]);
  await db.runAsync('DELETE FROM shops WHERE id = ?', [shopId]);

  console.log('\n===============================================================');
  console.log(` ${passed}/${total} AGENT ACTION TESTS PASSED`);
  console.log('===============================================================');
  await db.close();
  process.exit(passed === total ? 0 : 1);
}

run().catch(async err => {
  console.error('[FATAL]', err);
  process.exit(1);
});
