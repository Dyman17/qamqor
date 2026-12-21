import { ssDel, ssGet, ssSet } from '../storage';
import { shouldClearSession } from './session-guard';
import { observeServerDate } from './clock';
export { nowMs } from './clock';

// ---- DTOs (docs/architecture/api-contract.md section 2) ----
export type DataMode = 'REAL' | 'MANUAL' | 'AUTO';
export type Role = 'OWNER' | 'WORKER';
export type AnimalStatus = 'ok' | 'danger' | 'warning' | 'offline';
export type ConnState = 'ONLINE' | 'OFFLINE' | 'UNASSIGNED';
export type CollarControlMode = 'AUTO' | 'GPS_MANUAL' | 'MANUAL';
export type PositionSource = 'GPS' | 'MANUAL';
export interface UserDto { id: string; email: string; fullName: string; phone?: string }
export interface MembershipDto { farmId: string; farmName: string; role: Role }
export interface AuthResponse { token: string; user: UserDto; memberships: MembershipDto[] }
export interface FarmDto { id: string; name: string; description?: string; timezone: string; workerCanEditBoundaries: boolean; myRole: Role; dataMode?: DataMode }
export interface SignalLimitDto { level: 'SOUND' | 'VIBRATION' | 'IMPULSE'; dailyLimit: number | null; unlimited: boolean }
export type PulseThreatLevel = 'NORMAL' | 'ELEVATED' | 'CRITICAL' | 'LOW' | 'UNKNOWN';
export interface PulseThreatDto {
  level: PulseThreatLevel;
  score: number;
  labelRu: string;
  labelKk: string;
  labelEn: string;
  normalMin: number;
  normalMax: number;
  baseline: number;
  deltaPercent: number;
  source?: string;
  sourceNoteRu?: string;
  isAssumption?: boolean;
}

