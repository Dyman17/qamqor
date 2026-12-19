import Constants from 'expo-constants';
import {
  Animal,
  Collar,
  Gateway,
  AlertItem,
  AlertStats,
  AuthResponse,
  FarmDto,
  GeofencePen,
  SimulationDto,
  CollarResponseDto,
  SimEvent,
  DataMode,
  MembershipDto,
  UserDto,
  TrackPoint,
} from '../types';
import { ApiError, HttpCore, type ApiRequestInit } from './http';
import { MAX_PAGES, loadAllPages, pagePath, type PageResult } from './paging';

// Base URL: EXPO_PUBLIC_API_URL, else app.json extra.apiUrl, else the deployed server.
export const API_BASE_URL = (
  process.env.EXPO_PUBLIC_API_URL ||
  (Constants.expoConfig?.extra?.apiUrl as string | undefined) ||
  'https://qamqor-api.onrender.com/api/v1'
).replace(/\/+$/, '');

export { ApiError };

export { errorText, errorTx } from './errors';

/** Collar code: exactly 8 digits (docs/architecture/device-code-protocol.md). */
export const COLLAR_CODE_RE = /^[0-9]{8}$/;

class QamqorApiClient {
  private core = new HttpCore(API_BASE_URL, (url, init) => fetch(url, init));

  setAuthToken(token: string | null) {
    this.core.setAuthToken(token);
  }
  setFarmId(id: string | null) {
    this.core.setFarmId(id);
  }
  setUnauthorizedHandler(fn: (() => void) | null) {
    this.core.setUnauthorizedHandler(fn);
  }
  setFarmRevokedHandler(fn: (() => void) | null) {
    this.core.setFarmRevokedHandler(fn);
  }
  /** changes whenever the signed-in user changes; compare before applying a late auth-dependent answer */
  authGeneration() {
    return this.core.authGeneration();
  }

  private async request<T>(path: string, options: ApiRequestInit = {}): Promise<T> {
    return (await this.core.requestFull<T>(path, options)).data;
  }

  private requestFull<T>(path: string, options: ApiRequestInit = {}) {
    return this.core.requestFull<T>(path, options);
  }

  /** GET one page of a cursor-paged list: the next cursor comes in the X-Next-Cursor header (CORS-exposed by the server). */
  private async requestPage<T>(path: string): Promise<PageResult<T>> {
    const r = await this.requestFull<T[]>(path);
    return { data: r.data ?? [], next: r.headers.get('x-next-cursor') };
  }
  /** All pages of a paged list (deduplicated by id). `truncated` is true when the page cap cut the list. */
  private async loadAll<T extends { id: string }>(base: string, maxPages = MAX_PAGES) {
    const r = await loadAllPages<T>((cursor) => this.requestPage<T>(pagePath(base, cursor)), maxPages);
    if (r.truncated && __DEV__) console.warn(`[qamqor] ${base}: list truncated at ${r.items.length} rows`);
    return r;
  }

