import React, { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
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
  animal: { status: string; lat: number; lng: number };
  buttonLabel: string;
  accessibilityLabel: string;
  onOpen: () => void;
  testID?: string;
}> = ({ fence, animal, buttonLabel, accessibilityLabel, onOpen, testID }) => {
  const { colors, typography, radius, elevation } = useTheme();
  const [box, setBox] = useState({ w: 0, h: 152 });
  const ring = fence?.ring ?? [];
  const fit = useMemo(() => fitMini([...ring, { lat: animal.lat, lng: animal.lng }], box, { right: 8, bottom: 8, w: 112, h: 40 }), [ring, animal.lat, animal.lng, box]);
  const size = markerSize(animal.status);
  const pts = fit ? fit.xy.slice(0, ring.length) : [];
  const a = fit ? fit.xy[fit.xy.length - 1] : null;
  return (
    <Touch
      testID={testID}
      radius={radius.lg}
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onLayout={(e: LayoutChangeEvent) => setBox({ w: e.nativeEvent.layout.width, h: 152 })}
      style={{ height: 152, overflow: 'hidden', backgroundColor: colors.mapLand }}
    >
      {fit ? (
        <>
          <Svg width={box.w} height={152} style={{ position: 'absolute', left: 0, top: 0 }} pointerEvents="none">
            {pts.length > 2 ? <Polygon points={pts.map((p) => `${p.x},${p.y}`).join(' ')} fill={colors.fenceFill} stroke={colors.mapLine} strokeWidth={1.5} strokeLinejoin="round" /> : null}
          </Svg>
          {a ? (
            <View pointerEvents="none" style={{ position: 'absolute', left: a.x - size / 2, top: a.y - size / 2 }}>
              <StatusMark status={animal.status} size={size} map />
            </View>
          ) : null}
        </>
      ) : null}
      <View
        pointerEvents="none"
        style={{ position: 'absolute', right: 8, bottom: 8, minHeight: 40, flexDirection: 'row', alignItems: 'center', columnGap: 8, paddingHorizontal: 12, borderRadius: radius.md, backgroundColor: colors.surface0, boxShadow: elevation.e1 }}
      >
        <MapTrifold size={20} color={colors.ink} weight="regular" />
        <Text style={[typography.labelL, { color: colors.ink, paddingHorizontal: 2 }]}>{buttonLabel}</Text>
      </View>
    </Touch>
  );
};
