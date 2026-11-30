// Neon Postgres connection layer (node-postgres).
//
// - App queries use the POOLED connection string (DATABASE_URL, "-pooler" host), as Neon
//   recommends for web apps / serverless functions.
// - Schema DDL uses the DIRECT connection (DATABASE_URL_UNPOOLED) when available.
// - On Vercel (Fluid compute) the pool is registered with attachDatabasePool so idle
//   clients are released before a function instance is suspended.
//
// The exported `db` keeps the interface the codebase already uses (runAsync/getAsync/allAsync
// with "?" placeholders, lastID/changes), so controllers did not need rewriting.
require('dotenv').config({ quiet: true });

const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const { Pool, Client, types } = require('pg');
const bcrypt = require('bcryptjs');

// COUNT()/SUM() over integers return BIGINT (OID 20) and NUMERIC (1700); node-postgres
// returns those as strings by default, which would break arithmetic in the app.
types.setTypeParser(20, value => parseInt(value, 10));
types.setTypeParser(1700, value => parseFloat(value));
// Timestamps as ISO-8601 strings (UTC, with "Z") instead of Date objects, so API payloads
// and code that treats created_at as text behave like they did with SQLite.
types.setTypeParser(1184, value => new Date(value).toISOString()); // timestamptz
types.setTypeParser(1114, value => new Date(`${value}Z`).toISOString()); // timestamp (no tz)

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set. Run `neon deploy` (or `neon env pull`) to write it to .env.');
}

// Shop-local calendar day used by "today" / trend queries (sales are stored as UTC timestamptz)
const SHOP_TIMEZONE = /^[A-Za-z_]+(\/[A-Za-z_+-]+)*$/.test(process.env.APP_TIMEZONE || '')
  ? process.env.APP_TIMEZONE
  : 'Asia/Dhaka';

/** SQL expression: the shop-local calendar date of a timestamptz column/expression. */
function localDate(expr) {
  return `((${expr}) AT TIME ZONE '${SHOP_TIMEZONE}')::date`;
}

/** SQL expression: today's date in the shop's timezone. */
const LOCAL_TODAY = localDate('now()');

/**
 * Today's calendar date in the shop's timezone as "YYYY-MM-DD".
 * Never use the server clock for business dates: Vercel runs in UTC, the shop in Asia/Dhaka.
 */
function shopTodayKey(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: SHOP_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(now);
}

/** Today's shop-local calendar date as a Date at 00:00 UTC (do arithmetic with setUTCDate/getUTCDay). */
function shopToday(now = new Date()) {
  return new Date(`${shopTodayKey(now)}T00:00:00Z`);
}

/**
 * Keep full certificate verification explicit: pg currently treats sslmode=require as
 * verify-full but will switch to weaker libpq semantics in its next major version.
 */
function secureConnectionString(url) {
  const parsed = new URL(url);
  const mode = parsed.searchParams.get('sslmode');
  if (!mode || ['prefer', 'require', 'verify-ca'].includes(mode)) {
    parsed.searchParams.set('sslmode', 'verify-full');
  }
  return parsed.toString();
}

const pool = new Pool({
  connectionString: secureConnectionString(process.env.DATABASE_URL),
  max: Number(process.env.PG_POOL_MAX) || 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000,
  allowExitOnIdle: true
});

pool.on('error', err => {
  // An idle client can be dropped by the server (e.g. compute scaled to zero); don't crash.
  console.error('[Database] Idle client error:', err.message);
});

if (process.env.VERCEL) {
  try {
    const { attachDatabasePool } = require('@vercel/functions');
    attachDatabasePool(pool);
  } catch (err) {
    console.warn('[Database] attachDatabasePool unavailable:', err.message);
  }
}

// Holds the transaction client for code running inside db.transaction()
const txContext = new AsyncLocalStorage();

