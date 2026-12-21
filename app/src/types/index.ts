// DTOs of docs/architecture/api-contract.md (server is the source of truth).

export type Role = 'OWNER' | 'WORKER';
export type AnimalStatus = 'ok' | 'danger' | 'warning' | 'offline';
export type DataMode = 'REAL' | 'MANUAL' | 'AUTO';
export type CollarControlMode = 'AUTO' | 'GPS_MANUAL' | 'MANUAL';
export type PositionSource = 'GPS' | 'MANUAL';
export type ConnState = 'ONLINE' | 'OFFLINE' | 'UNASSIGNED';

/** The collar refused the config version the server issues now (CONFIG_ACK status 1-4); older servers send none. No screen uses it yet. */
export type CfgRejectReason = 'CRC' | 'LENGTH' | 'GEOMETRY' | 'VERSION';
export interface CfgRejection { version: number; reason: CfgRejectReason; at: string }
/** State of a radio command (GET /devices/:id/commands/:id); REJECTED = the collar refused it, terminal, not applied. No screen uses it yet. */
export type CommandState = 'QUEUED' | 'SENT' | 'EXECUTED' | 'EXPIRED' | 'REJECTED';
export type CommandRejectReason = 'INVALID_ARGUMENT' | 'UNKNOWN_COMMAND' | 'EXPIRED';

/** Delivery of the pen border to a collar. `pendingReason` and `validUntil` (stage 7c) are ALWAYS present on a new server and ABSENT on the one deployed earlier:
 *  without them SYNCED only means "the version number matches", which proves nothing about the current shape (docs/architecture/api-contract.md). */
export interface GeofenceSync {
  state: 'NO_FENCE' | 'NOT_PREPARED' | 'PENDING' | 'SYNCED';
  configVersion: number | null;
  appliedVersion: number | null;
  appliedAt: string | null;
  removal?: 'PENDING' | 'CONFIRMED' | null;
  rejection?: CfgRejection | null;
  serverOnly?: boolean;
  pendingReason?: 'NEW_VERSION' | 'CONFIG_CHANGED' | 'NOT_BUILDABLE' | 'EXPIRED' | null;
  validUntil?: string | null;
}

/** One point of GET /animals/:id/track. The last four fields are additive: an older server omits them, a row written before the migration has them all null. */
export interface TrackPoint {
  lat: number;
  lng: number;
  accuracyM: number | null;
  at: string;
  isOutside: boolean;
  source?: 'GPS' | 'MANUAL' | 'DEMO' | null;
  timeReliable?: boolean | null;
  backfill?: boolean | null;
  segmentId?: string | null;
}

export interface UserDto {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
}

export interface MembershipDto {
  farmId: string;
  farmName: string;
  role: Role;
}

export interface AuthResponse {
  token: string;
  user: UserDto;
  memberships: MembershipDto[];
}

export interface FarmDto {
  id: string;
  name: string;
  description: string | null;
  timezone: string;
  workerCanEditBoundaries: boolean;
  myRole: Role;
  dataMode: DataMode;
}

export interface Animal {
  id: string;
  farmId: string;
  name: string;
  tag: string;
  species: 'CATTLE' | 'HORSE' | 'CAMEL' | 'SHEEP' | 'GOAT';
  gender: 'MALE' | 'FEMALE' | 'UNKNOWN';
  breed: string | null;
  birthDate: string | null;
  photoUrl: string | null;
  penId: string | null;
  collarId: string | null;
  lat: number | null;
  lng: number | null;
  accuracyM: number | null;
  lastSeenAt: string | null;
  lastHeartRate?: number | null;
  lastHeartRateAt?: string | null;
  pulseThreat?: {
    level: 'NORMAL' | 'ELEVATED' | 'CRITICAL' | 'LOW' | 'UNKNOWN';
    score: number;
    labelRu: string;
    labelKk: string;
    labelEn: string;
    normalMin: number;
    normalMax: number;
    baseline: number;
    deltaPercent: number;
    source: string;
    sourceNoteRu: string;
    isAssumption: boolean;
  } | null;
  status: AnimalStatus;
  isDemo: boolean;
  /** null = the animal has no collar */
  controlMode: CollarControlMode | null;
  positionSource: PositionSource;
  controlModeSince: string | null;
  controlModeExpiresAt: string | null;
  /** link the collar last reported over; absent on an old server */
  transport?: 'WIFI' | 'LORA' | 'CELL' | null;
  /** last interval issued to the collar, seconds; null = unknown */
  expectedIntervalSec?: number | null;
}

