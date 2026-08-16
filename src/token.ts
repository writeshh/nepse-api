import fs from 'fs/promises';
import { HttpClient } from './http';
import { NepseParseError, httpErrorFor } from './errors';

/** The raw body returned by `/api/authenticate/prove`. */
export interface TokenResponse {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds, as reported by NEPSE. */
  serverTime: number;
  salt1: number;
  salt2: number;
  salt3: number;
  salt4: number;
  salt5: number;
  [key: string]: unknown;
}

export interface ParsedTokens {
  accessToken: string;
  refreshToken: string;
}

/** The five index functions exported by `css.wasm`. */
type IndexFn = (a: number, b: number, c: number, d: number, e: number) => number;

interface CssWasmExports {
  cdx: IndexFn;
  rdx: IndexFn;
  bdx: IndexFn;
  ndx: IndexFn;
  mdx: IndexFn;
  _initialize?: () => void;
}

const REQUIRED_EXPORTS = ['cdx', 'rdx', 'bdx', 'ndx', 'mdx'] as const;

/**
 * The slice of the `WebAssembly` global this module needs.
 *
 * Declared locally rather than pulled in from `lib.dom`, so the package does not
 * drag browser globals into consumers' type environments.
 */
interface WasmInstance {
  readonly exports: Record<string, unknown>;
}

interface WasmNamespace {
  compile(bytes: Uint8Array): Promise<unknown>;
  instantiate(module: unknown, imports: Record<string, unknown>): Promise<WasmInstance>;
}

/**
 * Recovers the real access/refresh tokens from the obfuscated ones.
 *
 * NEPSE returns tokens with five characters inserted at positions that only
 * `css.wasm` — the same module the website loads — can compute from the salts.
 * Removing those characters yields the token the API actually accepts.
 */
export class WasmTokenParser {
  private constructor(private readonly wasm: CssWasmExports) {}

  /** Compile and instantiate `css.wasm`. The module declares no imports. */
  static async load(wasmPath: string): Promise<WasmTokenParser> {
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(wasmPath);
    } catch (cause) {
      throw new NepseParseError(`Could not read the token module at ${wasmPath}`, { cause });
    }

    const webAssembly = (globalThis as { WebAssembly?: WasmNamespace }).WebAssembly;
    if (!webAssembly) {
      throw new NepseParseError('This runtime has no WebAssembly support, which NEPSE token parsing requires.');
    }

    let instance: WasmInstance;
    try {
      const module = await webAssembly.compile(new Uint8Array(bytes));
      instance = await webAssembly.instantiate(module, {});
    } catch (cause) {
      throw new NepseParseError(`${wasmPath} is not a loadable WebAssembly module`, { cause });
    }

    const exports = instance.exports as unknown as CssWasmExports;
    const missing = REQUIRED_EXPORTS.filter((name) => typeof exports[name] !== 'function');
    if (missing.length > 0) {
      throw new NepseParseError(`${wasmPath} is missing the export(s): ${missing.join(', ')}`);
    }

    // css.wasm is a WASI reactor; run its initializer before calling into it.
    exports._initialize?.();
    return new WasmTokenParser(exports);
  }

  parse(response: TokenResponse): ParsedTokens {
    const salts = [response.salt1, response.salt2, response.salt3, response.salt4, response.salt5];
    if (salts.some((salt) => typeof salt !== 'number' || !Number.isFinite(salt))) {
      throw new NepseParseError(`Token response is missing salt1..salt5 (got ${JSON.stringify(salts)})`);
    }
    if (typeof response.accessToken !== 'string' || typeof response.refreshToken !== 'string') {
      throw new NepseParseError('Token response is missing accessToken/refreshToken');
    }

    const [s1, s2, s3, s4, s5] = salts;
    const { cdx, rdx, bdx, ndx, mdx } = this.wasm;

    return {
      accessToken: stripAt(response.accessToken, [
        cdx(s1, s2, s3, s4, s5),
        rdx(s1, s2, s4, s3, s5),
        bdx(s1, s2, s4, s3, s5),
        ndx(s1, s2, s4, s3, s5),
        mdx(s1, s2, s4, s3, s5),
      ]),
      refreshToken: stripAt(response.refreshToken, [
        cdx(s2, s1, s3, s5, s4),
        rdx(s2, s1, s3, s4, s5),
        bdx(s2, s1, s4, s3, s5),
        ndx(s2, s1, s4, s3, s5),
        mdx(s2, s1, s4, s3, s5),
      ]),
    };
  }
}

