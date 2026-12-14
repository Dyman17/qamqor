// Top padding of a screen: who owns the status-bar inset?
// Without the demo banner each screen owns it. With the banner, the banner already pads itself by the inset, so a screen adds only the gap.
import type { Banner } from './farmMode';

// the session-level notices (sign-in not stored) also show before a farm is chosen; the mode banners only exist for a ready session
export const demoBannerShown = (_ready: boolean, banner: Banner | null): boolean => banner !== null;

export const topPadding = (insetTop: number, bannerShown: boolean, gap: number): number => (bannerShown ? 0 : Math.max(0, insetTop)) + gap;
