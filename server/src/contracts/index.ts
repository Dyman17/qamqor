import {
  AnimalSpecies,
  AnimalGender,
  DeviceStatus,
  AlertStatus,
  AlertType,
  AlertSeverity,
  FarmRole,
} from '../shared';

// ==========================================
// 1. VIRTUAL FENCING & STEERING CONSTRAINTS (V2)
// ==========================================

export enum Zone {
  GREEN = 'GREEN',
  YELLOW = 'YELLOW',
  ORANGE = 'ORANGE',
  RED = 'RED',
  ESCAPE = 'ESCAPE',
  UNKNOWN = 'UNKNOWN',
}

export const VirtualFenceZone = Zone;
export type VirtualFenceZone = Zone;

// The impulse (shock) is not part of the API: it is never requested, returned or described here
// until hardware and a veterinary opinion are approved.

// ==========================================
// 2. ESP32 DEVICE INGESTION CONTRACT
// Endpoint: POST /api/v1/device/telemetry
// ==========================================

export interface DeviceTelemetryRequestDto {
  /** 8-digit device code (^[0-9]{8}$); may also be sent in the X-Device-Code header. */
  code?: string;
  /** Legacy public collar id; optional, ignored: the code identifies the device. */
  deviceId?: string;
  /** ISO 8601; accepted when not older than 10 min and not later than +2 min (configurable). */
  timestamp?: string;
  /** latitude, longitude and accuracy go together; omit all three when there is no GPS fix. */
  latitude?: number;
  longitude?: number;
  accuracy?: number;
  signal?: number;
  speedKmh?: number;
  hdop?: number;
  satellites?: number;
  /** Pulse, BPM (20..250); null or absent = no sensor contact. */
  heartRate?: number | null;

  // ---- hardware-v1 (branch hardware-v1, not in production). All optional; LoRa-link fields need a gateway key. ----
  /** Default WIFI. LORA is accepted only with a valid gateway key (otherwise 400). */
  transport?: 'WIFI' | 'LORA' | 'CELL';
  /** dBm measured by the base, -150..0. `signal` keeps its -130..0 range. */
  rssi?: number;
  snr?: number;
  /** uint16; with bootId the dedupe key. */
  seq?: number;
  /** uint32. */
  bootId?: number;
  /** 0..86400: the server derives timestamp = receivedAt - ageSec (timestamp wins when both are sent). */
  ageSec?: number;
  /** Queued sample (window 24 h): no signals, lastSeenAt never moves back. */
  backfill?: boolean;
  /** Wi-Fi collar: the previous automatic cue was DISCARDED by the collar's gate (the animal moved since the submitted position). This sample asks for the cue again, at once (no cooldown, the repeat clock is forgotten). */
  cueRetry?: boolean;
  /** 2500..4500; accepted only while COLLAR_BATTERY_ENABLED=true. */
  batteryMv?: number;
  activity?: number;
  motionState?: 'LYING' | 'STANDING' | 'WALKING' | 'RUNNING';
  /** Board/air temperature, not body temperature. */
  temperatureC?: number;
  /** Config version the collar runs (0 = none). */
  cfgVersion?: number;
  autonomous?: boolean;
  /** Gateway only. true = the collar cannot track the fence closely right now (e.g. daily GPS budget spent). Live packets drive the state; queued ones are history. */
  protectionWeak?: boolean;
  /** Gateway only. A signal was given (or, in shadow mode, would have been given) since the last acknowledged packet. History only. */
  signalled?: boolean;
  events?: TelemetryEventDto[];
  /** cmdSeq (uint32) of the radio command the collar executed. Gateway only; EXECUTED only through this. */
  ackCmd?: number;
  /** lora-safety: CMD_ACK status of `ackCmd`: 0 applied (default), 1 invalid argument, 2 unknown command, 3 expired / untrusted time. Needs `ackCmd`. */
  ackCmdStatus?: 0 | 1 | 2 | 3;
  /** lora-safety: the config version the collar was offered (also a clear), with `ackCfgStatus` (only as a pair). 1..4294967295. */
  ackCfg?: number;
  /** lora-safety: CONFIG_ACK status: 0 applied, 1 CRC, 2 length, 3 geometry, 4 version. */
  ackCfgStatus?: 0 | 1 | 2 | 3 | 4;
}

export interface TelemetryEventDto {
  type: 'SIGNAL' | 'ZONE';
  level?: 'SOUND' | 'VIBRATION';
  zone?: 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'ESCAPE' | 'UNKNOWN';
  /** Seconds before the packet's reference time. */
  ageSec: number;
}

