export interface OtpClientOptions {
  /** Server base URL, e.g. `https://otp.internal.example.com`. */
  baseUrl: string;
  /** API key from `otpkit-server gen-key`. Load it from env or a secrets manager. */
  apiKey: string;
  /** Request timeout in milliseconds. */
  timeoutMs?: number;
  /** Custom fetch, e.g. for proxies or tests. Defaults to global fetch (Node 18+). */
  fetch?: typeof fetch;
  /**
   * Allows running in a browser or React Native. Off by default: shipping
   * the API key to end-user devices lets anyone extract it and send OTPs
   * at your cost. Call your own backend from apps instead.
   */
  dangerouslyAllowBrowser?: boolean;
}

export interface SendParams {
  recipient: string;
  channel: string;
  purpose: string;
  /** End user's IP, for per-IP rate limits. */
  clientIp?: string;
}

export interface SendResult {
  requestId: string;
  messageId?: string;
  expiresAt: number;
  resendAvailableAt: number;
}

export interface VerifyParams {
  requestId: string;
  code: string;
  purpose: string;
}

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "invalid" | "too_many_attempts" | "purpose_mismatch"; attemptsLeft?: number };

export interface ResendParams {
  requestId: string;
  recipient: string;
  clientIp?: string;
}

export class OtpClientError extends Error {
  readonly status: number;
  /** Server error code, e.g. `RATE_LIMITED`, `RESEND_COOLDOWN`, `UNAUTHORIZED`, or `NETWORK` / `TIMEOUT`. */
  readonly code: string;
  readonly retryAfterSec: number | undefined;

  constructor(status: number, code: string, message: string, retryAfterSec?: number, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "OtpClientError";
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

function inBrowserOrReactNative(): boolean {
  const g = globalThis as { window?: unknown; document?: unknown; navigator?: { product?: string } };
  return (g.window !== undefined && g.document !== undefined) || g.navigator?.product === "ReactNative";
}

export interface OtpClient {
  send(params: SendParams): Promise<SendResult>;
  verify(params: VerifyParams): Promise<VerifyResult>;
  resend(params: ResendParams): Promise<SendResult>;
}

/** Server-to-server client for `@otpkitjs/server`. */
export function createOtpClient(options: OtpClientOptions): OtpClient {
  if (inBrowserOrReactNative() && !options.dangerouslyAllowBrowser)
    throw new Error("@otpkitjs/client holds an API key and must run on a server. Call your own backend from browser or React Native apps.");
  if (!options.apiKey) throw new Error("apiKey is required");
  const base = options.baseUrl.replace(/\/+$/, "");
  const doFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  async function post<T>(path: string, body: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      const timedOut = controller.signal.aborted;
      throw new OtpClientError(0, timedOut ? "TIMEOUT" : "NETWORK", timedOut ? `request timed out after ${timeoutMs} ms` : "network error", undefined, err);
    } finally {
      clearTimeout(timer);
    }
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string; retryAfterSec?: number };
    if (!res.ok) {
      const retry = data.retryAfterSec ?? (Number(res.headers.get("retry-after")) || undefined);
      throw new OtpClientError(res.status, data.error ?? "HTTP_ERROR", data.message ?? `HTTP ${res.status}`, retry);
    }
    return data as T;
  }

  return {
    send: (params) => post<SendResult>("/v1/otp/send", params),
    verify: (params) => post<VerifyResult>("/v1/otp/verify", params),
    resend: (params) => post<SendResult>("/v1/otp/resend", params),
  };
}
