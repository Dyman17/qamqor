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
import { CollarsScreen } from '../screens/CollarsScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { AnimalProfileScreen } from '../screens/AnimalProfileScreen';
import { LoginScreen } from '../screens/LoginScreen';
import { AddAnimalScreen } from '../screens/AddAnimalScreen';
import { FarmSelectScreen } from '../screens/FarmSelectScreen';
import { SteerScreen } from '../screens/SteerScreen';
import { demoBannerShown } from '../state/topPad';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

function MainTabs() {
  const { colors, sizes, typography, spacing, sz } = useTheme();
  const insets = useSafeAreaInsets();
  const { t: tr } = useI18n();
  const [active, setActive] = useState(0);

  // real badge: number of active alerts, refreshed every minute
  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .getAlertStats()
        .then((s) => alive && setActive(s.activeTotal))
        .catch(() => {});
    load();
    const id = setInterval(load, 60000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: colors.surface3,
          borderTopWidth: 0,
          // an explicit height replaces the library's own safe-area math: add the bottom inset back, and room for the label (it was clipped)
          height: sizes.nav + sz(8) + insets.bottom,
          paddingBottom: spacing.sm + insets.bottom,
          paddingTop: spacing.sm,
          // left/right insets belong to the stack screen that holds the tabs (contentStyle): the bar must not add them a second time
          paddingHorizontal: 0,
        },
        tabBarLabelStyle: {
          fontSize: typography.nav.fontSize,
          lineHeight: typography.nav.lineHeight,
          fontWeight: typography.nav.fontWeight,
        },
        tabBarActiveTintColor: colors.onPrimary,
        tabBarInactiveTintColor: colors.navText,
      }}
    >
      <Tab.Screen name="Map" component={MapScreen} options={{ tabBarLabel: tr('nav.map'), tabBarIcon: ({ color, size, focused }) => <MapTrifold color={color} size={size} weight={focused ? 'fill' : 'regular'} /> }} />
      <Tab.Screen name="Herd" component={HerdScreen} options={{ tabBarLabel: tr('nav.herd'), tabBarIcon: ({ color, size, focused }) => <Cow color={color} size={size} weight={focused ? 'fill' : 'regular'} /> }} />
      <Tab.Screen
        name="Alerts"
        component={AlertsScreen}
        options={{
          tabBarLabel: tr('nav.alerts'),
          tabBarIcon: ({ color, size, focused }) => <Bell color={color} size={size} weight={focused ? 'fill' : 'regular'} />,
          tabBarBadge: active > 0 ? active : undefined,
          tabBarBadgeStyle: { backgroundColor: colors.signalMap, color: colors.ink },
        }}
      />
      <Tab.Screen name="Collars" component={CollarsScreen} options={{ tabBarLabel: tr('nav.collars'), tabBarIcon: ({ color, size, focused }) => <Broadcast color={color} size={size} weight={focused ? 'fill' : 'regular'} /> }} />
    </Tab.Navigator>
  );
}

export function AppNavigator() {
  const { colors } = useTheme();
  const { user, ready, restoring, dataMode } = useSession();
  const insets = useSafeAreaInsets();
  const { spacing, typography } = useTheme();
  const { t } = useI18n();
  if (restoring) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0, justifyContent: 'center' }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
    {demoBannerShown(ready, dataMode) && (
      <View
        accessibilityRole="alert"
        style={{ backgroundColor: colors.warning, paddingTop: insets.top + 2, paddingBottom: 4, paddingHorizontal: spacing.lg }}
      >
        <Text style={[typography.caption, { color: colors.onPrimary, fontWeight: '700', textAlign: 'center' }]}>
          {t(dataMode === 'AUTO' ? 'demo.banner.AUTO' : 'demo.banner.MANUAL')}
        </Text>
      </View>
    )}
    <NavigationContainer>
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
            <Stack.Screen name="AddAnimal" component={AddAnimalScreen} />
            <Stack.Screen name="Steer" component={SteerScreen} />
            <Stack.Screen name="Settings" component={SettingsScreen} />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
    </View>
  );
}
