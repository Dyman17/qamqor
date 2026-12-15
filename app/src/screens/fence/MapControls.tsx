import React from 'react';
import { View } from 'react-native';
import { ArrowUUpLeft } from 'phosphor-react-native/lib/module/icons/ArrowUUpLeft';
import { ArrowUUpRightIcon as ArrowUUpRight } from 'phosphor-react-native/lib/module/icons/ArrowUUpRight';
import { Plus } from 'phosphor-react-native/lib/module/icons/Plus';
import { Minus } from 'phosphor-react-native/lib/module/icons/Minus';
import { CornersOutIcon as CornersOut } from 'phosphor-react-native/lib/module/icons/CornersOut';
import { useTheme } from '../../theme/scale';
import { Touch } from '../../ui';

/** one 56 x 56 zone of a plate over the map */
const Zone: React.FC<{ icon: typeof Plus; label: string; onPress: () => void; disabled?: boolean; testID: string; color?: string; radius?: number }> = ({ icon: Glyph, label, onPress, disabled, testID, color, radius = 0 }) => {
  const { colors } = useTheme();
  return (
    <Touch testID={testID} radius={radius} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} style={{ width: 56, height: 56, alignItems: 'center', justifyContent: 'center' }}>
      <Glyph size={24} color={disabled ? colors.disabledText : (color ?? colors.ink)} weight="regular" />
    </Touch>
  );
};

/** zoom and "show the whole border" at the right of the map (a column, 56 wide) */
export const ZoomColumn: React.FC<{ onZoom: (d: number) => void; onFit: () => void; labels: { zoomIn: string; zoomOut: string; fit: string } }> = ({ onZoom, onFit, labels }) => {
  const { colors, radius, elevation } = useTheme();
  return (
    <View style={{ rowGap: 12 }}>
      <View style={{ borderRadius: radius.lg, backgroundColor: colors.surface0, boxShadow: elevation.e2, overflow: 'hidden' }}>
        <Zone testID="fe-zoom-in" icon={Plus} label={labels.zoomIn} onPress={() => onZoom(1)} />
        <View style={{ height: 1, backgroundColor: colors.borderSubtle }} />
        <Zone testID="fe-zoom-out" icon={Minus} label={labels.zoomOut} onPress={() => onZoom(-1)} />
      </View>
      <View style={{ borderRadius: radius.lg, backgroundColor: colors.surface0, boxShadow: elevation.e2, overflow: 'hidden' }}>
        <Zone testID="fe-fit" icon={CornersOut} label={labels.fit} onPress={onFit} color={colors.primary} />
      </View>
    </View>
  );
};

/** undo and redo: one plate, two zones */
export const UndoPlate: React.FC<{ canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void; labels: { undo: string; redo: string } }> = ({ canUndo, canRedo, onUndo, onRedo, labels }) => {
  const { colors, radius, elevation } = useTheme();
  return (
    <View style={{ flexDirection: 'row', borderRadius: radius.lg, backgroundColor: colors.surface0, boxShadow: elevation.e2, overflow: 'hidden' }}>
      <Zone testID="fe-undo" icon={ArrowUUpLeft} label={labels.undo} onPress={onUndo} disabled={!canUndo} />
      <View style={{ width: 1, backgroundColor: colors.borderSubtle }} />
      <Zone testID="fe-redo" icon={ArrowUUpRight} label={labels.redo} onPress={onRedo} disabled={!canRedo} />
    </View>
  );
};
