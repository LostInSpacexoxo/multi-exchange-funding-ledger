import assert from 'node:assert/strict';
import test, { after, afterEach } from 'node:test';
import nock from 'nock';
import { fetchHistory, estimateLive, exchanges } from '../src/index.js';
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

// No sockets. Compare the adapter's history request with the same operation
// on an unconfigured SDK, including headers and any SDK-added parameters.
nock.disableNetConnect();
afterEach(() => {
  nock.cleanAll();
});
after(() => {
  nock.enableNetConnect();
});
const from = '2026-01-01T00:00:00.000Z';
const to = '2026-01-01T08:00:00.000Z';
const start = Date.parse(from),
  end = Date.parse(to) - 1;
const rate = '0.001',
  current = '0.002',
  price = '50000';
const symbol = 'BTCUSDT',
  contract_code = 'BTC-USDT',
  instId = 'BTC-USDT-SWAP';
const instrument_name = 'BTC_USDC-PERPETUAL';
const productType = 'USDT-FUTURES';
const meta = { universe: [{ name: 'BTC', szDecimals: 5 }] };
const ku = (data: unknown) => ({ code: '200000', data });
const ok = (data: unknown) => ({ code: '0', msg: '', data: [data] });
const bg = (data: unknown) => ({ code: '00000', msg: 'success', data: [data] });
const bb = (data: unknown) => ({ retCode: 0, result: { category: 'linear', list: [data] } });
const kr = { result: 'success', serverTime: from };
const htx = (data: unknown) => ({ status: 'ok', data });
const rpc = (result: unknown) => ({ jsonrpc: '2.0', id: 1, result });

type Spec = {
  host: string;
  history: string;
  reference: () => Promise<unknown>;
  replies: Record<string, unknown>;
};

