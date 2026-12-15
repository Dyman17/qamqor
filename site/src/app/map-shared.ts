// Shared by the map screen (/app) and the zone editor: one base style and one lazy MapLibre loader (the same chunk, loaded once).
export const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';

export const cssVar = (n: string): string => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

let loading: Promise<typeof import('maplibre-gl')> | null = null;
/** Loads MapLibre (code, worker and CSS) on first use; later calls share the result. A failed load can be retried. */
export function loadMapLibre(): Promise<typeof import('maplibre-gl')> {
  if (!loading) {
    loading = Promise.all([import('maplibre-gl'), import('maplibre-gl/dist/maplibre-gl-worker.mjs?url'), import('maplibre-gl/dist/maplibre-gl.css')])
      .then(([mod, worker]) => { mod.setWorkerUrl(worker.default); return mod; })
      .catch((e) => { loading = null; throw e; });
  }
  return loading;
}