/**
 * Convert the SQLite-style SQL used across the codebase to Postgres:
 *  - "?" placeholders -> $1, $2, ... (ignoring "?" inside quoted strings)
 *  - INSERT without RETURNING -> "RETURNING id" so callers keep getting lastID
 */
function toPostgres(sql) {
  let out = '';
  let index = 0;
  let quote = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
    } else if (ch === '?') {
      out += `$${++index}`;
    } else {
      out += ch;
    }
  }
  out = out.trim().replace(/;+\s*$/, '');
  if (/^INSERT\s/i.test(out) && !/\bRETURNING\b/i.test(out)) {
    out += ' RETURNING id';
  }
  return out;
}

function normalizeParams(params) {
  const list = Array.isArray(params) ? params : (params === undefined ? [] : [params]);
  return list.map(v => (v === undefined ? null : v));
}

async function query(sql, params) {
  const executor = txContext.getStore() || pool;
  return executor.query(toPostgres(sql), normalizeParams(params));
}

function splitArgs(params, callback) {
  return typeof params === 'function' ? [[], params] : [params || [], callback];
}

const db = {
  async runAsync(sql, params = []) {
    const result = await query(sql, params);
    const first = result.rows && result.rows[0];
    return { lastID: first && first.id !== undefined ? first.id : undefined, changes: result.rowCount };
  },

  async getAsync(sql, params = []) {
    const result = await query(sql, params);
    return result.rows[0];
  },

  async allAsync(sql, params = []) {
    const result = await query(sql, params);
    return result.rows;
  },

  /**
   * Run `work` inside a single Postgres transaction on one dedicated connection.
   * Every db.* call made inside `work` (including in helpers) uses that connection.
   * Commits when `work` resolves, rolls back and rethrows when it throws.
   */
  async transaction(work) {
    if (txContext.getStore()) return work(); // already inside a transaction
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await txContext.run(client, work);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        console.error('[Database] Rollback failed:', rollbackErr.message);
      }
      throw err;
    } finally {
      client.release();
    }
  },

  // Callback-style helpers (kept for scripts/tests written against the old driver)
  run(sql, params, callback) {
    const [p, cb] = splitArgs(params, callback);
    this.runAsync(sql, p).then(r => cb && cb.call(r, null), err => cb && cb(err));
  },

  get(sql, params, callback) {
    const [p, cb] = splitArgs(params, callback);
    this.getAsync(sql, p).then(row => cb && cb(null, row), err => cb && cb(err));
  },

  all(sql, params, callback) {
    const [p, cb] = splitArgs(params, callback);
    this.allAsync(sql, p).then(rows => cb && cb(null, rows), err => cb && cb(err));
  },

  close() {
    return pool.end();
  }
};

const SCHEMA_SQL = fs.readFileSync(path.join(__dirname, '..', '..', 'db', 'schema.sql'), 'utf8');
const SCHEMA_LOCK_KEY = 7310227; // arbitrary constant for pg_advisory_xact_lock

/**
 * Apply db/schema.sql and seed demo data, serialized with an advisory lock so concurrent
 * cold starts cannot race. Uses the direct (unpooled) connection for DDL when available.
 */
async function applySchemaAndSeed({ log = true } = {}) {
  const client = new Client({
    connectionString: secureConnectionString(process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL),
    connectionTimeoutMillis: 15000
  });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_LOCK_KEY]);
    await client.query(SCHEMA_SQL);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }

  await db.transaction(async () => {
    await db.runAsync('SELECT pg_advisory_xact_lock(?)', [SCHEMA_LOCK_KEY]);
    await seedDemoData(log);
  });
}

let initPromise = null;

// Initialize schema (idempotent, once per process)
async function initDatabase() {
  if (!initPromise) {
    initPromise = (async () => {
      const exists = await db.getAsync("SELECT to_regclass('public.pending_confirmations') AS t");
      if (!exists || !exists.t) {
        await applySchemaAndSeed();
      } else {
        await db.transaction(async () => {
          await db.runAsync('SELECT pg_advisory_xact_lock(?)', [SCHEMA_LOCK_KEY]);
          await seedDemoData(true);
        });
      }
      console.log('[Database] Neon Postgres schema verified and ready.');
    })().catch(err => {
      initPromise = null; // allow a retry
      console.error('[Database] Initialization error:', err);
      throw err;
    });
  }
  return initPromise;
}

