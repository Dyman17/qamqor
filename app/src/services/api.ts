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
} from '../types';
import { MAX_PAGES, loadAllPages, pagePath, type PageResult } from './paging';

// Base URL: EXPO_PUBLIC_API_URL, else app.json extra.apiUrl, else the deployed server.
export const API_BASE_URL = (
  process.env.EXPO_PUBLIC_API_URL ||
  (Constants.expoConfig?.extra?.apiUrl as string | undefined) ||
  'https://qamqor-api.onrender.com/api/v1'
).replace(/\/+$/, '');

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const CODE_MESSAGES: Record<string, string> = {
  UNAUTHENTICATED: 'Неверный email или пароль, либо сессия истекла',
  FORBIDDEN_ROLE: 'Недостаточно прав для этого действия',
  FORBIDDEN_FARM: 'Нет доступа к этой ферме',
  NOT_FOUND: 'Не найдено',
  CONFLICT: 'Конфликт: такая запись уже существует',
  RATE_LIMITED: 'Слишком много запросов, попробуйте позже',
  VALIDATION: 'Проверьте введённые данные',
};

/** Human-readable Russian text for any error thrown by the API layer. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) return CODE_MESSAGES[e.code] || e.message;
  return 'Нет связи с сервером. Проверьте интернет и повторите.';
}

/** Collar code: exactly 8 digits (docs/architecture/device-code-protocol.md). */
export const COLLAR_CODE_RE = /^[0-9]{8}$/;

class QamqorApiClient {
  private token: string | null = null;
  private farmId: string | null = null;
  private onUnauthorized: (() => void) | null = null;

  setAuthToken(token: string | null) {
    this.token = token;
  }
  setFarmId(id: string | null) {
    this.farmId = id;
  }
  setUnauthorizedHandler(fn: (() => void) | null) {
    this.onUnauthorized = fn;
  }

  private async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    return (await this.requestFull<T>(path, options)).data;
  }

  private async requestFull<T>(path: string, options: RequestInit = {}): Promise<{ data: T; headers: Headers }> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };
    if (this.token) headers['Authorization'] = `Bearer ${this.token}`;
    if (this.farmId) headers['x-farm-id'] = this.farmId;

    const response = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });

    if (!response.ok) {
      let code = 'HTTP_' + response.status;
      let message = response.statusText || 'Ошибка сервера';
      try {
        const body = await response.json();
        if (body?.code) code = String(body.code);
        if (body?.message) message = Array.isArray(body.message) ? body.message.join('; ') : String(body.message);
      } catch {
        /* non-JSON error body */
      }
      if (response.status === 401 && this.token) {
        this.onUnauthorized?.();
      }
      throw new ApiError(response.status, code, message);
    }
    if (response.status === 204) return { data: undefined as T, headers: response.headers };
    const text = await response.text();
    return { data: (text ? JSON.parse(text) : undefined) as T, headers: response.headers };
  }

  /** GET one page of a cursor-paged list: the next cursor comes in the X-Next-Cursor header (CORS-exposed by the server). */
  private async requestPage<T>(path: string): Promise<PageResult<T>> {
    const r = await this.requestFull<T[]>(path);
    return { data: r.data ?? [], next: r.headers.get('x-next-cursor') };
  }
  /** All pages of a paged list (deduplicated by id). `truncated` is true when the page cap cut the list. */
  private async loadAll<T extends { id: string }>(base: string, maxPages = MAX_PAGES) {
    const r = await loadAllPages<T>((cursor) => this.requestPage<T>(pagePath(base, cursor)), maxPages);
    if (r.truncated) console.warn(`[qamqor] ${base}: list truncated at ${r.items.length} rows`);
    return r;
  }

  // --- auth ---
  login(email: string, password: string) {
    return this.request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  }
  register(input: { email: string; password: string; fullName: string; farmName?: string }) {
    return this.request<AuthResponse>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }
  me() {
    return this.request<{ user: UserDto; memberships: MembershipDto[] }>('/auth/me');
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
  testSignal(deviceId: string, signal: 'SOUND' | 'SPEAKER' | 'BUZZER' | 'VIBRATION') {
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

/** "5 мин назад" computed locally from an ISO time. */
export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return 'нет данных';
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 1) return 'только что';
  if (min < 60) return `${min} мин назад`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} ч назад`;
  return `${Math.floor(h / 24)} дн назад`;
}
