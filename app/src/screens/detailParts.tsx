import React, { useMemo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTheme } from '../theme/scale';

/** one labelled fact of a detail card: the label above, the value below (a long value wraps, never cut) */
export const Fact: React.FC<{ label: string; children: React.ReactNode; note?: string }> = ({ label, children, note }) => {
  const { colors, spacing, typography } = useTheme();
  const styles = useMemo(() => StyleSheet.create({ box: { gap: spacing.xs / 2, paddingVertical: spacing.xs } }), [spacing]);
  return (
    <View style={styles.box} accessible accessibilityLabel={`${label}: ${typeof children === 'string' ? children : ''}${note ? `. ${note}` : ''}`}>
      <Text style={[typography.caption, { color: colors.ink2 }]}>{label}</Text>
      {typeof children === 'string' ? <Text style={[typography.body, { color: colors.ink }]}>{children}</Text> : children}
      {note ? <Text style={[typography.caption, { color: colors.ink3 }]}>{note}</Text> : null}
    </View>
  );
};
