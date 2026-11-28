// Build check: syntax-check every server and browser script (the app has no bundling step).
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const roots = ['src', 'scripts', path.join('public', 'js')];
const files = [];
const walk = dir => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.js')) files.push(full);
  }
};
roots.filter(fs.existsSync).forEach(walk);

let failed = 0;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    failed++;
    console.error(`✗ ${file}\n${err.stderr.toString()}`);
  }
}

if (!fs.existsSync(path.join('db', 'schema.sql'))) {
  failed++;
  console.error('✗ db/schema.sql is missing');
}

if (failed) {
  console.error(`Build failed: ${failed} problem(s).`);
  process.exit(1);
}
console.log(`Build OK: ${files.length} scripts passed syntax check, db/schema.sql present.`);
