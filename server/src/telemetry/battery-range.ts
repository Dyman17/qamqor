/** The accepted range of a reported cell voltage (also the DTO limits). Anything else is not a measurement. */
export const BATTERY_MV_MIN = 2500;
export const BATTERY_MV_MAX = 4500;
export const isValidBatteryMv = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= BATTERY_MV_MIN && v <= BATTERY_MV_MAX;