export interface AnimalDto {
  id: string; farmId: string; name: string; tag: string; species: 'CATTLE' | 'HORSE' | 'CAMEL' | 'SHEEP' | 'GOAT'; gender?: string; breed?: string;
  penId: string | null; collarId: string | null; lat: number | null; lng: number | null; accuracyM: number | null; lastSeenAt: string | null; status: AnimalStatus; isDemo?: boolean;
  lastHeartRate?: number | null; lastHeartRateAt?: string | null;
  pulseThreat?: PulseThreatDto | null;
  controlMode?: CollarControlMode | null;
  controlModeSince?: string | null;
  controlModeExpiresAt?: string | null;
  positionSource?: PositionSource;
  /** Client-side live ordering stamps (set by the stream, see live-order.ts); never sent by the server. */
  positionAt?: string | null; operatorAt?: string | null;
  /** link the collar last reported over; absent on an old server */
  transport?: 'WIFI' | 'LORA' | 'CELL' | null;
  /** last interval issued to the collar, seconds; null = unknown */
  expectedIntervalSec?: number | null;
}
export interface CollarDto {
  deviceId: string;
  code?: string | null;
  status: ConnState;
  animalId: string | null;
  animalName: string | null;
  signalRssi: number | null;
  firmwareVersion: string | null;
  lastSeenAt: string | null;
  isDemo?: boolean;
  controlMode?: CollarControlMode;
  controlModeSince?: string | null;
  controlModeExpiresAt?: string | null;
  positionSource?: PositionSource;
  /** true = the collar itself said it cannot follow the border precisely right now (fresh message); false = said it can; null / absent = unknown. Only `true` is ever shown. */
  protectionWeak?: boolean | null;
  /** start of the current weak period; not null only with protectionWeak = true */
  protectionWeakSince?: string | null;
  /** hardware v1 (absent on an old server): is the collar carrying the current fence? */
  geofenceSync?: GeofenceSyncDto;
  /** hardware v1: autonomous collar signals opted in (default false); absent on an old server */
  autonomousSignals?: boolean;
  /** link the collar last reported over (explicit); null = never heard; absent on an old server */
  transport?: 'WIFI' | 'LORA' | 'CELL' | null;
  expectedIntervalSec?: number | null;
  /** present only when the server has the battery flag on: volts, never a percentage (percent is always null) */
  battery?: { mv: number; measuredAt: string; source: 'WIFI' | 'LORA' | 'CELL'; percent: null } | null;
}
/** The collar refused the config version the server issues now (CONFIG_ACK status 1-4); an older server sends none. */
export type CfgRejectReason = 'CRC' | 'LENGTH' | 'GEOMETRY' | 'VERSION';
export interface CfgRejectionDto { version: number; reason: CfgRejectReason; at: string }
export type PendingReason = 'NEW_VERSION' | 'CONFIG_CHANGED' | 'NOT_BUILDABLE' | 'EXPIRED';
export interface GeofenceSyncDto { state: 'NO_FENCE' | 'NOT_PREPARED' | 'PENDING' | 'SYNCED'; configVersion: number | null; appliedVersion: number | null; appliedAt: string | null; removal?: 'PENDING' | 'CONFIRMED' | null; rejection?: CfgRejectionDto | null; serverOnly?: boolean; pendingReason?: PendingReason | null; validUntil?: string | null }
export interface GatewayDto {
  id: string; name: string; keyPrefix: string; status: 'ACTIVE' | 'REVOKED'; lat: number | null; lng: number | null; minIntervalSec: number;
  revokedAt: string | null; keyRotatedAt: string | null; createdAt: string;
  linkStatus: 'ONLINE' | 'OFFLINE' | 'NEVER_SEEN'; lastHeartbeatAt: string | null; firmwareVersion: string | null;
  backhaul: 'CELL' | 'WIFI' | 'ETHERNET' | 'UNKNOWN' | null; backhaulRssi: number | null; queueDepth: number | null; uptimeSec: number | null;
  collarsHeard: { deviceId: string; code: string; animalName: string | null; rssi: number | null; snr: number | null; lastHeardAt: string }[];
  unknownHeard: { code: string; lastHeardAt: string }[];
}
export type CommandState = 'QUEUED' | 'SENT' | 'EXECUTED' | 'EXPIRED' | 'REJECTED' | 'CANCELLED';
/** Why the collar refused a command (state REJECTED, terminal, not applied). */
export type CommandRejectReason = 'INVALID_ARGUMENT' | 'UNKNOWN_COMMAND' | 'EXPIRED';
export interface CommandDto { commandId: string; type?: string; state: CommandState; transport?: string; seq?: number; argument?: unknown; createdAt?: string; sentAt?: string | null; ackedAt?: string | null; rejectReason?: CommandRejectReason }
/** Does the shape fit a LoRa collar (server/src/geofences/collar-fit.ts: 3..64 points, a box of at most 1 degree per axis, no duplicates)? */
export interface CollarFitDto { fits: boolean; problems: { code: string; points?: number[]; edges?: number[] }[] }
export interface PenDto { id: string; farmId: string; name: string; color: string; polygon: { type: 'Polygon'; coordinates: number[][][] }; animalsCount: number; areaHa: number; isDemo?: boolean }
/** GET /geofences/:id, POST and PATCH answer with the pen plus the version to send back and the collar fit (absent on an old server). */
export interface PenDetailDto extends PenDto { animalIds?: string[]; editToken?: string; collarFit?: CollarFitDto }
export type AlertType = 'GEOFENCE_BREACH' | 'GEOFENCE_RETURN' | 'DEVICE_OFFLINE' | 'DEVICE_RESTORED' | 'SIGNAL_LIMIT_REACHED' | 'GPS_LOST'
  | 'GATEWAY_OFFLINE' | 'GATEWAY_RESTORED' | 'COLLAR_AUTONOMOUS' | 'CONFIG_STALE' | 'BATTERY_LOW' | 'PROTECTION_WEAK';
