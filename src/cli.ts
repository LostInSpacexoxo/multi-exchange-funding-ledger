#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { Command, Option } from 'commander';
import {
  estimate,
  estimateLive,
  exchanges,
  fetchHistory,
  formatLedger,
  market,
  parseHistory,
  parsePositions,
} from './index.js';
import { table } from './format.js';

const cli = new Command()
  .name('funding-ledger')
  .description('Estimate perpetual funding from public rates and local positions')
  .version('0.1.0');

const offline = () => new Option('--history <file>', 'use a local funding series JSON file offline');
async function load(path: string) {
  return parseHistory(await readFile(path, 'utf8'));
}

cli
  .command('exchanges')
  .description('List exchange IDs')
  .action(() => {
    console.log(exchanges.join('\n'));
  });

cli
  .command('estimate')
  .description('Build a funding ledger with positive income and negative cost')
  .requiredOption('--positions <file>', 'local CSV or JSON positions')
  .option('--from <iso>', 'inclusive start')
  .option('--to <iso>', 'exclusive end, capped at now')
  .addOption(new Option('--format <format>').choices(['table', 'csv', 'json']).default('table'))
  .addOption(offline())
  .action(
    async (options: {
      positions: string;
      from?: string;
      to?: string;
      format: 'table' | 'csv' | 'json';
      history?: string;
    }) => {
      const positions = parsePositions(await readFile(options.positions, 'utf8'));
      const window = { from: options.from, to: options.to };
      const ledger =
        options.history !== undefined
          ? estimate(positions, await load(options.history), window)
          : await estimateLive(positions, window);
      console.log(formatLedger(ledger, options.format));
    },
  );

cli
  .command('history')
  .description('Show recent published funding rates, oldest first')
  .requiredOption('--exchange <id>')
  .requiredOption('--symbol <pair>', 'e.g. BTC/USDT')
  .option('--limit <N>', 'number of settlements, 1–1000', '10')
  .addOption(offline())
  .action(async (options: { exchange: string; symbol: string; limit: string; history?: string }) => {
    const { exchange, symbol } = market(options.exchange, options.symbol);
    const limit = Number(options.limit);
    if (!/^\d+$/.test(options.limit) || limit < 1 || limit > 1000)
      throw new Error('limit must be an integer from 1 to 1000');
    const data =
      options.history !== undefined
        ? (await load(options.history)).find((row) => row.exchange === exchange && row.symbol === symbol)
        : await fetchHistory(exchange, symbol, { limit });
    if (!data) throw new Error('No matching offline series');
    console.log(
      `${exchange} ${symbol}  interval ${data.intervalHours}h  current ${data.currentRate ?? 'n/a'}  mark ${data.markPrice ?? 'n/a'}`,
    );
    console.log(table([['UTC', 'Rate'], ...data.rates.slice(-limit).map((r) => [r.time, r.rate])]));
    if (!data.rates.length) console.log('No history returned');
  });

cli.parseAsync().catch((error: unknown) => {
  console.error('error:', error instanceof Error ? error.message : 'Command failed');
  process.exitCode = 1;
});
