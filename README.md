# multi-exchange-funding-ledger · v0.1.0

Install from GitHub with Node.js 20+ and npm.

```sh
npm install github:LostInSpacexoxo/multi-exchange-funding-ledger
npx funding-ledger --help
```

For a one-off run use `npx --yes github:LostInSpacexoxo/multi-exchange-funding-ledger exchanges`. From a source checkout, run `npm install` and use `node dist/cli.js` in place of `npx funding-ledger`. The prepare script builds TypeScript for Git installs.

This CLI and ESM library estimate perpetual funding payments from public rates and local positions. **These estimates are not account statements.** The tool reads no keys or account bills, sends no orders and collects no telemetry. Only market identifiers, time ranges, pagination and other public market request parameters go to the venues. Sizes, sides and position files stay local.

## Reproduce the sample offline

After installation, run the following from the project where you installed the package. In a source checkout set `samples=fixtures`.

```sh
samples=node_modules/multi-exchange-funding-ledger/fixtures
npx funding-ledger estimate --positions "$samples/positions.csv" --history "$samples/history.json"
```

```text
UTC                   #  Exchange  Symbol    Side   Notional  Rate      Payment  Balance
2026-01-01T00:00:00Z  1  binance   BTC/USDT  long   1000      0.0001    -0.1     -0.1
2026-01-01T08:00:00Z  1  binance   BTC/USDT  long   1000      -0.00005  0.05     -0.05
2026-01-01T08:00:00Z  2  bybit     ETH/USDT  short  3000      0.0001    0.3      0.25
2026-01-01T16:00:00Z  1  binance   BTC/USDT  long   1000      0.0001    -0.1     0.15
2026-01-01T16:00:00Z  2  bybit     ETH/USDT  short  3000      -0.00002  -0.06    0.09
USDT  net 0.09  cost 0.26  income 0.35
  binance -0.15  bybit 0.24
  BTC/USDT -0.15  ETH/USDT 0.24
  long -0.15  short 0.24
```

```sh
npx funding-ledger history --exchange binance --symbol BTC/USDT --limit 2 --history "$samples/history.json"
```

```text
binance BTC/USDT  interval 8h  current 0.0002  mark n/a
UTC                       Rate
2026-01-01T08:00:00.000Z  -0.00005
2026-01-01T16:00:00.000Z  0.0001
```

The sample rates are synthetic. Supplying `--history` keeps the entire run offline, including for missing markets. Help and the exchange list also work offline.

## CLI

```text
funding-ledger estimate --positions <file> [--from <iso>] [--to <iso>] [--format table|csv|json] [--history <file>]
funding-ledger history --exchange <id> --symbol BTC/USDT [--limit N] [--history <file>]
funding-ledger exchanges
funding-ledger --help
```

Omit `--history` to fetch public data. For example, the included open positions cover ten BTC markets.

```sh
npx funding-ledger exchanges
npx funding-ledger history --exchange bybit --symbol BTC/USDT --limit 6
npx funding-ledger estimate --positions "$samples/live-positions.json" --format json > ledger.json
npx funding-ledger estimate --positions "$samples/positions.csv" --history "$samples/history.json" --from 2026-01-01 --to 2026-01-02 --format csv > ledger.csv
```

History shows up to the latest N observations in time order (default 10, maximum 1000), the current public rate and a mark or index when available. Current can mean indicative, next or last published rate depending on the SDK. It is never substituted for missing history. Use the timestamps printed by the venue when comparing rates.

The default table shows the running balance by quote currency. JSON includes `payments`, `gaps` and `totals`. CSV uses the `type` column to distinguish `payment`, `gap`, `total` and `subtotal` rows. Filter to `payment` before summing cash flows. Errors go to stderr with nonzero exit status. Missing observations produce gaps and partial totals, so check the gaps before using a result.

## Position format

Supply a CSV with a header or a JSON array with the same field names. Each row represents a constant position. Split changes in size into separate holding periods. Position numbers in the ledger start at one.

```csv
exchange,symbol,side,notional,size,markPrice,entryPrice,entryTime,exitTime
binance,BTC/USDT,long,1000,,,,2026-01-01T00:00:00Z,2026-01-02T00:00:00Z
bybit,ETH/USDT,short,,2,,1500,2026-01-01T08:00:00Z,
```

```json
[
  { "exchange": "kraken", "symbol": "BTC/USD", "side": "short", "size": "0.01" },
  { "exchange": "okx", "symbol": "ETH/USDT", "side": "long", "notional": "500" }
]
```

- Use exactly one positive `notional` in quote units or `size` in base units. Contract counts and leveraged margin require conversion before input. Use decimal strings to preserve precision.
- For size, the price priority is position `markPrice`, position `entryPrice`, the historical observation's price, then the current public mark or index. A fixed or current price applied across older observations can differ substantially from settlement prices. A missing required price fails the estimate.
- Use ISO dates (UTC midnight) or timestamps with a timezone. The holding period includes entry and excludes exit. `--from` is inclusive and `--to` exclusive. Open positions end at now and future times are capped at now. A missing entry starts at `--from` or 24 hours before the effective end.
- Use the linear markets in the table below. `gate.io` also works. `BASE/USDT` is accepted as a lookup alias on the three USD or USDC venues. The resulting market and notional use the venue's actual quote. No FX conversion is applied.

## Calculation and coverage

