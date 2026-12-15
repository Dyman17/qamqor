import React from 'react';
import { View } from 'react-native';
import type { Icon } from 'phosphor-react-native';
import { CheckCircle } from 'phosphor-react-native/lib/module/icons/CheckCircle';
import { ClockCountdown } from 'phosphor-react-native/lib/module/icons/ClockCountdown';
import { WarningCircle } from 'phosphor-react-native/lib/module/icons/WarningCircle';
import { WarningDiamond } from 'phosphor-react-native/lib/module/icons/WarningDiamond';
import { Cloud } from 'phosphor-react-native/lib/module/icons/Cloud';
import { Minus } from 'phosphor-react-native/lib/module/icons/Minus';
import { Question } from 'phosphor-react-native/lib/module/icons/Question';
import { Polygon } from 'phosphor-react-native/lib/module/icons/Polygon';
import { useTheme } from '../theme/scale';
import type { DeliveryInfo, DeliveryKey, PenKind } from '../services/delivery';

// Delivery of the border (next.md section 2): ALWAYS an icon, a colour and a word. Green is the colour of `tone: 'ok'` only, which
// services/delivery.ts gives to a collar-confirmed SYNCED and to nothing else.
type Glyph = { icon: Icon; fill: boolean };
const GLYPHS: Record<DeliveryKey, Glyph> = {
  synced: { icon: CheckCircle, fill: true },
  pending: { icon: ClockCountdown, fill: false },
  pendingPlain: { icon: ClockCountdown, fill: false },
  changed: { icon: ClockCountdown, fill: false },
  offline: { icon: ClockCountdown, fill: false },
  notbuildable: { icon: WarningCircle, fill: true },
  expired: { icon: WarningDiamond, fill: false },
  rejcrc: { icon: WarningCircle, fill: true },
  rejgeo: { icon: WarningCircle, fill: true },
  rejver: { icon: WarningCircle, fill: true },
  rejother: { icon: WarningCircle, fill: true },
  serveronly: { icon: Cloud, fill: false },
  notprepared: { icon: ClockCountdown, fill: false },
  nofence: { icon: Minus, fill: false },
  removal: { icon: WarningDiamond, fill: false },
  removed: { icon: Minus, fill: false },
  nodata: { icon: Question, fill: false },
};

/** icon colour and word colour of a state */
export function useDeliveryInk() {
  const { colors } = useTheme();
  return (info: Pick<DeliveryInfo, 'key' | 'tone'>): { icon: string; word: string } => {
    if (info.key === 'offline') return { icon: colors.offline, word: colors.offline };
    switch (info.tone) {
      case 'ok': return { icon: colors.ok, word: colors.ink };
      case 'danger': return { icon: colors.danger, word: colors.danger };
      case 'warning': return { icon: colors.warning, word: colors.warning };
      case 'unknown': return { icon: colors.ink2, word: colors.ink2 };
      case 'quiet': return { icon: colors.ink2, word: colors.ink };
      default: return { icon: colors.ink, word: colors.ink };
    }
  };
}

export const DeliveryGlyph: React.FC<{ info: Pick<DeliveryInfo, 'key' | 'tone'>; size?: number }> = ({ info, size = 24 }) => {
  const ink = useDeliveryInk()(info);
  const g = GLYPHS[info.key];
  return (
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <g.icon size={size} color={ink.icon} weight={g.fill ? 'fill' : 'regular'} />
    </View>
  );
};

/** the leading icon of a pen row / the head of the pen screen: what the WHOLE pen's delivery is */
export const PenGlyph: React.FC<{ kind: PenKind; size?: number }> = ({ kind, size = 24 }) => {
  const { colors } = useTheme();
  const m: Record<PenKind, [Icon, string, boolean]> = {
    ok: [CheckCircle, colors.ok, true],
    wait: [ClockCountdown, colors.ink, false],
    bad: [WarningCircle, colors.danger, true],
    unknown: [Question, colors.ink2, false],
    server: [Cloud, colors.ink2, false],
    none: [Polygon, colors.ink2, false],
    unavailable: [Polygon, colors.ink2, false],
  };
  const [I, c, fill] = m[kind];
  return (
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <I size={size} color={c} weight={fill ? 'fill' : 'regular'} />
    </View>
  );
};