export interface AlertDto {
  id: string; type: AlertType; severity: 'INFO' | 'WARNING' | 'CRITICAL'; status: 'ACTIVE' | 'ACKNOWLEDGED' | 'RESOLVED';
  animalId: string | null; animalName: string | null; penName: string | null; message: string; lat: number | null; lng: number | null; createdAt: string; isRead: boolean; isDemo?: boolean;
  /** GATEWAY_* alerts: the base the alert is about (absent on an old server) */
  gatewayName?: string | null; gatewayLastSeenAt?: string | null;
}
export interface InvitationDto { id: string; email: string; status: 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED'; expiresAt: string }
export interface MembersResponse { members: { userId: string; email: string; fullName: string; role: Role }[]; invitations: InvitationDto[] }
export interface SignalsDto { day: string; sound: { used: number; limit: number | null }; vibration: { used: number; limit: number | null }; impulse: unknown }
export interface EventsDto { alerts: AlertDto[]; signals: SignalsDto }
/** source / timeReliable / backfill are additive: null or absent = unknown (an old row or an old server), never guessed. */
/** accuracyM 0 means unknown (the server answers `accuracy ?? 0`); isOutside and segmentId are sent since the first version, so they are optional only for a mock or an old server. */
export interface TrackDto { points: { lat: number; lng: number; at: string; accuracyM?: number; heartRate?: number | null; isOutside?: boolean; segmentId?: string | null; source?: 'GPS' | 'MANUAL' | 'DEMO' | null; timeReliable?: boolean | null; backfill?: boolean | null }[] }

/** Extra fields of an error body: a 409 fence save sends `reason` and `current`; a 503 sends `retryAfterSec`. */
export interface ApiErrorExtra { reason?: string; current?: unknown; retryAfterSec?: number }
export class ApiError extends Error {
  readonly reason?: string;
  readonly current?: unknown;
  readonly retryAfterSec?: number;
  constructor(readonly status: number, readonly code: string, message: string, extra: ApiErrorExtra = {}) { super(message); this.reason = extra.reason; this.current = extra.current; this.retryAfterSec = extra.retryAfterSec; }
  get network(): boolean { return this.code === 'NETWORK'; }
}

const BASE = '/api/v1';
const TOKEN_KEY = 'qamqor.token';
const FARM_KEY = 'qamqor.farm';

// JWT lives in memory and in sessionStorage (per tab, gone when the tab closes); never in localStorage.
let token: string | null = ssGet(TOKEN_KEY);
let farmId: string | null = ssGet(FARM_KEY);
const authListeners = new Set<() => void>();
const netListeners = new Set<(s: NetState) => void>();
const farmLostListeners = new Set<() => void>();

/** waking: a request failed or timed out while the browser is online (typically a Render free-tier cold start). */
export interface NetState { offline: boolean; server: boolean; waking: boolean; rateLimited: boolean; lastOk: number }
export const net: NetState = { offline: !navigator.onLine, server: false, waking: false, rateLimited: false, lastOk: Date.now() };
function setNet(p: Partial<NetState>): void {
  Object.assign(net, p);
  netListeners.forEach((l) => l(net));
}
export function onNet(cb: (s: NetState) => void): () => void { netListeners.add(cb); return () => netListeners.delete(cb); }
window.addEventListener('online', () => setNet({ offline: false }));
window.addEventListener('offline', () => setNet({ offline: true, waking: false }));

export const getToken = (): string | null => token;
export function setSession(t: string | null): void {
  token = t;
  if (t) ssSet(TOKEN_KEY, t); else { ssDel(TOKEN_KEY); ssDel(FARM_KEY); farmId = null; }
}
export const getFarmId = (): string | null => farmId;
export function setFarmId(id: string | null): void {
  farmId = id;
  if (id) ssSet(FARM_KEY, id); else ssDel(FARM_KEY);
}
export function onUnauthenticated(cb: () => void): () => void { authListeners.add(cb); return () => authListeners.delete(cb); }
/** A farm request answered 403 FORBIDDEN_FARM: the user is no longer a member of the selected farm. */
export function onFarmLost(cb: () => void): () => void { farmLostListeners.add(cb); return () => farmLostListeners.delete(cb); }

/** Same auth headers as request(); used by the SSE stream helper. */
export function authHeaders(): Record<string, string> {
  const h: Record<string, string> = {};
  if (token) h.Authorization = `Bearer ${token}`;
  if (farmId) h['x-farm-id'] = farmId;
  return h;
}

export const REQUEST_TIMEOUT_MS = 20000;
/** A request still pending after this long while online shows the "server is waking up" banner (cold start). */
export const WAKING_HINT_MS = 4000;
/** Requests that have raised the hint and are still pending; the hint is dropped when the last one aborts. */
let hintRaisers = 0;
/** Writes get longer: a cold-started server can need most of a minute to answer a login. */
export const WRITE_TIMEOUT_MS = 45000;

export interface Res<T> { data: T; next: string | null }

/** A sleeping free-tier server: while the app shows the waking hint, a GET that timed out or failed on the network is retried (2 more times).
 *  Writes are never repeated: they may already have been applied. */
export async function request<T>(method: string, path: string, body?: unknown, opts: { farm?: boolean; auth?: boolean; signal?: AbortSignal } = {}): Promise<Res<T>> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await requestOnce<T>(method, path, body, opts);
    } catch (e) {
      const retry = method === 'GET' && attempt < 2 && e instanceof ApiError && e.network && net.waking && !opts.signal?.aborted;
      if (!retry) throw e;
      await new Promise((r) => window.setTimeout(r, 1000));
      if (opts.signal?.aborted) throw e;
    }
  }
}

