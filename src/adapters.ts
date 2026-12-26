import { RestClient as Gate } from 'gateio-api';
import { UnifiedAPIClient as KuCoin } from 'kucoin-api';
import { CBAdvancedTradeGlobalClient as Coinbase } from 'coinbase-api';
import { RestClient as Hyperliquid } from '@siebly/hyperliquid-api';
import { DerivativesClient as Kraken } from '@siebly/kraken-api';
import { FuturesClient as HTX } from '@siebly/htx-api';
import { USDMClient as Binance } from 'binance';
import { RestClientV5 as Bybit } from 'bybit-api';
import { RestClient as OKX } from 'okx-api';
import { RestClientV2 as Bitget } from 'bitget-api';
import { Amount, decimal, defaultHours, HOUR, series } from './model.js';
import type { Exchange, Market, FundingSeries, Rate } from './model.js';

const network = { timeout: 15000 };
type Range = { start: number; end: number; needPrice: boolean };
type Adapter = (
  base: string,
  range: Range,
) => Promise<{
  rates: Rate[];
  intervalHours?: number;
  currentRate: unknown;
  markPrice?: unknown;
}>;

function observation(time: string | number, rate: unknown, price?: unknown): Rate {
  if (!Number.isSafeInteger(Number(time)) || Number(time) <= 0)
    throw new Error('Invalid funding timestamp');
  return {
    time: new Date(Number(time)).toISOString(),
    rate: decimal(rate, 'rate'),
    ...(price != null && Number(price) > 0 ? { price: decimal(price, 'price', true) } : {}),
  };
}

// Keep requests below venue record limits even for hourly instruments.
async function chunks(
  { start, end }: Range,
  load: (from: number, to: number) => Promise<Rate[]>,
  hours = 96,
) {
  const rates: Rate[] = [];
  for (let from = start; from < end; from += hours * HOUR) {
    rates.push(...(await load(from, Math.min(end, from + hours * HOUR) - 1)));
  }
  return rates;
}

// Some APIs only page backwards from the present. Stop at retention or a
// repeated page. Any uncovered portion is reported by the ledger.
async function backwards(
  { start, end }: Range,
  size: number,
  load: (page: number, before: number) => Promise<Rate[]>,
) {
  const rates: Rate[] = [];
  let before = end;
  for (let page = 1; page <= 100; page++) {
    const rows = await load(page, before);
    rates.push(...rows);
    if (rows.length < size) break;
    const oldest = Math.min(...rows.map((r) => Date.parse(r.time)));
    if (oldest <= start || (page > 1 && oldest >= before)) break;
    before = oldest;
  }
  return rates;
}

function interval(ms: number) {
  const hours = ms / HOUR;
  return Number.isInteger(hours) && hours > 0 && hours <= 24 ? hours : undefined;
}

// Some contracts omit interval metadata. Require two matching spacings
// before shortening the default, and never lengthen it across an outage.
function observedHours(rates: Rate[], fallback: number) {
  const times = [...new Set(rates.map((r) => Math.round(Date.parse(r.time) / 60000)))].sort(
    (a, b) => a - b,
  );
  const seen = new Set<number>();
  let hours = fallback;
  for (let i = 1; i < times.length; i++) {
    const spacing = (times[i]! - times[i - 1]!) / 60;
    if (Number.isInteger(spacing) && seen.has(spacing)) hours = Math.min(hours, spacing);
    seen.add(spacing);
  }
  return hours;
}