/** Drop the characters at `positions` (already in ascending order) from `token`. */
export function stripAt(token: string, positions: readonly number[]): string {
  let result = '';
  let cursor = 0;
  for (const position of positions) {
    result += token.slice(cursor, position);
    cursor = position + 1;
  }
  return result + token.slice(cursor);
}

export interface TokenManagerOptions {
  http: HttpClient;
  tokenPath: string;
  /** Called at most once, the first time a token is needed. */
  loadParser: () => Promise<WasmTokenParser>;
  /** How long a token is treated as fresh. NEPSE's own window is 45 seconds. */
  maxAgeSec?: number;
  headers: () => Record<string, string>;
}

/** An access token and the salts it was issued with, from the same fetch. */
export interface Credentials {
  accessToken: string;
  salts: number[];
}

/** Holds the current access token and the salts the POST payload ids are built from. */
export class TokenManager {
  private readonly http: HttpClient;
  private readonly tokenPath: string;
  private readonly loadParser: () => Promise<WasmTokenParser>;
  private readonly maxAgeSec: number;
  private readonly headers: () => Record<string, string>;

  private parserPromise?: Promise<WasmTokenParser>;
  private accessToken?: string;
  private salts?: number[];
  private issuedAtSec?: number;
  private inFlight?: Promise<void>;

  constructor(options: TokenManagerOptions) {
    this.http = options.http;
    this.tokenPath = options.tokenPath;
    this.loadParser = options.loadParser;
    this.maxAgeSec = options.maxAgeSec ?? 45;
    this.headers = options.headers;
  }

  async getAccessToken(): Promise<string> {
    return (await this.getCredentials()).accessToken;
  }

  /**
   * The current token together with its salts.
   *
   * POST payload ids are derived from the salts, so both must come from the
   * same fetch — reading them separately could straddle a token rotation.
   */
  async getCredentials(): Promise<Credentials> {
    await this.ensureFresh();
    return { accessToken: this.accessToken as string, salts: this.salts as number[] };
  }

  /** Force the next call to fetch a new token. Used after a 401. */
  invalidate(): void {
    this.issuedAtSec = undefined;
  }

  private isFresh(): boolean {
    if (this.issuedAtSec === undefined || !this.accessToken) return false;
    return Math.floor(Date.now() / 1000) - this.issuedAtSec < this.maxAgeSec;
  }

  /** Fetch a token if the current one is stale, collapsing concurrent callers into one request. */
  private async ensureFresh(): Promise<void> {
    if (this.isFresh()) return;
    if (!this.inFlight) {
      this.inFlight = this.fetchTokens().finally(() => {
        this.inFlight = undefined;
      });
    }
    await this.inFlight;
  }

  private async fetchTokens(): Promise<void> {
    this.parserPromise ??= this.loadParser();
    const parser = await this.parserPromise;
    const response = await this.http.get<TokenResponse>(this.tokenPath, { headers: this.headers() });

    if (response.status < 200 || response.status >= 300) {
      throw httpErrorFor({
        status: response.status,
        method: 'GET',
        url: this.http.origin + this.tokenPath,
        body: response.text,
      });
    }
    if (!response.data) {
      throw new NepseParseError(`Token endpoint returned a non-JSON body: ${response.text.slice(0, 200)}`);
    }

    const body = response.data;
    const { accessToken } = parser.parse(body);
    const serverTimeSec = Number(body.serverTime);

    this.accessToken = accessToken;
    this.salts = [body.salt1, body.salt2, body.salt3, body.salt4, body.salt5];
    this.issuedAtSec = Number.isFinite(serverTimeSec)
      ? Math.floor(serverTimeSec / 1000)
      : Math.floor(Date.now() / 1000);
  }
}
