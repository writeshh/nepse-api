/** Base class for every error thrown by this SDK. */
export class NepseError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = new.target.name;
    if (options?.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

/** The request never produced a usable HTTP response (DNS, TLS, socket reset, ...). */
export class NepseNetworkError extends NepseError {}

/** The request exceeded the configured timeout. */
export class NepseTimeoutError extends NepseNetworkError {}

/** Details attached to every non-2xx response. */
export interface NepseHttpErrorDetails {
  status: number;
  method: string;
  url: string;
  body: string;
}

/** The server responded, but with a non-2xx status. */
export class NepseHttpError extends NepseError {
  readonly status: number;
  readonly method: string;
  readonly url: string;
  readonly body: string;

  constructor(message: string, details: NepseHttpErrorDetails) {
    super(message);
    this.status = details.status;
    this.method = details.method;
    this.url = details.url;
    this.body = details.body;
  }
}

/** 400 — NEPSE rejected the request payload. */
export class NepseInvalidClientRequest extends NepseHttpError {}

/** 401 — the access token is no longer accepted and must be re-proven. */
export class NepseTokenExpired extends NepseHttpError {}

/** 502 — NEPSE's upstream returned garbage. Usually transient. */
export class NepseInvalidServerResponse extends NepseHttpError {}

/** The symbol is not present in NEPSE's security list. */
export class NepseSymbolNotFound extends NepseError {
  readonly symbol: string;

  constructor(symbol: string) {
    super(`Unknown symbol "${symbol}". It is not in NEPSE's security list.`);
    this.symbol = symbol;
  }
}

/** A response body, or the WASM-derived token, could not be interpreted. */
export class NepseParseError extends NepseError {}

/** A bundled data file (JSON or css.wasm) is missing or unreadable. */
export class NepseAssetError extends NepseError {}

/** Build the most specific error class for a given HTTP status. */
export function httpErrorFor(details: NepseHttpErrorDetails): NepseHttpError {
  const snippet = details.body.trim().slice(0, 200);
  const suffix = snippet ? `: ${snippet}` : '';
  const message = `${details.method} ${details.url} failed with HTTP ${details.status}${suffix}`;

  switch (details.status) {
    case 400:
      return new NepseInvalidClientRequest(message, details);
    case 401:
      return new NepseTokenExpired(message, details);
    case 502:
      return new NepseInvalidServerResponse(message, details);
    default:
      return new NepseHttpError(message, details);
  }
}
