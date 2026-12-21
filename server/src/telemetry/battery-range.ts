/** The accepted range of a reported cell voltage (also the DTO limits). Anything else is not a measurement. */
export const BATTERY_MV_MIN = 2500;
export const BATTERY_MV_MAX = 4500;
export const isValidBatteryMv = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= BATTERY_MV_MIN && v <= BATTERY_MV_MAX;

/** THE condition under which `batteryMv` is an accepted telemetry field. The telemetry service and GET /gateway/config both use it, so they cannot disagree. */
export const isVoltageFieldEnabled = (raw: unknown): boolean => raw === 'true';

/**
 * Optional telemetry fields this server accepts from a base (GET /gateway/config `capabilities`). A field missing here would be a 400 and
 * the packet would be lost, so a base sends only what is listed. `batteryMv` is listed only while COLLAR_BATTERY_ENABLED makes it acceptable.
 */
export const gatewayCapabilities = (voltageEnabled: boolean): string[] => ['protectionWeak', 'signalled', ...(voltageEnabled ? ['batteryMv'] : [])];
