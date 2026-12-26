import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const run = (...args: string[]) =>
  spawnSync(process.execPath, ['.test-build/src/cli.js', ...args], { encoding: 'utf8' });
const fixture = [
  'estimate',
  '--positions',
  'fixtures/positions.csv',
  '--history',
  'fixtures/history.json',
];

test('help and venue list work offline', () => {
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /estimate/);
  const list = run('exchanges');
  assert.equal(list.status, 0);
  assert.equal(list.stdout.trim().split('\n').length, 10);
});

test('offline CLI fixture, CSV, JSON, date filters and history limit', () => {
  const result = run(...fixture);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /USDT  net 0.09  cost 0.26  income 0.35/);
  const json = run(...fixture, '--format', 'json', '--to', '2026-01-01T08:00:00Z');
  assert.equal(JSON.parse(json.stdout).payments.length, 1);
  assert.match(run(...fixture, '--format', 'csv').stdout, /subtotal,.*bybit/);
  const history = run(
    'history',
    '--exchange',
    'binance',
    '--symbol',
    'BTC/USDT',
    '--limit',
    '1',
    '--history',
    'fixtures/history.json',
  );
  assert.equal(history.status, 0, history.stderr);
  assert.match(history.stdout, /16:00:00/);
  assert.doesNotMatch(history.stdout, /08:00:00/);
});

test('invalid input exits nonzero with clean stdout', () => {
  for (const args of [
    [...fixture, '--from', 'invalid'],
    [...fixture, '--format', 'xml'],
    ['history', '--exchange', 'binance', '--symbol', 'BTC/USDT', '--limit', '0'],
    ['estimate', '--positions', 'missing.csv'],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /error/i);
  }
});

test('live tests refuse to issue requests without explicit opt-in', () => {
  const result = spawnSync(process.execPath, ['.test-build/test/live.js'], {
    encoding: 'utf8',
    env: { ...process.env, RUN_LIVE_TESTS: '' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /RUN_LIVE_TESTS=1/);
});