const adapters: Record<Exchange, Adapter> = {
  async gateio(base, range) {
    const client = new Gate({}, network);
    const params = { settle: 'usdt', contract: base + '_USDT' } as const;
    const contract = await client.getFuturesContract(params);
    const rates = await chunks(range, async (from, to) =>
      (
        await client.getFundingRates({
          ...params,
          from: Math.floor(from / 1000),
          to: Math.floor(to / 1000),
          limit: 100,
        })
      ).map((r) => observation(r.t * 1000, r.r)),
    );
    return {
      rates,
      currentRate: contract.funding_rate,
      markPrice: contract.mark_price,
      intervalHours: interval(Number(contract.funding_interval) * 1000),
    };
  },

  async kucoin(base, range) {
    const client = new KuCoin({}, network);
    const symbol = (base === 'BTC' ? 'XBT' : base) + 'USDTM';
    const { data } = await client.getCurrentFundingRate({ symbol });
    const current = Array.isArray(data) ? data.find((row) => row.symbol === symbol) : data;
    const rates = await chunks(range, async (startAt, endAt) =>
      (await client.getHistoryFundingRate({ symbol, startAt, endAt })).data.list.map((r) =>
        observation(r.ts, r.fundingRate),
      ),
    );
    const ticker = range.needPrice
      ? (await client.getTickers({ symbol, tradeType: 'FUTURES' })).data.list[0]
      : undefined;
    return {
      rates,
      currentRate: current?.nextFundingRate,
      markPrice: ticker?.markPrice ?? ticker?.indexPrice,
      intervalHours: interval(Number(current?.currentGranularity)),
    };
  },

  async coinbase(base, range) {
    const client = new Coinbase({}, network);
    const instrument_name = base + '_USDC-PERPETUAL';
    const ticker = await client.getTicker({ instrument_name });
    const rates = await chunks(range, async (start_timestamp, end_timestamp) =>
      (await client.getFundingRateHistory({ instrument_name, start_timestamp, end_timestamp })).map(
        (r) => observation(Number(r.timestamp), r.interest_1h, r.index_price),
      ),
    );
    return {
      rates,
      intervalHours: 1,
      currentRate: ticker.current_funding,
      markPrice: ticker.mark_price,
    };
  },

  async hyperliquid(base, range) {
    const client = new Hyperliquid({}, network);
    const [meta, contexts] = await client.getPerpAssetContexts();
    const context = contexts[meta.universe.findIndex((asset) => asset.name === base)];
    if (!context) throw new Error('Unknown perpetual');
    const rates = await chunks(
      range,
      async (startTime, endTime) =>
        (await client.getFundingHistory({ coin: base, startTime, endTime })).map((r) =>
          observation(r.time, r.fundingRate),
        ),
      480,
    );
    return { rates, intervalHours: 1, currentRate: context.funding, markPrice: context.markPx };
  },

  async kraken(base, range) {
    const client = new Kraken({}, network);
    const { tickers } = await client.getTickers();
    const ticker = tickers.find(
      (t) => t.symbol === `PF_${base}USD` || (base === 'BTC' && t.symbol === 'PF_XBTUSD'),
    );
    if (!ticker) throw new Error('Unknown perpetual');
    const { rates } = await client.getHistoricalFundingRates({ symbol: ticker.symbol });
    const currentRate =
      ticker.relativeFundingRate ??
      (ticker.fundingRate == null
        ? undefined
        : new Amount(ticker.fundingRate).div(ticker.indexPrice).toFixed());
    return {
      rates: rates
        .filter((r) => Date.parse(r.timestamp) + HOUR > range.start)
        .map((r) => observation(Date.parse(r.timestamp), r.relativeFundingRate)),
      intervalHours: 1,
      currentRate,
      markPrice: ticker.markPrice,
    };
  },

  async htx(base, range) {
    const client = new HTX({}, network);
    const contract_code = base + '-USDT';
    const { data } = await client.getLinearSwapFundingRate({ contract_code });
    const rates = await backwards(range, 50, async (page_index) =>
      (
        await client.getLinearSwapHistoricalFundingRate({ contract_code, page_index, page_size: 50 })
      ).data.data.map((r) => observation(r.funding_time, r.realized_rate || r.funding_rate)),
    );
    const markPrice = range.needPrice
      ? (await client.getLinearSwapMarkKlines({ contract_code, period: '1min', size: 1 })).data[0]?.close
      : undefined;
    return {
      rates,
      currentRate: data.funding_rate,
      markPrice,
      intervalHours: interval(Number(data.next_funding_time) - Number(data.funding_time)),
    };
  },

  async binance(base, range) {
    const client = new Binance({}, network);
    const symbol = base + 'USDT';
    const mark = await client.getMarkPrice({ symbol });
    const info = (await client.getFundingRates()).find((r) => r.symbol === symbol);
    const rates = await chunks(
      range,
      async (startTime, endTime) =>
        (await client.getFundingRateHistory({ symbol, startTime, endTime, limit: 1000 })).map((r) =>
          observation(r.fundingTime, r.fundingRate, r.markPrice),
        ),
      720,
    );
    return {
      rates,
      currentRate: mark.lastFundingRate,
      markPrice: mark.markPrice,
      intervalHours: info?.fundingIntervalHours ?? 8,
    };
  },

  async bybit(base, range) {
    const client = new Bybit({}, network);
    const params = { symbol: base + 'USDT', category: 'linear' } as const;
    const ticker = (await client.getTickers(params)).result.list[0];
    const rates = await chunks(
      range,
      async (startTime, endTime) => {
        const response = await client.getFundingRateHistory({
          ...params,
          startTime,
          endTime,
          limit: 200,
        });
        if (response.retCode !== 0) throw new Error(response.retMsg);
        return response.result.list.map((r) => observation(r.fundingRateTimestamp, r.fundingRate));
      },
      168,
    );
    return {
      rates,
      currentRate: ticker?.fundingRate,
      markPrice: ticker?.markPrice,
      intervalHours: interval(Number(ticker?.fundingIntervalHour) * HOUR),
    };
  },

  async okx(base, range) {
    const client = new OKX({}, network);
    const instId = base + '-USDT-SWAP';
    const [current] = await client.getFundingRate({ instId });
    const rates = await backwards(range, 100, async (_, before) =>
      (await client.getFundingRateHistory({ instId, after: String(before), limit: '100' })).map((r) =>
        observation(r.fundingTime, r.realizedRate || r.fundingRate),
      ),
    );
    const markPrice = range.needPrice
      ? (await client.getMarkPrice({ instType: 'SWAP', instId }))[0]?.markPx
      : undefined;
    return {
      rates,
      currentRate: current?.fundingRate,
      markPrice,
      intervalHours: interval(Number(current?.nextFundingTime) - Number(current?.fundingTime)),
    };
  },

  async bitget(base, range) {
    const client = new Bitget({}, network);
    const params = { symbol: base + 'USDT', productType: 'USDT-FUTURES' } as const;
    const [current] = (await client.getFuturesCurrentFundingRate(params)).data;
    const rates = await backwards(range, 100, async (page) =>
      (
        await client.getFuturesHistoricFundingRates({ ...params, pageNo: String(page), pageSize: '100' })
      ).data.map((r) => observation(r.fundingTime, r.fundingRate)),
    );
    const markPrice = range.needPrice
      ? (await client.getFuturesSymbolPrice(params)).data[0]?.markPrice
      : undefined;
    return {
      rates,
      currentRate: current?.fundingRate,
      markPrice,
      intervalHours: interval(Number(current?.fundingRateInterval) * HOUR),
    };
  },
};

export async function collect(m: Market, range: Range): Promise<FundingSeries> {
  const raw = await adapters[m.exchange](m.symbol.split('/')[0]!, range);
  const rates = raw.rates.filter((r) => {
    const time = Date.parse(r.time);
    return time + (m.exchange === 'kraken' ? HOUR - 1 : 0) >= range.start && time < range.end;
  });
  return series({
    ...m,
    ...raw,
    rates,
    currentRate: decimal(raw.currentRate, 'current funding rate'),
    intervalHours: raw.intervalHours ?? observedHours(raw.rates, defaultHours(m.exchange)),
  });
}
