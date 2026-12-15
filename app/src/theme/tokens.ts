/**
 * Qamqor design tokens, design v5 (docs/frontend/design-v5/fable/system.md, "Material 3 logic, Meta restraint").
 * Values mirror mockups/tokens.css of that folder. Colours come from its OKLCH ramps (scripts/palette.mjs).
 *
 * Sizes are dp. The phone does not shrink them any more (theme/scaleCore.ts: s is always 1): a 360 wide phone gets the same
 * 16 dp margins and 56 dp buttons as a 393 one. Screens read the theme from `useTheme()` (./scale.tsx); the static exports
 * below are the same numbers.
 *
 * Font: Roboto, the Android system font. No font files in the app, no `fontFamily` (system.md section 2).
 */

export const colors = {
  // Surfaces. White screens and lists; one step darker for the search field, a selected row and a neutral banner.
  surface0: '#FFFFFF',
  surface1: '#F3F4F3', // --surface-dim
  surface2: '#FFFFFF',
  surface2White: '#FFFFFF',
  tonalPressed: '#E7E9E7', // --surface-high: tonal button, disabled button, skeleton

  // The one accent: "act here" and "selected"
  primary: '#00602E',
  primaryPressed: '#015227', // not a fill (pressed = 12 % layer), kept for the site
  primaryContainer: '#D1F0D8', // selected chip and segment, navigation indicator
  onPrimaryContainer: '#003919',
  onPrimary: '#FFFFFF',

  // Ink
  ink: '#191C1A', // --on-surface
  ink2: '#404942', // --on-surface-variant: secondary text, quiet icons
  ink3: '#404942', // same step as ink2 (one step instead of two)
  disabledText: '#5B5F5C', // = offline: the label of a disabled button, 5.3:1

  // Status. Danger is the only red, and the same red on the map.
  ok: '#016D35',
  okDot: '#016D35',
  warning: '#714B00', // text and outline of the diamond
  warningFill: '#E09F34', // fill of the diamond, never text
  signal: '#B91C1E', // --danger
  signalMap: '#B91C1E',
  danger: '#B91C1E',
  dangerContainer: '#FFE9E6',
  onDangerContainer: '#690005',
  warningContainer: '#FEEBD3', // the demo notice
  offline: '#5B5F5C',

  // Lines
  line: '#707972', // --outline: field, checkbox and switch outline
  borderSubtle: '#D5DCD7', // --outline-variant: hairline divider, chip outline
  handle: '#A4AEA6', // sheet handle
  focusOuter: '#191C1A', // focus ring

  // Map overlays
  markerCasing: 'rgba(25, 28, 26, 0.55)',
  mapLand: '#EFEEE8', // --map-land: the quiet ground of the drawn scheme and the mini-map (no tiles, no invented terrain)
  mapLine: '#00461F', // --fence: the pen line and its name
  fenceFill: 'rgba(0, 70, 31, 0.07)', // fill of a pen: --fence at 7 %
  okHalo: 'rgba(1, 109, 53, 0.18)', // the halo of the selected marker: --ok at 18 %

  scrim: 'rgba(25, 28, 26, 0.32)',

  // Message (snackbar): the only dark surface
  snackbar: '#2D312E',
  onSnackbar: '#F3F4F3',
};

/** Space: grid of 8, half step 4 (system.md section 3). */
export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  x12: 48,
  x16: 64,
};

/** Shape (system.md section 3): 4 flag, snackbar; 8 chip, field; 12 reserve; 16 fab, map controls, mini map; 28 sheet, dialog, big button; pill. */
export const radius = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  btn: 28, // button 56 (half of its height)
  btnSm: 20, // button 40
  sheet: 28,
  pill: 9999,
};

/** Fixed control sizes, dp (system.md sections 4.1 - 4.5). */
export const sizes = {
  touch: 48,
  btn: 56,
  btnSm: 40,
  btnCompact: 48, // legacy: the small buttons of screens that are not redesigned yet get the full touch height
  fab: 56,
  bar: 64, // top app bar
  nav: 64, // bottom bar
  rail: 96,
  field: 56,
  search: 56,
  chip: 32,
  seg: 40,
  row1: 56,
  row2: 72,
  row3: 88,
  icon: 24,
};

