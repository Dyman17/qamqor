import React, { useState } from 'react';
import { View, Text } from 'react-native';
import { Barn } from 'phosphor-react-native/lib/module/icons/Barn';
import { ArrowsLeftRight } from 'phosphor-react-native/lib/module/icons/ArrowsLeftRight';
import { SignOut } from 'phosphor-react-native/lib/module/icons/SignOut';
import { MapTrifold } from 'phosphor-react-native/lib/module/icons/MapTrifold';
import { CaretRight } from 'phosphor-react-native/lib/module/icons/CaretRight';
import { CaretDown } from 'phosphor-react-native/lib/module/icons/CaretDown';
import { CaretUp } from 'phosphor-react-native/lib/module/icons/CaretUp';
import { Flask } from 'phosphor-react-native/lib/module/icons/Flask';
import { PencilSimple } from 'phosphor-react-native/lib/module/icons/PencilSimple';
import { UserCircle } from 'phosphor-react-native/lib/module/icons/UserCircle';
import { KeyboardShell, FormScroll } from '../keyboard';
import { useTheme } from '../theme/scale';
import { api } from '../services/api';
import { errorTx } from '../services/errors';
import { useI18n } from '../i18n/provider';
import { LanguageSwitch } from '../i18n/LanguageSwitch';
import { OFFERED_LANGS } from '../i18n/flags';
import type { Tx } from '../i18n/types';
import { useLoad } from '../state/useLoad';
import { useSession } from '../state/session';
import { PushSettingsRow } from '../push/PushControls';
import { ModeSection } from './ModeSection';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { tx } from '../i18n/translate';
import { storedInstallationId } from '../push/PushProvider';
import { Banner, Button, ChoiceRow, Dialog, Divider, ListRow, SectionTitle, Snackbar, TopBar } from '../ui';

