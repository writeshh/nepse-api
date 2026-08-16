#!/usr/bin/env node
import fs from 'fs';
import { Nepse } from './nepse';
import { NepseError, NepseHttpError } from './errors';
import { toCsv } from './csv';
import type { FloorSheetProgress, FloorSheetRow } from './types';

const USAGE = `nepse-node — query the Nepal Stock Exchange from the command line

Usage:
  nepse-node <command> [options]

Commands:
  --show-status              Market summary as detail/value pairs
  --get-floorsheet           Every trade of the current session
  --get-today-price          Closing prices for all scrips
  --get-company-list         All listed companies
  --get-price-volume         Live price and volume per scrip
  --get-top-gainers          Today's top gainers
  --get-top-losers           Today's top losers

Options:
  --symbol SYMBOL            Restrict --get-floorsheet to one scrip
  --business-date YYYY-MM-DD Business date for floorsheet/today-price
  --output-file FILE         Write to FILE instead of stdout
  --to-csv                   Emit CSV instead of JSON
  --hide-progressbar         Suppress the floorsheet progress output
  --insecure                 Skip TLS certificate verification
  -v, --version              Print the version
  -h, --help                 Print this help

Examples:
  nepse-node --show-status
  nepse-node --get-floorsheet --to-csv --output-file floorsheet.csv
  nepse-node --get-floorsheet --symbol NABIL --business-date 2026-08-14
`;

interface ParsedArgs {
  flags: Set<string>;
  values: Map<string, string>;
  unknown: string[];
}

const VALUE_FLAGS = new Set(['--symbol', '--business-date', '--output-file']);
const BOOLEAN_FLAGS = new Set([
  '--show-status',
  '--get-floorsheet',
  '--get-today-price',
  '--get-company-list',
  '--get-price-volume',
  '--get-top-gainers',
  '--get-top-losers',
  '--to-csv',
  '--hide-progressbar',
  '--insecure',
  '-v',
  '--version',
  '-h',
  '--help',
]);

function parseArgs(argv: string[]): ParsedArgs {
  const flags = new Set<string>();
  const values = new Map<string, string>();
  const unknown: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (VALUE_FLAGS.has(arg)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith('-')) {
        throw new Error(`${arg} requires a value`);
      }
      values.set(arg, value);
    } else if (BOOLEAN_FLAGS.has(arg)) {
      flags.add(arg);
    } else {
      unknown.push(arg);
    }
  }
  return { flags, values, unknown };
}

function progressReporter(enabled: boolean): ((progress: FloorSheetProgress) => void) | undefined {
  if (!enabled || !process.stderr.isTTY) return undefined;
  return ({ fetchedPages, totalPages, rows }) => {
    const percent = totalPages > 0 ? Math.round((fetchedPages / totalPages) * 100) : 0;
    process.stderr.write(`\r  fetching floorsheet: ${fetchedPages}/${totalPages} pages (${percent}%, ${rows} rows)`);
    if (fetchedPages >= totalPages) process.stderr.write('\n');
  };
}

/**
 * Per-symbol floorsheet, falling back to filtering the full session floorsheet.
 *
 * NEPSE blocks the per-symbol route at its edge, so the fallback is the only
 * path that returns rows today. It is much slower, hence the notice.
 */
async function getFloorSheetOfSymbol(
  nepse: Nepse,
  symbol: string,
  businessDate: string | undefined,
  onProgress: ((progress: FloorSheetProgress) => void) | undefined
): Promise<FloorSheetRow[]> {
  try {
    return await nepse.getFloorSheetOf(symbol, businessDate, { onProgress });
  } catch (error) {
    if (!(error instanceof NepseHttpError) || error.status !== 403) throw error;
    process.stderr.write(
      `NEPSE is blocking the per-symbol floorsheet endpoint; downloading the full session floorsheet and filtering for ${symbol.toUpperCase()} instead.\n`
    );
    return nepse.getFloorSheetOf(symbol, businessDate, { onProgress, viaFullFloorSheet: true });
  }
}

async function run(argv: string[]): Promise<number> {
  const { flags, values, unknown } = parseArgs(argv);

  if (unknown.length > 0) {
    process.stderr.write(`Unrecognised argument: ${unknown[0]}\n\n${USAGE}`);
    return 2;
  }
  if (flags.has('-h') || flags.has('--help') || argv.length === 0) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (flags.has('-v') || flags.has('--version')) {
    const pkg = require('../package.json') as { name: string; version: string };
    process.stdout.write(`${pkg.name} v${pkg.version}\n`);
    return 0;
  }

  const nepse = new Nepse({ verifyTls: !flags.has('--insecure') });
  const businessDate = values.get('--business-date');

  try {
    let output: unknown;

    if (flags.has('--show-status')) {
      const summary = await nepse.getSummary();
      output = Object.fromEntries(summary.map((item) => [item.detail, item.value]));
    } else if (flags.has('--get-floorsheet')) {
      const onProgress = progressReporter(!flags.has('--hide-progressbar'));
      const symbol = values.get('--symbol');
      output = symbol
        ? await getFloorSheetOfSymbol(nepse, symbol, businessDate, onProgress)
        : await nepse.getFloorSheet({ onProgress });
    } else if (flags.has('--get-today-price')) {
      output = await nepse.getPriceVolumeHistory(businessDate);
    } else if (flags.has('--get-company-list')) {
      output = await nepse.getCompanyList();
    } else if (flags.has('--get-price-volume')) {
      output = await nepse.getPriceVolume();
    } else if (flags.has('--get-top-gainers')) {
      output = await nepse.getTopGainers();
    } else if (flags.has('--get-top-losers')) {
      output = await nepse.getTopLosers();
    } else {
      process.stderr.write(`No command given.\n\n${USAGE}`);
      return 2;
    }

    const content = flags.has('--to-csv') ? toCsv(output) : JSON.stringify(output, null, 2);
    const outputFile = values.get('--output-file');
    if (outputFile) {
      fs.writeFileSync(outputFile, content + '\n', 'utf8');
      process.stderr.write(`Wrote ${outputFile}\n`);
    } else {
      process.stdout.write(content + '\n');
    }
    return 0;
  } finally {
    nepse.close();
  }
}

/**
 * `nepse-node --get-company-list | head` closes the pipe while we are still
 * writing to it. Exit quietly rather than crashing with an unhandled EPIPE.
 */
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(0);
    throw error;
  });
}

run(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    if (error instanceof NepseError) {
      process.stderr.write(`${error.name}: ${error.message}\n`);
    } else {
      process.stderr.write(`${(error as Error)?.stack ?? String(error)}\n`);
    }
    process.exitCode = 1;
  });
