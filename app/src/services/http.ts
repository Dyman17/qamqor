// The transport of the API client, without any React Native or Expo import so node --test can run the real code.
// One auth generation: every change of the token (sign-in, sign-out, restore) starts a new one. A request remembers the
// generation it was sent in; a 401 answering it signs out only when that generation is still the current one.

export class ApiError extends Error {
  status: number;
  code: string;
  /** the parsed JSON body of the error answer (a 409 carries `reason` and `current`), when there was one */
  body?: unknown;
  constructor(status: number, code: string, message: string, body?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

import { serverClock, serverNow, type ServerClock } from './serverClock.ts';

/** the server's time by the phone's clock plus the smoothed difference measured from the Date header of every answer */
export { serverNow };

/** RequestInit plus a timeout of this one request (login, register and the first session check wait up to a minute for a sleeping server) */
export type ApiRequestInit = RequestInit & { timeoutMs?: number };

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** a request that has not answered in this long is dropped: a hung connection must not hold a screen (and the poller) forever */
export const REQUEST_TIMEOUT_MS = 25_000;

export class HttpCore {
  private token: string | null = null;
  private farmId: string | null = null;
  private gen = 0;
  private onUnauthorized: (() => void) | null = null;
  private onFarmRevoked: (() => void) | null = null;

  private baseUrl: string;
  private fetchFn: FetchFn;
  private timeoutMs: number;
  private clock: ServerClock;
  constructor(baseUrl: string, fetchFn: FetchFn, timeoutMs = REQUEST_TIMEOUT_MS, clock: ServerClock = serverClock) {
    this.timeoutMs = timeoutMs;
    this.clock = clock;
    this.baseUrl = baseUrl;
    this.fetchFn = fetchFn;
  }

  setAuthToken(token: string | null) {
    this.token = token;
    this.gen++;
  }
  setFarmId(id: string | null) {
    this.farmId = id;
  }
  setUnauthorizedHandler(fn: (() => void) | null) {
    this.onUnauthorized = fn;
  }
  /** called when the server answers 403 FORBIDDEN_FARM (the user is no longer a member of the farm) to a request of the CURRENT user.
   *  FORBIDDEN_ROLE (a button the role may not press) and any other or unknown 403 code do NOT call it. */
  setFarmRevokedHandler(fn: (() => void) | null) {
    this.onFarmRevoked = fn;
  }
  /** changes whenever the signed-in user changes; compare before applying a late auth-dependent answer */
  authGeneration(): number {
    return this.gen;
  }

  async requestFull<T>(path: string, rawOptions: ApiRequestInit = {}): Promise<{ data: T; headers: Headers }> {
    const { timeoutMs, ...options } = rawOptions;
    const sentGen = this.gen;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };
    if (this.token) headers['Authorization'] = `Bearer ${this.token}`;
    if (this.farmId) headers['x-farm-id'] = this.farmId;
    const sentWithToken = !!this.token;

    // the default timeout; a caller that brings its own signal owns the cancelling
    const own = options.signal != null;
    const ctl = own ? null : new AbortController();
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs ?? this.timeoutMs) : null;
    try {
      return await this.send<T>(path, own ? { ...options, headers } : { ...options, headers, signal: ctl!.signal }, sentGen, sentWithToken);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async send<T>(path: string, init: RequestInit, sentGen: number, sentWithToken: boolean): Promise<{ data: T; headers: Headers }> {
    const sentAt = Date.now();
    const response = await this.fetchFn(`${this.baseUrl}${path}`, init);
    this.clock.observe(response.headers?.get?.('date'), sentAt, Date.now());

    if (!response.ok) {
      let code = 'HTTP_' + response.status;
      let message = response.statusText || 'Server error';
      let parsed: unknown;
      try {
        const body = await response.json();
        parsed = body;
        if (body?.code) code = String(body.code);
        if (body?.message) message = Array.isArray(body.message) ? body.message.join('; ') : String(body.message);
      } catch {
        /* non-JSON error body */
      }
      // an answer to a request of an earlier user must not sign out the current one
      if (response.status === 401 && sentWithToken && sentGen === this.gen) {
        this.onUnauthorized?.();
      }
      if (response.status === 403 && code === 'FORBIDDEN_FARM' && sentWithToken && sentGen === this.gen) {
        this.onFarmRevoked?.();
      }
      throw new ApiError(response.status, code, message, parsed);
    }
    if (response.status === 204) return { data: undefined as T, headers: response.headers };
    const text = await response.text();
    return { data: (text ? JSON.parse(text) : undefined) as T, headers: response.headers };
  }
}
