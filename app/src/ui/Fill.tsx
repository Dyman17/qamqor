import React from 'react';
import { StyleSheet, View } from 'react-native';

/**
 * A coloured, rounded fill that is MOUNTED when the colour appears (and keyed by it), never a backgroundColor changed on a view that was
 * transparent. On Android (RN 0.85) a view that has no background drawable at first and gets a colour at an update can draw it
 * square-cornered although its borderRadius is set (the selected tab's pill after a tab switch, emulator run 49417719430); a view that is
 * created with the colour is rounded. zIndex -1: on web the svg icons are not positioned and would paint under a positioned fill (RN-web Views are stacking contexts, so -1 stays inside the host).
 */
export const Fill: React.FC<{ color: string | null | undefined; radius: number }> = ({ color, radius }) =>
  color && color !== 'transparent' ? <View key={color} pointerEvents="none" style={[StyleSheet.absoluteFill, { zIndex: -1, borderRadius: radius, backgroundColor: color }]} /> : null;
