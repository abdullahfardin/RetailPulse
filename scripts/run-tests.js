// Run every test file in tests/ against a NON-production Neon branch.
//   TEST_DATABASE_URL=<pooled url> TEST_DATABASE_URL_UNPOOLED=<direct url> npm test
// Tests insert throwaway shops, products and sales, so the production branch is refused.
require('dotenv').config({ quiet: true });
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const env = { ...process.env };
if (process.env.TEST_DATABASE_URL) {
  env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  env.DATABASE_URL_UNPOOLED = process.env.TEST_DATABASE_URL_UNPOOLED || process.env.TEST_DATABASE_URL;
  env.NEON_BRANCH = process.env.TEST_NEON_BRANCH || 'test';
}

if (!env.DATABASE_URL) {
  console.error('No database configured. Set TEST_DATABASE_URL to a Neon test branch (see AGENTS.md).');
  process.exit(1);
}
if (env.NEON_BRANCH === 'production' && !process.argv.includes('--allow-production')) {
  console.error('Refusing to run tests against the production Neon branch.\n' +
    'Create a test branch:  neon branches create --name rp-test --parent production --expires-at <ISO date>\n' +
    'then run:              TEST_DATABASE_URL="$(neon connection-string rp-test --pooled)" ' +
    'TEST_DATABASE_URL_UNPOOLED="$(neon connection-string rp-test)" npm test');
  process.exit(1);
}

const dir = path.join(__dirname, '..', 'tests');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort();
const failed = [];

for (const file of files) {
  const started = Date.now();
  const result = spawnSync(process.execPath, ['--no-warnings', path.join(dir, file)], { env, encoding: 'utf8' });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  const passes = (output.match(/\[PASS\]|✓|PASS\b/g) || []).length;
  const ok = result.status === 0;
  console.log(`${ok ? '✓' : '✗'} ${file.padEnd(34)} ${String(passes).padStart(3)} checks  ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (!ok) {
    failed.push(file);
    console.log(output.split('\n').filter(l => /FAIL|Error|error/.test(l)).slice(0, 8).map(l => `    ${l}`).join('\n'));
  }
}

console.log(`\n${files.length - failed.length}/${files.length} test files passed`);
process.exit(failed.length ? 1 : 0);