async function requestOnce<T>(method: string, path: string, body?: unknown, opts: { farm?: boolean; auth?: boolean; signal?: AbortSignal } = {}): Promise<Res<T>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const sentToken = opts.auth !== false ? token : null; // what this request is signed with: a 401 is judged against it
  if (sentToken) headers.Authorization = `Bearer ${sentToken}`;
  if (opts.farm !== false && farmId) headers['x-farm-id'] = farmId;
  // hard timeout so nothing hangs forever; the caller's own signal (if any) still aborts too
  const ctl = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => { timedOut = true; ctl.abort(); }, method === 'GET' || method === 'DELETE' ? REQUEST_TIMEOUT_MS : WRITE_TIMEOUT_MS);
  let raisedHint = false;
  const hintTimer = window.setTimeout(() => {
    if (!navigator.onLine) return;
    raisedHint = true; hintRaisers++;
    setNet({ waking: true });
  }, WAKING_HINT_MS);
  const onCallerAbort = () => ctl.abort();
  if (opts.signal) { if (opts.signal.aborted) ctl.abort(); else opts.signal.addEventListener('abort', onCallerAbort, { once: true }); }
  const done = () => {
    window.clearTimeout(timer); window.clearTimeout(hintTimer);
    opts.signal?.removeEventListener('abort', onCallerAbort);
    if (raisedHint) { raisedHint = false; hintRaisers--; }
  };
  let res: Response;
  let json: unknown = null;
  try {
    res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctl.signal, cache: 'no-store' });
    observeServerDate(res.headers.get('Date'), Date.now(), res.headers.get('Age'));
    if (res.ok) setNet({ server: false, waking: false, offline: false, rateLimited: false, lastOk: Date.now() });
    else setNet({ rateLimited: res.status === 429, server: res.status >= 500, waking: false });
    if (res.status !== 204) {
      try { json = await res.json(); } catch (e) {
        // an aborted read (timeout or caller) is a failure, not an empty body; only an empty / non-JSON body is tolerated
        if (ctl.signal.aborted || (e as Error).name === 'AbortError') throw e;
      }
    }
  } catch (e) {
    const hadHint = raisedHint;
    done();
    if ((e as Error).name === 'AbortError' && !timedOut) {
      // the caller gave up (navigation): nothing answered, so do not leave our own hint on screen
      if (hadHint && hintRaisers === 0) setNet({ waking: false });
      throw e;
    }
    const online = navigator.onLine;
    setNet({ offline: !online, server: false, waking: online });
    throw new ApiError(0, 'NETWORK', timedOut ? 'timeout' : 'network');
  }
  done();
  if (res.status === 204) return { data: undefined as T, next: null };
  if (!res.ok) {
    const j = (json ?? {}) as { code?: string; message?: string | string[]; reason?: unknown; current?: unknown; retryAfterSec?: unknown };
    const code = j.code ?? (res.status === 401 ? 'UNAUTHENTICATED' : res.status === 429 ? 'RATE_LIMITED' : res.status >= 500 ? 'SERVER' : 'ERROR');
    if (res.status === 401 && shouldClearSession(sentToken, token)) { setSession(null); authListeners.forEach((l) => l()); }
    if (res.status === 403 && code === 'FORBIDDEN_FARM' && opts.farm !== false && farmId) farmLostListeners.forEach((l) => l());
    throw new ApiError(res.status, code, Array.isArray(j.message) ? j.message.join(', ') : (j.message ?? code), {
      reason: typeof j.reason === 'string' ? j.reason : undefined,
      current: j.current,
      retryAfterSec: typeof j.retryAfterSec === 'number' ? j.retryAfterSec : undefined,
    });
  }
  return { data: json as T, next: res.headers.get('X-Next-Cursor') };
}

