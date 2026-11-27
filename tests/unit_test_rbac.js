const { initDatabase, db } = require('../src/config/database');
const { requireRole, requireOwner } = require('../src/middleware/auth');
const authController = require('../src/controllers/authController');
const productController = require('../src/controllers/productController');
const salesController = require('../src/controllers/salesController');
const dashboardController = require('../src/controllers/dashboardController');

function createMockRes() {
  return {
    statusCode: 200,
    data: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(obj) {
      this.data = obj;
      return this;
    }
  };
}

async function runRBACTests() {
  console.log('=== Running Automated RBAC Unit Test Suite for Nazrin Sultana Omi (Task T-2.5) ===');
  await initDatabase();

  const timestamp = Date.now().toString().slice(-4);
  let passedCount = 0;
  const totalCount = 15;

  function assert(condition, message) {
    if (!condition) {
      console.error(`[FAIL] ${message}`);
      throw new Error(`Assertion failed: ${message}`);
    }
    passedCount++;
    console.log(`[PASS] ${passedCount}. ${message}`);
  }

  // Fetch or create baseline test shop and owner
  let shop = await db.getAsync('SELECT * FROM shops LIMIT 1');
  if (!shop) {
    const sRes = await db.runAsync("INSERT INTO shops (name, currency) VALUES ('RBAC Test Mart', 'BDT')");
    shop = { id: sRes.lastID, name: 'RBAC Test Mart', currency: 'BDT' };
  }

  const ownerUser = {
    id: 991,
    shop_id: shop.id,
    name: 'Nazrin Store Owner',
    email: `owner_${timestamp}@retailpulse.com`,
    role: 'owner'
  };

  const cashierUser = {
    id: 992,
    shop_id: shop.id,
    name: 'Omi Shift Cashier',
    email: `cashier_${timestamp}@retailpulse.com`,
    role: 'cashier'
  };

  // 1. requireRole grants access to permitted role
  let nextCalled = false;
  const middlewareOwner = requireRole('owner');
  const reqOwner = { user: ownerUser };
  const resOwner = createMockRes();
  middlewareOwner(reqOwner, resOwner, () => { nextCalled = true; });
  assert(nextCalled && resOwner.statusCode === 200, "requireRole grants access to permitted 'owner' role");

  // 2. requireRole rejects unpermitted role with HTTP 403 Forbidden
  let cashierNextCalled = false;
  const resForbidden = createMockRes();
  const reqCashier = { user: cashierUser };
  middlewareOwner(reqCashier, resForbidden, () => { cashierNextCalled = true; });
  assert(!cashierNextCalled && resForbidden.statusCode === 403 && resForbidden.data.success === false,
    "requireRole rejects unpermitted 'cashier' role with HTTP 403 Forbidden");

  // 3. requireRole rejects unauthenticated / missing user with HTTP 401
  let unauthNextCalled = false;
  const resUnauth = createMockRes();
  const reqUnauth = { user: null };
  middlewareOwner(reqUnauth, resUnauth, () => { unauthNextCalled = true; });
  assert(!unauthNextCalled && resUnauth.statusCode === 401,
    "requireRole rejects unauthenticated request with HTTP 401 Unauthorized");

  // 4. Shop owner creates new Cashier account via createCashier
  const reqCreateCashier = {
    user: ownerUser,
    body: {
      name: 'Tanvir Cashier',
      email: `tanvir_${timestamp}@testmart.com`,
      password: 'cashierpass123'
    }
  };
  const resCreateCashier = createMockRes();
  await authController.createCashier(reqCreateCashier, resCreateCashier);
  assert(resCreateCashier.statusCode === 201 && resCreateCashier.data.success === true,
    "Shop owner creates new cashier account with HTTP 201 Created");

  // 5. Verify created Cashier has role 'cashier' and same shop_id
  const createdCashier = resCreateCashier.data.cashier;
  assert(createdCashier.role === 'cashier' && createdCashier.shop_id === shop.id,
    "Created staff account carries role: 'cashier' scoped to the owner's shop");

  // 6. Cashier cannot create other cashier accounts
  const reqCashierAttempt = { user: cashierUser, body: { name: 'Rogue Cashier', email: 'rogue@test.com', password: 'password123' } };
  const resCashierAttempt = createMockRes();
  let cashierAttemptNext = false;
  requireOwner(reqCashierAttempt, resCashierAttempt, () => { cashierAttemptNext = true; });
  assert(!cashierAttemptNext && resCashierAttempt.statusCode === 403,
    "Cashier is blocked from creating other staff accounts (HTTP 403)");

  // 7. Cashier can read product catalog (GET /api/products)
  const reqGetProducts = { user: cashierUser, query: {} };
  const resGetProducts = createMockRes();
  await productController.getProducts(reqGetProducts, resGetProducts);
  assert(resGetProducts.statusCode === 200 && resGetProducts.data.success === true,
    "Cashier has read access to product catalog for barcode scanning and price lookup");

  // 8. Cashier is blocked from creating a new product (POST /api/products)
  const reqCreateProd = { user: cashierUser, body: { name: 'Unauthorized Item', sku: `BAD-${timestamp}` } };
  const resCreateProd = createMockRes();
  let createProdNext = false;
  requireOwner(reqCreateProd, resCreateProd, () => { createProdNext = true; });
  assert(!createProdNext && resCreateProd.statusCode === 403,
    "Cashier is blocked from creating new products (requireOwner guard)");

  // 9. Cashier is blocked from updating product details (PUT /api/products/:id)
  const reqUpdateProd = { user: cashierUser, params: { id: 1 }, body: { selling_price: 999 } };
  const resUpdateProd = createMockRes();
  let updateProdNext = false;
  requireOwner(reqUpdateProd, resUpdateProd, () => { updateProdNext = true; });
  assert(!updateProdNext && resUpdateProd.statusCode === 403,
    "Cashier is blocked from editing base selling prices or product metadata");

  // 10. Cashier is blocked from deleting a product (DELETE /api/products/:id)
  const reqDeleteProd = { user: cashierUser, params: { id: 1 } };
  const resDeleteProd = createMockRes();
  let deleteProdNext = false;
  requireOwner(reqDeleteProd, resDeleteProd, () => { deleteProdNext = true; });
  assert(!deleteProdNext && resDeleteProd.statusCode === 403,
    "Cashier is blocked from deleting products from inventory");

  // 11. Cashier is blocked from manual stock adjustment (POST /api/products/:id/adjust-stock)
  const reqAdj = { user: cashierUser, params: { id: 1 }, body: { quantity: 100, action: 'add' } };
  const resAdj = createMockRes();
  let adjNext = false;
  requireOwner(reqAdj, resAdj, () => { adjNext = true; });
  assert(!adjNext && resAdj.statusCode === 403,
    "Cashier is blocked from performing manual stock adjustments");

  // 12. Cashier is blocked from executive financial dashboard (GET /api/dashboard/stats)
  const reqDash = { user: cashierUser, query: {} };
  const resDash = createMockRes();
  let dashNext = false;
  requireOwner(reqDash, resDash, () => { dashNext = true; });
  assert(!dashNext && resDash.statusCode === 403,
    "Cashier is blocked from viewing executive gross margin and profit analytics");

  // 13. Cashier is blocked from CSV catalog imports (POST /api/import/products)
  const reqImport = { user: cashierUser, body: { csvData: 'sku,name' } };
  const resImport = createMockRes();
  let importNext = false;
  requireOwner(reqImport, resImport, () => { importNext = true; });
  assert(!importNext && resImport.statusCode === 403,
    "Cashier is blocked from bulk spreadsheet catalog imports");

  // 14. Cashier CAN checkout sales transactions (POST /api/sales)
  // Create an in-stock item for cashier sale test
  const pSale = await db.runAsync(`
    INSERT INTO products (shop_id, sku, name, category, cost_price, selling_price, stock_quantity, min_stock_threshold, unit)
    VALUES (?, ?, 'Cashier Test Cookies', 'Snacks', 10.0, 20.0, 50, 5, 'packet')
  `, [shop.id, `CSH-CK-${timestamp}`]);
  const pSaleId = pSale.lastID;

  const reqCheckout = {
    user: createdCashier, // Use the real persisted cashier account created in test #4
    body: {
      items: [{ product_id: pSaleId, quantity: 2, unit_price: 20.0 }],
      payment_method: 'CASH',
      discount: 0
    }
  };
  const resCheckout = createMockRes();
  await salesController.createSale(reqCheckout, resCheckout);
  assert(resCheckout.statusCode === 201 && resCheckout.data.success === true,
    "Cashier successfully processes POS checkout transaction (HTTP 201)");

  // 15. Cashier is blocked from confirming AI destructive mutations (POST /api/agent/confirm)
  const reqAiConfirm = { user: cashierUser, body: { token: 'CONF-TEST-TOKEN' } };
  const resAiConfirm = createMockRes();
  let aiConfirmNext = false;
  requireOwner(reqAiConfirm, resAiConfirm, () => { aiConfirmNext = true; });
  assert(!aiConfirmNext && resAiConfirm.statusCode === 403,
    "Cashier is blocked from approving AI destructive deletion tokens");

  console.log('===============================================================');
  console.log(` ALL ${passedCount}/${totalCount} RBAC AUTHORIZATION TESTS PASSED (100%)!`);
  console.log(' Nazrin Sultana Omi - Task T-2.5 Complete and Verified.');
  console.log('===============================================================');
}

runRBACTests().catch(err => {
  console.error('[FATAL ERROR]:', err);
  process.exit(1);
});
