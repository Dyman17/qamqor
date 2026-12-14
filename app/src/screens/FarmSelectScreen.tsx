import React from 'react';
import { View, Text, FlatList } from 'react-native';
import { Barn } from 'phosphor-react-native/lib/module/icons/Barn';
import { CaretRight } from 'phosphor-react-native/lib/module/icons/CaretRight';
import { useTheme } from '../theme/scale';
import { useSession } from '../state/session';
import { useI18n } from '../i18n/provider';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { StateBox } from '../components';
import { Button, Divider, ListRow, TopBar } from '../ui';

export const FarmSelectScreen: React.FC = () => {
  const { colors, typography } = useTheme();
  const topPad = useTopPad(0);
  const { memberships, selectFarm, signOut } = useSession();
  const { t: tr } = useI18n();

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0, ...columnStyle('list'), paddingTop: topPad }}>
      <TopBar title={tr('farm.title')} />
      <FlatList
        data={memberships}
        keyExtractor={(m) => m.farmId}
        ListEmptyComponent={<StateBox empty={tr('farm.empty')} />}
        ItemSeparatorComponent={() => <Divider inset={56} />}
        renderItem={({ item }) => (
          <ListRow
            leading={<Barn size={24} color={colors.ink2} weight="regular" />}
            trailing={<CaretRight size={24} color={colors.ink2} weight="regular" />}
            onPress={() => selectFarm(item.farmId)}
            accessibilityRole="button"
            accessibilityLabel={`${item.farmName}, ${tr(item.role === 'OWNER' ? 'role.OWNER' : 'role.WORKER')}`}
          >
            <Text style={[typography.bodyL, { fontWeight: '500' }]}>{item.farmName}</Text>
            <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr(item.role === 'OWNER' ? 'role.OWNER' : 'role.WORKER')}</Text>
          </ListRow>
        )}
      />
      <View style={{ paddingHorizontal: 4, paddingVertical: 24, alignItems: 'flex-start' }}>
        <Button variant="danger" label={tr('settings.logout')} onPress={signOut} />
      </View>
    </View>
  );
};