const specs: Record<(typeof exchanges)[number], Spec> = {
  gateio: {
    host: 'api.gateio.ws',
    history: '/api/v4/futures/usdt/funding_rate',
    reference: () =>
      new Gate().getFundingRates({
        settle: 'usdt',
        contract: 'BTC_USDT',
        from: start / 1000,
        to: Math.floor(end / 1000),
        limit: 100,
      }),
    replies: {
      '/api/v4/futures/usdt/contracts/BTC_USDT': {
        funding_rate: current,
        mark_price: price,
        funding_interval: 28800,
      },
      '/api/v4/futures/usdt/funding_rate': [{ t: start / 1000, r: rate }],
    },
  },
  kucoin: {
    host: 'api.kucoin.com',
    history: '/api/ua/v2/market/funding-rate-history',
    reference: () =>
      new KuCoin().getHistoryFundingRate({ symbol: 'XBTUSDTM', startAt: start, endAt: end }),
    replies: {
      '/api/ua/v2/market/funding-rate': ku({ nextFundingRate: current, currentGranularity: 28800000 }),
      '/api/ua/v2/market/funding-rate-history': ku({ list: [{ ts: start, fundingRate: Number(rate) }] }),
      '/api/ua/v2/market/ticker': ku({ list: [{ markPrice: price }] }),
    },
  },
  coinbase: {
    host: 'drb.coinbase.com',
    history: 'public/get_funding_rate_history',
    reference: () =>
      new Coinbase().getFundingRateHistory({
        instrument_name,
        start_timestamp: start,
        end_timestamp: end,
      }),
    replies: {
      'public/ticker': rpc({ mark_price: Number(price), current_funding: Number(current) }),
      'public/get_funding_rate_history': rpc([
        { timestamp: start, interest_1h: Number(rate), interest_8h: 0.008 },
      ]),
    },
  },
  hyperliquid: {
    host: 'api.hyperliquid.xyz',
    history: 'fundingHistory',
    reference: () =>
      new Hyperliquid().getFundingHistory({ coin: 'BTC', startTime: start, endTime: end }),
    replies: {
      metaAndAssetCtxs: [meta, [{ funding: current, markPx: price }]],
      allPerpMetas: [meta],
      perpDexs: [null],
      spotMeta: { tokens: [], universe: [] },
      fundingHistory: [{ coin: 'BTC', time: start, fundingRate: rate }],
    },
  },
  kraken: {
    host: 'futures.kraken.com',
    history: '/derivatives/api/v3/historical-funding-rates',
    reference: () => new Kraken().getHistoricalFundingRates({ symbol: 'PF_XBTUSD' }),
    replies: {
      '/derivatives/api/v3/tickers': {
        ...kr,
        tickers: [{ symbol: 'PF_XBTUSD', markPrice: 50000, relativeFundingRate: 0.002 }],
      },
      '/derivatives/api/v3/historical-funding-rates': {
        ...kr,
        rates: [{ timestamp: from, relativeFundingRate: 0.001, fundingRate: 50 }],
      },
    },
  },
  htx: {
    host: 'api.hbdm.com',
    history: '/linear-swap-api/v1/swap_historical_funding_rate',
    reference: () =>
      new HTX().getLinearSwapHistoricalFundingRate({ contract_code, page_index: 1, page_size: 50 }),
    replies: {
      '/linear-swap-api/v1/swap_funding_rate': htx({ funding_rate: current }),
      '/linear-swap-api/v1/swap_historical_funding_rate': htx({
        data: [{ funding_time: String(start), funding_rate: '0.3', realized_rate: rate }],
      }),
      '/index/market/history/linear_swap_mark_price_kline': htx([{ close: price }]),
    },
  },
  binance: {
    host: 'fapi.binance.com',
    history: '/fapi/v1/fundingRate',
    reference: () =>
      new Binance().getFundingRateHistory({ symbol, startTime: start, endTime: end, limit: 1000 }),
    replies: {
      '/fapi/v1/premiumIndex': { lastFundingRate: current, markPrice: price },
      '/fapi/v1/fundingInfo': [{ symbol, fundingIntervalHours: 4 }],
      '/fapi/v1/fundingRate': [{ fundingTime: start, fundingRate: rate }],
    },
  },
  bybit: {
    host: 'api.bybit.com',
    history: '/v5/market/funding/history',
    reference: () =>
      new Bybit().getFundingRateHistory({
        symbol,
        category: 'linear',
        startTime: start,
        endTime: end,
        limit: 200,
      }),
    replies: {
      '/v5/market/tickers': bb({ markPrice: price, fundingRate: current, fundingIntervalHour: '8' }),
      '/v5/market/funding/history': bb({ fundingRateTimestamp: String(start), fundingRate: rate }),
    },
  },
  okx: {
    host: 'www.okx.com',
    history: '/api/v5/public/funding-rate-history',
    reference: () => new OKX().getFundingRateHistory({ instId, after: String(end + 1), limit: '100' }),
    replies: {
      '/api/v5/public/funding-rate': ok({ fundingRate: current }),
      '/api/v5/public/mark-price': ok({ markPx: price }),
      '/api/v5/public/funding-rate-history': ok({
        fundingTime: String(start),
        realizedRate: rate,
        fundingRate: '0.3',
      }),
    },
  },
  bitget: {
    host: 'api.bitget.com',
    history: '/api/v2/mix/market/history-fund-rate',
    reference: () =>
      new Bitget().getFuturesHistoricFundingRates({ symbol, productType, pageNo: '1', pageSize: '100' }),
    replies: {
      '/api/v2/mix/market/current-fund-rate': bg({ fundingRate: current, fundingRateInterval: '8' }),
      '/api/v2/mix/market/symbol-price': bg({ markPrice: price }),
      '/api/v2/mix/market/history-fund-rate': bg({ fundingTime: String(start), fundingRate: rate }),
    },
  },
};

function intercept(spec: Spec) {
  const calls: {
    route: string;
    url: string;
    headers: Record<string, string | string[] | undefined>;
    params: unknown;
  }[] = [];
  const scope = nock('https://' + spec.host).persist();
  function reply(
    this: nock.ReplyFnContext,
    url: string,
    body: { method?: string; type?: string; params?: unknown },
  ) {
    const route = body.method ?? body.type ?? url.split('?')[0]!;
    const headers = this.req.headers;
    calls.push({ route, url, headers, params: body.params ?? body });
    if (!(route in spec.replies)) throw new Error('Unexpected request ' + route);
    return spec.replies[route];
  }
  scope.get(/.*/).reply(200, reply);
  scope.post(/^(\/info|\/api\/v2)$/).reply(200, reply);
  return calls;
}

