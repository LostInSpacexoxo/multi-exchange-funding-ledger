import { Decimal } from 'decimal.js';
import { parse } from 'csv-parse/sync';

export const Amount = Decimal.clone({ precision: 50 });
export const HOUR = 3600000;
export const exchanges = [
  'gateio',
  'kucoin',
  'coinbase',
  'hyperliquid',
  'kraken',
  'htx',
  'binance',
  'bybit',
  'okx',
  'bitget',
] as const;
export type Exchange = (typeof exchanges)[number];
export type Market = { exchange: Exchange; symbol: string };
export type Position = Market & {
  side: 'long' | 'short';
  notional?: string;
  size?: string;
  entryPrice?: string;
  markPrice?: string;
  entryTime?: string;
  exitTime?: string;
};
export type Rate = { time: string; rate: string; price?: string };
export type FundingSeries = Market & {
  intervalHours: number;
  rates: Rate[];
  markPrice?: string;
  currentRate?: string;
};
export type Window = { from?: string; to?: string; now?: string };

export function market(exchange: string, symbol: string): Market {
  const id = exchange
    .trim()
    .toLowerCase()
    .replace(/^gate\.io$/, 'gateio') as Exchange;
  if (!exchanges.includes(id)) throw new Error('Unsupported exchange. See funding-ledger exchanges');
  const pair = /^([A-Z0-9]{1,30})\/(USD|USDC|USDT)$/.exec(symbol.trim().toUpperCase());
  const quote = id === 'kraken' ? 'USD' : id === 'coinbase' || id === 'hyperliquid' ? 'USDC' : 'USDT';
  if (!pair || (pair[2] !== 'USDT' && pair[2] !== quote))
    throw new Error(`Expected BASE/${quote} for ${id}`);
  return { exchange: id, symbol: `${pair[1]}/${quote}` };
}

export function defaultHours(id: Exchange) {
  return ['kraken', 'coinbase', 'hyperliquid'].includes(id) ? 1 : 8;
}

export function decimal(value: unknown, field: string, positive = false): string {
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(String(value))
  ) {
    throw new Error(`Invalid decimal for ${field}`);
  }
  const n = new Amount(value);
  if (!n.isFinite() || Math.abs(n.e) > 100 || (positive && !n.gt(0)))
    throw new Error(`Invalid ${field}`);
  return n.toFixed();
}

export function iso(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d))?$/.test(
      value,
    ) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)
  ) {
    throw new Error('Expected ISO date or timestamp with timezone');
  }
  return new Date(value).toISOString();
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object');
  return value as Record<string, unknown>;
}

function readMarket(row: Record<string, unknown>) {
  if (typeof row.exchange !== 'string' || typeof row.symbol !== 'string')
    throw new Error('Missing exchange or symbol');
  return market(row.exchange, row.symbol);
}

const fields = [
  'exchange',
  'symbol',
  'side',
  'notional',
  'size',
  'entryTime',
  'exitTime',
  'markPrice',
  'entryPrice',
];
function position(value: unknown): Position {
  const row = record(value);
  for (const key of Object.keys(row)) {
    if (!fields.includes(key)) throw new Error(`Unknown position field ${key}`);
  }
  const side = typeof row.side === 'string' ? row.side.trim().toLowerCase() : undefined;
  if (side !== 'long' && side !== 'short') throw new Error('Expected long or short');
  const result: Position = { ...readMarket(row), side };
  for (const key of ['notional', 'size', 'entryPrice', 'markPrice'] as const) {
    if (row[key] != null && row[key] !== '') result[key] = decimal(row[key], key, true);
  }
  if (!!result.size === !!result.notional) throw new Error('Supply exactly one of size or notional');
  for (const key of ['entryTime', 'exitTime'] as const) {
    if (row[key] != null && row[key] !== '') result[key] = iso(row[key]);
  }
  if (result.entryTime && result.exitTime && result.entryTime >= result.exitTime)
    throw new Error('Exit must follow entry');
  return result;
}

export function parsePositions(text: string): Position[] {
  const content = text.trim();
  const rows: unknown = /^[\[{]/.test(content)
    ? JSON.parse(content)
    : parse(content, {
        trim: true,
        skip_empty_lines: true,
        columns: (names: string[]) => {
          if (new Set(names).size !== names.length) throw new Error('Duplicate CSV headers');
          return names;
        },
      });
  return validatePositions(rows);
}

export function validatePositions(rows: unknown): Position[] {
  if (!Array.isArray(rows) || !rows.length) throw new Error('Expected a non-empty array of positions');
  return rows.map((row, i) => {
    try {
      return position(row);
    } catch (error) {
      throw new Error(`Position ${i + 1}: ${(error as Error).message}`);
    }
  });
}

export function series(value: unknown): FundingSeries {
  const row = record(value);
  const { intervalHours, rates } = row;
  if (
    typeof intervalHours !== 'number' ||
    !Number.isInteger(intervalHours) ||
    intervalHours < 1 ||
    intervalHours > 24 ||
    !Array.isArray(rates)
  )
    throw new Error('Expected intervalHours (1–24) and rates array');
  const unique = new Map<string, Rate>();
  for (const item of rates) {
    const raw = record(item);
    const rate: Rate = { time: iso(raw.time), rate: decimal(raw.rate, 'rate') };
    if (raw.price != null) rate.price = decimal(raw.price, 'price', true);
    const prev = unique.get(rate.time);
    if (prev && (prev.rate !== rate.rate || prev.price !== rate.price))
      throw new Error(`Conflicting rates at ${rate.time}`);
    unique.set(rate.time, rate);
  }
  const result: FundingSeries = {
    ...readMarket(row),
    intervalHours,
    rates: [...unique.values()].sort((a, b) => a.time.localeCompare(b.time)),
  };
  if (row.markPrice != null) result.markPrice = decimal(row.markPrice, 'markPrice', true);
  if (row.currentRate != null) result.currentRate = decimal(row.currentRate, 'currentRate');
  return result;
}

export function parseHistory(text: string): FundingSeries[] {
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error('Expected an array of funding series');
  return rows.map(series);
}
