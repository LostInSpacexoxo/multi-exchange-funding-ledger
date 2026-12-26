import { Amount, HOUR, defaultHours, iso, series, validatePositions } from './model.js';
import type { FundingSeries, Market, Position, Window } from './model.js';

type Identity = Market & { position: number; side: Position['side']; currency: string };
export type Payment = Identity & {
  time: string;
  rate: string;
  notional: string;
  payment: string;
  cumulative: string;
  durationMs?: number;
};
export type Gap = Identity & { from: string; through: string; missing: number };
type Groups = Record<string, string>;
export type Totals = {
  net: string;
  cost: string;
  income: string;
  byExchange: Groups;
  bySymbol: Groups;
  bySide: Groups;
};
export type Ledger = { payments: Payment[]; gaps: Gap[]; totals: Record<string, Totals> };

export function bounds(window: Window) {
  const now = window.now === undefined ? Date.now() : Date.parse(iso(window.now));
  const from = window.from === undefined ? undefined : Date.parse(iso(window.from));
  const to = window.to === undefined ? now : Date.parse(iso(window.to));
  if (from !== undefined && from >= to) throw new Error('from must precede to');
  return { from, to: Math.min(now, to) };
}

export function active(p: Position, range: ReturnType<typeof bounds>) {
  const end = p.exitTime ? Math.min(Date.parse(p.exitTime), range.to) : range.to;
  const entry = p.entryTime ? Date.parse(p.entryTime) : (range.from ?? end - 24 * HOUR);
  return { start: Math.max(entry, range.from ?? entry), end };
}

function add(groups: Groups, key: string, flow: string) {
  groups[key] = new Amount(groups[key] ?? 0).plus(flow).toFixed();
}

function summarize(payments: Payment[]) {
  const totals: Ledger['totals'] = {};
  payments.sort((a, b) => a.time.localeCompare(b.time) || a.position - b.position);
  for (const p of payments) {
    const t = (totals[p.currency] ??= {
      net: '0',
      cost: '0',
      income: '0',
      byExchange: {},
      bySymbol: {},
      bySide: {},
    });
    const amount = new Amount(p.payment);
    const field = amount.isNegative() ? 'cost' : 'income';
    t[field] = amount.abs().plus(t[field]).toFixed();
    p.cumulative = t.net = amount.plus(t.net).toFixed();
    add(t.byExchange, p.exchange, p.payment);
    add(t.bySymbol, p.symbol, p.payment);
    add(t.bySide, p.side, p.payment);
  }
  return totals;
}

const stamp = (ms: number) => new Date(ms).toISOString();

// Count expected slots arithmetically so a long outage produces just one gap.
function findGaps(id: Identity, start: number, end: number, data: FundingSeries): Gap[] {
  const step = data.intervalHours * HOUR;
  const first = data.rates[0];
  const anchor = first ? Math.round(Date.parse(first.time) / 60000) * 60000 : 0;
  const align = id.exchange === 'kraken' ? Math.floor : Math.ceil;
  let next = anchor + align((start - anchor) / step) * step;
  const gaps: Gap[] = [];
  function missingUntil(limit: number) {
    if (limit <= next) return;
    const missing = Math.ceil((limit - next) / step);
    gaps.push({ ...id, from: stamp(next), through: stamp(next + (missing - 1) * step), missing });
    next += missing * step;
  }
  for (const r of data.rates) {
    const time = Date.parse(r.time);
    const slot = anchor + Math.round((time - anchor) / step) * step;
    if (slot < next || slot >= end || Math.abs(time - slot) > 60000) continue;
    missingUntil(slot);
    next += step;
  }
  missingUntil(end);
  return gaps;
}

export function estimate(positions: Position[], history: FundingSeries[], window: Window = {}): Ledger {
  const range = bounds(window);
  const markets = new Map<string, FundingSeries>();
  for (const data of history.map(series)) {
    const key = data.exchange + ':' + data.symbol;
    if (markets.has(key)) throw new Error(`Duplicate history for ${key}`);
    markets.set(key, data);
  }
  const payments: Payment[] = [];
  const gaps: Gap[] = [];
  validatePositions(positions).forEach((p, i) => {
    const { start, end } = active(p, range);
    if (start >= end) return;
    const { exchange, symbol, side } = p;
    const id = { position: i + 1, exchange, symbol, side, currency: symbol.split('/')[1]! };
    const data = markets.get(exchange + ':' + symbol) ?? {
      exchange,
      symbol,
      intervalHours: defaultHours(exchange),
      rates: [],
    };
    gaps.push(...findGaps(id, start, end, data));
    for (const r of data.rates) {
      const ms = Date.parse(r.time);
      const duration = Math.min(end, ms + HOUR) - Math.max(ms, start);
      if (exchange === 'kraken' ? duration <= 0 : ms < start || ms >= end) continue;
      const price = p.markPrice ?? p.entryPrice ?? r.price ?? data.markPrice;
      if (!p.notional && !price) throw new Error(`Position ${i + 1}: no price for size at ${r.time}`);
      const notional = p.notional ?? new Amount(p.size!).times(price!).toFixed();
      let flow = new Amount(notional).times(r.rate).times(side === 'long' ? -1 : 1);
      const row: Payment = { ...id, time: r.time, rate: r.rate, notional, payment: '', cumulative: '' };
      if (exchange === 'kraken') {
        row.time = stamp(Math.min(end, ms + HOUR));
        row.durationMs = duration;
        flow = flow.times(duration).div(HOUR);
      }
      row.payment = flow.isZero() ? '0' : flow.toFixed();
      payments.push(row);
    }
  });
  return { payments, gaps, totals: summarize(payments) };
}
