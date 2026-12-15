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

/** The status mark, 24 dp in a list: circle (in the zone), triangle (outside), diamond (attention), ring (no connection). Shape + colour,
 *  never colour alone; decorative for a screen reader: the row or the marker says the status in words. `map` draws the marker of the map
 *  (system.md section 5): a dark casing and a white ring around the shape so it reads on any ground; the sizes there are 24 / 40 / 30 / 24. */
export const StatusMark: React.FC<{ status: string; size?: number; map?: boolean }> = ({ status, size = 24, map = false }) => {
  const { colors } = useTheme();
  const c = size / 2;
  const w = map ? Math.max(2, size / 11) : 0;
  const tri = (r: number) => {
    const h = r * 1.5;
    const b = r * 0.866;
    return `M${c} ${c - r * 1.05} L${c + b * 1.1} ${c + h * 0.5} L${c - b * 1.1} ${c + h * 0.5} Z`;
  };
  const dia = (r: number) => `M${c} ${c - r} L${c + r} ${c} L${c} ${c + r} L${c - r} ${c} Z`;
  let body: React.ReactNode;
  if (status === 'ok') {
    const r = map ? c - 1 : size * 0.25;
    body = map ? (
      <>
        <Circle cx={c} cy={c} r={r} fill={colors.markerCasing} opacity={0.55} />
        <Circle cx={c} cy={c} r={r - 1} fill={colors.surface0} />
        <Circle cx={c} cy={c} r={r - 1 - w} fill={colors.ok} />
      </>
    ) : (
      <Circle cx={c} cy={c} r={r} fill={colors.ok} />
    );
  } else if (status === 'danger') {
    const r = map ? c * 0.78 : size * 0.36;
    body = (
      <>
        {map ? (
          <>
            <Path d={tri(r)} fill="none" stroke={colors.markerCasing} strokeOpacity={0.55} strokeWidth={2 * w + 2} strokeLinejoin="round" />
            <Path d={tri(r)} fill="none" stroke={colors.surface0} strokeWidth={2 * w} strokeLinejoin="round" />
          </>
        ) : null}
        <Path d={tri(r)} fill={colors.danger} stroke={colors.danger} strokeWidth={size / 12} strokeLinejoin="round" />
      </>
    );
  } else if (status === 'warning') {
    const r = map ? c * 0.72 : size * 0.3;
    body = (
      <>
        {map ? (
          <>
            <Path d={dia(r)} fill="none" stroke={colors.markerCasing} strokeOpacity={0.55} strokeWidth={2 * w + 2} strokeLinejoin="round" />
            <Path d={dia(r)} fill="none" stroke={colors.surface0} strokeWidth={2 * w} strokeLinejoin="round" />
          </>
        ) : null}
        <Path d={dia(r)} fill={colors.warningFill} stroke={colors.warning} strokeWidth={map ? 1 : 1.5} strokeLinejoin="round" />
      </>
    );
  } else {
    // offline, and a status this version does not know: a ring, never the "ok" circle
    const r = map ? c - 1 : size * 0.25;
    body = map ? (
      <>
        <Circle cx={c} cy={c} r={r} fill={colors.markerCasing} opacity={0.55} />
        <Circle cx={c} cy={c} r={r - 1} fill={colors.surface0} />
        <Circle cx={c} cy={c} r={r - 1 - w * 0.75} fill="none" stroke={colors.offline} strokeWidth={w * 1.5} />
      </>
    ) : (
      <Circle cx={c} cy={c} r={r - 1} fill="none" stroke={colors.offline} strokeWidth={2} />
    );
  }
  return (
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={map ? { overflow: 'visible' } : undefined}>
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
