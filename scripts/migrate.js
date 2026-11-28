// Apply db/schema.sql to Neon over the DIRECT connection (DATABASE_URL_UNPOOLED) and seed demo data.
// Usage: npm run db:migrate
const { applySchemaAndSeed, db } = require('../src/config/database');

(async () => {
  const target = new URL(process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL);
  console.log(`[migrate] Applying db/schema.sql to ${target.hostname}${target.pathname} (branch: ${process.env.NEON_BRANCH || 'unknown'})`);
  await applySchemaAndSeed();
  const tables = await db.allAsync(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"
  );
  console.log(`[migrate] OK — ${tables.length} tables: ${tables.map(t => t.table_name).join(', ')}`);
  await db.close();
})().catch(async err => {
  console.error('[migrate] FAILED:', err.message);
  await db.close().catch(() => {});
  process.exit(1);
});
