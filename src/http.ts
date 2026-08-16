import http2 from 'http2';
import https from 'https';
import zlib from 'zlib';
import { promisify } from 'util';
import { URL } from 'url';
import { NepseNetworkError, NepseTimeoutError } from './errors';

const gunzip = promisify(zlib.gunzip);
const inflate = promisify(zlib.inflate);
const brotliDecompress = promisify(zlib.brotliDecompress);

export type HttpMethod = 'GET' | 'POST';

export interface HttpClientOptions {
  baseUrl: string;
  /** Verify the server's TLS certificate. Default `true`. */
  verifyTls?: boolean;
  /** Per-request timeout in milliseconds. Default 30000. */
  timeoutMs?: number;
  /** Speak HTTP/2 instead of HTTP/1.1. Default `false`. */
  http2?: boolean;
}

export interface HttpRequestOptions {
  headers?: Record<string, string>;
  body?: string;
  /** Overrides the client-wide timeout for this request. */
  timeoutMs?: number;
}

export interface HttpResponse<T = unknown> {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  /** The parsed JSON body, or `null` when the body was empty or not JSON. */
  data: T | null;
  /** The decoded body as text. Empty string when the response had no body. */
  text: string;
}

/**
 * Headers that are illegal in HTTP/2 or that would fight the keep-alive agent.
 * NEPSE's bundled header set contains `Connection` and `TE`, so they are dropped
 * rather than passed through.
 */
const CONNECTION_SPECIFIC = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'te',
  'host',
]);

function isDebugEnabled(): boolean {
  const value = process.env.NEPSE_DEBUG;
  return value === '1' || value === 'true';
}

function debug(...args: unknown[]): void {
  if (isDebugEnabled()) console.error('[nepse]', ...args);
}

/**
 * Undo `Content-Encoding`.
 *
 * NEPSE's bundled headers advertise `gzip, deflate, br` and the server does
 * compress, so skipping this step turns every response body into unparseable
 * bytes.
 */
export async function decodeBody(raw: Buffer, contentEncoding?: string): Promise<Buffer> {
  if (!contentEncoding || raw.length === 0) return raw;

  // Encodings are listed in the order they were applied, so undo them in reverse.
  const encodings = contentEncoding
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .reverse();

  let buffer = raw;
  for (const encoding of encodings) {
    switch (encoding) {
      case 'gzip':
      case 'x-gzip':
        buffer = await gunzip(buffer);
        break;
      case 'deflate':
        buffer = await inflate(buffer);
        break;
      case 'br':
        buffer = await brotliDecompress(buffer);
        break;
      case 'identity':
        break;
      default:
        debug(`unknown content-encoding "${encoding}", passing body through`);
    }
  }
  return buffer;
}

function parseJson<T>(text: string): T | null {
  if (text.trim() === '') return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function sanitizeHeaders(headers: Record<string, string>, forHttp2: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (CONNECTION_SPECIFIC.has(lower)) continue;
    out[forHttp2 ? lower : key] = value;
  }
  return out;
}

/** Minimal JSON-over-HTTP client for NEPSE, with connection reuse. */
export class HttpClient {
  private readonly baseUrl: string;
  private readonly verifyTls: boolean;
  private readonly timeoutMs: number;
  private readonly useHttp2: boolean;
  private agent?: https.Agent;
  private session?: http2.ClientHttp2Session;
  private closed = false;

  constructor(options: HttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.verifyTls = options.verifyTls ?? true;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.useHttp2 = options.http2 ?? false;
  }

  get origin(): string {
    return new URL(this.baseUrl).origin;
  }

  async get<T>(path: string, options: HttpRequestOptions = {}): Promise<HttpResponse<T>> {
    return this.request<T>('GET', path, options);
  }

  async post<T>(path: string, options: HttpRequestOptions = {}): Promise<HttpResponse<T>> {
    return this.request<T>('POST', path, options);
  }

  async request<T>(method: HttpMethod, path: string, options: HttpRequestOptions = {}): Promise<HttpResponse<T>> {
    if (this.closed) throw new NepseNetworkError('This client has been closed.');

    const url = new URL(path, this.baseUrl + '/');
    const headers = sanitizeHeaders(options.headers ?? {}, this.useHttp2);
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;

    if (options.body !== undefined) {
      headers[this.useHttp2 ? 'content-length' : 'Content-Length'] = String(Buffer.byteLength(options.body));
    }

    debug(`-> ${method} ${url.href}`);
    const started = Date.now();
    const { status, headers: responseHeaders, raw } = this.useHttp2
      ? await this.sendHttp2(method, url, headers, options.body, timeoutMs)
      : await this.sendHttps(method, url, headers, options.body, timeoutMs);

    const contentEncoding = responseHeaders['content-encoding'];
    let decoded: Buffer;
    try {
      decoded = await decodeBody(raw, Array.isArray(contentEncoding) ? contentEncoding[0] : contentEncoding);
    } catch (cause) {
      throw new NepseNetworkError(`Could not decode the ${contentEncoding} response body from ${url.href}`, { cause });
    }

    const text = decoded.toString('utf8');
    debug(`<- ${status} ${url.href} (${decoded.length}B, ${Date.now() - started}ms)`);
    return { status, headers: responseHeaders, data: parseJson<T>(text), text };
  }

