// The platform-neutral contract between MapScreen (logic) and a map surface (drawing). Nothing here names MapLibre or SVG.
import type { Ref } from 'react';
import type { TrackModel } from '../track/segments.ts';

export type MapStatus = 'ok' | 'warning' | 'danger' | 'offline';
/** how far a position can be trusted: fresh = a collar reported inside its window; stale = it has gone quiet; unconfirmed = no collar or never reported */
export type Confidence = 'fresh' | 'stale' | 'unconfirmed';

export interface MapAnimal {
  id: string;
  /** the name as drawn (a demo animal already carries its demo mark) */
  label: string;
  status: MapStatus;
  lat: number | null;
  lng: number | null;
  confidence: Confidence;
  /** the screen-reader name of the marker */
  a11y: string;
}

export interface MapFence {
  id: string;
  label: string;
  /** the outer ring in [lat, lng] objects; closed or not */
  ring: { lat: number; lng: number }[];
}

export interface MapInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type BaseMapState = 'loading' | 'ready' | 'unavailable';

export interface MapSurfaceHandle {
  /** fit the herd and the fences into the visible area again */
  showHerd(): void;
  zoomBy(delta: number): void;
  /** try the map background again after it was unavailable */
  retryBase(): void;
}

export interface MapSurfaceProps {
  animals: MapAnimal[];
  fences: MapFence[];
  selectedId: string | null;
  /** parts of the surface that other things cover (top bar, sheet, safe areas): the camera keeps the herd out of them */
  insets: MapInsets;
  /** changes when what is shown belongs to something else (account, farm): the first fit runs again */
  scopeKey: string;
  /** an explicit "place here" mode for one demo animal: the next tap on the empty map is a placement */
  placing: string | null;
  /** markers that may be dragged to a new place (SVG surface); a drop is reported through onPlace */
  draggableIds: ReadonlySet<string>;
  /** the view is fixed to the fences (pilot: markers must not jump after a drop) */
  fixedView: boolean;
  onSelectAnimal: (id: string | null) => void;
  /** a validated, finite, in-range coordinate for an animal; MapScreen still checks placeAllowed */
  onPlace: (animalId: string, lat: number, lng: number) => void | Promise<unknown>;
  onBaseState: (s: BaseMapState) => void;
  /** false while the drawing area is too small to place anything (SVG surface) */
  onUsable: (usable: boolean) => void;
  /** what this surface can do: zoom buttons make sense only with a real camera */
  onCapabilities: (c: { zoom: boolean; tiles: boolean }) => void;
  /** the number of records that could not be drawn (bad coordinates), for an honest note */
  onSkipped: (n: { animals: number; fences: number }) => void;
  labels: { zoomIn: string; zoomOut: string; showHerd: string; surface: string; attribution: string };
  /** the track of one animal, drawn under the markers (the track screen); the camera then fits the track too */
  track?: TrackModel | null;
  /** a tap on a pen (and on no animal): its id. Optional: a surface without it ignores pen taps */
  onSelectFence?: (id: string) => void;
  ref?: Ref<MapSurfaceHandle>;
}
