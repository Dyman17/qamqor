import React, { useMemo } from 'react';
import { View, Text, StyleSheet, FlatList, TouchableOpacity } from 'react-native';
import { useTheme, Theme } from '../theme/scale';
import { useSession } from '../state/session';
import { useI18n } from '../i18n/provider';
import { useTopPad } from '../state/useTopPad';
import { columnStyle, mainButtonStyle } from '../navigation/layout';

export const FarmSelectScreen: React.FC = () => {
  const t = useTheme();
  const { typography } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
  const { memberships, selectFarm, signOut } = useSession();
  const { t: tr } = useI18n();

  return (
    <View style={[styles.container, { paddingTop: topPad }]}>
      <Text style={[typography.title1, { marginBottom: t.spacing.md }]} accessibilityRole="header">{tr('farm.title')}</Text>
      <FlatList
        data={memberships}
        keyExtractor={(m) => m.farmId}
        ListEmptyComponent={<Text style={typography.body}>{tr('farm.empty')}</Text>}
        renderItem={({ item }) => (
          <TouchableOpacity style={styles.row} onPress={() => selectFarm(item.farmId)} accessibilityRole="button">
            <Text style={typography.bodyL} numberOfLines={1}>{item.farmName}</Text>
            <Text style={styles.role}>{tr(item.role === 'OWNER' ? 'role.OWNER' : 'role.WORKER')}</Text>
          </TouchableOpacity>
        )}
      />
      <TouchableOpacity style={styles.out} onPress={signOut} accessibilityRole="button">
        <Text style={typography.body}>{tr('settings.logout')}</Text>
      </TouchableOpacity>
    </View>
  );
};

const createStyles = ({ colors, spacing, radius, typography, sizes }: Theme) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.surface0, ...columnStyle('form'), paddingHorizontal: spacing.lg },
    row: {
      minHeight: sizes.touch, minWidth: sizes.touch,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: spacing.md,
      backgroundColor: colors.surface1,
      borderRadius: radius.md,
      padding: spacing.md,
      marginBottom: spacing.sm,
      borderWidth: 1,
      borderColor: colors.borderSubtle,
    },
    role: { ...typography.caption, color: colors.ink2 },
    out: { minHeight: sizes.touch, minWidth: sizes.touch, justifyContent: 'center', alignItems: 'center', marginBottom: spacing.xl },
  });