for (const exchange of exchanges) {
  test(`${exchange}: SDK public history, current funding, price and default attribution`, async () => {
    const spec = specs[exchange];
    const calls = intercept(spec);
    await spec.reference();
    const reference = calls.find((c) => c.route === spec.history);
    assert.ok(reference);
    calls.length = 0;
    const series = await fetchHistory(exchange, 'BTC/USDT', { from, to });
    assert.deepEqual(series.rates, [{ time: from, rate }]);
    assert.equal(series.currentRate, current);
    assert.equal(series.markPrice, price);
    assert.deepEqual(calls.map((c) => c.route).sort(), Object.keys(spec.replies).sort());
    assert.deepEqual(
      calls.find((c) => c.route === spec.history),
      reference,
    );
    for (const { url, headers } of calls) {
      assert.doesNotMatch(Object.keys(headers).join(' '), /authorization|api-?key|signature/i);
      assert.doesNotMatch(url, /symbols=NA|signature=/i);
      if (exchange === 'gateio') assert.equal(headers['x-gate-channel-id'], 'gateapinode');
      if (exchange === 'bitget') assert.equal(headers['x-channel-api-code'], 'hbnni');
      if (exchange === 'htx') assert.match(url, /contract_code=BTC-USDT/);
    }
  });
}

test('live estimate fetches a shared market once, converts size and honors a 4-hour schedule', async () => {
  const calls = intercept(specs.binance);
  const position = {
    exchange: 'binance' as const,
    symbol: 'BTC/USDT',
    side: 'long' as const,
    size: '0.2',
  };
  const ledger = await estimateLive([position, position], { from, to });
  assert.equal(ledger.totals.USDT?.net, '-20');
  assert.equal(ledger.gaps.length, 2);
  assert.equal(ledger.gaps[0]?.from, '2026-01-01T04:00:00.000Z');
  assert.equal(calls.length, 3);
});

test('HTX paginates to older settlements and recognizes a shorter cycle without next funding time', async () => {
  const hour = 3600000;
  const times = Array.from({ length: 51 }, (_, i) => start + (50 - i) * 2 * hour);
  const scope = nock('https://api.hbdm.com');
  scope
    .get('/linear-swap-api/v1/swap_funding_rate')
    .query({ contract_code })
    .reply(200, htx({ funding_rate: current, next_funding_time: null }));
  for (const page of [1, 2]) {
    const data = times
      .slice((page - 1) * 50, page * 50)
      .map((time) => ({ funding_time: String(time), funding_rate: rate }));
    scope
      .get('/linear-swap-api/v1/swap_historical_funding_rate')
      .query({ contract_code, page_index: String(page), page_size: '50' })
      .reply(200, htx({ data }));
  }
  scope
    .get('/index/market/history/linear_swap_mark_price_kline')
    .query(true)
    .reply(200, htx([{ close: price }]));
  const data = await fetchHistory('htx', 'BTC/USDT', {
    from,
    to: new Date(start + 101 * hour).toISOString(),
    limit: 100,
  });
  assert.equal(data.intervalHours, 2);
  assert.equal(data.rates.length, 51);
  assert.equal(data.rates[0]?.time, from);
  scope.done();
});

test('time chunks are contiguous and never backfill a missing range with the current rate', async () => {
  const stop = start + 97 * 3600000;
  const spec = specs.gateio;
  const calls = intercept({ ...spec, replies: { ...spec.replies, [spec.history]: [] } });
  const ledger = await estimateLive(
    [{ exchange: 'gateio', symbol: 'BTC/USDT', side: 'long', notional: '1' }],
    {
      from,
      to: new Date(stop).toISOString(),
    },
  );
  const params = calls
    .filter((c) => c.route === spec.history)
    .map((c) => new URLSearchParams(c.url.split('?')[1]));
  assert.equal(params.length, 2);
  assert.equal(Number(params[0]?.get('to')) + 1, Number(params[1]?.get('from')));
  assert.equal(ledger.payments.length, 0);
  assert.equal(ledger.gaps[0]?.missing, 13);
});

test('SDK errors fail the run with venue context', async () => {
  nock('https://api.bybit.com').get('/v5/market/tickers').query(true).reply(503, {});
  await assert.rejects(fetchHistory('bybit', 'BTC/USDT', { from, to }), /bybit BTC\/USDT/);
});
