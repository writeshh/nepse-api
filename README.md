# @writeshh/nepse-sdk

Native Node.js/TypeScript client for the unofficial [Nepal Stock Exchange](https://www.nepalstock.com) API,
with a CLI.

- **No Python.** No runtime, no `.venv`, no subprocess bridge.
- **No dependencies.** The WASM token handshake NEPSE requires runs on Node's built-in `WebAssembly`.
- **Typed.** Every endpoint has a response interface, not `any`.
- **Resilient.** Automatic token refresh, bounded retries with backoff, and paginated
  endpoints walked for you.

Ported from [NepseUnofficialApi](https://github.com/basic-bgnr/NepseUnofficialApi) by
[basic-bgnr](https://github.com/basic-bgnr) — see [Credits](#credits).

> ### Version history — read this if you used 0.1.x
>
> **1.0.0 and later are pure Node.js.** The Python bridge is gone entirely. There is no
> `postinstall` step, no `.venv`, no `python3` on PATH, and no
> `pip install nepse` — the NEPSE token handshake now runs on Node's built-in
> `WebAssembly`, and the package has zero runtime dependencies.
>
> **0.1.2 and earlier were a Node wrapper around the Python library.** They shipped
> `bridge/nepse_bridge.py`, spawned a Python subprocess for every call, and required a
> working Python 3 install with [NepseUnofficialApi](https://github.com/basic-bgnr/NepseUnofficialApi)
> installed. If you need that behaviour, pin the old release:
>
> ```
> pnpm add @writeshh/nepse-sdk@0.1.2
> ```
>
> **This is not a drop-in upgrade** — the exported class was renamed and the constructor
> options changed. See [Migrating from 0.1.x](#migrating-from-01x).

---

## Contents

- [@writeshh/nepse-sdk](#writeshhnepse-sdk)
  - [Contents](#contents)
  - [Install](#install)
  - [Quick start](#quick-start)
  - [Migrating from 0.1.x](#migrating-from-01x)
    - [Breaking changes](#breaking-changes)
    - [What did not change](#what-did-not-change)
    - [Worth knowing](#worth-knowing)
  - [Client options](#client-options)
  - [API reference](#api-reference)
    - [Market data](#market-data)
    - [Listings](#listings)
    - [Per symbol](#per-symbol)
    - [Index graphs](#index-graphs)
    - [Floorsheets and daily prices](#floorsheets-and-daily-prices)
    - [Utilities](#utilities)
  - [Errors](#errors)
  - [CLI](#cli)
    - [Commands](#commands)
    - [Options](#options)
    - [Examples](#examples)
    - [Output and exit codes](#output-and-exit-codes)
  - [Recipes](#recipes)
  - [TLS notes](#tls-notes)
  - [Bundlers and serverless](#bundlers-and-serverless)
  - [Debugging](#debugging)
  - [Known limitations](#known-limitations)
  - [Development](#development)
  - [Credits](#credits)
  - [Disclaimer](#disclaimer)
  - [License](#license)

---

## Install

```bash
pnpm add @writeshh/nepse-sdk
```

```bash
npm install @writeshh/nepse-sdk
```

Requires **Node.js 24 or newer**. Works from CommonJS and ES modules alike.

---

## Quick start

```js
const { Nepse } = require('@writeshh/nepse-sdk');

(async () => {
  const nepse = new Nepse();

  const summary = await nepse.getSummary();
  const nabil = await nepse.getCompanyDetails('NABIL');
  const gainers = await nepse.getTopGainers();

  console.log(summary.map((s) => `${s.detail} ${s.value}`).join('\n'));
  console.log('NABIL close:', nabil.securityDailyTradeDto.closePrice);
  console.log(gainers.slice(0, 3).map((s) => `${s.symbol} +${s.percentageChange}%`));

  nepse.close();
})();
```

ES modules and TypeScript, with types for every response:

```ts
import { Nepse, type SummaryItem, type TopMover } from '@writeshh/nepse-sdk';

const nepse = new Nepse();

const summary: SummaryItem[] = await nepse.getSummary();
const gainers: TopMover[] = await nepse.getTopGainers();

console.log(summary[0].detail, summary[0].value);
nepse.close();
```

Two things worth knowing up front:

- **Every method returns a Promise.** `Nepse` and `AsyncNepse` are the same class — the split
  exists in the Python original only because it ships separate sync and async clients.
- **Call `close()` when done.** Instances hold a pool of keep-alive sockets. A short script can
  just exit; a long-running process should release them.

---

## Migrating from 0.1.x

Only relevant if you used `@writeshh/nepse-sdk@0.1.2` or earlier. New users can skip this.

### Breaking changes

| #   | Change                                | 0.1.2                                                                                          | 1.0.0                                                                                                                  |
| --- | ------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1   | **Exported class renamed**            | `NepseNode`                                                                                    | `Nepse` (or `AsyncNepse`)                                                                                              |
| 2   | **Constructor options replaced**      | `{ python, async }`                                                                            | `{ baseUrl, verifyTls, http2, timeoutMs, maxRetries, retryDelayMs, pageSize, concurrency }`                            |
| 3   | **Python removed**                    | needed `python3` + `pip install nepse`, ran a `postinstall` that built a `.venv`               | nothing; pure Node                                                                                                     |
| 4   | **`NEPSE_NODE_PYTHON` gone**          | selected the Python interpreter                                                                | no longer read                                                                                                         |
| 5   | **Deep imports blocked**              | `main` was `src/index.js`, any path importable                                                 | an `exports` map allows only the package root                                                                          |
| 6   | **Node floor raised**                 | `>=18`                                                                                         | `>=24`                                                                                                                 |
| 7   | **Types moved**                       | `types/index.d.ts`, with `NepseNodeOptions`, `CompanyBasicInfo`, `SecurityInfo`, `MarketDepth` | generated `dist/index.d.ts`; see [types](src/types.ts) for the current names                                           |
| 8   | **`getFloorSheetOf` needs an opt-in** | called NEPSE's per-symbol endpoint                                                             | that endpoint is now blocked by NEPSE; pass `{ viaFullFloorSheet: true }`, see [known limitations](#known-limitations) |

### What did not change

Every data method kept its name and its positional arguments, so the call sites themselves
are untouched — `getSummary()`, `getCompanyList()`, `getFloorSheet()`,
`getCompanyDetails(symbol)`, `getFloorSheetOf(symbol, businessDate)`,
`getCompanyPriceVolumeHistory(symbol, startDate, endDate)` and the rest all still work as
before. In practice the migration is the rename plus the constructor.

```diff
- const { NepseNode } = require('@writeshh/nepse-sdk');
- const nepse = new NepseNode({ python: '/usr/bin/python3' });
+ const { Nepse } = require('@writeshh/nepse-sdk');
+ const nepse = new Nepse();

  const summary = await nepse.getSummary();
+ nepse.close();
```

### Worth knowing

- **`close()` is new.** Instances hold keep-alive sockets. A short script can just exit; a
  long-running process should call it.
- **Paginated methods now return every row.** `getCompanyPriceVolumeHistory` walks all
  pages instead of returning only the first, so you may get more rows than before for the
  same arguments.
- **New methods**: `getMarketStatus()`, `getPriceVolumeHistory()`, `getCompanyIDKeyMap()`,
  `getSecurityIDKeyMap()`, `getIndexGraph()`, `setTLSVerification()`, `formatDate()`.
- **Errors are typed.** 0.1.x rejected with a generic `Error` carrying the Python process's
  stderr. See [Errors](#errors) for the classes you can now catch.

---

## Client options

Every option is optional; the defaults are shown.

```js
const nepse = new Nepse({
  baseUrl: 'https://www.nepalstock.com', // API origin
  verifyTls: true, // verify the TLS certificate
  http2: false, // speak HTTP/2 instead of HTTP/1.1
  timeoutMs: 30_000, // per-request timeout
  maxRetries: 3, // retries after a transient failure
  retryDelayMs: 300, // base delay for exponential backoff
  pageSize: 500, // rows per page (NEPSE's maximum)
  concurrency: 3, // pages fetched in parallel
});
```

**Retries.** Socket resets, timeouts, 5xx, 429, expired tokens and stale payload ids are
retried automatically with exponential backoff and jitter. A 401 refreshes the token first;
a 400 also re-derives the daily payload id, since that is what a stale one looks like.
Errors that retrying cannot fix — a 403, an unknown symbol — are raised immediately.

**Concurrency.** The default of 3 is measured, not guessed. NEPSE begins dropping
connections at 4 and above, and raising it buys no speed: the full floorsheet takes roughly
9 seconds at 2, 3 or 4.

---

## API reference

### Market data

| Method                         | Returns                                                                 |
| ------------------------------ | ----------------------------------------------------------------------- |
| `getMarketStatus()`            | `MarketStatus`                                                          |
| `isNepseOpen()`                | `MarketStatus` — alias of the above, for parity with the Python library |
| `getSummary()`                 | `SummaryItem[]`                                                         |
| `getNepseIndex()`              | `NepseIndex[]`                                                          |
| `getNepseSubIndices()`         | `SubIndex[]`                                                            |
| `getLiveMarket()`              | `LiveMarketEntry[]`                                                     |
| `getPriceVolume()`             | `PriceVolumeEntry[]`                                                    |
| `getSupplyDemand()`            | `SupplyDemand`                                                          |
| `getTopGainers()`              | `TopMover[]`                                                            |
| `getTopLosers()`               | `TopMover[]`                                                            |
| `getTopTenTradeScrips()`       | `TopTradeScrip[]`                                                       |
| `getTopTenTransactionScrips()` | `TopTransactionScrip[]`                                                 |
| `getTopTenTurnoverScrips()`    | `TopTurnoverScrip[]`                                                    |
| `getSymbolMarketDepth(symbol)` | order book; `null` outside trading hours                                |

```js
await nepse.getMarketStatus();
// { isOpen: 'CLOSE', asOf: '2026-08-14T15:00:00', id: 80 }

await nepse.getSummary();
// [ { detail: 'Total Turnover Rs:', value: 4275675402.84 },
//   { detail: 'Total Traded Shares', value: 9754403 }, ... ]
```

`getMarketStatus().id` is the daily seed the POST endpoints sign their payloads with. The
SDK fetches and caches it for you; you never need to pass it anywhere.

### Listings

| Method                              | Returns                                                |
| ----------------------------------- | ------------------------------------------------------ |
| `getCompanyList()`                  | `Company[]` — ~647 entries                             |
| `getSecurityList()`                 | `Security[]` — ~572 entries                            |
| `getSectorScrips()`                 | `Record<string, string[]>` — symbols grouped by sector |
| `getCompanyIDKeyMap(forceUpdate?)`  | `Record<string, number>` — symbol → company id         |
| `getSecurityIDKeyMap(forceUpdate?)` | `Record<string, number>` — symbol → security id        |

```js
const sectors = await nepse.getSectorScrips();
console.log(Object.keys(sectors));
// [ 'Hydro Power', 'Microfinance', 'Promoter Share', 'Commercial Banks',
//   'Manufacturing And Processing', 'Life Insurance', 'Hotels And Tourism',
//   'Finance', 'Tradings', 'Investment', 'Development Banks', 'Mutual Fund',
//   'Non Life Insurance', 'Others' ]
console.log(sectors['Commercial Banks'].slice(0, 3));
// [ 'ADBL', 'ADBLD83', 'ADBLB' ]
```

Sector buckets contain every listed security, so debentures and bonds sit alongside
ordinary shares. Securities with no matching company — promoter shares — are grouped
under `'Promoter Share'`.

The id maps are cached after the first call. Pass `true` to refresh them.

### Per symbol

| Method                                                       | Returns                   |
| ------------------------------------------------------------ | ------------------------- |
| `getCompanyDetails(symbol)`                                  | `CompanyDetails`          |
| `getDailyScripPriceGraph(symbol)`                            | `ScripGraphPoint[]`       |
| `getCompanyPriceVolumeHistory(symbol, startDate?, endDate?)` | `PriceVolumeHistoryRow[]` |

Symbols are case-insensitive. One that NEPSE does not list raises
[`NepseSymbolNotFound`](#errors) rather than returning an empty result.

```js
const details = await nepse.getCompanyDetails('NABIL');
details.security.symbol; // 'NABIL'
details.securityDailyTradeDto.closePrice; // 549.9
details.securityDailyTradeDto.totalTrades; // 314
```

Dates accept a `Date` or a `YYYY-MM-DD` string and default to the last 365 days. They are
read as **local calendar dates**, not UTC — relevant in Nepal (UTC+05:45), where a UTC-based
date is a day behind before 05:45 local.

```js
await nepse.getCompanyPriceVolumeHistory('NABIL', '2026-07-01', '2026-08-14');
// [ { businessDate: '2026-08-14', totalTrades: 314, totalTradedQuantity: 22999,
//     totalTradedValue: 12655763.5, highPrice: 552, lowPrice: 549, closePrice: 549.9 }, ... ]

await nepse.getCompanyPriceVolumeHistory('NABIL', new Date('2026-07-01'), new Date());
```

Every page in the range is fetched and returned as one flat array.

### Index graphs

Each returns `IndexGraphPoint[]`, where a point is the tuple `[epochSeconds, value]`.

```js
const points = await nepse.getDailyNepseIndexGraph();
// [ [ 1786683900, 2649.11 ], [ 1786684500, 2649.31 ], ... ]
```

Main indices: `getDailyNepseIndexGraph`, `getDailySensitiveIndexGraph`,
`getDailyFloatIndexGraph`, `getDailySensitiveFloatIndexGraph`.

Sub-indices: `getDailyBankSubindexGraph`, `getDailyDevelopmentBankSubindexGraph`,
`getDailyFinanceSubindexGraph`, `getDailyHotelTourismSubindexGraph`,
`getDailyHydroSubindexGraph`, `getDailyInvestmentSubindexGraph`,
`getDailyLifeInsuranceSubindexGraph`, `getDailyManufacturingSubindexGraph`,
`getDailyMicrofinanceSubindexGraph`, `getDailyMutualfundSubindexGraph`,
`getDailyNonLifeInsuranceSubindexGraph`, `getDailyOthersSubindexGraph`,
`getDailyTradingSubindexGraph`.

For any other key in the bundled `API_ENDPOINTS.json`, use the escape hatch:

```js
await nepse.getIndexGraph('banking_sub_index_graph');
```

### Floorsheets and daily prices

| Method                                             | Returns                                                   |
| -------------------------------------------------- | --------------------------------------------------------- |
| `getFloorSheet(options?)`                          | `FloorSheetRow[]` — every trade of the session            |
| `getFloorSheetOf(symbol, businessDate?, options?)` | `FloorSheetRow[]` — see [limitations](#known-limitations) |
| `getPriceVolumeHistory(businessDate?)`             | `TodayPriceRow[]` — closing prices for all scrips         |

`getFloorSheet` walks every page and returns a flat, ordered array — roughly 43,000 rows
across ~87 pages, about 9 seconds. Pass `onProgress` to follow along:

```js
const rows = await nepse.getFloorSheet({
  onProgress: ({ fetchedPages, totalPages, rows }) => console.log(`${fetchedPages}/${totalPages} pages, ${rows} rows`),
});

rows[0];
// { contractId: 2026081401006230, stockSymbol: 'NABIL', contractQuantity: 10,
//   contractRate: 549.9, contractAmount: 5499, businessDate: '2026-08-14',
//   buyerBrokerName: 'Vision Securities Pvt. Ltd', ... }
```

Both floorsheet methods also accept `concurrency` to override the client-wide value for
that call.

### Utilities

| Export                              | Purpose                                                                                  |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `formatDate(date)`                  | Render a `Date` or validate a string as NEPSE's `YYYY-MM-DD`, using local calendar parts |
| `nepse.close()`                     | Release pooled sockets                                                                   |
| `nepse.setTLSVerification(enabled)` | Toggle certificate verification on a live instance                                       |

---

## Errors

Every error extends `NepseError`, so one `instanceof` check catches anything from the SDK.

| Class                        | Meaning                                                    |
| ---------------------------- | ---------------------------------------------------------- |
| `NepseError`                 | base class for all of the below                            |
| `NepseNetworkError`          | no usable response (DNS, TLS, socket reset)                |
| `NepseTimeoutError`          | exceeded `timeoutMs`; extends `NepseNetworkError`          |
| `NepseHttpError`             | non-2xx; carries `status`, `method`, `url`, `body`         |
| `NepseInvalidClientRequest`  | 400; extends `NepseHttpError`                              |
| `NepseTokenExpired`          | 401; extends `NepseHttpError`                              |
| `NepseInvalidServerResponse` | 502; extends `NepseHttpError`                              |
| `NepseSymbolNotFound`        | symbol absent from NEPSE's security list; carries `symbol` |
| `NepseParseError`            | unusable response body or token module                     |
| `NepseAssetError`            | bundled data file missing or unreadable                    |

```js
const { NepseSymbolNotFound, NepseHttpError, NepseError } = require('@writeshh/nepse-sdk');

try {
  await nepse.getCompanyDetails('NOTREAL');
} catch (error) {
  if (error instanceof NepseSymbolNotFound) {
    console.error(`no such symbol: ${error.symbol}`);
  } else if (error instanceof NepseHttpError) {
    console.error(`HTTP ${error.status} on ${error.method} ${error.url}`);
  } else if (error instanceof NepseError) {
    console.error(`NEPSE client error: ${error.message}`);
  } else {
    throw error;
  }
}
```

The retries described in [client options](#client-options) happen before any of these
surface, so an error you catch is one that persisted.

---

## CLI

The package installs a `nepse-node` binary.

```bash
pnpm exec nepse-node --help
```

Working inside a clone of this repo, run it through node after building:

```bash
node bin/nepse-node.js --help
```

To put it on your PATH globally while developing:

```bash
pnpm link --global
```

### Commands

| Flag                 | Effect                               |
| -------------------- | ------------------------------------ |
| `--show-status`      | market summary as detail/value pairs |
| `--get-floorsheet`   | every trade of the current session   |
| `--get-today-price`  | closing prices for all scrips        |
| `--get-company-list` | all listed companies                 |
| `--get-price-volume` | live price and volume per scrip      |
| `--get-top-gainers`  | today's biggest gainers              |
| `--get-top-losers`   | today's biggest losers               |

### Options

| Flag                         | Effect                                      |
| ---------------------------- | ------------------------------------------- |
| `--symbol SYMBOL`            | restrict `--get-floorsheet` to one scrip    |
| `--business-date YYYY-MM-DD` | business date for floorsheet / today-price  |
| `--output-file FILE`         | write to a file instead of stdout           |
| `--to-csv`                   | emit CSV (RFC 4180 quoting) instead of JSON |
| `--hide-progressbar`         | suppress the floorsheet progress output     |
| `--insecure`                 | skip TLS certificate verification           |
| `-v`, `--version`            | print the version                           |
| `-h`, `--help`               | print usage                                 |

### Examples

Market summary as JSON:

```bash
nepse-node --show-status
```

```json
{
  "Total Turnover Rs:": 4275675402.84,
  "Total Traded Shares": 9754403,
  "Total Transactions": 43060,
  "Total Scrips Traded": 344,
  "Total Market Capitalization Rs:": 4547752716645.5,
  "Total Float Market Capitalization Rs:": 1536968990223.8
}
```

The same thing as CSV, which is the shape you want for a spreadsheet:

```bash
nepse-node --show-status --to-csv
```

```text
Total Turnover Rs:,Total Traded Shares,Total Transactions,Total Scrips Traded,Total Market Capitalization Rs:,Total Float Market Capitalization Rs:
4275675402.84,9754403,43060,344,4547752716645.5,1536968990223.8
```

Today's gainers:

```bash
nepse-node --get-top-gainers
```

```json
[
  {
    "symbol": "MEPDL",
    "ltp": 456.2,
    "cp": 456.2,
    "pointChange": 59.5,
    "percentageChange": 15,
    "securityName": "Mount Everest Power Development Limited",
    "securityId": 9352
  }
]
```

The full session floorsheet to a CSV file. This fetches ~43,000 rows across ~87 pages and
takes about nine seconds; progress goes to stderr, so it never pollutes the output:

```bash
nepse-node --get-floorsheet --to-csv --output-file floorsheet.csv
```

```text
  fetching floorsheet: 87/87 pages (100%, 43060 rows)
Wrote floorsheet.csv
```

```text
contractId,stockSymbol,buyerMemberId,sellerMemberId,contractQuantity,contractRate,contractAmount,businessDate,tradeBookId,stockId,buyerBrokerName,sellerBrokerName,tradeTime,securityName
2026081401006230,NABIL,34,22,10,549.9,5499,2026-08-14,196884392,131,Vision Securities Pvt. Ltd,Siprabi Securities Pvt. Ltd.,2026-08-14T14:59:58.410339,Nabil Bank Limited
```

One symbol's trades. NEPSE blocks the per-symbol endpoint, so the CLI prints a notice and
falls back to filtering the full floorsheet — see [known limitations](#known-limitations):

```bash
nepse-node --get-floorsheet --symbol NABIL --to-csv --output-file nabil.csv
```

```text
NEPSE is blocking the per-symbol floorsheet endpoint; downloading the full session floorsheet and filtering for NABIL instead.
Wrote nabil.csv
```

Closing prices for every scrip on a specific business day:

```bash
nepse-node --get-today-price --business-date 2026-08-14
```

Suppress progress output, for cron jobs and CI:

```bash
nepse-node --get-floorsheet --hide-progressbar --output-file floorsheet.json
```

### Output and exit codes

Results go to **stdout**; progress, notices and errors go to **stderr**. That means `|` and
`>` give you clean data with no filtering.

| Code | Meaning                                             |
| ---- | --------------------------------------------------- |
| `0`  | success                                             |
| `1`  | runtime error (network, HTTP, parse)                |
| `2`  | bad usage (unknown flag, missing value, no command) |

```bash
nepse-node --get-top-gainers --output-file gainers.json || echo "fetch failed"
```

---

## Recipes

Pull a single figure out with `jq`:

```bash
nepse-node --show-status | jq -r '."Total Turnover Rs:"'
```

Top three gainers as a one-line summary:

```bash
nepse-node --get-top-gainers | jq -r '.[:3][] | "\(.symbol)  +\(.percentageChange)%"'
```

```text
MEPDL  +15%
SAPIL  +14.99%
KKHC  +10.09%
```

Every commercial bank symbol, from the library:

```bash
node -e "const{Nepse}=require('@writeshh/nepse-sdk');(async()=>{const n=new Nepse();console.log((await n.getSectorScrips())['Commercial Banks'].join(' '));n.close()})()"
```

Archive the day's floorsheet, dated, from cron after market close:

```bash
nepse-node --get-floorsheet --to-csv --hide-progressbar --output-file "floorsheet-$(date +%F).csv"
```

Skip the fetch entirely when the market never opened that day:

```bash
node -e "const{Nepse}=require('@writeshh/nepse-sdk');(async()=>{const n=new Nepse();const s=await n.getMarketStatus();console.log(s.isOpen);n.close();process.exit(s.isOpen==='OPEN'?0:1)})()"
```

---

## TLS notes

NEPSE's certificate chain is occasionally misconfigured. If you hit verification errors:

```js
const nepse = new Nepse({ verifyTls: false });
```

```bash
nepse-node --show-status --insecure
```

This drops protection against a man-in-the-middle, so prefer installing the missing root
certificate where you can. See the
[upstream notes](https://github.com/basic-bgnr/NepseUnofficialApi) for background.

---

## Bundlers and serverless

The package reads four files from `assets/nepse/` at runtime — three JSON files and
`css.wasm`. Bundlers that trace only `require` calls will miss them, and the function will
fail to start.

Either copy `assets/nepse/` next to your output, or point the SDK at wherever it landed:

```bash
NEPSE_ASSETS_DIR=/var/task/assets/nepse
```

When the files cannot be found, a `NepseAssetError` is thrown listing every path that was
searched, so you can see exactly where it looked.

---

## Debugging

Trace every request and response to stderr:

```bash
NEPSE_DEBUG=1 nepse-node --show-status
```

```text
[nepse] -> GET https://www.nepalstock.com/api/authenticate/prove
[nepse] <- 200 https://www.nepalstock.com/api/authenticate/prove (719B, 210ms)
[nepse] -> GET https://www.nepalstock.com/api/nots/market-summary/
[nepse] <- 200 https://www.nepalstock.com/api/nots/market-summary/ (312B, 98ms)
```

Byte counts are of the **decoded** body. NEPSE gzips everything, so a response that looks
suspiciously small on the wire is normal.

---

## Known limitations

**The per-symbol floorsheet endpoint is blocked by NEPSE.** `/api/nots/security/floorsheet/{id}`
returns **403 for everyone**, authenticated or not — unauthenticated requests to live routes
get a 401, but this one gets a 403, which is how you can tell it is a route block rather than
an auth problem. It is server-side and affects the Python original too.

`getFloorSheetOf(symbol)` therefore throws a `NepseHttpError` with `status === 403` and a
message naming the workaround: download the full session floorsheet and filter locally.

```js
const rows = await nepse.getFloorSheetOf('NABIL', undefined, { viaFullFloorSheet: true });
```

That is correct but expensive — it fetches all ~43,000 rows to return one symbol's worth —
and it only covers the **current session**, so it cannot serve a past `businessDate`. The CLI
applies this fallback automatically.

**Market depth is usually empty.** `getSymbolMarketDepth(symbol)` returns `null` outside
trading hours, because NEPSE answers with an empty body.

**Endpoints change without notice.** NEPSE publishes no official API. Response shapes,
payload signing and route availability all shift. Every response interface is declared
open-ended, so an added field will not break your build.

---

## Development

```bash
pnpm install
```

```bash
pnpm build
```

```bash
pnpm test
```

```bash
pnpm test:live
```

```bash
pnpm typecheck
```

`pnpm test` is offline and deterministic — it covers response decoding, payload-id
derivation, token parsing and expiry, pagination, CSV quoting and date handling. The live
suite hits the real API and is skipped unless `NEPSE_LIVE=1`, which `pnpm test:live` sets
for you.

Source layout:

| File             | Responsibility                                   |
| ---------------- | ------------------------------------------------ |
| `src/nepse.ts`   | the client: endpoints, retries, pagination       |
| `src/http.ts`    | HTTP/1.1 and HTTP/2 transport, response decoding |
| `src/token.ts`   | WASM token parsing and the token lifecycle       |
| `src/payload.ts` | POST payload-id derivation                       |
| `src/dummy.ts`   | daily market-open id cache                       |
| `src/data.ts`    | bundled asset loading                            |
| `src/types.ts`   | response interfaces                              |
| `src/errors.ts`  | error hierarchy                                  |
| `src/csv.ts`     | RFC 4180 CSV rendering                           |
| `src/cli.ts`     | the `nepse-node` binary                          |

---

## Credits

This package would not exist without
**[NepseUnofficialApi](https://github.com/basic-bgnr/NepseUnofficialApi)** by **[basic-bgnr](https://github.com/basic-bgnr)**.

That project did the hard part: working out how NEPSE authenticates. The `Salter` token
scheme, the WASM-derived character positions that unscramble the access token, and the
three payload-id formulas that sign POST requests are all undocumented, and reverse
engineering them is the real work behind any NEPSE client. This SDK reimplements that
behaviour in TypeScript and ships the same endpoint list, header set and lookup table.

If this library is useful to you, please go star the upstream project.

Also credited:

- **Nepal Stock Exchange** — `assets/nepse/css.wasm` is NEPSE's own module, byte-for-byte
  the file served at `https://www.nepalstock.com/assets/prod/css.wasm`. It is redistributed
  unmodified so the package works offline and installs without a network fetch.

## Disclaimer

NEPSE publishes no official API. Endpoints, payload signing and response shapes change
without notice, and NEPSE may block routes at any time. This package is unaffiliated with
and unendorsed by the Nepal Stock Exchange, and nothing it returns is investment advice.

## License

The code in this repository is MIT — see [LICENSE](LICENSE).

The bundled files under `assets/nepse/` are not covered by that grant: `css.wasm` is
NEPSE's own published artifact (see [Credits](#credits)), and the accompanying JSON files
are factual data — endpoint paths, request headers and a numeric lookup table — carried
over from the upstream project, which publishes no license of its own.
