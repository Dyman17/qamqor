import { ArrowLeft } from 'phosphor-react-native/lib/module/icons/ArrowLeft';
import React, { useMemo, useState } from 'react';
import { KeyboardShell, FormScroll } from '../keyboard';
import { View, Text, StyleSheet, TouchableOpacity, Switch } from 'react-native';
import { useTheme, Theme } from '../theme/scale';
import { api } from '../services/api';
import { errorTx } from '../services/errors';
import { useI18n } from '../i18n/provider';
import { LanguageSwitch } from '../i18n/LanguageSwitch';
import { OFFERED_LANGS } from '../i18n/flags';
import type { Tx } from '../i18n/types';
import { useLoad } from '../state/useLoad';
import { useSession } from '../state/session';
import { ModeSection } from './ModeSection';
import { useTopPad } from '../state/useTopPad';
import { columnStyle, mainButtonStyle } from '../navigation/layout';

export const SettingsScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const t = useTheme();
  const { colors, spacing, typography, hit, fs } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
  const { t: tr, tx: txt } = useI18n();
  const { user, farm, farmId, isOwner, memberships, signOut, changeFarm } = useSession();
  const farmData = useLoad(() => api.getFarm(farmId!), navigation);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Tx | null>(null);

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

  return (
    <KeyboardShell>
    <FormScroll style={[styles.container, { paddingTop: topPad }]}>
      <TouchableOpacity onPress={() => navigation.goBack()} style={{ marginBottom: spacing.md, minHeight: 48, minWidth: 48, justifyContent: 'center' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
          <ArrowLeft color={colors.primary} size={fs(18)} weight="regular" />
          <Text style={[typography.body, { color: colors.primary }]}>{tr('common.back')}</Text>
        </View>
      </TouchableOpacity>
      <Text accessibilityRole="header" style={[typography.title1, styles.header]}>{tr('settings.title')}</Text>

      {OFFERED_LANGS.length > 1 && (
        <View style={styles.card}>
          <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('lang.label')}</Text>
          <LanguageSwitch />
        </View>
      )}

      <View style={styles.card}>
        <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('settings.farm')}</Text>
        <Text style={typography.bodyL}>{farm?.farmName}</Text>
        <Text style={typography.caption}>{tr('settings.role', { role: tr(isOwner ? 'role.OWNER' : 'role.WORKER') })}</Text>
      </View>

      <View style={styles.card}>
        <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('settings.account')}</Text>
        <Text style={typography.body}>{user?.fullName}</Text>
        <Text style={typography.caption}>{user?.email}</Text>
      </View>

      <View style={styles.card}>
        <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('settings.access')}</Text>
        {/* the whole row is one 48 dp target: the label and the switch are one control for touch and for a screen reader */}
        <TouchableOpacity
          style={styles.switchRow}
          accessibilityRole="switch"
          accessibilityLabel={tr('settings.workerEdit')}
          accessibilityState={{ checked: !!farmData.data?.workerCanEditBoundaries, disabled: !isOwner || saving || !farmData.data }}
          disabled={!isOwner || saving || !farmData.data}
          onPress={() => toggle(!farmData.data?.workerCanEditBoundaries)}
        >
          <Text style={[typography.body, { flex: 1 }]}>{tr('settings.workerEdit')}</Text>
          <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <Switch
              value={!!farmData.data?.workerCanEditBoundaries}
              disabled={!isOwner || saving || !farmData.data}
              trackColor={{ false: colors.line, true: colors.primary }}
            />
          </View>
        </TouchableOpacity>
        {!isOwner && <Text style={typography.caption}>{tr('settings.ownerOnly')}</Text>}
        {(error || farmData.error) && <Text style={[typography.caption, { color: colors.signal }]}>{error ? txt(error) : farmData.error}</Text>}
      </View>

      <ModeSection />

      {memberships.length > 1 && (
        <TouchableOpacity style={styles.btnSecondary} onPress={changeFarm} accessibilityRole="button">
          <Text style={typography.label}>{tr('settings.changeFarm')}</Text>
        </TouchableOpacity>
      )}

      <TouchableOpacity style={styles.btnLogout} onPress={signOut} accessibilityRole="button">
        <Text style={styles.btnLogoutText}>{tr('settings.logout')}</Text>
      </TouchableOpacity>
    </FormScroll>
    </KeyboardShell>
  );
};

const createStyles = ({ colors, spacing, radius, typography, sizes, sz, fs, lh, hairline, scale }: Theme) =>
  StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface0,
    ...columnStyle('form'),
    paddingHorizontal: spacing.lg,
  },
  header: {
    marginBottom: spacing.lg,
  },
  card: {
    backgroundColor: colors.surface1,
    borderRadius: radius.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    marginBottom: spacing.md,
    gap: spacing.xs,
  },
  memberRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: spacing.xs,
    borderBottomWidth: 1,
    borderColor: colors.borderSubtle,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: sizes.touch,
    minWidth: sizes.touch,
    paddingTop: spacing.sm,
  },
  btnSecondary: { ...mainButtonStyle(scale.w), backgroundColor: colors.surface2, minHeight: sizes.btn, minWidth: sizes.touch, borderRadius: radius.btn, alignItems: 'center', justifyContent: 'center', marginTop: spacing.md, borderWidth: 1, borderColor: colors.borderSubtle },
  btnLogout: {
    ...mainButtonStyle(scale.w),
    backgroundColor: colors.signal,
    minHeight: sizes.btn, minWidth: sizes.touch,
    justifyContent: 'center',
    padding: spacing.md,
    borderRadius: radius.btn,
    alignItems: 'center',
    marginVertical: spacing.xl,
  },
  btnLogoutText: {
    ...typography.label,
    color: colors.onPrimary,
  },
});

