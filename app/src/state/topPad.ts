// Top padding of a screen: who owns the status-bar inset?
// Without the demo banner each screen owns it. With the banner, the banner already pads itself by the inset, so a screen adds only the gap.
import type { Banner } from './farmMode';
import type { SaveIssue } from './sessionCore';

// The shell shows two independent notices: the mode one (demo / not confirmed) and the storage one (sign-in not stored). The notice
// bar owns the status-bar inset while either is visible; the bar is one container, so there is a single owner of the inset.
// the third one: the phone's clock is wrong (services/serverClock)
export const noticeShown = (banner: Banner | null, saveIssue: SaveIssue, clockWrong = false): boolean => banner !== null || saveIssue !== null || clockWrong;

export const topPadding = (insetTop: number, bannerShown: boolean, gap: number): number => (bannerShown ? 0 : Math.max(0, insetTop)) + gap;
