/**
 * Startup environment validation (no external deps).
 * Throws with a readable message when the configuration is unsafe or incomplete.
 */
export const KNOWN_WEAK_SECRETS = [
  'qamqor_jwt_dev_super_secret_change_in_production_2026',
  'qamqor_jwt_secret_dev_key_2026_kz',
  'qamqor_esp32_device_shared_key_2026',
  'CHANGE_ME',
  'changeme',
  'secret',
];

export const MIN_JWT_SECRET_LENGTH = 32;

export function validateEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const errors: string[] = [];

  if (!env.DATABASE_URL) errors.push('DATABASE_URL is required');

  const jwt = env.JWT_SECRET;
  if (!jwt) {
    errors.push('JWT_SECRET is required');
  } else {
    if (jwt.length < MIN_JWT_SECRET_LENGTH) {
      errors.push(`JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters`);
    }
    if (KNOWN_WEAK_SECRETS.some((w) => jwt.includes(w))) {
      errors.push('JWT_SECRET must not be a known example or fallback value');
    }
  }

  if (env.NODE_ENV === 'production' && !env.CORS_ORIGINS) {
    errors.push('CORS_ORIGINS is required in production');
  }

  for (const key of ['NORMAL_PING_INTERVAL_SEC', 'EMERGENCY_PING_INTERVAL_SEC', 'TELEMETRY_MAX_AGE_SEC', 'TELEMETRY_MAX_FUTURE_SEC', 'OFFLINE_AFTER_MISSED_PINGS', 'OFFLINE_CHECK_INTERVAL_SEC', 'SIM_TICK_SEC', 'SIM_DEMO_OFFLINE_SEC', 'UNCLAIMED_PING_INTERVAL_SEC', 'CONTROL_MODE_TTL_MIN', 'PORT', 'LORA_LIVE_MAX_SEC', 'CELL_MIN_PING_INTERVAL_SEC', 'GATEWAY_HEARTBEAT_INTERVAL_SEC', 'GATEWAY_OFFLINE_AFTER_MISSED', 'BATTERY_LOW_MV', 'GATEWAY_UNKNOWN_HEARD_TTL_SEC', 'GATEWAY_SUPPRESS_MAX_SEC', 'WIFI_ZONE_PING_INTERVAL_SEC', 'WIFI_NEAR_BORDER_BUDGET_PER_MIN', 'WIFI_PRIORITY_BUDGET_PER_MIN', 'PUSH_INSTALLATION_TTL_DAYS']) {
    const v = env[key];
    if (v !== undefined && v !== '' && !(Number.isInteger(Number(v)) && Number(v) > 0)) {
      errors.push(`${key} must be a positive integer`);
    }
  }

  // Non-negative: 0 switches the linger / cooldown / storage throttle off.
  for (const key of ['LIVE_LINGER_SEC', 'SIGNAL_COOLDOWN_SEC', 'TELEMETRY_STORE_MIN_SEC', 'ESCALATION_RESET_SEC', 'WIFI_SIGNAL_REPEAT_RED_SEC', 'WIFI_SIGNAL_REPEAT_YELLOW_ORANGE_SEC']) {
    const v = env[key];
    if (v !== undefined && v !== '' && !(Number.isInteger(Number(v)) && Number(v) >= 0)) {
      errors.push(`${key} must be a non-negative integer`);
    }
  }

  const live = env.LIVE_PING_INTERVAL_SEC;
  if (live !== undefined && live !== '' && !(Number.isInteger(Number(live)) && Number(live) >= 1 && Number(live) <= 60)) {
    errors.push('LIVE_PING_INTERVAL_SEC must be an integer between 1 and 60');
  }

  for (const key of ['COLLAR_BATTERY_ENABLED', 'COLLAR_GEOFENCE_BY_CODE']) {
    const v = env[key];
    if (v !== undefined && v !== '' && v !== 'true' && v !== 'false') errors.push(`${key} must be "true" or "false"`);
  }

  // LoRa cadence never goes under 60 s (lora-protocol.md): a smaller value is a configuration error, not clamped silently.
  for (const key of ['LORA_NORMAL_PING_INTERVAL_SEC', 'LORA_LIVE_PING_INTERVAL_SEC', 'LORA_ALERT_PING_INTERVAL_SEC']) {
    const v = env[key];
    if (v !== undefined && v !== '' && !(Number.isInteger(Number(v)) && Number(v) >= 60)) {
      errors.push(`${key} must be an integer >= 60 (LoRa interval floor)`);
    }
  }

  const retention = env.TELEMETRY_RETENTION_DAYS;
  if (retention !== undefined && retention !== '') {
    const n = Number(retention);
    if (!(Number.isInteger(n) && (n === 0 || (n >= 30 && n <= 3650)))) {
      errors.push('TELEMETRY_RETENTION_DAYS must be 0 (off) or an integer between 30 and 3650');
    }
  }

  const hops = env.TRUST_PROXY_HOPS;
  if (hops !== undefined && hops !== '' && !(Number.isInteger(Number(hops)) && Number(hops) >= 0)) {
    errors.push('TRUST_PROXY_HOPS must be a non-negative integer');
  }

  if (errors.length) {
    throw new Error(`Invalid environment configuration:\n - ${errors.join('\n - ')}`);
  }
  return env;
}
