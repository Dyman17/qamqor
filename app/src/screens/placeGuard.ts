// May a map placement (a demo telemetry ping) still be sent? Checked at the moment of the call, against the CURRENT state:
// a drop or a tap can outlive the animal, the farm, the mode or the role it started under.
export interface PlaceLive {
  farmId: string | null;
  isOwner: boolean;
  /** the confirmed mode; null while not confirmed */
  dataMode: 'REAL' | 'MANUAL' | 'AUTO' | null;
  animals: { id: string; isDemo: boolean }[] | null;
}

export function placeAllowed(live: PlaceLive, animalId: string, startedFarmId: string | null): boolean {
  if (!live.farmId || live.farmId !== startedFarmId) return false;
  if (!live.isOwner || live.dataMode !== 'MANUAL') return false;
  const a = live.animals?.find((x) => x.id === animalId);
  return !!a && a.isDemo;
}
