'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const path = require('node:path');

const { toCsv, csvField } = require('../dist/csv');
const { derivePayloadId } = require('../dist/payload');
const { decodeBody } = require('../dist/http');
const { WasmTokenParser, TokenManager, stripAt } = require('../dist/token');
const { DummyIdManager } = require('../dist/dummy');
const { loadNepseAssets, endpoint } = require('../dist/data');
const { mapWithConcurrency, formatDate } = require('../dist/nepse');
const {
  httpErrorFor,
  NepseError,
  NepseHttpError,
  NepseInvalidClientRequest,
  NepseTokenExpired,
  NepseInvalidServerResponse,
  NepseParseError,
} = require('../dist/errors');

const WASM_PATH = path.join(__dirname, '..', 'assets', 'nepse', 'css.wasm');

test('csv: quotes fields containing delimiters, quotes or newlines', () => {
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('line1\nline2'), '"line1\nline2"');
  assert.equal(csvField(null), '');
  assert.equal(csvField(undefined), '');
  assert.equal(csvField(0), '0');
  assert.equal(csvField(false), 'false');
});

test('csv: columns are the union of every row, in first-seen order', () => {
  const csv = toCsv([
    { a: 1, b: 2 },
    { b: 3, c: 4 },
  ]);
  assert.deepEqual(csv.split('\n'), ['a,b,c', '1,2,', ',3,4']);
});

test('csv: handles a single object, scalars and an empty list', () => {
  assert.deepEqual(toCsv({ detail: 'Total Turnover Rs:', value: 42 }).split('\n'), [
    'detail,value',
    'Total Turnover Rs:,42',
  ]);
  assert.deepEqual(toCsv({ detail: 'Traded Shares, total', value: 42 }).split('\n'), [
    'detail,value',
    '"Traded Shares, total",42',
  ]);
  assert.equal(toCsv([]), '');
  assert.equal(toCsv([1, 2, 3]), '1\n2\n3');
});

test('payload: scrip id is seed + dummyId + 2*day', () => {
  const dummyData = [0, 0, 0, 0, 0, 100];
  const id = derivePayloadId({ kind: 'scrip', dummyId: 5, salts: [1, 2, 3, 4, 5], dummyData, day: 10 });
  assert.equal(id, 100 + 5 + 20);
});

test('payload: index and floorsheet pick their salt pair from the last digit', () => {
  const salts = [11, 22, 33, 44, 55];
  const day = 7;

  // seed chosen so the scrip id ends in 3: below 5 and below 4, so both use the low branch.
  const low = derivePayloadId({ kind: 'scrip', dummyId: 0, salts, dummyData: [9], day });
  assert.equal(low % 10, 3);
  assert.equal(derivePayloadId({ kind: 'index', dummyId: 0, salts, dummyData: [9], day }), low + 44 * day - 33);
  assert.equal(derivePayloadId({ kind: 'floorsheet', dummyId: 0, salts, dummyData: [9], day }), low + 22 * day - 11);

  // A scrip id ending in 7 sends both formulas down the other branch.
  const high = derivePayloadId({ kind: 'scrip', dummyId: 0, salts, dummyData: [13], day });
  assert.equal(high % 10, 7);
  assert.equal(derivePayloadId({ kind: 'index', dummyId: 0, salts, dummyData: [13], day }), high + 22 * day - 11);
  assert.equal(derivePayloadId({ kind: 'floorsheet', dummyId: 0, salts, dummyData: [13], day }), high + 44 * day - 33);
});

test('payload: rejects a market-open id outside the lookup table', () => {
  assert.throws(
    () => derivePayloadId({ kind: 'scrip', dummyId: 99, salts: [1, 2, 3, 4, 5], dummyData: [1], day: 1 }),
    (error) => error instanceof NepseError && /outside DUMMY_DATA/.test(error.message)
  );
});

test('http: decodes gzip, deflate and brotli bodies', async () => {
  const payload = JSON.stringify({ isOpen: 'CLOSE', id: 80 });

  assert.equal((await decodeBody(zlib.gzipSync(payload), 'gzip')).toString(), payload);
  assert.equal((await decodeBody(zlib.deflateSync(payload), 'deflate')).toString(), payload);
  assert.equal((await decodeBody(zlib.brotliCompressSync(payload), 'br')).toString(), payload);
  assert.equal((await decodeBody(Buffer.from(payload), 'identity')).toString(), payload);
  assert.equal((await decodeBody(Buffer.from(payload), undefined)).toString(), payload);
});

