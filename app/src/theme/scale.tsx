import React, { createContext, useContext, useMemo } from 'react';
import { PixelRatio, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usableWidth } from '../navigation/layout';
import { makeScaleWith, Scale } from './scaleCore';
import {
  colors,
  radius as radiusBase,
  sizes as sizesBase,
  spacing as spacingBase,
  toTextStyle,
  typePhone,
  typeTablet,
  TextStyleToken,
  TypeRole,
} from './tokens';

export type { Scale } from './scaleCore';

/** makeScale(w) -> { s, fs, lh, slop, hit, hairline: 1, compact, ... } (brief 5.5). */
export function makeScale(w: number): Scale {
  return makeScaleWith(w, (n) => PixelRatio.roundToNearestPixel(n));
}

export interface Theme {
  scale: Scale;
  colors: typeof colors;
  /** scaled space / radius / control sizes (design px * s) */
  spacing: Record<keyof typeof spacingBase, number>;
  radius: Record<keyof typeof radiusBase, number>;
  sizes: Record<keyof typeof sizesBase, number>;
  typography: Record<TypeRole, TextStyleToken> & { tabular: { fontVariant: 'tabular-nums'[] } };
  /** scale any design px value (icons, marker diameters, one-off sizes) */
  sz: Scale['sz'];
  fs: Scale['fs'];
  lh: Scale['lh'];
  /** DO NOT use for tappable controls: it reaches into neighbours. Give the control a real minimum size (sizes.touch) instead. */
  hit: Scale['hit'];
  hairline: 1;
  /** compact (limit) mode: w < 337.5 */
  compact: boolean;
}

function scaleRecord<K extends string>(
  rec: Record<K, number>,
  sz: (n: number) => number,
): Record<K, number> {
  const out = {} as Record<K, number>;
  (Object.keys(rec) as K[]).forEach((k) => {
    // the pill radius is a sentinel, not a size
    out[k] = rec[k] >= 9999 ? rec[k] : sz(rec[k]);
  });
  return out;
}

export function makeTheme(w: number): Theme {
  const scale = makeScale(w);
  const specs = scale.tablet ? typeTablet : typePhone;
  const typo = { tabular: { fontVariant: ['tabular-nums' as const] } } as Theme['typography'];
  (Object.keys(specs) as TypeRole[]).forEach((role) => {
    typo[role] = toTextStyle(role, specs[role], scale.fs, scale.lh);
  });
  const sp = scaleRecord(spacingBase, scale.sz);
  // compact (brief 5.5.3): screen margins and block padding 16 -> 12, horizontal gaps 12 -> 8
  if (scale.compact) {
    sp.lg = scale.sz(12);
    sp.md = scale.sz(8);
  }
  // the touch size is a real 48 dp, never shrunk with the phone scale
  const sizes = scaleRecord(sizesBase, scale.sz);
  // every control that can be tapped is at least 48 real dp in both directions (no hitSlop reaching into neighbours)
  for (const k of ['touch', 'fab', 'btnSm', 'btnCompact'] as const) sizes[k] = Math.max(48, sizes[k]);
  return {
    scale,
    colors,
    spacing: sp,
    radius: scaleRecord(radiusBase, scale.sz),
    sizes,
    typography: typo,
    sz: scale.sz,
    fs: scale.fs,
    lh: scale.lh,
    hit: scale.hit,
    hairline: 1,
    compact: scale.compact,
  };
}

const ThemeContext = createContext<Theme | null>(null);

/** Provides the theme for the USABLE width (window minus left/right insets, the same number the layout uses); recomputes on
 *  rotation / split-screen. */
export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { width } = useWindowDimensions();
  const { left, right } = useSafeAreaInsets();
  const usable = usableWidth(width, { left, right });
  const theme = useMemo(() => makeTheme(Math.round(usable * 100) / 100), [usable]);
  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
};

export function useTheme(): Theme {
  const t = useContext(ThemeContext);
  if (!t) throw new Error('useTheme must be used inside <ThemeProvider>');
  return t;
}

export function useScale(): Scale {
  return useTheme().scale;
}
