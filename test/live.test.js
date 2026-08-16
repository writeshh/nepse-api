'use strict';

/**
 * Smoke tests against the real NEPSE API.
 *
 * Skipped unless NEPSE_LIVE=1, so `npm test` stays offline and deterministic.
 * Run with: NEPSE_LIVE=1 npm test
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { Nepse, NepseSymbolNotFound, NepseHttpError } = require('../dist');

const live = process.env.NEPSE_LIVE === '1';
const options = { skip: live ? false : 'set NEPSE_LIVE=1 to run live API tests' };

test('live', options, async (t) => {
  const nepse = new Nepse();
  t.after(() => nepse.close());

  await t.test('market status carries the daily payload id', async () => {
    const status = await nepse.getMarketStatus();
    assert.match(status.isOpen, /^(OPEN|CLOSE)$/);
    assert.equal(typeof status.id, 'number');
    assert.match(status.asOf, /^\d{4}-\d{2}-\d{2}T/);
  });

  await t.test('summary decodes into detail/value pairs', async () => {
    const summary = await nepse.getSummary();
    assert.ok(summary.length > 0, 'a gzipped body that failed to decode would be null here');
    assert.equal(typeof summary[0].detail, 'string');
    assert.equal(typeof summary[0].value, 'number');
  });

  await t.test('listings resolve symbols to ids', async () => {
    const securities = await nepse.getSecurityList();
    assert.ok(securities.length > 100);

    const map = await nepse.getSecurityIDKeyMap();
    assert.equal(typeof map.NABIL, 'number');

    const sectors = await nepse.getSectorScrips();
    assert.ok(Object.keys(sectors).length > 5);
  });

  await t.test('POST endpoints accept the derived payload id', async () => {
    const graph = await nepse.getDailyNepseIndexGraph();
    assert.ok(Array.isArray(graph) && graph.length > 0);
    assert.equal(graph[0].length, 2, 'index graphs are [epochSeconds, value] pairs');

    const details = await nepse.getCompanyDetails('NABIL');
    assert.equal(details.security.symbol, 'NABIL');
    assert.equal(typeof details.securityDailyTradeDto.closePrice, 'number');
  });

  await t.test('price history paginates within a date range', async () => {
    const end = new Date();
    const start = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const rows = await nepse.getCompanyPriceVolumeHistory('NABIL', start, end);

    assert.ok(Array.isArray(rows));
    for (const row of rows) assert.match(row.businessDate, /^\d{4}-\d{2}-\d{2}$/);
  });

  await t.test('the full floorsheet walks every page', async () => {
    const seen = [];
    const rows = await nepse.getFloorSheet({ onProgress: (p) => seen.push(p) });

    assert.ok(rows.length > 0);
    assert.equal(typeof rows[0].contractId, 'number');
    assert.equal(rows.length, seen.at(-1).rows, 'progress should account for every row');
    assert.equal(seen.at(-1).fetchedPages, seen.at(-1).totalPages, 'every page should be fetched');
  });

  await t.test('an unknown symbol is reported as such', async () => {
    await assert.rejects(() => nepse.getCompanyDetails('NOTASYMBOL'), NepseSymbolNotFound);
  });

  await t.test('the blocked per-symbol floorsheet points at the workaround', async () => {
    // NEPSE currently answers 403 at its edge for this route. If they restore
    // it, the call simply succeeds and there is nothing to assert about.
    try {
      const rows = await nepse.getFloorSheetOf('NABIL');
      assert.ok(Array.isArray(rows));
    } catch (error) {
      assert.ok(error instanceof NepseHttpError && error.status === 403);
      assert.match(error.message, /viaFullFloorSheet/);
    }
  });
});
