import type { Ledger } from './ledger.js';

export function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, i) => rows.reduce((w, row) => Math.max(w, row[i]!.length), 0));
  return rows
    .map((row) =>
      row
        .map((v, i) => v.padEnd(widths[i]!))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

function csv(ledger: Ledger): string {
  const columns = [
    'type',
    'position',
    'exchange',
    'symbol',
    'side',
    'currency',
    'time',
    'notional',
    'rate',
    'durationMs',
    'payment',
    'cumulative',
    'from',
    'through',
    'missing',
    'net',
    'cost',
    'income',
  ];
  const lines = [columns.join(',')];
  function write(row: Record<string, unknown>) {
    lines.push(
      columns
        .map((k) => {
          const s = String(row[k] ?? '');
          return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
        })
        .join(','),
    );
  }
  for (const p of ledger.payments) write({ type: 'payment', ...p });
  for (const g of ledger.gaps) write({ type: 'gap', ...g });
  for (const [currency, t] of Object.entries(ledger.totals)) {
    write({ type: 'total', currency, ...t });
    for (const [field, groups] of Object.entries({
      exchange: t.byExchange,
      symbol: t.bySymbol,
      side: t.bySide,
    })) {
      for (const [key, net] of Object.entries(groups))
        write({ type: 'subtotal', currency, [field]: key, net });
    }
  }
  return lines.join('\r\n');
}

export function formatLedger(ledger: Ledger, format: 'table' | 'csv' | 'json' = 'table'): string {
  if (format === 'json') return JSON.stringify(ledger, null, 2);
  if (format === 'csv') return csv(ledger);
  const lines = [
    table([
      ['UTC', '#', 'Exchange', 'Symbol', 'Side', 'Notional', 'Rate', 'Payment', 'Balance'],
      ...ledger.payments.map((p) => [
        p.time.replace('.000Z', 'Z'),
        String(p.position),
        p.exchange,
        p.symbol,
        p.side,
        p.notional,
        p.rate,
        p.payment,
        p.cumulative,
      ]),
    ]),
  ];
  if (!ledger.payments.length) lines.push('No payments');
  for (const [currency, t] of Object.entries(ledger.totals)) {
    lines.push(`${currency}  net ${t.net}  cost ${t.cost}  income ${t.income}`);
    for (const groups of [t.byExchange, t.bySymbol, t.bySide]) {
      lines.push(
        '  ' +
          Object.entries(groups)
            .map(([k, v]) => k + ' ' + v)
            .join('  '),
      );
    }
  }
  for (const g of ledger.gaps)
    lines.push(
      `GAP #${g.position} ${g.exchange} ${g.symbol}  ${g.missing} missing  ${g.from} through ${g.through}`,
    );
  return lines.join('\n');
}
