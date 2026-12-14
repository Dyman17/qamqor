import React from 'react';
import { View, Text } from 'react-native';
import type { Icon } from 'phosphor-react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { useTheme } from './theme/scale';
import { useI18n } from './i18n/provider';
import type { TFn } from './i18n/types';
import { Banner, EmptyState, Skeleton } from './ui';

/** Loading / error / empty states shared by list screens: skeleton rows, a danger banner with "Repeat", an empty state that starts at the text edge. */
export const StateBox: React.FC<{
  loading?: boolean;
  error?: string | null;
  empty?: string | null;
  /** with an icon the empty state is the full one (icon, title, `emptyHint`, the action); without, a quiet line */
  emptyIcon?: Icon;
  emptyHint?: string;
  onRetry?: () => void;
  emptyAction?: React.ReactNode;
  /** skeleton rows while loading */
  rows?: number;
}> = ({ loading, error, empty, emptyIcon, emptyHint, onRetry, emptyAction, rows = 3 }) => {
  const { colors, typography } = useTheme();
  const { t } = useI18n();
  if (loading) return <Skeleton rows={rows} label={t('count.loading')} />;
  if (error) return <Banner kind="danger" text={error} actionLabel={onRetry ? t('common.retry') : undefined} onAction={onRetry} />;
  if (empty) {
    if (emptyIcon) return <EmptyState icon={emptyIcon} title={empty} text={emptyHint} action={emptyAction} />;
    return (
      <View style={{ paddingVertical: 24, paddingHorizontal: 16, rowGap: 8, alignItems: 'flex-start' }}>
        <Text style={[typography.body, { color: colors.ink2 }]}>{empty}</Text>
        {emptyAction}
      </View>
    );
  }
  return null;
};

export const DemoBadge: React.FC = () => {
  const { colors, typography, radius } = useTheme();
  const { t } = useI18n();
  return (
    <View style={{ backgroundColor: colors.warning, paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.xs, alignSelf: 'flex-start' }}>
      <Text style={[typography.caption, { color: colors.onPrimary }]}>{t('demo.badge')}</Text>
    </View>
  );
};

/** The status mark of a list row, 24 dp: circle (in the zone), triangle (outside), diamond (attention), ring (no connection). Shape + colour,
 *  never colour alone; decorative for a screen reader: the row says the status in words. */
export const StatusMark: React.FC<{ status: string; size?: number }> = ({ status, size = 24 }) => {
  const { colors } = useTheme();
  const c = size / 2;
  let body: React.ReactNode;
  if (status === 'ok') {
    body = <Circle cx={c} cy={c} r={size * 0.25} fill={colors.ok} />;
  } else if (status === 'danger') {
    const r = size * 0.36;
    const h = r * 1.5;
    const b = r * 0.866;
    body = <Path d={`M${c} ${c - r * 1.05} L${c + b * 1.1} ${c + h * 0.5} L${c - b * 1.1} ${c + h * 0.5} Z`} fill={colors.danger} stroke={colors.danger} strokeWidth={size / 12} strokeLinejoin="round" />;
  } else if (status === 'warning') {
    const r = size * 0.3;
    body = <Path d={`M${c} ${c - r} L${c + r} ${c} L${c} ${c + r} L${c - r} ${c} Z`} fill={colors.warningFill} stroke={colors.warning} strokeWidth={1.5} strokeLinejoin="round" />;
  } else {
    // offline, and a status this version does not know: a ring, never the "ok" circle
    body = <Circle cx={c} cy={c} r={size * 0.25 - 1} fill="none" stroke={colors.offline} strokeWidth={2} />;
  }
  return (
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {body}
      </Svg>
    </View>
  );
};

const STATUS_KEYS = { ok: 'status.ok', danger: 'status.danger', warning: 'status.warning', offline: 'status.offline' } as const;
const CONN_KEYS = { ONLINE: 'conn.ONLINE', OFFLINE: 'conn.OFFLINE', UNASSIGNED: 'conn.UNASSIGNED' } as const;
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Animal status label; a status this version does not know gets a neutral line, never the raw enum. */
export const statusLabel = (t: TFn, s: string): string => t(has(STATUS_KEYS, s) ? STATUS_KEYS[s as keyof typeof STATUS_KEYS] : 'status.unknown');
/** Collar connection label. */
export const connLabel = (t: TFn, s: string): string => t(has(CONN_KEYS, s) ? CONN_KEYS[s as keyof typeof CONN_KEYS] : 'conn.unknown');
