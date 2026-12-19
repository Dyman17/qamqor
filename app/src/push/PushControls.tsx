// The pieces of the urgent-notification UI shared by the settings and the alerts screen: the action of a state, the settings row.
import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { CaretDown } from 'phosphor-react-native/lib/module/icons/CaretDown';
import { BellRinging } from 'phosphor-react-native/lib/module/icons/BellRinging';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { ListRow, SwitchMark } from '../ui';
import { Button } from '../ui';
import { usePush } from './PushProvider';
import { openAppSettings, openChannelSettings } from './native';
import { pushRowText, type PushAction } from './texts';
import { CHECKING_AFTER_MS } from './state';

/** runs an action of a state; "enable" goes to the explanation screen, never straight to the system window */
export function usePushAction(navigation: any) {
  const push = usePush();
  const { t } = useI18n();
  return (a: PushAction) => {
    if (a === 'enable') navigation.navigate('PushExplain');
    else if (a === 'settings') void openAppSettings();
    else if (a === 'channel') void openChannelSettings();
    else if (a === 'retry') push.retry();
  };
}
export const actionLabel = (a: PushAction, t: ReturnType<typeof useI18n>['t']): string | null =>
  a === 'enable' ? t('push.act.enable') : a === 'settings' ? t('push.act.settings') : a === 'channel' ? t('push.act.channel') : a === 'retry' ? t('common.retry') : null;

/** Settings, section "Уведомления": the word of the state, its sentence, the switch (or the action of the state) */
export const PushSettingsRow: React.FC<{ navigation: any; farmName: string }> = ({ navigation, farmName }) => {
  const { colors, typography } = useTheme();
  const { t } = useI18n();
  const push = usePush();
  const run = usePushAction(navigation);
  // a check shorter than a second shows nothing
  const checking = push.state === 'checking';
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!checking) { setSlow(false); return; }
    const id = setTimeout(() => setSlow(true), CHECKING_AFTER_MS);
    return () => clearTimeout(id);
  }, [checking]);
  const text = checking && !slow ? { word: '', sub: '', tone: 'quiet' as const, action: null } : pushRowText(push.state, t, farmName);
  // "on" only while the urgent notifications can really arrive; every other state is off or unavailable
  const on = push.state === 'on';
  const cannot = push.state === 'unavailable' || push.state === 'noGoogle';
  const wordColor = text.tone === 'danger' ? colors.danger : text.tone === 'warning' ? colors.warning : text.tone === 'offline' ? colors.offline : colors.ink;
  const label = actionLabel(text.action, t);
  // the switch asks for the explanation when off, and turns the choice off when on
  const flip = () => {
    if (cannot || push.state === 'checking') return;
    if (push.consent) void push.disable();
    else navigation.navigate('PushExplain');
  };
  return (
    <View>
      <ListRow
        testID="settings-push"
        leading={<BellRinging size={24} color={colors.ink2} weight="regular" />}
        trailing={push.state === 'noGoogle' ? null : <SwitchMark on={push.consent && on} disabled={cannot} unavailable={cannot} />}
        accessibilityRole="switch"
        accessibilityState={{ checked: push.consent && on, disabled: cannot }}
        accessibilityLabel={`${t('push.title')}. ${text.word}. ${text.sub}`}
        onPress={flip}
      >
        <Text style={typography.bodyL}>{t('push.title')}</Text>
        {text.word ? <Text testID="settings-push-word" style={[typography.bodySm, { fontWeight: '500', color: wordColor }]}>{text.word}</Text> : null}
        {text.sub ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{text.sub}</Text> : null}
      </ListRow>
      {label && text.action !== 'enable' ? (
        <View style={{ paddingLeft: 56, paddingRight: 16, paddingBottom: 12, alignItems: 'flex-start' }}>
          <Button testID="settings-push-action" size="sm" variant="tonal" label={label} onPress={() => run(text.action)} />
        </View>
      ) : null}
      {on ? <LateHint /> : null}
    </View>
  );
};

/**
 * Collapsed block under the notifications row: some phone makers stop apps in the background and the urgent notification comes late.
 * The names of the vendor menu items ("Автозапуск", "Без ограничений") are the usual ones and NOT verified on every model; the text says
 * "look for" and leads to the system page of the app. The app asks for no battery permission.
 */
const LateHint: React.FC = () => {
  const { colors, typography } = useTheme();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
      <Pressable
        testID="settings-push-late"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}
      >
        <Text style={[typography.bodySm, { color: colors.ink, flex: 1 }]}>{t('push.late.title')}</Text>
        <CaretDown size={20} color={colors.ink2} weight="regular" style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }} />
      </Pressable>
      {open ? (
        <View style={{ gap: 8, alignItems: 'flex-start' }}>
          <Text style={[typography.bodySm, { color: colors.ink2 }]}>{t('push.late.body')}</Text>
          <Button testID="settings-push-late-open" size="sm" variant="tonal" label={t('push.late.open')} onPress={() => void openAppSettings()} />
        </View>
      ) : null}
    </View>
  );
};
