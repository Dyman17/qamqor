// The state of the map BACKGROUND (style + tiles), separate from the animals and fences, which are local data.
// Missing tiles are never presented as missing animals: the surface keeps drawing the data and the screen says
// "map background is unavailable". Pure: events in, state out.
import type { BaseMapState } from './types.ts';

export type BaseEvent = 'start' | 'loaded' | 'failed' | 'timeout' | 'retry';

export function baseMapNext(s: BaseMapState, e: BaseEvent): BaseMapState {
  switch (e) {
    case 'start':
    case 'retry':
      return 'loading';
    case 'loaded':
      return 'ready'; // also recovers a late style after a timeout
    case 'failed':
    case 'timeout':
      return s === 'ready' ? 'ready' : 'unavailable'; // a map that already shows its background is not downgraded by a late event
  }
}

/** how long the style may take before the screen says so (a cold, slow network); it can still recover */
export const BASE_TIMEOUT_MS = 20000;

/** The style: the public OpenFreeMap Positron, or a plain background (no network) when it is unavailable.
 *  Nothing about the farm is in the URL: no token, name or id. */
export const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
export const GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
/** the plain style used when the real one cannot load; the colour is a theme token passed in, not a literal here */
export const fallbackStyle = (background: string) => ({
  version: 8 as const,
  glyphs: GLYPHS_URL, // labels still try the fonts; a failure only loses the names, not the shapes
  sources: {},
  layers: [{ id: 'plain-background', type: 'background' as const, paint: { 'background-color': background } }],
});
