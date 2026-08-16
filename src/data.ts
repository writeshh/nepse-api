import fs from 'fs';
import path from 'path';
import { NepseAssetError } from './errors';

/** The bundled data files, loaded once per process. */
export interface NepseAssets {
  /** Endpoint path by logical name, e.g. `summary_url` -> `/api/nots/market-summary/`. */
  apiEndpoints: Readonly<Record<string, string>>;
  /** Browser-shaped default request headers. */
  headers: Readonly<Record<string, string>>;
  /** Indexed by the `id` from `market-open` to seed the POST payload id. */
  dummyData: readonly number[];
  /** Absolute path to `css.wasm`. */
  wasmPath: string;
}

/**
 * Headers that must not be sent explicitly.
 *
 * `Connection` would defeat the keep-alive agent, and both are illegal in
 * HTTP/2. They are stripped here so both transports see the same header set.
 */
const STRIPPED_HEADERS = new Set(['connection', 'te', 'host', 'referer', 'origin']);

function candidateDirs(): string[] {
  const fromEnv = process.env.NEPSE_ASSETS_DIR;
  return [
    ...(fromEnv ? [path.resolve(fromEnv)] : []),
    // dist/data.js -> <package root>/assets/nepse
    path.resolve(__dirname, '..', 'assets', 'nepse'),
    // src/data.ts under ts-node -> <package root>/assets/nepse
    path.resolve(__dirname, '..', '..', 'assets', 'nepse'),
  ];
}

function resolveAssetDir(): string {
  const candidates = candidateDirs();
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'css.wasm'))) return dir;
  }
  throw new NepseAssetError(
    `Could not locate the bundled NEPSE data files. Looked in:\n  ${candidates.join('\n  ')}\n` +
      'If you bundle this package, copy assets/nepse next to the output or set NEPSE_ASSETS_DIR.'
  );
}

function readJson<T>(file: string): T {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (cause) {
    throw new NepseAssetError(`Could not read ${file}`, { cause });
  }
  try {
    return JSON.parse(text) as T;
  } catch (cause) {
    throw new NepseAssetError(`${file} is not valid JSON`, { cause });
  }
}

let cached: NepseAssets | undefined;

/** Load (and memoise) the bundled endpoint list, headers, dummy table and wasm path. */
export function loadNepseAssets(): NepseAssets {
  if (cached) return cached;

  const dir = resolveAssetDir();
  const apiEndpoints = readJson<Record<string, string>>(path.join(dir, 'API_ENDPOINTS.json'));
  const rawHeaders = readJson<Record<string, string>>(path.join(dir, 'HEADERS.json'));
  const dummyData = readJson<number[]>(path.join(dir, 'DUMMY_DATA.json'));

  if (!Array.isArray(dummyData) || dummyData.some((n) => typeof n !== 'number')) {
    throw new NepseAssetError('DUMMY_DATA.json must be an array of numbers');
  }

  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (STRIPPED_HEADERS.has(key.toLowerCase())) continue;
    if (value === '') continue;
    headers[key] = value;
  }

  cached = Object.freeze({
    apiEndpoints: Object.freeze(apiEndpoints),
    headers: Object.freeze(headers),
    dummyData: Object.freeze(dummyData),
    wasmPath: path.join(dir, 'css.wasm'),
  });
  return cached;
}

/** Look up an endpoint path, failing loudly when the data file drifts. */
export function endpoint(assets: NepseAssets, name: string): string {
  const value = assets.apiEndpoints[name];
  if (!value) {
    throw new NepseAssetError(`API_ENDPOINTS.json has no entry named "${name}"`);
  }
  return value;
}

/** Test seam: forget the memoised assets. */
export function resetAssetCache(): void {
  cached = undefined;
}