  // --- auth ---
  login(email: string, password: string, signal?: AbortSignal) {
    return this.request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
      signal,
    });
  }
  register(input: { email: string; password: string; fullName: string; farmName?: string }, signal?: AbortSignal) {
    return this.request<AuthResponse>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
    });
  }
  /** POST /auth/logout-all: every other device is signed out; this one gets a new token (same shape as login) */
  logoutAll(keepInstallationId?: string) {
    return this.request<AuthResponse>('/auth/logout-all', { method: 'POST', ...(keepInstallationId ? { body: JSON.stringify({ keepInstallationId }) } : {}) });
  }
  me() {
    // the first check after a start may meet a sleeping server: it is given up to a minute
    return this.request<{ user: UserDto; memberships: MembershipDto[] }>('/auth/me', { timeoutMs: 60_000 });
  }

  // --- farm ---
  getFarm(id: string) {
    return this.request<FarmDto>(`/farms/${id}`);
  }
  setWorkerCanEditBoundaries(id: string, value: boolean) {
    return this.request<FarmDto>(`/farms/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ workerCanEditBoundaries: value }),
    });
  }

  // --- data ---
  /** The whole herd: every page of GET /animals (100 per page). */
  async getAnimals() {
    return (await this.loadAll<Animal>('/animals')).items;
  }
  /** POST /animals (W). Returns the created animal. */
  createAnimal(input: { name: string; tag: string; species: Animal['species']; breed?: string; penId?: string }) {
    return this.request<Animal>('/animals', { method: 'POST', body: JSON.stringify(input) });
  }
  /** POST /animals/steer (boundary-edit right): reassigns the animals to the pen; offline ones are listed in skippedOffline. */
  steerAnimals(animalIds: string[], targetPenId: string) {
    return this.request<{ updated: number; skippedOffline: string[] }>('/animals/steer', {
      method: 'POST',
      body: JSON.stringify({ animalIds, targetPenId }),
    });
  }
  getAnimal(id: string) {
    return this.request<Animal>(`/animals/${id}`);
  }
  /** GET /animals/:id/track: the LAST `limit` (1-500) points in the window, ascending. The origin fields of a point are absent on an older server. */
  async getTrack(id: string, q: { from: string; to?: string; limit: number }): Promise<TrackPoint[]> {
    const qs = `?from=${encodeURIComponent(q.from)}${q.to ? `&to=${encodeURIComponent(q.to)}` : ''}&limit=${q.limit}`;
    const r = await this.request<{ points?: TrackPoint[] }>(`/animals/${encodeURIComponent(id)}/track${qs}`);
    return Array.isArray(r?.points) ? r.points : [];
  }
  getCollars() {
    return this.request<Collar[]>('/devices');
  }
  /** Bases (hardware v1), read-only. null = this server has no /gateways route (old server): show nothing. Asked once per run when missing. */
  async getGateways(): Promise<Gateway[] | null> {
    if (this.gatewaysMissing) return null;
    try {
      const list = await this.request<Gateway[]>('/gateways');
      return Array.isArray(list) ? list : null;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) { this.gatewaysMissing = true; return null; }
      throw e;
    }
  }
  private gatewaysMissing = false;
  getGeofences() {
    return this.request<GeofencePen[]>('/geofences');
  }
  /** One pen with its editToken and animalIds (the version the editor begins from). */
  getGeofence(id: string) {
    return this.request<GeofencePen>(`/geofences/${encodeURIComponent(id)}`);
  }
  /** A request that may hang: cut after `ms`, which the editor reads as "no answer" (TimeoutError). */
  private withTimeout(ms: number): { signal: AbortSignal; done: () => void } {
    const c = new AbortController();
    const id = setTimeout(() => c.abort(), ms);
    return { signal: c.signal, done: () => clearTimeout(id) };
  }
  private async timed<T>(path: string, init: RequestInit): Promise<T> {
    const t = this.withTimeout(20000);
    try {
      return await this.request<T>(path, { ...init, signal: t.signal });
    } catch (e) {
      if ((e as { name?: string } | null)?.name === 'AbortError') {
        const err = new Error('timeout');
        err.name = 'TimeoutError';
        throw err;
      }
      throw e;
    } finally {
      t.done();
    }
  }
  /** POST /geofences (boundary-edit right). The same operationId repeated returns the same pen. */
  createGeofence(body: { name: string; polygon: unknown; operationId: string }) {
    return this.timed<GeofencePen>('/geofences', { method: 'POST', body: JSON.stringify(body) });
  }
  /** PATCH /geofences/:id: 409 EDIT_CONFLICT (ApiError.body.current) when the editToken is stale. */
  updateGeofence(id: string, body: { polygon: unknown; editToken?: string; operationId: string }) {
    return this.timed<GeofencePen>(`/geofences/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });
  }
  /** DELETE /geofences/:id (owner only), 204. */
  deleteGeofence(id: string) {
    return this.request<void>(`/geofences/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
  /** One alert of this farm (after a tap on a notification): 404 = not found or another farm's, the answer is the same. */
  getAlert(id: string) {
    return this.request<AlertItem>(`/alerts/${encodeURIComponent(id)}`);
  }
  /** PUT /push/installations/:id: the installation of this phone. A server without the routes answers 404/405. */
  putPushInstallation(id: string, body: { token: string; locale: 'ru' | 'kk'; consent: boolean }) {
    return this.request<{ id: string; farmId: string; locale: string; consent: boolean; expiresAt: string; available: boolean }>(`/push/installations/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) });
  }
  /** DELETE /push/installations/:id: always 204. */
  deletePushInstallation(id: string) {
    return this.request<void>(`/push/installations/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
  /** GET /push/status: {available}; null = this server has no /push routes (an older one). */
  async getPushStatus(): Promise<{ available: boolean } | null> {
    try {
      return await this.request<{ available: boolean }>('/push/status');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return null;
      throw e;
    }
  }
  /** One page (100) of alerts, newest first; `next` is the opaque cursor of the older page, null at the very end of the log. */
  getAlertsPage(cursor: string | null): Promise<PageResult<AlertItem>> {
    return this.requestPage<AlertItem>(pagePath('/alerts', cursor));
  }
  getAlertStats() {
    return this.request<AlertStats>('/alerts/stats');
  }
  setAlertStatus(id: string, status: 'ACKNOWLEDGED' | 'RESOLVED') {
    return this.request<AlertItem>(`/alerts/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  }

  /** Queues a test signal; the collar picks it up on its next ping (202 {commandId}). */
  testSignal(deviceId: string, signal: 'SOUND' | 'SPEAKER' | 'VIBRATION') {
    return this.request<{ commandId: string }>(`/devices/${encodeURIComponent(deviceId)}/test-signal`, {
      method: 'POST',
      body: JSON.stringify({ signal }),
    });
  }

  /** Collar registration by its 8-digit code (owner only): POST /devices {code}. No secret is returned. */
  registerCollarByCode(code: string) {
    return this.request<{ collar: Collar }>('/devices', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  }

  // --- demo modes (docs/architecture/api-contract.md, "Режимы данных") ---
  getSimulation(farmId: string) {
    return this.request<SimulationDto>(`/farms/${farmId}/simulation`);
  }
  setDataMode(farmId: string, mode: DataMode) {
    return this.request<SimulationDto>(`/farms/${farmId}/data-mode`, { method: 'PUT', body: JSON.stringify({ mode }) });
  }
  startSimulation(farmId: string, p: { speed?: 1 | 2 | 5 | 10; herd?: number; hours?: number } = {}) {
    return this.request<SimulationDto>(`/farms/${farmId}/simulation/start`, { method: 'POST', body: JSON.stringify(p) });
  }
  stopSimulation(farmId: string) {
    return this.request<SimulationDto>(`/farms/${farmId}/simulation/stop`, { method: 'POST' });
  }
  resetSimulation(farmId: string) {
    return this.request<SimulationDto>(`/farms/${farmId}/simulation/reset`, { method: 'POST' });
  }
  setSimulationSpeed(farmId: string, speed: 1 | 2 | 5 | 10) {
    return this.request<SimulationDto>(`/farms/${farmId}/simulation`, { method: 'PATCH', body: JSON.stringify({ speed }) });
  }
  simAddAnimal(farmId: string) {
    return this.request<Animal>(`/farms/${farmId}/simulate/animals`, { method: 'POST', body: JSON.stringify({}) });
  }
  simTelemetry(farmId: string, p: { animalId: string; lat: number; lng: number }) {
    return this.request<CollarResponseDto>(`/farms/${farmId}/simulate/telemetry`, { method: 'POST', body: JSON.stringify(p) });
  }
  simEvent(farmId: string, animalId: string, event: SimEvent) {
    return this.request<CollarResponseDto | { ok: true }>(`/farms/${farmId}/simulate/events`, {
      method: 'POST',
      body: JSON.stringify({ animalId, event }),
    });
  }

  /** Bind / unbind a collar (null = unbind). PATCH /devices/:deviceId {animalId}. */
  assignCollar(deviceId: string, animalId: string | null) {
    return this.request<Collar>(`/devices/${encodeURIComponent(deviceId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ animalId }),
    });
  }
}

export const api = new QamqorApiClient();
