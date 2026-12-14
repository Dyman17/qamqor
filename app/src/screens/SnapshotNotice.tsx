import React from 'react';
import { View, Text } from 'react-native';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';

/**
 * Said out loud when a list comes from the private snapshot on the device (with the time of the sync it holds), or when the
 * snapshot could not be saved. Same surface as PositionsBanner; nothing here is new styling.
 */
export const SnapshotNotice: React.FC<{ snapshots: Array<{ syncedAt: number } | null>; saveFailed?: boolean }> = ({ snapshots, saveFailed = false }) => {
  const { colors, spacing, typography, radius } = useTheme();
  const { t, fmt } = useI18n();
  // several lists can come from the snapshot: the OLDEST sync time is the honest one for the screen
  const times = snapshots.filter((s): s is { syncedAt: number } => !!s).map((s) => s.syncedAt);
  const snapshot = times.length ? { syncedAt: Math.min(...times) } : null;
  if (!snapshot && !saveFailed) return null;
  return (
    <View
      testID="snapshot-notice"
      accessibilityRole="alert"
      style={{ backgroundColor: colors.surface1, borderRadius: radius.md, borderLeftWidth: 4, borderLeftColor: colors.warning, padding: spacing.md, marginBottom: spacing.md }}
    >
      {!!snapshot && <Text style={[typography.caption, { color: colors.ink }]}>{t('snapshot.from', { time: fmt.dateTime(new Date(snapshot.syncedAt).toISOString()) })}</Text>}
      {saveFailed && <Text style={[typography.caption, { color: colors.ink }]}>{t('snapshot.saveFailed')}</Text>}
    </View>
  );
};
