import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { exchanges, estimate, fetchHistory, formatLedger, parsePositions } from '../src/index.js';
import type { FundingSeries } from '../src/index.js';

if (process.env.RUN_LIVE_TESTS !== '1') {
  console.error('Live public requests require RUN_LIVE_TESTS=1');
  process.exit(1);
}

const positions = parsePositions(readFileSync('fixtures/live-positions.json', 'utf8'));
assert.deepEqual(
  positions.map((p) => p.exchange),
  exchanges,
);
const now = Date.now();
const window = { from: new Date(now - 86400000).toISOString(), to: new Date(now).toISOString() };
const history: FundingSeries[] = [];
for (const { exchange, symbol } of positions) {
  try {
    const data = await fetchHistory(exchange, symbol, { ...window, limit: 48 });
    assert.ok(data.rates.length, 'Empty funding history');
    assert.ok(data.currentRate !== undefined && data.markPrice, 'Missing current rate or mark');
    history.push(data);
  } catch (error) {
    console.error(exchange, (error as Error).message);
    process.exitCode = 1;
  }
}
const ledger = estimate(positions, history, window);
console.log(formatLedger(ledger));
assert.equal(
  new Set(ledger.payments.map((p) => p.exchange)).size,
  exchanges.length,
  'Expected payments on every venue',
);
