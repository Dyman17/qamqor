import React, { useState, useMemo } from 'react';
import { View, Text, StyleSheet, TextInput, TouchableOpacity, ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { useTheme, Theme } from '../theme/scale';
import { api } from '../services/api';
import { errorTx } from '../services/errors';
import { useI18n } from '../i18n/provider';
import { LanguageSwitch } from '../i18n/LanguageSwitch';
import { OFFERED_LANGS } from '../i18n/flags';
import { tx } from '../i18n/translate';
import type { Tx } from '../i18n/types';
import { useSession } from '../state/session';
import { useTopPad } from '../state/useTopPad';
import { columnStyle, mainButtonStyle } from '../navigation/layout';

export const LoginScreen: React.FC = () => {
  const t = useTheme();
  const { colors, typography } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const { signIn, signOutIssue, retrySignOut, restoreIssue, retryRestore } = useSession();
  const topPad = useTopPad(t.spacing.xl); // the status bar is not covered by anything on the login screen
  const { t: tr, tx: txt } = useI18n();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [farmName, setFarmName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Tx | null>(null);

  const submit = async () => {
    const em = email.trim();
    if (!em || !password) return setError(tx('login.err.credentials'));
    if (mode === 'register') {
      if (!fullName.trim()) return setError(tx('login.err.name'));
      if (password.length < 8) return setError(tx('login.err.passwordShort'));
    }
    setBusy(true);
    setError(null);
    try {
      const res =
        mode === 'login'
          ? await api.login(em, password)
          : await api.register({
              email: em,
              password,
              fullName: fullName.trim(),
              ...(farmName.trim() ? { farmName: farmName.trim() } : {}),
            });
      signIn(res);
    } catch (e) {
      setError(errorTx(e, mode === 'register' ? 'email' : undefined));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={[styles.container, { paddingTop: topPad }]} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <Text style={styles.logo}>QAMQOR</Text>
          <Text style={styles.subTitle}>{tr('login.subtitle')}</Text>
          {(signOutIssue || restoreIssue) && (
            <View accessibilityRole="alert" style={{ backgroundColor: colors.surface2, borderRadius: t.radius.md, borderWidth: 1, borderColor: colors.line, padding: t.spacing.md, gap: t.spacing.sm, marginBottom: t.spacing.md }}>
              <Text style={[typography.caption, { color: colors.ink }]}>{tr(signOutIssue ? 'login.signOutIssue' : 'login.restoreIssue')}</Text>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={signOutIssue ? retrySignOut : retryRestore}
                style={{ minHeight: 48, justifyContent: 'center', alignSelf: 'flex-start' }}
              >
                <Text style={[typography.caption, { color: colors.primary, fontWeight: '700', textDecorationLine: 'underline' }]}>
                  {tr(signOutIssue ? 'login.signOutRetry' : 'common.retry')}
                </Text>
              </TouchableOpacity>
            </View>
          )}
          {OFFERED_LANGS.length > 1 && (
            <View style={styles.field}>
              <LanguageSwitch />
            </View>
          )}

          {mode === 'register' && (
            <>
              <View style={styles.field}>
                <Text style={styles.label}>{tr('login.name')}</Text>
                <TextInput style={styles.input} value={fullName} onChangeText={setFullName} accessibilityLabel={tr('login.name')} />
              </View>
              <View style={styles.field}>
                <Text style={styles.label}>{tr('login.farmName')}</Text>
                <TextInput style={styles.input} value={farmName} onChangeText={setFarmName} accessibilityLabel={tr('login.farmName.a11y')} />
              </View>
            </>
          )}

          <View style={styles.field}>
            <Text style={styles.label}>{tr('login.email')}</Text>
            <TextInput
              style={styles.input}
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel={tr('login.email')}
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>{tr('login.password')}</Text>
            <TextInput style={styles.input} value={password} onChangeText={setPassword} secureTextEntry accessibilityLabel={tr('login.password')} />
          </View>

          {error && <Text accessibilityLiveRegion="polite" style={[typography.caption, { color: colors.signal, marginTop: t.spacing.sm }]}>{txt(error)}</Text>}

          <TouchableOpacity style={styles.btnLogin} onPress={submit} disabled={busy} accessibilityRole="button">
            {busy ? (
              <ActivityIndicator color={colors.onPrimary} />
            ) : (
              <Text style={styles.btnLoginText}>{tr(mode === 'login' ? 'login.submit' : 'login.register')}</Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={{ marginTop: t.spacing.lg, alignItems: 'center', justifyContent: 'center', minHeight: 48 }}
           
            onPress={() => {
              setError(null);
              setMode(mode === 'login' ? 'register' : 'login');
            }}
          >
            <Text style={[typography.body, { color: colors.primary }]}>
              {tr(mode === 'login' ? 'login.toRegister' : 'login.toLogin')}
            </Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const createStyles = ({ colors, spacing, radius, typography, sizes, sz, fs, lh, hairline, scale }: Theme) =>
  StyleSheet.create({
  container: {
    flexGrow: 1,
    backgroundColor: colors.surface0,
    justifyContent: 'center',
    padding: spacing.xl,
  },
  card: {
    ...columnStyle('form'),
    backgroundColor: colors.surface1,
    borderRadius: radius.lg,
    padding: spacing.xl,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  logo: {
    ...typography.display,
    color: colors.primary,
    textAlign: 'center',
    letterSpacing: sz(2),
  },
  subTitle: {
    ...typography.caption,
    textAlign: 'center',
    color: colors.ink2,
    marginBottom: spacing.xl,
    marginTop: spacing.xs,
  },
  field: {
    marginBottom: spacing.md,
  },
  label: {
    ...typography.caption,
    color: colors.ink2,
    marginBottom: spacing.xs,
  },
  input: {
    backgroundColor: colors.surface0,
    borderRadius: radius.md,
    minHeight: sizes.touch,
    paddingHorizontal: spacing.md,
    color: colors.ink,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  btnLogin: {
    ...mainButtonStyle(scale.w),
    backgroundColor: colors.primary,
    minHeight: sizes.btn,
    borderRadius: radius.btn,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.lg,
  },
  btnLoginText: {
    ...typography.bodyL,
    color: colors.onPrimary,
  },
});