test('http: decodes chained encodings in reverse order and tolerates casing', async () => {
  const payload = 'nested';
  const encoded = zlib.gzipSync(zlib.deflateSync(payload));
  assert.equal((await decodeBody(encoded, 'deflate, gzip')).toString(), payload);
  assert.equal((await decodeBody(zlib.gzipSync(payload), 'GZIP')).toString(), payload);
});

test('http: leaves empty and unknown-encoding bodies alone', async () => {
  assert.equal((await decodeBody(Buffer.alloc(0), 'gzip')).length, 0);
  assert.equal((await decodeBody(Buffer.from('raw'), 'exotic')).toString(), 'raw');
});

test('token: stripAt removes exactly the characters at the given positions', () => {
  assert.equal(stripAt('abcdef', [0]), 'bcdef');
  assert.equal(stripAt('abcdef', [1, 3]), 'acef');
  assert.equal(stripAt('abcdef', [5]), 'abcde');
  assert.equal(stripAt('abcdef', []), 'abcdef');
});

test('token: parsing removes five characters and keeps the rest in order', async () => {
  const parser = await WasmTokenParser.load(WASM_PATH);
  // NEPSE's tokens are ~250 characters; the wasm indexes well past 100.
  const accessToken = syntheticToken(250, 'a');
  const refreshToken = syntheticToken(250, 'r');

  const parsed = parser.parse({
    accessToken,
    refreshToken,
    serverTime: 1_786_819_091_000,
    salt1: 99802, salt2: 55470, salt3: 32419, salt4: 87284, salt5: 98413,
  });

  for (const [original, result] of [
    [accessToken, parsed.accessToken],
    [refreshToken, parsed.refreshToken],
  ]) {
    assert.equal(result.length, original.length - 5, 'five characters should be dropped');
    assert.ok(isSubsequence(result, original), 'the remaining characters should keep their order');
  }
});

test('token: rejects a response with missing salts or tokens', async () => {
  const parser = await WasmTokenParser.load(WASM_PATH);
  const complete = { accessToken: syntheticToken(250, 'a'), refreshToken: syntheticToken(250, 'r'), serverTime: 0, salt1: 1, salt2: 2, salt3: 3, salt4: 4, salt5: 5 };

  assert.throws(() => parser.parse({ ...complete, salt3: undefined }), NepseParseError);
  assert.throws(() => parser.parse({ ...complete, accessToken: undefined }), NepseParseError);
});

test('token: reports a missing wasm file as a parse error', async () => {
  await assert.rejects(() => WasmTokenParser.load('/nonexistent/css.wasm'), NepseParseError);
});

test('token manager: reuses a fresh token and collapses concurrent fetches', async () => {
  let fetches = 0;
  const manager = new TokenManager({
    http: fakeTokenEndpoint(() => fetches++),
    tokenPath: '/api/authenticate/prove',
    loadParser: () => WasmTokenParser.load(WASM_PATH),
    headers: () => ({}),
  });

  const [a, b, c] = await Promise.all([
    manager.getCredentials(),
    manager.getCredentials(),
    manager.getCredentials(),
  ]);
  assert.equal(fetches, 1, 'concurrent callers should share one request');
  assert.deepEqual(a.salts, [1, 2, 3, 4, 5]);
  assert.equal(a.accessToken, b.accessToken);
  assert.equal(b.accessToken, c.accessToken);

  await manager.getCredentials();
  assert.equal(fetches, 1, 'a fresh token should be reused');

  manager.invalidate();
  await manager.getCredentials();
  assert.equal(fetches, 2, 'invalidate() should force a refetch');
});

test('token manager: expires a token once it is older than the window', async () => {
  let fetches = 0;
  const manager = new TokenManager({
    http: fakeTokenEndpoint(() => fetches++, { serverTime: Date.now() - 60_000 }),
    tokenPath: '/api/authenticate/prove',
    loadParser: () => WasmTokenParser.load(WASM_PATH),
    maxAgeSec: 45,
    headers: () => ({}),
  });

  await manager.getCredentials();
  await manager.getCredentials();
  assert.equal(fetches, 2, 'a token issued 60s ago is past the 45s window');
});

test('token manager: surfaces a non-2xx token response as an HTTP error', async () => {
  const manager = new TokenManager({
    http: { origin: 'https://example.test', async get() { return { status: 503, data: null, text: 'down', headers: {} }; } },
    tokenPath: '/api/authenticate/prove',
    loadParser: () => WasmTokenParser.load(WASM_PATH),
    headers: () => ({}),
  });

  await assert.rejects(() => manager.getCredentials(), (error) => error instanceof NepseHttpError && error.status === 503);
});

