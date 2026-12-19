import React, { useEffect, useState } from 'react';
import { View, Text, ActivityIndicator } from 'react-native';
import { MapTrifold } from 'phosphor-react-native/lib/module/icons/MapTrifold';
import { Cow } from 'phosphor-react-native/lib/module/icons/Cow';
import { Bell } from 'phosphor-react-native/lib/module/icons/Bell';
import { Broadcast } from 'phosphor-react-native/lib/module/icons/Broadcast';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { useSession } from '../state/session';
import { api } from '../services/api';

import { MapScreen } from '../screens/MapScreen';
import { HerdScreen } from '../screens/HerdScreen';
import { AlertsScreen } from '../screens/AlertsScreen';
import { AlertDetailScreen } from '../screens/AlertDetail';
import { CollarsScreen } from '../screens/CollarsScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { AnimalProfileScreen } from '../screens/AnimalProfileScreen';
import { LoginScreen } from '../screens/LoginScreen';
import { AddAnimalScreen } from '../screens/AddAnimalScreen';
import { FarmSelectScreen } from '../screens/FarmSelectScreen';
import { SteerScreen } from '../screens/SteerScreen';
import { PensScreen } from '../screens/PensScreen';
import { PenScreen } from '../screens/PenScreen';
import { TrackScreen } from '../screens/TrackScreen';
import { FenceEditorScreen } from '../screens/fence/FenceEditorScreen';
import { PushExplainScreen } from '../screens/PushExplainScreen';
import { OfflineMapsScreen } from '../screens/OfflineMapsScreen';
import { AlertOpenScreen } from '../screens/AlertOpenScreen';
import { PushOpener } from '../push/PushOpener';
import { navRef } from './navRef';
import { noticeShown } from '../state/topPad';
import { useClockWrong } from '../services/useClockWrong';
import { useAfter } from '../state/useAfter';
import { ModeBanner } from './ModeBanner';
import { HerdSelectionProvider } from '../state/herdSelection';
import { AlertSelectionProvider } from '../state/alertSelection';
import { CollarSelectionProvider } from '../state/collarSelection';
import { DeviceDetailScreen } from '../screens/DeviceDetail';
import { AdaptiveBar } from './AdaptiveBar';
import { useLayout } from './useLayout';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();
const MapStackNav = createNativeStackNavigator();

/** The Map tab holds its own stack: the pen list and a pen are part of it, so the bottom bar (the rail on a tablet) stays under them. */
function MapStack() {
  const { colors } = useTheme();
  return (
    <MapStackNav.Navigator initialRouteName="MapHome" screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.surface0 } }}>
      <MapStackNav.Screen name="MapHome" component={MapScreen} />
      <MapStackNav.Screen name="Pens" component={PensScreen} />
      <MapStackNav.Screen name="Pen" component={PenScreen} />
    </MapStackNav.Navigator>
  );
}

