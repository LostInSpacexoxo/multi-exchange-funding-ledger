import { active, bounds, estimate } from './ledger.js';
import { defaultHours, HOUR, market, validatePositions } from './model.js';
import type { FundingSeries, Market, Position, Window } from './model.js';

async function request(m: Market, start: number, end: number, needPrice: boolean) {
  try {
    const { collect } = await import('./adapters.js');
    return await collect(m, { start, end, needPrice });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : 'SDK request failed';
    throw new Error(`${m.exchange} ${m.symbol}: ${reason}`, { cause });
  }
}

export async function fetchHistory(
  exchange: string,
  symbol: string,
  options: Window & { limit?: number } = {},
): Promise<FundingSeries> {
  const m = market(exchange, symbol);
  const { from, to } = bounds(options);
  const limit = options.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new Error('limit must be an integer from 1 to 1000');
  const start = from ?? to - (limit + 1) * defaultHours(m.exchange) * HOUR;
  if (start >= to) throw new Error('No historical time in range');
  const data = await request(m, start, to, true);
  data.rates = data.rates.slice(-limit);
  return data;
}

export async function estimateLive(positions: Position[], window: Window = {}) {
  const fixed = { ...window, now: window.now ?? new Date().toISOString() };
  const range = bounds(fixed);
  const jobs = new Map<string, Market & { start: number; end: number; needPrice: boolean }>();
  for (const p of validatePositions(positions)) {
    const { start, end } = active(p, range);
    if (start >= end) continue;
    const { exchange, symbol } = p;
    const key = exchange + ':' + symbol;
    const job = jobs.get(key) ?? { exchange, symbol, start, end, needPrice: false };
    job.start = Math.min(job.start, start);
    job.end = Math.max(job.end, end);
    job.needPrice ||= !!p.size && !p.markPrice && !p.entryPrice;
    jobs.set(key, job);
  }
  const history: FundingSeries[] = [];
  for (const { exchange, symbol, start, end, needPrice } of jobs.values()) {
    history.push(await request({ exchange, symbol }, start, end, needPrice));
  }
  return estimate(positions, history, fixed);
}
