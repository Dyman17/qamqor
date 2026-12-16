import { KeyboardShell, FormScroll, FormInput } from '../keyboard';
import React, { useState, useRef, useEffect } from 'react';
import { View, Text, TextInput } from 'react-native';
import { Eye } from 'phosphor-react-native/lib/module/icons/Eye';
import { EyeSlash } from 'phosphor-react-native/lib/module/icons/EyeSlash';
import { useTheme } from '../theme/scale';
import { api } from '../services/api';
import { errorTx } from '../services/errors';
import { useI18n } from '../i18n/provider';
import { LanguageLinks } from '../i18n/LanguageLinks';
import { OFFERED_LANGS } from '../i18n/flags';
import { tx } from '../i18n/translate';
import type { Tx } from '../i18n/types';
import { useSession } from '../state/session';
import { createAttemptRunner } from '../state/attemptRunner';
import { useTopPad } from '../state/useTopPad';
import { useLayout } from '../navigation/useLayout';
import { RAIL_FROM } from '../navigation/layout';
import { usePending } from '../push/pending';
import { Banner, Button, Field, GLYPH_ROOM, IconButton } from '../ui';
import { errorTarget, PASSWORD_MAX_BYTES, utf8Bytes } from './loginErrors';

export const LoginScreen: React.FC = () => {
  const { colors, typography } = useTheme();
  const wide = useLayout().w >= RAIL_FROM;
  const pendingOpen = !!usePending();
  const [showPassword, setShowPassword] = useState(false);
  const { signIn, signOutIssue, retrySignOut, restoreIssue, retryRestore, restoring, authEpoch } = useSession();
  const topPad = useTopPad(48); // the status bar is not covered by anything on the login screen
  const { t: tr, tx: txt } = useI18n();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [farmName, setFarmName] = useState('');
  const [busy, setBusy] = useState(false);
  const [waking, setWaking] = useState(false);
  const [error, setError] = useState<Tx | null>(null);
  // one attempt at a time; an answer that arrives after a cancel, a restore, a logout or leaving the screen signs nobody in
  const runner = useRef(createAttemptRunner()).current;
  useEffect(() => () => runner.cancel(), [runner]);
  useEffect(() => {
    if (restoring) {
      runner.cancel();
      setBusy(false);
      setWaking(false);
    }
  }, [restoring, runner]);

  const cancel = () => {
    runner.cancel();
    setBusy(false);
    setWaking(false);
  };

  const nameRef = useRef<TextInput>(null);
  const farmRef = useRef<TextInput>(null);
  const emailRef = useRef<TextInput>(null);
  const passRef = useRef<TextInput>(null);
  const inFlight = useRef(false); // a second Go / tap in the same tick, before `busy` has rendered
  useEffect(() => {
    inFlight.current = busy;
  }, [busy]);

  const submit = () => {
    if (busy || inFlight.current) return;
    const em = email.trim();
    if (!em || !password) return setError(tx('login.err.credentials'));
    if (mode === 'register') {
      if (!fullName.trim()) return setError(tx('login.err.name'));
      if (password.length < 8) return setError(tx('login.err.passwordShort'));
      if (utf8Bytes(password) > PASSWORD_MAX_BYTES) return setError(tx('login.err.passwordLong'));
    }
    inFlight.current = true;
    setBusy(true);
    setWaking(false);
    setError(null);
    const submittedEpoch = authEpoch; // a logout while this form is open moves the epoch: the answer is then refused
    const reg = { email: em, password, fullName: fullName.trim(), ...(farmName.trim() ? { farmName: farmName.trim() } : {}) };
    runner.run((signal) => (mode === 'login' ? api.login(em, password, signal) : api.register(reg, signal)), {
      onWaking: () => setWaking(true),
      onSuccess: (res) => {
        setBusy(false);
        setWaking(false);
        signIn(res, { epoch: submittedEpoch });
      },
      onError: (e, timedOut) => {
        setBusy(false);
        setWaking(false);
        setError(timedOut ? tx('login.err.timeout') : errorTx(e, mode === 'register' ? 'email' : undefined));
      },
    });
  };

  const target = error ? errorTarget(error.k, { email: !!email.trim(), password: !!password }) : null;
  const fieldError = (f: 'name' | 'email' | 'password') => (error && target === f ? txt(error) : null);
  // wide: the main button is content-sized and sits on the left edge of the column, so the quiet buttons share that edge (the 12 dp
  // inner padding of a text button is pulled out so the labels, not the invisible boxes, line up); phone: centred under the full-width button
  const quietStyle = { alignSelf: 'flex-start', marginLeft: -(12 + GLYPH_ROOM) } as const; // on the left edge of the form on every width
  const toggleMode = () => {
    setError(null);
    setMode(mode === 'login' ? 'register' : 'login');
  };

  return (
    <KeyboardShell>
      <FormScroll
        style={{ flex: 1, backgroundColor: colors.surface0 }}
        contentContainerStyle={{ flexGrow: 1, justifyContent: wide ? 'center' : 'flex-start', paddingTop: topPad, paddingBottom: 24, paddingHorizontal: 16 }}
      >
        <View style={{ width: '100%', maxWidth: 400, alignSelf: 'center', rowGap: 16 }}>
          <View style={{ rowGap: 4 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', columnGap: 8 }}>
              <Text style={{ ...typography.title1, fontSize: 32, lineHeight: 40, fontWeight: '700', color: colors.primary }}>Qamqor</Text>
              <View style={{ marginRight: -8 }}>{OFFERED_LANGS.length > 1 ? <LanguageLinks /> : null}</View>
            </View>
            <Text style={[typography.body, { color: colors.ink2 }]}>{tr('login.subtitle')}</Text>
          </View>

          {(signOutIssue || restoreIssue) && (
            <Banner
              kind="warning"
              text={tr(signOutIssue ? 'login.signOutIssue' : 'login.restoreIssue')}
              actionLabel={busy ? undefined : tr(signOutIssue ? 'login.signOutRetry' : 'common.retry')}
              onAction={signOutIssue ? retrySignOut : retryRestore}
            />
          )}

          {pendingOpen ? <Banner testID="login-pending-open" kind="neutral" text={tr('push.login')} /> : null}

          {mode === 'register' && (
            <>
              <Field ref={nameRef} label={tr('login.name')} error={fieldError('name')} value={fullName} maxLength={120} onChangeText={setFullName} autoComplete="name" textContentType="name" returnKeyType="next" blurOnSubmit={false} onSubmitEditing={() => farmRef.current?.focus()} />
              <Field ref={farmRef} label={tr('login.farmName')} accessibilityLabel={tr('login.farmName.a11y')} value={farmName} maxLength={120} onChangeText={setFarmName} autoComplete="organization" returnKeyType="next" blurOnSubmit={false} onSubmitEditing={() => emailRef.current?.focus()} />
            </>
          )}

          <Field
            ref={emailRef}
            testID="login-email"
            label={tr('login.email')}
            error={fieldError('email')}
            value={email}
            maxLength={254}
            onChangeText={setEmail}
            keyboardType="email-address"
            inputMode="email"
            autoComplete="email"
            textContentType="emailAddress"
            returnKeyType="next"
            blurOnSubmit={false}
            onSubmitEditing={() => passRef.current?.focus()}
            autoCapitalize="none"
            autoCorrect={false}
          />

          <Field
            ref={passRef}
            testID="login-password"
            label={tr('login.password')}
            error={fieldError('password')}
            value={password}
            onChangeText={setPassword}
            secureTextEntry={!showPassword}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            textContentType={mode === 'login' ? 'password' : 'newPassword'}
            returnKeyType="go"
            onSubmitEditing={submit}
            trailing={<IconButton icon={showPassword ? EyeSlash : Eye} label={tr(showPassword ? 'login.hidePassword' : 'login.showPassword')} onPress={() => setShowPassword((v) => !v)} />}
          />

          {busy && waking && <Text accessibilityLiveRegion="polite" style={[typography.bodySm, { color: colors.ink2 }]}>{tr('login.waking')}</Text>}
          {error && target === 'form' && <Banner kind="danger" text={txt(error)} />}

          <Button testID="login-submit" block label={tr(mode === 'login' ? 'login.submit' : 'login.register')} loading={busy} onPress={submit} />

          {busy && <Button variant="text" label={tr('common.cancel')} onPress={cancel} style={quietStyle} />}

          <Button variant="text" label={tr(mode === 'login' ? 'login.toRegister' : 'login.toLogin')} disabled={busy} onPress={toggleMode} style={quietStyle} />
        </View>
      </FormScroll>
    </KeyboardShell>
  );
};
