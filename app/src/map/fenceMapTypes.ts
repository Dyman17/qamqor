import type { FenceCanvasProps } from './FenceCanvas';
import type { Pt } from '../fence/geometry';

export interface FenceMapHandle {
  zoomBy(delta: number): void;
  /** fit the points of `fitPoints` again */
  fit(): void;
}

export interface FenceMapProps extends Omit<FenceCanvasProps, 'cam'> {
  /** what the camera holds when it fits: the draft, the border on the server, the animals */
  fitPoints: Pt[];
  /** a change of this value fits again (the first fit runs once the size is known) */
  fitKey: string;
  fallbackCenter: Pt;
  /** the margin of a fit, px (default 56; the small review map uses less) */
  fitPad?: number;
  /** the coordinate under the crosshair (the middle of the map), after every move of the camera */
  onCenter: (p: Pt) => void;
  /** a tap on the empty map (no point ever starts from it) */
  onClear: () => void;
  surfaceLabel: string;
  /** a change of the size of the map, so a pen's own screen can place controls */
  onBaseState?: (s: 'loading' | 'ready' | 'unavailable') => void;
}
