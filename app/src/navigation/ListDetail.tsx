import React from 'react';
import { View } from 'react-native';
import { useTheme } from '../theme/scale';
import type { Layout } from './layout';

/**
 * List / detail for pane mode 2 (W >= 840 and H >= 480): the list pane (400), a 1 dp line, the detail. The tree has the SAME shape in
 * both modes, so crossing 839 <-> 840 or rotating does not remount the list: its scroll, its search field and its focus stay. With
 * one pane only the list is shown (the open item is then a stack screen); no empty pane is ever rendered.
 */
export const ListDetail: React.FC<{ panes: Layout['panes']; list: React.ReactNode; detail: React.ReactNode }> = ({ panes, list, detail }) => {
  const { colors } = useTheme();
  return (
    <View style={{ flex: 1, flexDirection: 'row' }}>
      <View style={panes ? { width: panes.listWidth } : { flex: 1, minWidth: 0 }}>{list}</View>
      {panes ? <View style={{ width: panes.gap, backgroundColor: colors.borderSubtle }} /> : null}
      {panes ? <View style={{ flex: 1, minWidth: 0 }}>{detail}</View> : null}
    </View>
  );
};
