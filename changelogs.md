### Changelogs

> **Which version do I want?**
>
> - **1.0.0 and later — pure Node.js/TypeScript.** No Python runtime, no bridge, no
>   `postinstall`, no runtime dependencies. The NEPSE token handshake runs on Node's
>   built-in `WebAssembly`. This is the version you want.
> - **0.1.2 and earlier — a Node wrapper around the Python library.** These shipped
>   `bridge/nepse_bridge.py`, spawned a Python subprocess per call, and required Python 3
>   with [NepseUnofficialApi](https://github.com/basic-bgnr/NepseUnofficialApi) installed.
>   Install `@writeshh/nepse-sdk@0.1.2` if you specifically need that.
>
> Upgrading is **not** drop-in: the exported class was renamed and the constructor options
> changed. See the breaking-change list under 1.0.0 below.
>
> **Credit:** the NEPSE authentication scheme this package implements — the `Salter` token,
> the WASM-derived token unscrambling and the POST payload-id formulas — was reverse
> engineered by [basic-bgnr](https://github.com/basic-bgnr) in
> [NepseUnofficialApi](https://github.com/basic-bgnr/NepseUnofficialApi). Every version of
> this package, wrapper and port alike, is built on that work.

- 1.0.0 — 2026-08-16

  **Breaking changes** (upgrading from 0.1.2 or earlier)

  - The exported class is now `Nepse` (aliased as `AsyncNepse`). `NepseNode` no longer exists — `require('@writeshh/nepse-sdk').NepseNode` is `undefined`.
  - Constructor options replaced. `{ python, async }` are gone; the client now takes `{ baseUrl, verifyTls, http2, timeoutMs, maxRetries, retryDelayMs, pageSize, concurrency }`.
  - Python is no longer used at all: no `postinstall`, no `.venv`, no `python3` on PATH, no `pip install nepse`. The `NEPSE_NODE_PYTHON` environment variable is no longer read.
  - Deep imports are blocked. `main` was `src/index.js` with no `exports` field, so any internal path could be required; an `exports` map now permits only the package root and `./package.json`.
  - Minimum Node is `>=24`, up from `>=18`.
  - Typings moved from the hand-written `types/index.d.ts` to generated declarations at `dist/index.d.ts`. `NepseNodeOptions`, `CompanyBasicInfo`, `SecurityInfo` and `MarketDepth` are gone, replaced by per-endpoint interfaces.
  - `getFloorSheetOf(symbol)` now throws on NEPSE's 403 unless called with `{ viaFullFloorSheet: true }` — see the known-issue note below.
  - `getCompanyPriceVolumeHistory` walks every page instead of returning only the first, so the same arguments can yield more rows than before.

  Every data method kept its name and positional arguments, so call sites are otherwise unchanged; in practice the migration is the rename plus the constructor. `close()` is new and should be called in long-running processes.

  **Everything else**

  - Major: Full Node.js/TypeScript port of NepseUnofficialApi. No Python runtime or bridge, and no runtime dependencies.
  - Fix: decode `Content-Encoding` on responses. NEPSE gzips every reply, so without this **every method resolved to `null`** — the port could not return data at all.
  - Fix: bound the request retry loop. Failures previously recursed without limit or backoff, hanging the process instead of surfacing an error.
  - Fix: derive POST payload ids from the same salts as the Authorization header, so a token rotating mid-request can no longer produce a rejected pair.
  - Fix: format dates from local calendar parts. `toISOString()` returned the previous day for callers in Nepal (UTC+05:45) before 05:45 local.
  - Fix: strip `Connection` and `TE` headers, which are illegal over HTTP/2 and defeated connection reuse over HTTP/1.1.
  - Fix: drop only idle sockets when recovering from a reset; the pool-wide teardown was killing sibling in-flight requests.
  - New: typed responses for every endpoint, replacing `any` throughout.
  - New: error hierarchy under `NepseError` — `NepseHttpError` (with `status`/`method`/`url`/`body`), `NepseTimeoutError`, `NepseSymbolNotFound`, `NepseParseError`, `NepseAssetError` and friends.
  - New: `close()` to release pooled sockets, and `NEPSE_ASSETS_DIR` for bundlers that cannot trace the bundled data files.
  - New: offline unit test suite plus a live suite gated behind `NEPSE_LIVE=1`.
  - Changed: `getFloorSheet()` gained an options object — `{ onProgress, concurrency }` — and its pagination is now parallel and bounded. The 0.1.x method took no arguments, so existing `getFloorSheet()` calls are unaffected.
  - Changed: `getCompanyPriceVolumeHistory` and `getPriceVolumeHistory` walk every page and return flat arrays.
  - Changed: default page concurrency is 3. NEPSE drops connections at 4 and above, and higher values are no faster.
  - Known: NEPSE blocks `/api/nots/security/floorsheet/{id}` at its edge (403 for everyone), so `getFloorSheetOf` needs `{ viaFullFloorSheet: true }`. Affects the Python original too.
  - Packaging: publish `dist/`, `bin/` and `assets/nepse/`; `types` now points at the generated declarations instead of a hand-maintained file. Removed the conflicting `.npmignore`.
  - CLI: real argument parsing, `--help`, RFC 4180 CSV quoting, more commands, and meaningful exit codes.
  - CLI fix: exit quietly on `EPIPE` instead of crashing, so `nepse-node --get-company-list | head` works.
  - Docs: README rewritten for native Node usage, options, errors and the floorsheet limitation.
  - Docs: added a Credits section for [NepseUnofficialApi](https://github.com/basic-bgnr/NepseUnofficialApi), and clarified that `assets/nepse/css.wasm` is NEPSE's own published file rather than something this project authored.
  - Packaging: publish `src/` so the shipped source maps resolve instead of pointing at files that were not included.
  - Packaging: raised the Node floor to `>=24`, the Active LTS line. Node 18 and 20 both reached end of life (2025-04-30 and 2026-04-30), so the previous `>=18` advertised support for unmaintained runtimes. `@types/node` tracks the same floor, so the build cannot compile against APIs missing from the minimum supported runtime, and the compile target moved to ES2024.
  - Build: `prebuild` now clears `dist/` first. `tsc` never removes stale output, so a renamed or deleted module used to leave orphaned `.js`/`.d.ts`/`.map` files behind. `clean` is also portable now, rather than shelling out to `rm -rf`.

- 0.1.2 — 2025-08-11

  - Fix: robust path resolution for `bridge/nepse_bridge.py` using package root.
  - Packaging: include entire `bridge/` directory in published files; ensure `bridge/.python_path` is excluded.
  - Docs: update README for new scoped name and install instructions.

- 0.1.1 — 2025-08-11

  - Feature: TypeScript typings at `types/index.d.ts` and `types` entry in `package.json`.
  - Feature: Expose expanded API surface mapping to upstream endpoints (summary, indices, live market, graphs, floorsheet-of, market depth, etc.).
  - Packaging: add `files` whitelist, `.npmignore`, and `LICENSE` (MIT); verify tarball with `npm pack`.
  - Docs: expand README with TS usage and method list.
  - Meta: rename package to scoped `@writeshh/nepse-sdk`.

- 0.1.0 — 2025-08-11
  - Initial release: Node wrapper around NepseUnofficialApi.
  - Postinstall script to create `.venv` and install upstream Python lib; fallbacks for PEP 668.
  - Python bridge `bridge/nepse_bridge.py` supporting core methods.
  - Node API in `src/index.js` and CLI `bin/nepse-node.js`.
