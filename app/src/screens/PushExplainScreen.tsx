// The screen before the system window (next.md 4.1): what will come and what will not. The Android window opens only from the main button.
import React, { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Bell } from 'phosphor-react-native/lib/module/icons/Bell';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { useSession } from '../state/session';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { Button, TopBar } from '../ui';
import { usePush } from '../push/PushProvider';
import { useLayout } from '../navigation/useLayout';

export const PushExplainScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const { colors, typography, radius, elevation } = useTheme();
  const { t } = useI18n();
  const { farm } = useSession();
  const { enable } = usePush();
  const topPad = useTopPad(0);
  const wide = useLayout().w >= 840; // a wide screen: the buttons sit right under the text, in the same column (not at the bottom edge)
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await enable();
    } finally {
      setBusy(false);
      navigation.goBack();
    }
  };
  const fact = (text: string, id: string) => (
    <View key={id} style={{ flexDirection: 'row', columnGap: 12 }}>
      <View importantForAccessibility="no" style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.ink2, marginTop: 9 }} />
      <Text style={[typography.body, { flex: 1 }]}>{text}</Text>
    </View>
  );
  const actions = (
    <View style={{ paddingHorizontal: 16, rowGap: 8, ...(wide ? { paddingTop: 32 } : { paddingBottom: 16, ...columnStyle('form') }) }}>
      <Button testID="push-explain-enable" block label={t('push.ex.enable')} loading={busy} onPress={() => void go()} />
      <Button testID="push-explain-later" block variant="text" label={t('push.ex.later')} onPress={() => navigation.goBack()} />
    </View>
  );
  return (
    <View testID="push-explain" style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={[{ paddingTop: topPad, paddingBottom: 24 }, columnStyle('form')]}>
        <TopBar title={t('push.title')} onBack={() => navigation.goBack()} backTestID="push-explain-back" />
        <View style={{ paddingHorizontal: 16, rowGap: 20 }}>
          <Text style={typography.bodyL}>{t('push.ex.lead')}</Text>
          <View accessible accessibilityLabel={`${t('push.ex.sample.a11y')}. ${t('push.sample.title')}. ${t('push.sample.body')}`} style={{ flexDirection: 'row', columnGap: 12, padding: 16, borderRadius: radius.lg, backgroundColor: colors.surface0, boxShadow: elevation.e2 }}>
            <Bell size={24} color={colors.primary} weight="fill" />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[typography.title2]}>{t('push.sample.title')}</Text>
              <Text style={[typography.bodySm, { color: colors.ink2 }]}>{t('push.sample.body')}</Text>
            </View>
          </View>
          <View style={{ rowGap: 12 }}>
            {fact(t('push.ex.f1'), 'f1')}
            {fact(t('push.ex.f2', { farm: farm?.farmName ?? '' }), 'f2')}
            {fact(t('push.ex.f3'), 'f3')}
          </View>
        </View>
        {wide ? actions : null}
      </ScrollView>
      {wide ? null : actions}
    </View>
  );
};
