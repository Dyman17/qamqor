// Top padding of a screen: who owns the status-bar inset?
// Without the demo banner each screen owns it. With the banner, the banner already pads itself by the inset, so a screen adds only the gap.
import type { DataMode } from '../types';

export const demoBannerShown = (ready: boolean, dataMode: DataMode): boolean => ready && dataMode !== 'REAL';

export const topPadding = (insetTop: number, bannerShown: boolean, gap: number): number => (bannerShown ? 0 : Math.max(0, insetTop)) + gap;
