// A tap on the notification (next.md 4.3): the same farm opens the alert, another farm of the account asks first, nobody signed in keeps the
// target for the login, a farm without access is "not found". The farm is never switched without the person's word.
import React, { useEffect, useState } from 'react';
import { Linking, Text } from 'react-native';
import { useSession } from '../state/session';
import { useI18n } from '../i18n/provider';
import { useTheme } from '../theme/scale';
import { Button, Dialog } from '../ui';
import { navRef } from '../navigation/navRef';
import { onNotificationTap } from './native';
import { decideOpen, parseAlertLink, parseOpenTarget } from './payload';
import { setPending, usePending } from './pending';

export const PushOpener: React.FC = () => {
  const { user, farmId, memberships, restoring, selectFarm } = useSession();
  const { t } = useI18n();
  const { colors, typography } = useTheme();
  const target = usePending();
  const [ready, setReady] = useState(navRef.isReady());
  const [ask, setAsk] = useState<{ farmName: string; currentName: string } | null>(null);

  useEffect(() => onNotificationTap((data) => {
    const tg = parseOpenTarget(data);
    if (tg) setPending(tg);
  }), []);
  // qamqor://alert/<id>?farm=<id>: the same flow as the notification (a way to test it without FCM)
  useEffect(() => {
    const take = (url: string | null) => {
      const tg = parseAlertLink(url);
      if (tg) setPending(tg);
    };
    void Linking.getInitialURL().then(take).catch(() => {});
    const sub = Linking.addEventListener('url', (e) => take(e.url));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (ready) return;
    const id = setInterval(() => navRef.isReady() && setReady(true), 300);
    return () => clearInterval(id);
  }, [ready]);

  useEffect(() => {
    if (!target || restoring || !ready) return;
    const d = decideOpen(target, { signedIn: !!user, farmId, memberships });
    if (d.kind === 'login') return; // the login shows the neutral line; this runs again after the sign-in
    if (d.kind === 'ask') {
      setAsk({ farmName: d.farmName, currentName: d.currentName });
      return;
    }
    setAsk(null);
    setPending(null);
    navRef.navigate('AlertOpen', d.kind === 'open' ? { alertId: target.alertId } : { alertId: null });
  }, [target, user, farmId, memberships, restoring, ready]);

  return (
    <Dialog
      visible={!!ask && !!target}
      testID="push-open-dialog"
      title={t('push.open.t')}
      onClose={() => { setAsk(null); setPending(null); }}
      actions={
        <>
          <Button testID="push-open-stay" size="sm" variant="text" label={t('push.open.stay')} onPress={() => { setAsk(null); setPending(null); }} />
          <Button testID="push-open-go" size="sm" label={t('push.open.go')} onPress={() => target && selectFarm(target.farmId)} />
        </>
      }
    >
      <Text style={[typography.body, { color: colors.ink2 }]}>{t('push.open.body', { farm: ask?.farmName ?? '', current: ask?.currentName ?? '' })}</Text>
    </Dialog>
  );
};
