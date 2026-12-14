// Top padding of a screen: who owns the status-bar inset?
// Without the demo banner each screen owns it. With the banner, the banner already pads itself by the inset, so a screen adds only the gap.
import type { Banner } from './farmMode';

export const demoBannerShown = (ready: boolean, banner: Banner | null): boolean => ready && banner !== null;

export const topPadding = (insetTop: number, bannerShown: boolean, gap: number): number => (bannerShown ? 0 : Math.max(0, insetTop)) + gap;