test('dummy id manager: fetches once per day and shares concurrent callers', async () => {
  let calls = 0;
  let today = new Date('2026-08-16T10:00:00');
  const manager = new DummyIdManager({
    fetchMarketStatus: async () => ({ isOpen: 'CLOSE', asOf: '2026-08-14T15:00:00', id: 80 + calls++ }),
    now: () => today,
  });

  assert.deepEqual(await Promise.all([manager.getDummyId(), manager.getDummyId()]), [80, 80]);
  assert.equal(calls, 1);

  assert.equal(await manager.getDummyId(), 80);
  assert.equal(calls, 1, 'same day should stay cached');

  today = new Date('2026-08-17T10:00:00');
  assert.equal(await manager.getDummyId(), 81);
  assert.equal(calls, 2, 'a new calendar day should refetch');

  manager.invalidate();
  assert.equal(await manager.getDummyId(), 82);
  assert.equal(calls, 3);
});

test('concurrency: preserves order and respects the limit', async () => {
  const items = Array.from({ length: 20 }, (_, i) => i);
  let inFlight = 0;
  let peak = 0;

  const results = await mapWithConcurrency(items, 4, async (item) => {
    peak = Math.max(peak, ++inFlight);
    await new Promise((resolve) => setTimeout(resolve, item % 3));
    inFlight--;
    return item * 2;
  });

  assert.deepEqual(results, items.map((i) => i * 2));
  assert.ok(peak <= 4, `expected at most 4 in flight, saw ${peak}`);
});

test('concurrency: an empty list does nothing', async () => {
  assert.deepEqual(await mapWithConcurrency([], 4, async () => 1), []);
});

test('dates: formats from local calendar parts, not UTC', () => {
  // 00:30 local would be the previous day in UTC for anyone east of Greenwich.
  assert.equal(formatDate(new Date(2026, 7, 16, 0, 30)), '2026-08-16');
  assert.equal(formatDate(new Date(2026, 0, 1)), '2026-01-01');
  assert.equal(formatDate('2026-08-16'), '2026-08-16');
  assert.throws(() => formatDate('16/08/2026'), NepseError);
  assert.throws(() => formatDate(new Date('nonsense')), NepseError);
});

test('errors: statuses map to their specific classes', () => {
  const at = (status) => httpErrorFor({ status, method: 'GET', url: 'https://example.test/x', body: 'oops' });

  assert.ok(at(400) instanceof NepseInvalidClientRequest);
  assert.ok(at(401) instanceof NepseTokenExpired);
  assert.ok(at(502) instanceof NepseInvalidServerResponse);
  assert.ok(at(403) instanceof NepseHttpError);
  assert.equal(at(403).status, 403);
  assert.match(at(403).message, /HTTP 403.*oops/);
  assert.ok(at(400) instanceof NepseError, 'every error shares the NepseError base');
  assert.equal(at(401).name, 'NepseTokenExpired');
});

test('assets: load the bundled data with connection headers stripped', () => {
  const assets = loadNepseAssets();

  assert.ok(Array.isArray(assets.dummyData) && assets.dummyData.length > 0);
  assert.equal(typeof assets.apiEndpoints.summary_url, 'string');
  assert.ok(assets.wasmPath.endsWith('css.wasm'));

  const names = Object.keys(assets.headers).map((h) => h.toLowerCase());
  for (const forbidden of ['connection', 'te', 'host', 'referer']) {
    assert.ok(!names.includes(forbidden), `${forbidden} should not be sent as a literal header`);
  }
  assert.ok(assets.headers['Accept-Encoding'], 'compression is still requested');
});

test('assets: an unknown endpoint name fails loudly', () => {
  assert.throws(() => endpoint(loadNepseAssets(), 'no_such_url'), /no entry named/);
});

// --- helpers ---------------------------------------------------------------

/** A token-shaped string whose characters are distinct enough to spot reordering. */
function syntheticToken(length, prefix) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = prefix;
  for (let i = out.length; i < length; i++) out += alphabet[i % alphabet.length];
  return out;
}

function isSubsequence(candidate, source) {
  let index = 0;
  for (const char of source) {
    if (index < candidate.length && candidate[index] === char) index++;
  }
  return index === candidate.length;
}

function fakeTokenEndpoint(onFetch, overrides = {}) {
  return {
    origin: 'https://example.test',
    async get() {
      onFetch();
      return {
        status: 200,
        headers: {},
        text: '',
        data: {
          accessToken: 'a'.repeat(64),
          refreshToken: 'r'.repeat(64),
          serverTime: Date.now(),
          salt1: 1, salt2: 2, salt3: 3, salt4: 4, salt5: 5,
          ...overrides,
        },
      };
    },
  };
}