export const SettingsScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const { colors, typography } = useTheme();
  const topPad = useTopPad(0);
  const { t: tr, tx: txt } = useI18n();
  const { user, farm, farmId, isOwner, memberships, signOut, changeFarm, dataMode, adoptSession } = useSession();
  // sign out everywhere: one request at a time (the ref blocks a double tap before the state re-renders)
  const [confirmAll, setConfirmAll] = useState(false);
  const [allBusy, setAllBusy] = useState(false);
  const [allError, setAllError] = useState<Tx | null>(null);
  const allRef = React.useRef(false);
  const logoutAll = async () => {
    if (allRef.current) return;
    allRef.current = true;
    setAllBusy(true);
    setAllError(null);
    setConfirmAll(false);
    try {
      const r = await api.logoutAll((await storedInstallationId()) ?? undefined); // the server keeps this phone's push installation
      await adoptSession(r); // this phone gets the new token; the old one is dead now
      setToast(tx('settings.logoutAll.done'));
    } catch (e) {
      setAllError(errorTx(e));
    } finally {
      allRef.current = false;
      setAllBusy(false);
    }
  };
  // the demo section is closed on every visit (not persisted); a farm that is in a demo mode says so at the top, with a link that opens it
  const [demoOpen, setDemoOpen] = useState(false);
  const scroller = React.useRef<any>(null);
  const inDemo = dataMode === 'MANUAL' || dataMode === 'AUTO';
  const farmData = useLoad(() => api.getFarm(farmId!), navigation);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Tx | null>(null);
  const [toast, setToast] = useState<Tx | null>(null);

  const toggle = async (value: boolean) => {
    setSaving(true);
    setError(null);
    try {
      await api.setWorkerCanEditBoundaries(farmId!, value);
      farmData.reload();
    } catch (e) {
      setError(errorTx(e));
    } finally {
      setSaving(false);
    }
  };

  const [scrolled, setScrolled] = React.useState(false);
  const off = !isOwner || saving || !farmData.data;
  const secondary = (text: string) => <Text style={[typography.bodySm, { color: colors.ink2 }]}>{text}</Text>;

  return (
    <KeyboardShell>
      <View style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: topPad }}>
        {/* the title is outside the scroll: it is always on screen, also after the app comes back from the background */}
        <View style={[columnStyle('form'), { borderBottomWidth: 1, borderBottomColor: scrolled ? colors.borderSubtle : 'transparent' }]}>
          <TopBar title={tr('settings.title')} onBack={() => navigation.goBack()} />
        </View>
        <FormScroll ref={scroller} style={{ flex: 1 }} onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 2)} keyboardShouldPersistTaps="handled" contentContainerStyle={[{ paddingBottom: 48 }, columnStyle('form')]}>
          {inDemo ? <Banner testID="settings-demo-notice" kind="warning" compact text={tr('mode.demo.on')} actionLabel={tr('mode.demo.show')} onAction={() => { setDemoOpen(true); setTimeout(() => scroller.current?.scrollToEnd?.({ animated: true }), 100); }} /> : null}
          <SectionTitle first>{tr('settings.farm')}</SectionTitle>
          <ListRow leading={<Barn size={24} color={colors.ink2} weight="regular" />}>
            <Text style={typography.bodyL}>{farm?.farmName}</Text>
            {secondary(tr('settings.role', { role: tr(isOwner ? 'role.OWNER' : 'role.WORKER') }))}
          </ListRow>
          {memberships.length > 1 ? (
            <>
              <Divider inset={56} />
              <ListRow single leading={<ArrowsLeftRight size={24} color={colors.ink2} weight="regular" />} trailing={<CaretRight size={24} color={colors.ink2} weight="regular" />} accessibilityRole="button" onPress={changeFarm} testID="settings-change-farm">
                <Text style={typography.bodyL}>{tr('settings.changeFarm')}</Text>
              </ListRow>
            </>
          ) : null}

          {OFFERED_LANGS.length > 1 ? (
            <>
              <SectionTitle>{tr('lang.label')}</SectionTitle>
              <View style={{ paddingHorizontal: 16 }}>
                <LanguageSwitch />
              </View>
            </>
          ) : null}

          <SectionTitle>{tr('settings.access')}</SectionTitle>
          {/* the whole row is one control: the label and the switch are one target for touch and for a screen reader */}
          <ChoiceRow
            kind="switch"
            icon={PencilSimple}
            checked={!!farmData.data?.workerCanEditBoundaries}
            label={tr('settings.workerEdit')}
            description={!isOwner ? tr('settings.ownerOnly') : undefined}
            disabled={off}
            onPress={() => toggle(!farmData.data?.workerCanEditBoundaries)}
            testID="settings-worker-edit"
          />
          {error || farmData.error ? <Banner kind="danger" text={error ? txt(error) : (farmData.error ?? '')} /> : null}

          <SectionTitle>{tr('push.section')}</SectionTitle>
          <PushSettingsRow navigation={navigation} farmName={farm?.farmName ?? ''} />

          <SectionTitle>{tr('offline.section')}</SectionTitle>
          <ListRow single leading={<MapTrifold size={24} color={colors.ink2} weight="regular" />} trailing={<CaretRight size={24} color={colors.ink2} weight="regular" />} accessibilityRole="button" onPress={() => navigation.navigate('OfflineMaps')} testID="settings-offline">
            <Text style={typography.bodyL}>{tr('offline.title')}</Text>
          </ListRow>

          <SectionTitle>{tr('settings.account')}</SectionTitle>
          <ListRow leading={<UserCircle size={24} color={colors.ink2} weight="regular" />}>
            {user?.fullName ? <Text style={typography.bodyL}>{user.fullName}</Text> : null}
            {secondary(user?.email ?? '')}
          </ListRow>

          <View style={{ paddingTop: 24 }}>
            <Divider />
            <ListRow single leading={<SignOut size={24} color={colors.danger} weight="regular" />} accessibilityRole="button" onPress={signOut} testID="settings-logout">
              <Text style={[typography.bodyL, { color: colors.danger }]}>{tr('settings.logout')}</Text>
            </ListRow>
            <Divider inset={56} />
            <ListRow single leading={<SignOut size={24} color={colors.ink2} weight="regular" />} accessibilityRole="button" onPress={allBusy ? undefined : () => setConfirmAll(true)} testID="logout-all">
              <Text style={typography.bodyL}>{tr('settings.logoutAll')}</Text>
            </ListRow>
            {allError ? <Banner kind="danger" text={txt(allError)} /> : null}
          </View>

          {/* the very bottom: one quiet row; the data modes and the simulation are behind it */}
          <View style={{ paddingTop: 24 }}>
            <Divider />
            <ListRow single leading={<Flask size={24} color={colors.ink2} weight="regular" />} trailing={demoOpen ? <CaretUp size={24} color={colors.ink2} weight="regular" /> : <CaretDown size={24} color={colors.ink2} weight="regular" />} accessibilityRole="button" accessibilityState={{ expanded: demoOpen }} onPress={() => setDemoOpen((v) => !v)} testID="settings-demo">
              <Text style={typography.bodyL}>{tr('mode.demo.row')}</Text>
            </ListRow>
            {demoOpen ? <ModeSection onToast={setToast} /> : null}
          </View>
        </FormScroll>
        <Dialog
          visible={confirmAll}
          title={tr('settings.logoutAll.title')}
          onClose={() => setConfirmAll(false)}
          actions={
            <>
              <Button variant="text" size="sm" label={tr('common.cancel')} onPress={() => setConfirmAll(false)} />
              <Button variant="dangerFilled" size="sm" testID="logout-all-confirm" label={tr('settings.logoutAll.ok')} onPress={() => void logoutAll()} />
            </>
          }
        >
          <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('settings.logoutAll.body')}</Text>
        </Dialog>
        <Snackbar message={toast ? txt(toast) : null} onDone={() => setToast(null)} testID="settings-toast" />
      </View>
    </KeyboardShell>
  );
};
