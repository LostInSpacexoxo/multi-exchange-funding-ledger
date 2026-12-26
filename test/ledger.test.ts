import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { estimate, parsePositions, parseHistory, formatLedger } from '../src/index.js';

const positions = parsePositions(readFileSync('fixtures/positions.csv', 'utf8'));
const history = parseHistory(readFileSync('fixtures/history.json', 'utf8'));
const first = positions[0]!;
const market = history[0]!;

test('CSV supports BOM, quotes and CRLF, JSON accepts numeric inputs', () => {
  const csv = '\ufeffexchange,symbol,side,size,markPrice\r\n"Gate.io",btc/usdt,LONG,0.2,100\r\n';
  const json = [{ exchange: 'gateio', symbol: 'BTC/USDT', side: 'long', size: 0.2, markPrice: 100 }];
  assert.deepEqual(parsePositions(csv), parsePositions(JSON.stringify(json)));
  assert.equal(positions[1]?.entryPrice, '1500');
});

test('reject invalid rows before any network access', () => {
  for (const patch of [
    { size: 1 },
    { notional: null },
    { notional: -1 },
    { notional: '1x' },
    { side: 'buy' },
    { exchange: 'unknown' },
    { symbol: 'BTC/EUR' },
    { entryTime: '2026-02-30T00:00:00Z' },
    { exitTime: first.entryTime },
    { entryTime: '2026-01-01T12:00:00' },
    { exitTim: 'typo' },
  ])
    assert.throws(() => parsePositions(JSON.stringify([{ ...first, ...patch }])));
  assert.throws(() => parsePositions('[]'));
  assert.throws(() => parsePositions('symbol,symbol\nBTC,ETH'));
});

test('positive rates debit longs and credit shorts, cumulative flows are chronological', () => {
  const ledger = estimate(positions, history);
  assert.deepEqual(
    ledger.payments.map((p) => p.payment),
    ['-0.1', '0.05', '0.3', '-0.1', '-0.06'],
  );
  assert.deepEqual(
    ledger.payments.map((p) => p.cumulative),
    ['-0.1', '-0.05', '0.25', '0.15', '0.09'],
  );
  assert.deepEqual(ledger.totals.USDT, {
    net: '0.09',
    cost: '0.26',
    income: '0.35',
    byExchange: { binance: '-0.15', bybit: '0.24' },
    bySymbol: { 'BTC/USDT': '-0.15', 'ETH/USDT': '0.24' },
    bySide: { long: '-0.15', short: '0.24' },
  });
  assert.deepEqual(ledger.gaps, []);
  assert.deepEqual(JSON.parse(formatLedger(ledger, 'json')), ledger);
  const csv = formatLedger(ledger, 'csv');
  assert.match(csv, /payment,cumulative/);
  assert.match(csv, /payment,1,binance,BTC\/USDT,long/);
  assert.match(csv, /total,.*USDT.*0.09/);
});

test('missing leading, trailing and internal settlements never become payments', () => {
  for (const index of [0, 1, 2]) {
    const rates = market.rates.filter((_, i) => i !== index);
    const result = estimate([first], [{ ...market, rates }]);
    assert.equal(result.payments.length, 2);
    assert.equal(result.gaps[0]?.from, market.rates[index]?.time);
    assert.equal(result.gaps[0]?.missing, 1);
    assert.match(formatLedger(result, 'csv'), /gap,1,binance/);
  }
  assert.equal(estimate([first], []).gaps[0]?.missing, 3);
});

test('open positions stop at now, exit and to are exclusive, actual timestamps survive jitter', () => {
  const now = '2026-01-01T16:00:00Z';
  const rates = [{ time: '2026-01-01T08:00:00.001Z', rate: '0.1', price: '12.3' }];
  const p = { ...first, exitTime: undefined, size: '0.1', notional: undefined };
  const result = estimate([p], [{ ...market, rates, markPrice: '10' }], {
    now,
    from: '2026-01-01T08:00:00Z',
  });
  assert.equal(result.payments[0]?.payment, '-0.123');
  assert.equal(result.payments[0]?.time, rates[0]?.time);
  assert.equal(result.gaps.length, 0);
  assert.equal(estimate([{ ...first, exitTime: now }], history).payments.length, 2);
  assert.equal(estimate([first], history, { to: now }).payments.length, 2);
  assert.throws(() => estimate([p], history));
});

test('duplicate rates collapse, conflicts and malformed rates fail closed', () => {
  const row = market.rates[0]!;
  assert.equal(estimate([first], [{ ...market, rates: [row, ...market.rates] }]).payments.length, 3);
  for (const rate of ['0.1', '', null, 'NaN']) {
    assert.throws(() => parseHistory(JSON.stringify([{ ...market, rates: [row, { ...row, rate }] }])));
  }
});

test('Kraken prorates partial hours and never nets USD against USDT', () => {
  const position = {
    ...first,
    exchange: 'kraken' as const,
    symbol: 'BTC/USD',
    entryTime: '2026-01-01T00:30:00Z',
    exitTime: '2026-01-01T01:15:00Z',
  };
  const series = {
    exchange: position.exchange,
    symbol: position.symbol,
    intervalHours: 1,
    rates: [
      { time: '2026-01-01T00:00:00Z', rate: '0.001' },
      { time: '2026-01-01T01:00:00Z', rate: '-0.001' },
    ],
  };
  const result = estimate([first, position], [market, series]);
  assert.equal(result.totals.USD?.net, '-0.25');
  assert.equal(result.totals.USDT?.net, '-0.15');
  assert.equal(result.gaps.length, 0);
});

test('reject structured side values, invalid intervals and invalid ISO dates', () => {
  assert.throws(() => parsePositions(JSON.stringify([{ ...first, side: ['long'] }])));
  assert.throws(() => parseHistory(JSON.stringify([{ ...market, intervalHours: 0 }])));
  assert.throws(() => estimate([first], history, { from: '2026-02-29' }));
});

test('default 24 hour window honors an offset settlement schedule and exit boundary', () => {
  const position = { ...first, entryTime: undefined, exitTime: '2026-01-02T03:00:00+02:00' };
  const data = {
    ...market,
    rates: [
      { time: '2026-01-01T01:00:00Z', rate: '0' },
      { time: '2026-01-01T17:00:00Z', rate: '-0.1' },
      { time: '2026-01-02T01:00:00Z', rate: '0.3' },
    ],
  };
  const ledger = estimate([position], [data]);
  assert.deepEqual(
    ledger.payments.map((p) => p.payment),
    ['0', '100'],
  );
  assert.equal(ledger.gaps[0]?.from, '2026-01-01T09:00:00.000Z');
  assert.equal(ledger.gaps[0]?.missing, 1);
});
