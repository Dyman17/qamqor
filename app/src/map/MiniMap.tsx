import React, { useMemo, useState } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import type { LayoutChangeEvent } from 'react-native';
import Svg, { Polygon } from 'react-native-svg';
import { MapTrifold } from 'phosphor-react-native/lib/module/icons/MapTrifold';
import { useTheme } from '../theme/scale';
import { Touch } from '../ui/Touch';
import { StatusMark } from '../components';
import { markerSize } from './markers';
import { fitMini } from './miniFit';
import type { MapFence } from './types';

/**
 * The mini-map of a profile or an alert (system.md section 5): 152 high, radius 16, the pen and the animal whole with a 16 margin, free of
 * the "На карте" button; a tap anywhere opens the big map with this animal. A DRAWING, not a second map: the quiet ground of the scheme,
 * the pen from the farm's data and the animal where it was last seen. No roads, no terrain, no scale: nothing here is invented.
 */
export const MiniMap: React.FC<{
  fence: MapFence | null;
  /** the animals to show: one in a profile, the pen's herd on the pen screen */
  animals: { status: string; lat: number; lng: number }[];
  buttonLabel: string;
  accessibilityLabel: string;
  onOpen: () => void;
  testID?: string;
  /** no "На карте" chip: the screen has its own button for the same action (the card stays tappable, with the same label) */
  noChip?: boolean;
}> = ({ fence, animals, buttonLabel, accessibilityLabel, onOpen, testID, noChip }) => {
  const { colors, typography, radius, elevation } = useTheme();
  // 152 dp on a phone, 240 on a tablet (a wide card is not a thin strip, audit 3)
  const H = useWindowDimensions().width >= 840 ? 240 : 160;
  const [box, setBox] = useState({ w: 0, h: H });
  const ring = fence?.ring ?? [];
  const fit = useMemo(() => fitMini([...ring, ...animals.map((a) => ({ lat: a.lat, lng: a.lng }))], box, noChip ? { right: 0, bottom: 0, w: 0, h: 0 } : { right: 8, bottom: 8, w: 112, h: 40 }), [ring, animals, box, noChip]);
  const pts = fit ? fit.xy.slice(0, ring.length) : [];
  const marks = fit ? fit.xy.slice(ring.length).map((xy, i) => ({ xy, status: animals[i].status })) : [];
  return (
    <Touch
      testID={testID}
      radius={radius.lg}
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onLayout={(e: LayoutChangeEvent) => setBox({ w: e.nativeEvent.layout.width, h: H })}
      style={{ height: H, overflow: 'hidden', backgroundColor: colors.mapLand }}
    >
      {fit ? (
        <>
          <Svg width={box.w} height={H} style={{ position: 'absolute', left: 0, top: 0 }} pointerEvents="none">
            {pts.length > 2 ? <Polygon points={pts.map((p) => `${p.x},${p.y}`).join(' ')} fill={colors.fenceFill} stroke={colors.mapLine} strokeWidth={1.5} strokeLinejoin="round" /> : null}
          </Svg>
          {marks.map((m, i) => {
            const size = markerSize(m.status);
            return (
              <View key={i} pointerEvents="none" style={{ position: 'absolute', left: m.xy.x - size / 2, top: m.xy.y - size / 2 }}>
                <StatusMark status={m.status} size={size} map />
              </View>
            );
          })}
        </>
      ) : null}
      {noChip ? null : <View
        pointerEvents="none"
        style={{ position: 'absolute', right: 8, bottom: 8, minHeight: 40, flexDirection: 'row', alignItems: 'center', columnGap: 8, paddingHorizontal: 12, borderRadius: radius.md, backgroundColor: colors.surface0, boxShadow: elevation.e1 }}
      >
        <MapTrifold size={20} color={colors.ink} weight="regular" />
        <Text style={[typography.labelL, { color: colors.ink, paddingHorizontal: 2 }]}>{buttonLabel}</Text>
      </View>}
    </Touch>
  );
};