export const get = <T>(p: string, o?: { farm?: boolean; signal?: AbortSignal }): Promise<T> =>
  request<T>('GET', p, undefined, o).then((r) => {
    if (r.data && typeof r.data === 'object' && !Array.isArray(r.data) && Array.isArray((r.data as { data?: unknown }).data)) {
      return (r.data as unknown as { data: T }).data;
    }
    return r.data;
  });
export const post = <T>(p: string, b?: unknown, o?: { farm?: boolean; auth?: boolean }) => request<T>('POST', p, b ?? {}, o).then((r) => r.data);
export const patch = <T>(p: string, b: unknown) => request<T>('PATCH', p, b).then((r) => r.data);
export const put = <T>(p: string, b: unknown) => request<T>('PUT', p, b).then((r) => r.data);
export const del = (p: string) => request<void>('DELETE', p).then(() => undefined);

// ---- collar registration by the 8-digit device code (docs/architecture/device-code-protocol.md) ----
export const DEVICE_CODE_RE = /^[0-9]{8}$/;
/** The only place that registers a collar: POST /devices { code, animalId? }. The code is the device identity; no secret is returned. */
export const registerCollarByCode = (code: string, animalId?: string) =>
  post<{ collar: CollarDto }>('/devices', animalId ? { code, animalId } : { code });