/** Elevation: shadows fall down and carry the neutral colour (system.md section 3). RN `boxShadow`. */
export const elevation = {
  e1: '0px 1px 2px 0px rgba(25, 28, 26, 0.3), 0px 1px 3px 1px rgba(25, 28, 26, 0.15)',
  e2: '0px 1px 2px 0px rgba(25, 28, 26, 0.3), 0px 2px 6px 2px rgba(25, 28, 26, 0.15)',
  e3: '0px 1px 3px 0px rgba(25, 28, 26, 0.3), 0px 4px 8px 3px rgba(25, 28, 26, 0.15)',
  sheet: '0px -1px 3px 0px rgba(25, 28, 26, 0.2), 0px -4px 8px 3px rgba(25, 28, 26, 0.1)',
};

/** State layers (system.md section 4): pressed and focus 12 %, hover 8 %. */
export const stateLayer = { pressed: 0.12, hover: 0.08 };

export type TypeRole = 'title1' | 'title2' | 'bodyL' | 'body' | 'bodySm' | 'label' | 'labelL' | 'caption' | 'nav';

type Weight = '400' | '500' | '700';

export interface TypeSpec {
  size: number;
  line: number;
  weight: Weight;
  /** tracking in em: 0 everywhere (Material's 0.1 .. 0.5 is made for Latin and loosens Cyrillic) */
  em: number;
}

/** Roboto, Material 3 scale (system.md section 2). Weights 400 and 500; 700 only on the active tab and the word Qamqor. */
export const typePhone: Record<TypeRole, TypeSpec> = {
  title1: { size: 22, line: 28, weight: '400', em: 0 }, // title-l
  title2: { size: 16, line: 24, weight: '500', em: 0 }, // title-m
  bodyL: { size: 16, line: 24, weight: '400', em: 0 }, // body-l
  body: { size: 16, line: 24, weight: '400', em: 0 },
  bodySm: { size: 14, line: 20, weight: '400', em: 0 }, // body-m
  label: { size: 16, line: 24, weight: '500', em: 0 }, // title-m, the label of a 56 button
  labelL: { size: 14, line: 20, weight: '500', em: 0 }, // label-l: button 40, chip, segment, field label
  caption: { size: 12, line: 16, weight: '500', em: 0 }, // label-m
  nav: { size: 12, line: 16, weight: '500', em: 0 },
};

const roleColor: Record<TypeRole, string> = {
  title1: colors.ink,
  title2: colors.ink,
  bodyL: colors.ink,
  body: colors.ink,
  bodySm: colors.ink,
  label: colors.ink,
  labelL: colors.ink,
  caption: colors.ink2,
  nav: colors.ink2,
};

export interface TextStyleToken {
  fontSize: number;
  lineHeight: number;
  fontWeight: Weight;
  letterSpacing: number;
  color: string;
}

/** Build a text style from a spec with the given size/line mapping (identity = dp). */
export function toTextStyle(
  role: TypeRole,
  spec: TypeSpec,
  fs: (n: number) => number,
  lh: (n: number) => number,
): TextStyleToken {
  const fontSize = fs(spec.size);
  return {
    fontSize,
    lineHeight: lh(spec.line),
    fontWeight: spec.weight,
    letterSpacing: spec.em * fontSize,
    color: roleColor[role],
  };
}

const identity = (n: number) => n;

/** Static typography. Prefer `useTheme().typography` in screens. */
export const typography = {
  title1: toTextStyle('title1', typePhone.title1, identity, identity),
  title2: toTextStyle('title2', typePhone.title2, identity, identity),
  bodyL: toTextStyle('bodyL', typePhone.bodyL, identity, identity),
  body: toTextStyle('body', typePhone.body, identity, identity),
  bodySm: toTextStyle('bodySm', typePhone.bodySm, identity, identity),
  label: toTextStyle('label', typePhone.label, identity, identity),
  labelL: toTextStyle('labelL', typePhone.labelL, identity, identity),
  caption: toTextStyle('caption', typePhone.caption, identity, identity),
  nav: toTextStyle('nav', typePhone.nav, identity, identity),
  tabular: { fontVariant: ['tabular-nums' as const] },
};
