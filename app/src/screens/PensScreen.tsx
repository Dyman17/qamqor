import React from 'react';
import { View, Text, ScrollView } from 'react-native';
import { Polygon } from 'phosphor-react-native/lib/module/icons/Polygon';
import { Plus } from 'phosphor-react-native/lib/module/icons/Plus';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { StateBox, DemoBadge } from '../components';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { Banner, Divider, Fab, ListRow, Snackbar, TopBar } from '../ui';
import { useSession } from '../state/session';
import { useNotice } from '../state/useNotice';
import { penTally } from '../services/deliveryText';
import { PenGlyph } from './DeliveryMark';
import { usePenData } from './penData';

/** The list of pens (next.md section 0 and 2): a row per pen; its icon is the DELIVERY of the border to the collars, its third line says how many collars have it. */
export const PensScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const { colors, typography } = useTheme();
  const { t: tr, fmt } = useI18n();
  const topPad = useTopPad(0);
  const { pens, animals, collars, deliveries } = usePenData(navigation);
  const list = pens.data ?? [];
  const { canEditBoundaries } = useSession();
  const [notice, clearNotice] = useNotice(navigation);
  const reload = () => {
    pens.reload();
    animals.reload();
    collars.reload();
  };
  return (
    <View testID="pens-screen" style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={[{ paddingTop: topPad, paddingBottom: canEditBoundaries ? 96 : 64 }, columnStyle('list')]}>
        <TopBar title={tr('pens.title')} count={pens.data ? String(list.length) : null} onBack={() => navigation.goBack()} backLabel={tr('pens.back')} backTestID="pens-back" />
        <StateBox loading={pens.loading && !pens.data} rows={4} error={pens.error} onRetry={reload} empty={pens.data && list.length === 0 ? tr('pens.empty') : null} emptyIcon={Polygon} emptyHint={canEditBoundaries ? tr('pens.empty.hint') : undefined} />
        {pens.data && !collars.loading && collars.error ? <Banner kind="danger" text={collars.error} actionLabel={tr('common.retry')} onAction={collars.reload} /> : null}
        {list.map((p, i) => {
          const d = deliveries.get(p.id);
          const tally = d ? penTally(tr, d) : null;
          const count = animals.data ? animals.data.filter((a) => a.penId === p.id).length : p.animalsCount;
          const countText = count === 0 ? tr('pens.noAnimals') : tr('pens.animals', { n: count });
          const area = `${tr('pens.area', { n: fmt.num(p.areaHa, { minFrac: 1, maxFrac: 1 }) })}`;
          const name = p.isDemo ? tr('map.demoName', { name: p.name }) : p.name;
          return (
            <View key={p.id}>
              {i > 0 ? <Divider inset={56} /> : null}
              <ListRow
                testID={`pens-row-${p.id}`}
                leading={<PenGlyph kind={d?.kind ?? 'unavailable'} />}
                accessibilityRole="button"
                accessibilityLabel={[name, countText, area, tally?.text].filter(Boolean).join(', ')}
                onPress={() => navigation.navigate('Pen', { penId: p.id })}
              >
                <Text style={[typography.bodyL, { fontWeight: '500' }]}>{name}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8 }}>
                  {p.isDemo ? <DemoBadge /> : null}
                  <Text style={[typography.bodySm, typography.tabular, { color: colors.ink2, flexShrink: 1 }]}>{`${countText} · ${area}`}</Text>
                </View>
                {tally ? <Text testID={`pens-tally-${p.id}`} style={[typography.bodySm, { fontWeight: tally.tone === 'danger' ? '500' : '400', color: tally.tone === 'danger' ? colors.danger : colors.ink2 }]}>{tally.text}</Text> : null}
              </ListRow>
            </View>
          );
        })}
      </ScrollView>
      {canEditBoundaries ? <Fab testID="pens-add" label={tr('fe.addPen')} icon={Plus} onPress={() => navigation.navigate('FenceEditor', { penId: null })} style={{ position: 'absolute', right: 16, bottom: 16 }} /> : null}
      {notice ? <Snackbar testID="pens-notice" message={tr(notice as never)} onDone={clearNotice} bottom={88} /> : null}
    </View>
  );
};