export interface DeviceTelemetryResponseDto {
  success: boolean;
  /** Farm data mode for the collar: REAL, PILOT (owner-driven demo) or AUTO (server demo). */
  mode?: 'REAL' | 'PILOT' | 'AUTO';
  /** The request's device code, echoed. The firmware discards a response whose code differs. */
  code?: string;
  serverTime: string;
  nextInterval: number;
  configVersion: number;
  /**
   * Wi-Fi: a TEST_* command (delivered directly). LoRa (hardware-v1): the oldest outstanding radio command of the
   * collar, `type: 'SET_POLL_SECONDS'` with `seq` (cmdSeq), `argument` (seconds) and `expiresAt`; handing it to the base
   * makes it SENT, only the collar's `ackCmd` makes it EXECUTED.
   */
  command?: {
    id: string;
    type: 'TEST_SOUND' | 'TEST_SPEAKER' | 'TEST_BUZZER' | 'TEST_VIBRATION' | 'SET_POLL_SECONDS';
    seq?: number;
    argument?: number;
    expiresAt?: string;
  };
  /** null = boundary not set / invalid or unreliable fix (zone UNKNOWN). */
  inFence: boolean | null;
  zone: Zone | 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'ESCAPE' | 'UNKNOWN';
  distanceToBorderMeters: number | null;
  toneFrequencyHz: number;
  vibrate: boolean;
  vibrateDurationMs: number;
  sound: boolean;
  /** Set when a daily signal limit suppressed a signal. */
  suppressedBy?: 'SIGNAL_LIMIT' | null;
  warningMessage?: string;
  /** Control mode of the collar (AUTO when absent). MANUAL = no automatic zone signals, GPS_MANUAL = the operator's point is used. */
  controlMode?: 'AUTO' | 'GPS_MANUAL' | 'MANUAL';
  /**
   * Wi-Fi / legacy collar only, optional (an old firmware ignores it): present ONLY on a near-border reply (YELLOW, ORANGE, RED) whose cadence
   * the server stretched above WIFI_ZONE_PING_INTERVAL_SEC because many collars of the farm are near the border (shared-IP budget).
   * A collar that keeps its own protective timer must not run it faster than this.
   */
  nearBorderIntervalSec?: number;
  /**
   * Wi-Fi / legacy collar only, optional: sent together with nearBorderIntervalSec. How seldom ONE collar may send a breach-related event (it could
   * have crossed the border) AHEAD of its paced send: the farm's priority share (WIFI_PRIORITY_BUDGET_PER_MIN, 40 of the 200 per minute).
   */
  nearBorderPriorityIntervalSec?: number;
  /**
   * Wi-Fi / legacy collar only, optional: 2 = this server applies the repeat policy (first cue immediate on a worse rank, a repeat after 60 s
   * uninterrupted in RED / 300 s in YELLOW and ORANGE) and the farm pacing. A collar WITHOUT this flag (old server) keeps its old timer-only cadence.
   */
  wifiPolicyVersion?: number;
  /**
   * Wi-Fi / legacy collar only, optional, on a YELLOW / ORANGE / RED reply to a fresh fix: how far (metres, any direction) the animal may move from the
   * SUBMITTED position before the cue policy would change (distance to the nearest zone line, including the ESCAPE line). A collar that has moved
   * further than this when the reply arrives must not actuate the cue. Without it (an old server) the collar uses a local rule.
   */
  cueSlackM?: number;
  /** Optional, RED replies only: the receiver speed (km/h) at which the zone would be ESCAPE (silent). A collar running faster must not actuate the cue. */
  cueEscapeKmh?: number;
  /**
   * Wi-Fi / legacy collar only, optional: present for a packet with a real fix. false = the packet was received but its position was NOT
   * accepted (stale: older than the animal's current position); the collar must not treat it as a success. A retry of an already accepted
   * packet is true.
   */
  positionAccepted?: boolean;
  /**
   * hardware-v1 (branch hardware-v1): only present when the request used a new field (transport, seq, rssi,
   * cfgVersion, ...); a plain legacy ping gets exactly the old body (configVersion 1, no `cfg`).
   * `version` is the per-device monotonic uint32 config version (also `configVersion` then); `stale` only when the
   * request carried `cfgVersion`.
   */
  cfg?: { version: number; hasFence: boolean; cleared?: boolean; stale?: boolean };
}

// ==========================================
// 2b. COLLAR CONTROL MODES
// PATCH /api/v1/devices/:id/control-mode, PUT /api/v1/devices/:id/manual-position
// ==========================================

export interface SetControlModeRequestDto {
  mode: 'AUTO' | 'GPS_MANUAL' | 'MANUAL';
}

export interface ManualPositionRequestDto {
  latitude: number;
  longitude: number;
}

export interface ManualPositionResponseDto {
  deviceId: string;
  controlMode: 'GPS_MANUAL';
  positionSource: 'MANUAL';
  position: { latitude: number; longitude: number; at: string };
  zone: 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'ESCAPE' | 'UNKNOWN';
  inFence: boolean | null;
  distanceToBorderMeters: number | null;
}

// ==========================================
// 3. AUTHENTICATION & USERS
// ==========================================

export interface RegisterUserDto {
  email: string;
  password: string;
  fullName: string;
  phone?: string;
  farmName?: string;
}

export interface LoginDto {
  email: string;
  password: string;
}

export interface AuthResponseDto {
  token: string;
  user: {
    id: string;
    email: string;
    fullName: string;
    farmId?: string;
  };
}

// ==========================================
// 4. ANIMALS
// ==========================================

export interface CreateAnimalDto {
  name: string;
  tagNumber: string;
  species: AnimalSpecies;
  gender?: AnimalGender;
  birthDate?: string;
  breed?: string;
  notes?: string;
  deviceId?: string;
}

export interface AnimalResponseDto {
  id: string;
  farmId: string;
  name: string;
  tagNumber: string;
  species: AnimalSpecies;
  gender: AnimalGender;
  breed?: string;
  deviceId?: string;
  lastLatitude?: number;
  lastLongitude?: number;
  lastSeenAt?: string;
  isOutsideGeofence: boolean;
}

// ==========================================
// 5. GEOFENCES (PASTURES)
// ==========================================

export interface CreateGeofenceDto {
  name: string;
  description?: string;
  color?: string;
  polygon: {
    type: 'Polygon';
    coordinates: number[][][];
  };
}

export interface GeofenceResponseDto {
  id: string;
  farmId: string;
  name: string;
  description?: string;
  color: string;
  polygon: any;
  animalsCount?: number;
}

// ==========================================
// 6. ALERTS
// ==========================================

export interface AlertResponseDto {
  id: string;
  farmId: string;
  animalId?: string;
  animalName?: string;
  deviceId?: string;
  type: AlertType;
  severity: AlertSeverity;
  status: AlertStatus;
  message: string;
  latitude?: number;
  longitude?: number;
  createdAt: string;
}