function MainTabs() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { t: tr } = useI18n();
  const layout = useLayout();
  const rail = layout.navKind === 'rail';
  const { user: sUser, farmId: sFarm } = useSession();
  const badgeKey = `${sUser?.id ?? ''}/${sFarm ?? ''}`;
  // the count belongs to one account + farm; null = never read for this one (not zero), failed = the last read failed
  const [badge, setBadge] = useState<{ key: string; count: number | null; failed: boolean }>({ key: badgeKey, count: null, failed: false });
  const active = badge.key === badgeKey ? badge.count : null;
  const activeFailed = badge.key === badgeKey && badge.failed;

  // real badge: number of active alerts, refreshed every minute. The only poller: the bar and the rail just display it.
  useEffect(() => {
    let alive = true;
    setBadge({ key: badgeKey, count: null, failed: false });
    const load = () =>
      api
        .getAlertStats()
        .then((s) => alive && setBadge({ key: badgeKey, count: s.activeTotal, failed: false }))
        // the last known count stays, flagged; with none known the badge shows "?" instead of looking like zero
        .catch(() => alive && setBadge((b) => (b.key === badgeKey ? { ...b, failed: true } : { key: badgeKey, count: null, failed: true })));
    load();
    const id = setInterval(load, 60000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [badgeKey]);

  // One navigator for every window size: only these options change, so crossing 600 keeps the tab, the stack and the screens mounted.
  return (
    <Tab.Navigator
      tabBar={(props) => <AdaptiveBar {...props} layout={layout} bottomInset={insets.bottom} />}
      screenOptions={{
        headerShown: false,
        tabBarPosition: rail ? 'left' : 'bottom',
        // bar: it owns the bottom inset. rail: the work area owns it (the rail pads itself)
        sceneStyle: { backgroundColor: colors.surface0, paddingBottom: rail ? insets.bottom : 0 },
      }}
    >
      <Tab.Screen name="Map" component={MapStack} options={{ tabBarLabel: tr('nav.map'), tabBarIcon: ({ color, size, focused }) => <MapTrifold color={color} size={size} weight={focused ? 'fill' : 'regular'} /> }} />
      <Tab.Screen name="Herd" component={HerdScreen} options={{ tabBarLabel: tr('nav.herd'), tabBarIcon: ({ color, size, focused }) => <Cow color={color} size={size} weight={focused ? 'fill' : 'regular'} /> }} />
      <Tab.Screen
        name="Alerts"
        component={AlertsScreen}
        options={{
          tabBarLabel: tr('nav.alerts'),
          tabBarIcon: ({ color, size, focused }) => <Bell color={color} size={size} weight={focused ? 'fill' : 'regular'} />,
          tabBarBadge: active !== null && active > 0 ? active : active === null && activeFailed ? '?' : undefined,
        }}
      />
      <Tab.Screen name="Collars" component={CollarsScreen} options={{ tabBarLabel: tr('nav.collars'), tabBarIcon: ({ color, size, focused }) => <Broadcast color={color} size={size} weight={focused ? 'fill' : 'regular'} /> }} />
    </Tab.Navigator>
  );
}

export function AppNavigator() {
  const { colors } = useTheme();
  const { user, ready, restoring, signingOut, banner, saveIssue, refreshMode } = useSession();
  const insets = useSafeAreaInsets();
  const { spacing, typography } = useTheme();
  const { t } = useI18n();
  const clockWrong = useClockWrong();
  const slowStart = useAfter(restoring, 4000); // a sleeping server: the first check may take up to a minute
  if (restoring || signingOut) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0, justifyContent: 'center', alignItems: 'center', gap: spacing.md }}>
        <ActivityIndicator color={colors.primary} />
        {signingOut && <Text accessibilityLiveRegion="polite" style={[typography.body, { color: colors.ink }]}>{t('auth.signingOut')}</Text>}
        {restoring && slowStart && <Text accessibilityLiveRegion="polite" style={[typography.body, { color: colors.ink2, textAlign: 'center', paddingHorizontal: 24 }]}>{t('login.waking')}</Text>}
      </View>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
    {noticeShown(banner, saveIssue, clockWrong) && <ModeBanner kind={banner} save={saveIssue} onRetry={refreshMode} />}
    <HerdSelectionProvider>
    <AlertSelectionProvider>
    <CollarSelectionProvider>
    <NavigationContainer ref={navRef}>
      <PushOpener />
      {/* Android is edge-to-edge from SDK 54: keep content out of the system bars, as before the upgrade. The top is handled per screen; the tab bar adds its own bottom inset. */}
      <Stack.Navigator
        screenOptions={({ route }) => ({
          headerShown: false,
          contentStyle: {
            backgroundColor: colors.surface0,
            paddingLeft: insets.left,
            paddingRight: insets.right,
            paddingBottom: route.name === 'Main' ? 0 : insets.bottom,
          },
        })}
      >
        {!user ? (
          <Stack.Screen name="Login" component={LoginScreen} />
        ) : !ready ? (
          <Stack.Screen name="FarmSelect" component={FarmSelectScreen} />
        ) : (
          <>
            <Stack.Screen name="Main" component={MainTabs} />
            <Stack.Screen name="Profile" component={AnimalProfileScreen} />
            <Stack.Screen name="Alert" component={AlertDetailScreen} />
            <Stack.Screen name="DeviceDetail" component={DeviceDetailScreen} />
            <Stack.Screen name="AddAnimal" component={AddAnimalScreen} />
            <Stack.Screen name="Steer" component={SteerScreen} />
            <Stack.Screen name="Track" component={TrackScreen} />
            <Stack.Screen name="PushExplain" component={PushExplainScreen} />
            <Stack.Screen name="OfflineMaps" component={OfflineMapsScreen} />
            <Stack.Screen name="AlertOpen" component={AlertOpenScreen} />
            <Stack.Screen name="FenceEditor" component={FenceEditorScreen} options={{ gestureEnabled: false }} />
            <Stack.Screen name="Settings" component={SettingsScreen} />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
    </CollarSelectionProvider>
    </AlertSelectionProvider>
    </HerdSelectionProvider>
    </View>
  );
}
