import React, { useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppNavigator } from './navigation/AppNavigator';
import { ThemeProvider } from './theme/scale';
import { I18nProvider } from './i18n/provider';
import { SessionProvider } from './state/session';
import { PushProvider } from './push/PushProvider';
import { CrashScreen, ErrorBoundary } from './ui/ErrorBoundary';

/** The navigator in an error boundary. "Перезапустить" changes the key, so the whole navigator mounts again; the session, the language and
 *  the push registration are above it and stay: nobody is signed out. */
function Shell() {
  const [run, setRun] = useState(0);
  return (
    <ErrorBoundary key={run} fallback={<CrashScreen onRestart={() => setRun((n) => n + 1)} />}>
      <AppNavigator />
    </ErrorBoundary>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <I18nProvider>
          <SessionProvider>
            <StatusBar style="dark" />
            <PushProvider>
              <Shell />
            </PushProvider>
          </SessionProvider>
        </I18nProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
