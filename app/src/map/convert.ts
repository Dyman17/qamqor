// API records -> the neutral map records. Pure; the texts (demo mark, status word) come in as functions so no i18n is imported.
import { positionConfidence } from './confidence.ts';
import type { MapAnimal, MapFence, MapStatus } from './types.ts';

interface AnimalLike {
  id: string;
  name: string;
  status: string;
  lat: number | null;
  lng: number | null;
  collarId: string | null;
  lastSeenAt: string | null;
  expectedIntervalSec?: number | null;
  isDemo: boolean;
}
interface PenLike {
  id: string;
  name: string;
  isDemo: boolean;
  polygon?: { coordinates?: number[][][] } | null;
}

const STATUSES: readonly string[] = ['ok', 'warning', 'danger', 'offline'];

export function toMapAnimals(list: readonly AnimalLike[], now: number, text: { label: (a: AnimalLike) => string; a11y: (a: AnimalLike, confidence: MapAnimal['confidence']) => string }): MapAnimal[] {
  return list.map((a) => {
    const confidence = positionConfidence(a, now);
    return {
      id: a.id,
      label: text.label(a),
      // a status this version does not know is drawn as "offline" (never as "ok")
      status: (STATUSES.includes(a.status) ? a.status : 'offline') as MapStatus,
      lat: a.lat,
      lng: a.lng,
      confidence,
      a11y: text.a11y(a, confidence),
    };
  });
}

/** a fence whose vertices are not all [lng, lat] number pairs keeps an EMPTY ring: the GeoJSON step skips and counts it (never throws) */
export function toMapFences(list: readonly PenLike[], label: (p: PenLike) => string): MapFence[] {
  return list.map((p) => {
    const raw = p?.polygon?.coordinates?.[0];
    const ring: MapFence['ring'] = [];
    let bad = !Array.isArray(raw);
    if (Array.isArray(raw)) {
      for (const c of raw) {
        // GeoJSON order is [lng, lat]; a null vertex or a non-array becomes a NaN vertex, which the validator rejects
        if (Array.isArray(c) && typeof c[0] === 'number' && typeof c[1] === 'number') ring.push({ lng: c[0], lat: c[1] });
        else ring.push({ lng: Number.NaN, lat: Number.NaN });
      }
    }
    return { id: p.id, label: label(p), ring: bad ? [] : ring };
  });
}