// ---- demo modes (docs/architecture/api-contract.md, server/src/simulation) ----
export type SimSpeed = 1 | 2 | 5 | 10;
export type SimEvent = 'BREACH' | 'ESCAPE' | 'RETURN' | 'GPS_LOST' | 'COLLAR_OFFLINE' | 'COLLAR_ONLINE';
export interface SimulationDto { dataMode: DataMode; running: boolean; speed: number; herd: number; until: string | null; demo: { animals: number; alerts: number }; enabled: boolean }
export interface CollarResponseDto { zone: string; inFence: boolean | null; distanceToBorderMeters: number | null; sound: boolean; vibrate: boolean; toneFrequencyHz: number; suppressedBy: 'SIGNAL_LIMIT' | null }
export const simApi = {
  get: (farm: string) => get<SimulationDto>(`/farms/${farm}/simulation`),
  setMode: (farm: string, mode: DataMode) => put<SimulationDto>(`/farms/${farm}/data-mode`, { mode }),
  start: (farm: string, p: { speed?: SimSpeed; herd?: number; hours?: number }) => post<SimulationDto>(`/farms/${farm}/simulation/start`, p),
  stop: (farm: string) => post<SimulationDto>(`/farms/${farm}/simulation/stop`),
  reset: (farm: string) => post<SimulationDto>(`/farms/${farm}/simulation/reset`),
  setSpeed: (farm: string, speed: SimSpeed) => patch<SimulationDto>(`/farms/${farm}/simulation`, { speed }),
  addAnimal: (farm: string, p: { name?: string; species?: AnimalDto['species'] }) => post<AnimalDto>(`/farms/${farm}/simulate/animals`, p),
  telemetry: (farm: string, p: { animalId: string; lat: number; lng: number; accuracyM?: number; speedKmh?: number }) => post<CollarResponseDto>(`/farms/${farm}/simulate/telemetry`, p),
  event: (farm: string, p: { animalId: string; event: SimEvent }) => post<CollarResponseDto | { ok: true }>(`/farms/${farm}/simulate/events`, p),
};

// ---- collar control modes (docs/architecture/api-contract.md) ----
export const collarControlApi = {
  setMode: async (deviceId: string, mode: CollarControlMode): Promise<CollarDto> => {
    // server returns the CollarDto directly; tolerate a { collar } wrapper too
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await patch<any>(`/devices/${encodeURIComponent(deviceId)}/control-mode`, { mode });
    return (r && r.collar) ? r.collar : r;
  },
  setManualPosition: (deviceId: string, lat: number, lng: number) =>
    put<{
      deviceId: string;
      controlMode: CollarControlMode;
      positionSource: PositionSource;
      position: { latitude: number; longitude: number; at: string };
      zone: string;
      inFence: boolean | null;
      distanceToBorderMeters: number | null;
    }>(`/devices/${encodeURIComponent(deviceId)}/manual-position`, { latitude: lat, longitude: lng }),
};

// ---- hardware v1: bases (gateways) and LoRa commands (docs/architecture/api-contract.md 4a, 4b) ----
/** null = this server has no /gateways route (old server): the whole feature stays hidden. Remembered per page load so an old server sees one 404, not one per screen. */
let gatewaysSupported: boolean | null = null;
export const gatewaysKnownMissing = (): boolean => gatewaysSupported === false;
export async function listGateways(): Promise<GatewayDto[] | null> {
  if (gatewaysSupported === false) return null;
  try {
    const list = await get<GatewayDto[]>('/gateways');
    gatewaysSupported = true;
    return Array.isArray(list) ? list : null;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 405)) { gatewaysSupported = false; return null; }
    throw e;
  }
}
export const gatewayApi = {
  create: (b: { name: string }) => post<{ gateway: GatewayDto; key: string }>('/gateways', b),
  rename: (id: string, name: string) => patch<GatewayDto>(`/gateways/${encodeURIComponent(id)}`, { name }),
  rotate: (id: string) => post<{ gateway: GatewayDto; key: string }>(`/gateways/${encodeURIComponent(id)}/rotate-key`),
  revoke: (id: string) => del(`/gateways/${encodeURIComponent(id)}`),
};
export const commandApi = {
  setPoll: (deviceId: string, seconds: number) => post<{ commandId: string; seq?: number; state: CommandState; ttlSec?: number | null; expectedDeliveryBy?: string | null }>(`/devices/${encodeURIComponent(deviceId)}/commands`, { type: 'SET_POLL_SECONDS', seconds }),
  get: (deviceId: string, commandId: string) => get<CommandDto>(`/devices/${encodeURIComponent(deviceId)}/commands/${encodeURIComponent(commandId)}`),
  setAutonomous: (deviceId: string, enabled: boolean) => patch<CollarDto>(`/devices/${encodeURIComponent(deviceId)}/autonomous-signals`, { enabled }),
};
