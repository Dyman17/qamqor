import React, { useRef, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppNavigator } from './navigation/AppNavigator';
import { ThemeProvider } from './theme/scale';
import { I18nProvider } from './i18n/provider';
import { SessionProvider, useSession } from './state/session';
import { PushProvider } from './push/PushProvider';
import { CrashScreen, ErrorBoundary } from './ui/ErrorBoundary';
import { recordFailure } from './ui/errorBoundaryState';

/** The navigator in an error boundary. "Перезапустить" changes the key, so the whole navigator mounts again; the session, the language and
 *  the push registration are above it and stay: nobody is signed out. */
function Shell() {
  const [run, setRun] = useState(0);
  const [repeated, setRepeated] = useState(false);
  const times = useRef<number[]>([]);
  const { signOut } = useSession();
  const onFail = () => {
    const r = recordFailure(times.current, Date.now());
    times.current = r.times;
    setRepeated(r.repeated);
  };
  // the 2nd failure in a short time: restart does not help; the second way is the normal sign-out (it also clears the offline cache)
  const onSignOut = () => {
    times.current = [];
    setRepeated(false);
    signOut();
    setRun((n) => n + 1);
  };
  return (
    <ErrorBoundary key={run} onFail={onFail} fallback={<CrashScreen onRestart={() => setRun((n) => n + 1)} onSignOut={repeated ? onSignOut : undefined} />}>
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