async function seedDemoData(log = true) {
  const existingUser = await db.getAsync('SELECT id FROM users LIMIT 1');
  if (existingUser) return; // Already seeded

  if (log) console.log('[Database] Seeding initial demo data...');
  // 1. Create demo shop
  const shopResult = await db.runAsync(`
    INSERT INTO shops (name, address, phone, currency)
    VALUES ('Pulse Mart - Dhanmondi', 'Road 27, Dhanmondi, Dhaka', '+8801700000000', 'BDT')
  `);
  const shopId = shopResult.lastID;

  // 2. Create demo owner with bcrypt password hash
  const hashedPassword = await bcrypt.hash('password123', 10);
  const userResult = await db.runAsync(`
    INSERT INTO users (shop_id, name, email, password_hash, role)
    VALUES (?, 'Abdullah Al Junaed', 'owner@retailpulse.com', ?, 'owner')
  `, [shopId, hashedPassword]);

  // 3. Create initial sample products
  const sampleProducts = [
    { sku: 'BEV-001', name: 'Coca-Cola (500ml)', category: 'Beverages', cost: 35.0, price: 45.0, stock: 48, min: 10, unit: 'bottle' },
    { sku: 'BEV-002', name: 'Fresh Drinking Water (1L)', category: 'Beverages', cost: 18.0, price: 25.0, stock: 8, min: 15, unit: 'bottle' }, // Low stock!
    { sku: 'GRO-001', name: 'Fortune Cooking Oil (1L)', category: 'Groceries', cost: 155.0, price: 175.0, stock: 24, min: 8, unit: 'bottle' },
    { sku: 'GRO-002', name: 'Pran Basmati Rice (1kg)', category: 'Groceries', cost: 110.0, price: 130.0, stock: 40, min: 10, unit: 'pack' },
    { sku: 'SNK-001', name: 'Lays Potato Chips (50g)', category: 'Snacks', cost: 28.0, price: 35.0, stock: 3, min: 12, unit: 'packet' }, // Low stock!
    { sku: 'SNK-002', name: 'Oreo Biscuits (120g)', category: 'Snacks', cost: 42.0, price: 50.0, stock: 35, min: 10, unit: 'pack' },
    { sku: 'DAI-001', name: 'Aarong Pasteurised Milk (1L)', category: 'Dairy', cost: 85.0, price: 95.0, stock: 0, min: 6, unit: 'carton' }, // Out of stock!
    { sku: 'DAI-002', name: 'Amul Salted Butter (200g)', category: 'Dairy', cost: 180.0, price: 210.0, stock: 15, min: 5, unit: 'pack' }
  ];

  for (const p of sampleProducts) {
    const pResult = await db.runAsync(`
      INSERT INTO products (shop_id, sku, name, category, cost_price, selling_price, stock_quantity, min_stock_threshold, unit)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [shopId, p.sku, p.name, p.category, p.cost, p.price, p.stock, p.min, p.unit]);

    await db.runAsync(`
      INSERT INTO inventory_logs (shop_id, product_id, change_type, quantity_change, previous_stock, new_stock, reason, user_id)
      VALUES (?, ?, 'INITIAL', ?, 0, ?, 'Initial inventory stock intake', ?)
    `, [shopId, pResult.lastID, p.stock, p.stock, userResult.lastID]);
  }

  if (log) console.log('[Database] Demo data seeded successfully.');
}

module.exports = {
  db,
  pool,
  initDatabase,
  applySchemaAndSeed,
  localDate,
  LOCAL_TODAY,
  SHOP_TIMEZONE,
  shopTodayKey,
  shopToday
};