export interface Collar {
  deviceId: string;
  status: ConnState;
  animalId: string | null;
  animalName: string | null;
  signalRssi: number | null;
  firmwareVersion: string | null;
  lastSeenAt: string | null;
  code: string | null;
  isDemo: boolean;
  controlMode: CollarControlMode;
  positionSource: PositionSource;
  controlModeSince: string | null;
  controlModeExpiresAt: string | null;
  /** hardware v1: absent on an old server */
  geofenceSync?: GeofenceSync;
  autonomousSignals?: boolean;
  transport?: 'WIFI' | 'LORA' | 'CELL' | null;
  expectedIntervalSec?: number | null;
  /** Battery voltage in mV. The API does not return it today (the server stores it only when COLLAR_BATTERY_ENABLED): shown only when a real number arrives, never as a percentage. */
  batteryMv?: number | null;
  /** Voltage with the time of the SAMPLE and the channel it came by; null = no sample. `percent` is always null: no discharge curve, never shown as a percentage. Optional: an older server omits it. */
  battery?: { mv: number; measuredAt: string; source: 'WIFI' | 'LORA' | 'CELL'; percent: null } | null;
  /** true = the collar reported that it cannot watch the border exactly now (fresh report); false = it can; null = unknown. Optional: an older server omits it (shown as nothing). */
  protectionWeak?: boolean | null;
  /** start of the current weak period; not null only while protectionWeak is true */
  protectionWeakSince?: string | null;
}

export interface Gateway {
  id: string;
  name: string;
  keyPrefix: string;
  status: 'ACTIVE' | 'REVOKED';
  linkStatus: 'ONLINE' | 'OFFLINE' | 'NEVER_SEEN';
  lastHeartbeatAt: string | null;
  firmwareVersion: string | null;
  backhaul: 'CELL' | 'WIFI' | 'ETHERNET' | 'UNKNOWN' | null;
  backhaulRssi: number | null;
  queueDepth: number | null;
  collarsHeard: { deviceId: string; code: string; animalName: string | null; rssi: number | null; snr: number | null; lastHeardAt: string }[];
  unknownHeard: { code: string; lastHeardAt: string }[];
  /** the base's own place and uptime: returned by GET /gateways (GatewayDto), null when not set */
  lat?: number | null;
  lng?: number | null;
  uptimeSec?: number | null;
}

export interface GeoJSONPolygon {
  type: 'Polygon';
  coordinates: number[][][]; // [lng, lat]
}

export interface GeofencePen {
  id: string;
  farmId: string;
  name: string;
  color: string;
  polygon: GeoJSONPolygon;
  animalsCount: number;
  areaHa: number;
  isDemo: boolean;
  /** only GET /geofences/:id (and a 409 `current`); absent in the list and on an old server */
  editToken?: string | null;
  animalIds?: string[];
}

export type AlertType =
  | 'GEOFENCE_BREACH'
  | 'GEOFENCE_RETURN'
  | 'DEVICE_OFFLINE'
  | 'DEVICE_RESTORED'
  | 'SIGNAL_LIMIT_REACHED'
  | 'GPS_LOST'
  | 'GATEWAY_OFFLINE'
  | 'GATEWAY_RESTORED'
  | 'COLLAR_AUTONOMOUS'
  | 'CONFIG_STALE'
  | 'BATTERY_LOW'
  | 'PROTECTION_WEAK';

export interface AlertItem {
  id: string;
  type: AlertType;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  status: 'ACTIVE' | 'ACKNOWLEDGED' | 'RESOLVED';
  animalId: string | null;
  animalName: string | null;
  penName: string | null;
  /** Base alerts: the base name and its last heartbeat. Optional: the server adds them later; an older server omits them. */
  gatewayName?: string | null;
  gatewayLastSeenAt?: string | null;
  message: string;
  lat: number | null;
  lng: number | null;
  createdAt: string;
  isRead: boolean;
  isDemo: boolean;
}

export interface AlertStats {
  activeTotal: number;
  activeBreaches: number;
  offline: number;
}

export interface SimulationDto {
  dataMode: DataMode;
  running: boolean;
  speed: 1 | 2 | 5 | 10;
  herd: number;
  until: string | null;
  demo: { animals: number; alerts: number };
  enabled: boolean;
}

export interface CollarResponseDto {
  zone: 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'ESCAPE' | 'UNKNOWN';
  inFence: boolean | null;
  distanceToBorderMeters: number | null;
  sound: boolean;
  vibrate: boolean;
  toneFrequencyHz: number;
  suppressedBy: 'SIGNAL_LIMIT' | null;
}

export type SimEvent = 'BREACH' | 'ESCAPE' | 'RETURN' | 'GPS_LOST' | 'COLLAR_OFFLINE' | 'COLLAR_ONLINE';