  /** Release pooled sockets. Safe to call more than once. */
  close(): void {
    this.closed = true;
    this.agent?.destroy();
    this.agent = undefined;
    this.session?.close();
    this.session = undefined;
  }

  /**
   * Drop idle pooled sockets without disturbing requests in flight.
   *
   * When NEPSE reaps its idle keep-alive sockets they all go stale together, so
   * a retry would pick up another dead one. Note this deliberately does not call
   * `agent.destroy()`, which would also tear down the sockets that concurrent
   * requests are still using.
   */
  resetConnections(): void {
    const freeSockets = this.agent?.freeSockets;
    if (!freeSockets) return;
    for (const sockets of Object.values(freeSockets)) {
      for (const socket of sockets ?? []) socket.destroy();
    }
  }

  private getAgent(): https.Agent {
    if (!this.agent) {
      this.agent = new https.Agent({ keepAlive: true, maxSockets: 16, rejectUnauthorized: this.verifyTls });
    }
    return this.agent;
  }

  private sendHttps(
    method: HttpMethod,
    url: URL,
    headers: Record<string, string>,
    body: string | undefined,
    timeoutMs: number
  ): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; raw: Buffer }> {
    return new Promise((resolve, reject) => {
      const request = https.request(
        {
          agent: this.getAgent(),
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || 443,
          path: url.pathname + url.search,
          method,
          headers,
          rejectUnauthorized: this.verifyTls,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('error', (cause) =>
            reject(new NepseNetworkError(`Response stream failed for ${method} ${url.href}`, { cause }))
          );
          response.on('end', () =>
            resolve({ status: response.statusCode ?? 0, headers: response.headers, raw: Buffer.concat(chunks) })
          );
        }
      );

      request.setTimeout(timeoutMs, () => {
        request.destroy(new NepseTimeoutError(`${method} ${url.href} timed out after ${timeoutMs}ms`));
      });
      request.on('error', (cause) => {
        reject(
          cause instanceof NepseTimeoutError
            ? cause
            : new NepseNetworkError(`${method} ${url.href} failed: ${(cause as Error).message}`, { cause })
        );
      });

      if (body !== undefined) request.write(body);
      request.end();
    });
  }

  private getSession(origin: string): http2.ClientHttp2Session {
    if (this.session && !this.session.closed && !this.session.destroyed) return this.session;

    const session = http2.connect(origin, { rejectUnauthorized: this.verifyTls });
    // A dead session must not be reused; the next request reconnects.
    const forget = () => {
      if (this.session === session) this.session = undefined;
    };
    session.on('close', forget);
    session.on('goaway', forget);
    session.on('error', forget);
    this.session = session;
    return session;
  }

  private sendHttp2(
    method: HttpMethod,
    url: URL,
    headers: Record<string, string>,
    body: string | undefined,
    timeoutMs: number
  ): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; raw: Buffer }> {
    return new Promise((resolve, reject) => {
      let session: http2.ClientHttp2Session;
      try {
        session = this.getSession(url.origin);
      } catch (cause) {
        reject(new NepseNetworkError(`Could not open an HTTP/2 session to ${url.origin}`, { cause }));
        return;
      }

      const fail = (error: Error) => reject(error);
      const onSessionError = (cause: Error) =>
        fail(new NepseNetworkError(`HTTP/2 session to ${url.origin} failed: ${cause.message}`, { cause }));
      session.once('error', onSessionError);

      const stream = session.request({
        ':method': method,
        ':path': url.pathname + url.search,
        ':authority': url.host,
        ':scheme': url.protocol.replace(':', ''),
        ...headers,
      });

      const chunks: Buffer[] = [];
      let status = 0;
      let responseHeaders: Record<string, string | string[] | undefined> = {};

      const cleanup = () => session.off('error', onSessionError);

      stream.setTimeout(timeoutMs, () => {
        stream.close(http2.constants.NGHTTP2_CANCEL);
        cleanup();
        fail(new NepseTimeoutError(`${method} ${url.href} timed out after ${timeoutMs}ms`));
      });
      stream.on('response', (received) => {
        responseHeaders = received as Record<string, string | string[] | undefined>;
        const value = received[':status'];
        status = typeof value === 'number' ? value : Number(value) || 0;
      });
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => {
        cleanup();
        resolve({ status, headers: responseHeaders, raw: Buffer.concat(chunks) });
      });
      stream.on('error', (cause) => {
        cleanup();
        fail(new NepseNetworkError(`${method} ${url.href} failed: ${cause.message}`, { cause }));
      });

      if (body !== undefined) stream.write(body);
      stream.end();
    });
  }
}
