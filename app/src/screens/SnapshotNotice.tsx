import React from 'react';
import { View } from 'react-native';
import { Banner } from '../ui/Feedback';
import { useI18n } from '../i18n/provider';

/**
 * Said out loud when a list comes from the private snapshot on the device (with the time of the sync it holds), or when the
 * snapshot could not be saved. Drawn with the same banner as PositionsBanner.
 */
export const SnapshotNotice: React.FC<{ snapshots: Array<{ syncedAt: number } | null>; saveFailed?: boolean }> = ({ snapshots, saveFailed = false }) => {
  const { t, fmt } = useI18n();
  // several lists can come from the snapshot: the OLDEST sync time is the honest one for the screen
  const times = snapshots.filter((s): s is { syncedAt: number } => !!s).map((s) => s.syncedAt);
  const snapshot = times.length ? { syncedAt: Math.min(...times) } : null;
  if (!snapshot && !saveFailed) return null;
  return (
    <View testID="snapshot-notice">
      {!!snapshot && <Banner kind="warning" text={t('snapshot.from', { time: fmt.dateTime(new Date(snapshot.syncedAt).toISOString()) })} />}
      {saveFailed && <Banner kind="warning" text={t('snapshot.saveFailed')} />}
    </View>
  );
};
