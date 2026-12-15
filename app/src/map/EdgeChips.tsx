// A small chip at the edge of the map for an animal that is OUT of its zone and too far to be in the first fit (farOutsiders): its name and distance, an
// arrow toward it; a tap flies there. Placed by the pure edgeChip (the camera centre and zoom), so it needs no native layer.
import React from 'react';
import { Text, View } from 'react-native';
import { ArrowUp } from 'phosphor-react-native/lib/module/icons/ArrowUp';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { Touch } from '../ui';
import { distanceText, edgeChip, type Box, type Cam, type Insets } from './edgeChip';

export interface FarAnimal { id: string; label: string; position: [number, number]; distanceM: number }
const CHIP = { w: 176, h: 48 };
const MAX_CHIPS = 3;

export const EdgeChips: React.FC<{ items: FarAnimal[]; cam: Cam | null; box: Box; insets: Insets; onFly: (a: FarAnimal) => void }> = ({ items, cam, box, insets, onFly }) => {
  const { colors, typography, radius, elevation } = useTheme();
  const { t } = useI18n();
  if (!cam || !items.length || box.w === 0) return null;
  const placed = items
    .slice(0, MAX_CHIPS)
    .map((a) => ({ a, at: edgeChip(cam, box, insets, a.position, CHIP) }))
    .filter((x): x is { a: FarAnimal; at: NonNullable<ReturnType<typeof edgeChip>> } => !!x.at);
  return (
    <>
      {placed.map(({ a, at }, i) => {
        const dist = distanceText(a.distanceM, t('map.far.m'), t('map.far.km'));
        return (
          <View key={a.id} pointerEvents="box-none" style={{ position: 'absolute', left: at.x - CHIP.w / 2, top: at.y - CHIP.h / 2 + i * 0, width: CHIP.w, height: CHIP.h }}>
            <Touch
              testID="map-edge-chip"
              radius={radius.lg}
              onPress={() => onFly(a)}
              accessibilityRole="button"
              accessibilityLabel={t('map.far.a11y', { name: a.label, dist })}
              style={{ flex: 1, flexDirection: 'row', alignItems: 'center', columnGap: 8, paddingHorizontal: 12, backgroundColor: colors.surface0, borderRadius: radius.lg, boxShadow: elevation.e2 }}
            >
              <View style={{ transform: [{ rotate: `${at.angleDeg}deg` }] }}>
                <ArrowUp size={20} color={colors.danger} weight="bold" />
              </View>
              <Text numberOfLines={1} style={[typography.labelL, { color: colors.ink, flexShrink: 1 }]}>{t('map.far.chip', { name: a.label, dist })}</Text>
            </Touch>
          </View>
        );
      })}
    </>
  );
};
