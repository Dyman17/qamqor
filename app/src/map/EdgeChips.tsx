// A small chip at the edge of the map for an animal that is OUT of its zone and is not on the visible part of the map (after a pan or a zoom, or too far for the
// first fit): its name and the distance to the pen, an arrow toward it; a tap flies there. Placed by the pure edgeChip (the camera centre and zoom), so it needs no native layer.
import React from 'react';
import { Text, View } from 'react-native';
import { ArrowUp } from 'phosphor-react-native/lib/module/icons/ArrowUp';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { Touch } from '../ui';
import { edgeChip, type Box, type Cam, type Insets } from './edgeChip';
import { distanceLabel } from './outside';

export interface FarAnimal { id: string; label: string; position: [number, number]; distanceM: number }
const CHIP = { w: 176, h: 48 };
const MAX_CHIPS = 3;
/** gap between two chips that would sit on the same spot */
const STACK_GAP = 4;

export const EdgeChips: React.FC<{ items: FarAnimal[]; cam: Cam | null; box: Box; insets: Insets; onFly: (a: FarAnimal) => void }> = ({ items, cam, box, insets, onFly }) => {
  const { colors, typography, radius, elevation } = useTheme();
  const { t } = useI18n();
  if (!cam || !items.length || box.w === 0) return null;
  const found = items
    .map((a) => ({ a, at: edgeChip(cam, box, insets, a.position, CHIP) }))
    .filter((x): x is { a: FarAnimal; at: NonNullable<ReturnType<typeof edgeChip>> } => !!x.at)
    .slice(0, MAX_CHIPS);
  // two animals off the same edge would put their chips on one spot: the later one is moved along the edge, within the free area
  const placed: typeof found = [];
  for (const x of found) {
    let y = x.at.y;
    const lo = insets.top + CHIP.h / 2 + 8, hi = box.h - insets.bottom - CHIP.h / 2 - 8;
    for (let guard = 0; guard < MAX_CHIPS; guard++) {
      const hit = placed.find((p) => Math.abs(p.at.x - x.at.x) < CHIP.w && Math.abs(p.at.y - y) < CHIP.h + STACK_GAP);
      if (!hit) break;
      y = y + CHIP.h + STACK_GAP <= hi ? hit.at.y + CHIP.h + STACK_GAP : hit.at.y - CHIP.h - STACK_GAP;
    }
    placed.push({ a: x.a, at: { ...x.at, y: Math.max(lo, Math.min(hi, y)) } });
  }
  return (
    <>
      {placed.map(({ a, at }) => {
        const dist = distanceLabel(a.distanceM, t('map.far.m'), t('map.far.km'));
        return (
          <View key={a.id} pointerEvents="box-none" style={{ position: 'absolute', left: at.x - CHIP.w / 2, top: at.y - CHIP.h / 2, width: CHIP.w, height: CHIP.h }}>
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