`payment = signed notional × decimal funding rate`. The signed notional is negative for a long and positive for a short. A rate of 0.0001 on a 1,000 USDT long therefore produces −0.10 USDT. Positive payments are income. Negative payments are costs. The ledger reports gross cost and income as positive amounts and net as their signed difference. Exchange, symbol and side totals are net flows within each currency. Decimal arithmetic uses 50 significant digits.

The ledger uses observed timestamps, sorts payments by time then input row, collapses exact duplicates and rejects conflicting observations. It checks expected slots using the venue interval and the first observation rounded to a minute, allowing one minute of timestamp jitter. With empty history it aligns the fallback interval to UTC midnight. A gap reports the first and last missing slots and their count. A change in the historical schedule can make gap counts approximate. A missing rate contributes no payment. Public retention, pagination, regional access and rate limits vary. Backward searches on HTX, Bitget and OKX stop after 100 pages or at the end of available data. A failed SDK request stops the estimate.

### Markets and Siebly SDKs

Each adapter uses the named SDK directly. The SDKs supply typed requests and response handling and also provide signing and WebSocket reconnect support for applications that need them. This tool uses public REST or public JSON-RPC methods only and keeps SDK attribution defaults. The interval column gives the default for gap detection. When interval metadata is missing, two matching shorter spacings in the observed timestamps can reduce that default.

| ID | BTC linear contract | Interval | Positive rate | SDK |
| --- | --- | --- | --- | --- |
| gateio | BTC_USDT | 8h | Long pays short | [gateio-api](https://www.npmjs.com/package/gateio-api) · [GitHub](https://github.com/sieblyio/gateio-api) |
| kucoin | XBTUSDTM | 8h | Long pays short | [kucoin-api](https://www.npmjs.com/package/kucoin-api) · [GitHub](https://github.com/sieblyio/kucoin-api) |
| coinbase | BTC_USDC-PERPETUAL | 1h | Long pays short | [coinbase-api](https://www.npmjs.com/package/coinbase-api) · [GitHub](https://github.com/sieblyio/coinbase-api) |
| hyperliquid | BTC (USDC) | 1h | Long pays short | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) · [GitHub](https://github.com/sieblyio/hyperliquid-api) |
| kraken | PF_XBTUSD or PF_BTCUSD | 1h | Long pays short | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) · [GitHub](https://github.com/sieblyio/kraken-api) |
| htx | BTC-USDT | 8h | Long pays short | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) · [GitHub](https://github.com/sieblyio/htx-api) |
| binance | BTCUSDT | 8h | Long pays short | [binance](https://www.npmjs.com/package/binance) · [GitHub](https://github.com/sieblyio/binance) |
| bybit | BTCUSDT | 8h | Long pays short | [bybit-api](https://www.npmjs.com/package/bybit-api) · [GitHub](https://github.com/sieblyio/bybit-api) |
| okx | BTC-USDT-SWAP | 8h | Long pays short | [okx-api](https://www.npmjs.com/package/okx-api) · [GitHub](https://github.com/sieblyio/okx-api) |
| bitget | BTCUSDT | 8h | Long pays short | [bitget-api](https://www.npmjs.com/package/bitget-api) · [GitHub](https://github.com/sieblyio/bitget-api) |

[Coinbase Global Derivatives](https://docs.cdp.coinbase.com/api-reference/market-data/public-get_funding_rate_history) uses the hourly `interest_1h` field. [Kraken linear perpetuals](https://support.kraken.com/articles/4844359082772-linear-multi-collateral-derivatives-contract-specifications) accrue continuously. The estimate treats each relative rate timestamp as the start of an hour, prorates by the overlap in milliseconds and records the payment at the end of that overlap. Other adapters model discrete observations. HTX and OKX prefer realized rates when available.

**Hyperliquid disclosure.** The [SDK](https://github.com/sieblyio/hyperliquid-api#referral--builder-codes-4-fee-discount) documents the `SIEBLY` referral code and a 0.1% builder fee approval limit for trading. Public data requests here perform no referral registration, builder approval or trades.

## ESM library

```js
import { readFile } from 'node:fs/promises'
import {
  parsePositions, parseHistory, estimate, formatLedger, fetchHistory, estimateLive
} from 'multi-exchange-funding-ledger'

const dir = 'node_modules/multi-exchange-funding-ledger/fixtures/'
const positions = parsePositions(await readFile(dir + 'positions.csv', 'utf8'))
const history = parseHistory(await readFile(dir + 'history.json', 'utf8'))
const ledger = estimate(positions, history, { from: '2026-01-01', to: '2026-01-02' })
console.log(formatLedger(ledger, 'table'))

// Optional public network operations
// const series = await fetchHistory('binance', 'BTC/USDT', { limit: 6 })
// const live = await estimateLive(positions)
```

For offline replay, save an array of series as JSON. Each series has `exchange`, `symbol`, integer `intervalHours` and `rates` containing `{ time, rate, price? }`. Optional `markPrice` and `currentRate` belong to the series. See [the fixture](fixtures/history.json). Library windows also accept a fixed ISO `now` for repeatable results.

## Development

```sh
npm ci
npm run typecheck
npm run lint
npm run build
npm test
npm run verify:package
```

The offline suite intercepts real SDK requests and compares them with default SDK clients. Package verification uses npm and tar, installs the packed artifact in a temporary directory, and checks its contents, CLI and ESM exports.

`npm run test:live` exits nonzero without opt-in. Where public exchange access is permitted, `RUN_LIVE_TESTS=1 npm run test:live` fetches the last 24 hours from all ten venues and estimates [the open positions](fixtures/live-positions.json). It requires no API keys.

[MIT license](LICENSE)
