import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Bell } from 'phosphor-react-native/lib/module/icons/Bell';
import { WarningCircle } from 'phosphor-react-native/lib/module/icons/WarningCircle';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api, ApiError } from '../services/api';
import { useTopPad } from '../state/useTopPad';
import { Button, EmptyState, Skeleton, TopBar } from '../ui';

/** The landing of a tap on a notification: loads the alert of THIS farm and shows it; a missing one and a lost connection have their own words. */
export const AlertOpenScreen: React.FC<{ route: any; navigation: any }> = ({ route, navigation }) => {
  const alertId: string | null = route?.params?.alertId ?? null;
  const { colors } = useTheme();
  const { t } = useI18n();
  const topPad = useTopPad(0);
  const [phase, setPhase] = useState<'loading' | 'missing' | 'offline'>(alertId ? 'loading' : 'missing');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!alertId) return;
    let alive = true;
    setPhase('loading');
    api
      .getAlert(alertId)
      .then((item) => alive && navigation.replace('Alert', { alertId: item.id, item }))
      .catch((e) => alive && setPhase(e instanceof ApiError && e.status === 404 ? 'missing' : 'offline'));
    return () => {
      alive = false;
    };
  }, [alertId, attempt, navigation]);
  const journal = () => navigation.navigate('Main', { screen: 'Alerts' });
  return (
    <View testID="alert-open" style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: topPad }}>
      <TopBar title={t('nav.alerts')} onBack={() => navigation.goBack()} backTestID="alert-open-back" />
      {phase === 'loading' ? <Skeleton rows={3} label={t('push.loading')} /> : null}
      {phase === 'missing' ? <EmptyState testID="alert-open-missing" icon={Bell} title={t('push.nf.t')} text={t('push.nf.body')} action={<Button testID="alert-open-journal" variant="tonal" label={t('push.nf.journal')} onPress={journal} />} /> : null}
      {phase === 'offline' ? (
        <EmptyState
          testID="alert-open-offline"
          icon={WarningCircle}
          title={t('push.err.t')}
          text={t('push.err.body')}
          action={
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, rowGap: 8 }}>
              <Button variant="tonal" label={t('common.retry')} onPress={() => setAttempt((a) => a + 1)} />
              <Button variant="text" label={t('push.nf.journal')} onPress={journal} />
            </View>
          }
        />
      ) : null}
    </View>
  );
};
