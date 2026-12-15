import React from 'react';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppNavigator } from './navigation/AppNavigator';
import { ThemeProvider } from './theme/scale';
import { I18nProvider } from './i18n/provider';
import { SessionProvider } from './state/session';
import { PushProvider } from './push/PushProvider';

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <I18nProvider>
          <SessionProvider>
            <StatusBar style="dark" />
            <PushProvider>
              <AppNavigator />
            </PushProvider>
          </SessionProvider>
        </I18nProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
