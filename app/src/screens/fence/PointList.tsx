// The points of the border as a list (next.md 1.5): the same editing without the map. A row is the disc with its number and the
// coordinates; a row in error is red and says why; a tap opens its actions.
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { CaretDown } from 'phosphor-react-native/lib/module/icons/CaretDown';
import { CaretUp } from 'phosphor-react-native/lib/module/icons/CaretUp';
import { Crosshair } from 'phosphor-react-native/lib/module/icons/Crosshair';
import { useTheme } from '../../theme/scale';
import { useI18n } from '../../i18n/provider';
import { Button, Divider, Touch } from '../../ui';
import type { Pt } from '../../fence/geometry';
import type { StatusLine } from '../../fence/status';

export const fmtCoord = (n: number): string => n.toFixed(5);
export const coordsText = (p: Pt): string => `${fmtCoord(p[1])}, ${fmtCoord(p[0])}`;

export const PointList: React.FC<{
  points: Pt[];
  status: StatusLine;
  readOnly: boolean;
  canDelete: boolean;
  /** the tablet panel shows the list beside the map: "move here" instead of "on the map" */
  beside: boolean;
  selected: number | null;
  onEdit: (i: number) => void;
  onInsertAfter: (i: number) => void;
  onShow: (i: number) => void;
  onDelete: (i: number) => void;
  onAdd: () => void;
}> = ({ points, status, readOnly, canDelete, beside, selected, onEdit, onInsertAfter, onShow, onDelete, onAdd }) => {
  const { colors, typography } = useTheme();
  const { t } = useI18n();
  const [open, setOpen] = useState<number | null>(null);
  const n = points.length;
  return (
    <View>
      {points.map((p, i) => {
        const bad = status.badPoints.includes(i);
        const expanded = open === i;
        const sideBad = status.badEdges.includes(i);
        return (
          <View key={i}>
            {i > 0 ? <Divider inset={72} /> : null}
            <Touch
              testID={`fe-row-${i + 1}`}
              onPress={() => setOpen(expanded ? null : i)}
              accessibilityRole="button"
              accessibilityLabel={t('fe.pt.a11y', { i: i + 1, lat: fmtCoord(p[1]), lng: fmtCoord(p[0]) })}
              accessibilityState={{ expanded }}
              style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', columnGap: 16, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: selected === i ? colors.surface1 : undefined }}
            >
              <View style={{ width: 40, height: 40, borderRadius: 20, borderWidth: bad ? 3 : 2, borderColor: bad ? colors.danger : colors.ink, backgroundColor: colors.surface0, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={[typography.labelL, { color: bad ? colors.danger : colors.ink }]}>{i + 1}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[typography.bodyL, typography.tabular]}>{coordsText(p)}</Text>
                {sideBad ? <Text style={[typography.bodySm, { color: colors.danger }]}>{t('fe.pt.side', { a: i + 1, b: ((i + 1) % n) + 1 })}</Text> : null}
              </View>
              {expanded ? <CaretUp size={20} color={colors.ink2} weight="regular" /> : <CaretDown size={20} color={colors.ink2} weight="regular" />}
            </Touch>
            {expanded ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, rowGap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
                {!readOnly ? <Button testID={`fe-act-edit-${i + 1}`} size="sm" variant="tonal" label={t('fe.pt.edit')} onPress={() => onEdit(i)} /> : null}
                {!readOnly ? <Button testID={`fe-act-after-${i + 1}`} size="sm" variant="tonal" label={t('fe.pt.after')} onPress={() => onInsertAfter(i)} /> : null}
                <Button testID={`fe-act-show-${i + 1}`} size="sm" variant="tonal" icon={Crosshair} label={beside ? t('fe.moveHere') : t('fe.pt.onMap')} onPress={() => onShow(i)} />
                {!readOnly ? <Button testID={`fe-act-del-${i + 1}`} size="sm" variant="danger" label={t('fe.pt.del')} disabled={!canDelete} onPress={() => { setOpen(null); onDelete(i); }} /> : null}
              </View>
            ) : null}
          </View>
        );
      })}
      {!readOnly ? (
        <View style={{ paddingHorizontal: 16, paddingTop: 16 }}>
          <Button testID="fe-add-coords" variant="outlined" size="lg" block label={t('fe.pt.byCoords')} onPress={onAdd} />
        </View>
      ) : null}
    </View>
  );
};
