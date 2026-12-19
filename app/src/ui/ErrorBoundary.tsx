import React from 'react';
import { Text, View } from 'react-native';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { Button } from './Button';
import { BOUNDARY_START, boundaryFailed, type BoundaryState } from './errorBoundaryState';

/** Catches an error thrown while rendering the tree below it and shows `fallback` in its place. It never signs anyone out: the session lives above it. */
export class ErrorBoundary extends React.Component<{ fallback: React.ReactNode; children: React.ReactNode; onFail?: () => void }, BoundaryState> {
  state: BoundaryState = BOUNDARY_START;
  static getDerivedStateFromError(): BoundaryState {
    return boundaryFailed();
  }
  componentDidCatch(error: unknown) {
    if (__DEV__) console.warn('[qamqor] the screen failed', error);
    this.props.onFail?.();
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** The plain screen of a failure: what happened, one button. "Перезапустить" mounts the tree again; the person stays signed in. */
export const CrashScreen: React.FC<{ onRestart: () => void; /** a repeated failure: a second way out, sign out and clear the offline cache */ onSignOut?: () => void }> = ({ onRestart, onSignOut }) => {
  const { colors, typography } = useTheme();
  const { t } = useI18n();
  return (
    <View testID="crash-screen" style={{ flex: 1, backgroundColor: colors.surface0, justifyContent: 'center', paddingHorizontal: 24, rowGap: 16 }}>
      <Text accessibilityRole="header" style={[typography.title1, { color: colors.ink }]}>{t('error.title')}</Text>
      <Text style={[typography.body, { color: colors.ink2 }]}>{t('error.body')}</Text>
      <Button testID="crash-restart" block label={t('error.restart')} onPress={onRestart} />
      {onSignOut ? <Button testID="crash-signout" block variant="tonal" label={t('error.signout')} onPress={onSignOut} /> : null}
    </View>
  );
};
