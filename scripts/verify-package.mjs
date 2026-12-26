import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const temp = mkdtempSync(join(tmpdir(), 'funding-ledger-'));
const npm = process.env.npm_execpath;
const run = (file, args, cwd = temp) => execFileSync(file, args, { cwd, encoding: 'utf8' });
try {
  const packed = run(
    process.execPath,
    [npm, 'pack', '--silent', '--pack-destination', temp],
    process.cwd(),
  );
  const filename = packed.trim().split('\n').at(-1);
  assert.equal(filename, 'multi-exchange-funding-ledger-0.1.0.tgz');
  const tarball = join(temp, filename);
  const files = run('tar', ['-tzf', tarball]).trim().split('\n');
  const allowed =
    /^package\/(?:README\.md|LICENSE|package\.json|dist\/[a-z]+\.(?:js|d\.ts)|fixtures\/(?:positions\.csv|(?:live-positions|history)\.json))$/;
  const local = /\/(?:workspace|home|Users|tmp)\/|[a-z]:\\(?:Users|dev)\\/i;
  const sensitive =
    /-----BEGIN [^\n]*PRIVATE KEY|(?:api[_-]?key|secret|password|token)\s*["']?\s*[:=]\s*["']?[^\s"']+|(?:gh[pousr]|npm)_[A-Za-z0-9]{20,}/i;
  for (const path of files) {
    assert.match(path, allowed);
    const content = run('tar', ['-xOzf', tarball, path]);
    assert.doesNotMatch(content, local, `Local path in ${path}`);
    assert.doesNotMatch(content, sensitive, `Possible credential in ${path}`);
  }
  for (const file of [
    'dist/cli.js',
    'dist/index.d.ts',
    'dist/index.js',
    'dist/adapters.js',
    'fixtures/history.json',
    'fixtures/positions.csv',
    'README.md',
    'LICENSE',
  ]) {
    assert.ok(files.includes('package/' + file), `Missing ${file}`);
  }
  writeFileSync(join(temp, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  run(process.execPath, [npm, 'install', '--ignore-scripts', '--no-audit', '--no-fund', tarball]);
  const bin = join(temp, 'node_modules', '.bin', 'funding-ledger');
  assert.match(run(bin, ['--help']), /Usage: funding-ledger/);
  const samples = 'node_modules/multi-exchange-funding-ledger/fixtures/';
  const output = run(bin, [
    'estimate',
    '--positions',
    samples + 'positions.csv',
    '--history',
    samples + 'history.json',
    '--format',
    'json',
  ]);
  assert.equal(JSON.parse(output).totals.USDT.net, '0.09');
  run(process.execPath, [
    '--input-type=module',
    '-e',
    `
    import { exchanges, estimate, fetchHistory } from 'multi-exchange-funding-ledger';
    import './node_modules/multi-exchange-funding-ledger/dist/adapters.js';
    if(exchanges.length!==10 || typeof estimate!=='function' || typeof fetchHistory!=='function') process.exit(1);
  `,
  ]);
  console.log(`Verified ${filename} (${files.length} files), CLI help, offline ledger and ESM imports`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
