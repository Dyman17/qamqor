import React from 'react';
import { GearSix } from 'phosphor-react-native/lib/module/icons/GearSix';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { useLayout } from '../navigation/useLayout';
import { IconButton } from './Button';

/** Settings from the tab headers of a PHONE (language and sign-out live there): a 48 dp gear. With the rail (wide window) Settings is its own cell, so nothing here. */
export const SettingsLink: React.FC<{ navigation: any }> = ({ navigation }) => {
  const { colors } = useTheme();
  const { t } = useI18n();
  const layout = useLayout();
  if (layout.navKind === 'rail') return null;
  return <IconButton testID="top-settings" icon={GearSix} label={t('settings.title')} onPress={() => navigation.navigate('Settings')} color={colors.ink2} />;
};
