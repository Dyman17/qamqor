import React from 'react';
import { CheckCircle } from 'phosphor-react-native/lib/module/icons/CheckCircle';
import { useTheme } from '../theme/scale';
import { StatusMark } from '../components';
import type { AlertItem } from '../types';

/** The mark of an event (design v5, system.md 8 "Оповещения"): an open event is the shape of its severity (triangle, diamond, circle), an
 *  accepted one is the quiet ring, a closed one a check mark. */
export const AlertMark: React.FC<{ item: Pick<AlertItem, 'severity' | 'status'> }> = ({ item }) => {
  const { colors } = useTheme();
  if (item.status === 'RESOLVED') return <CheckCircle size={24} color={colors.ink2} weight="regular" />;
  if (item.status === 'ACKNOWLEDGED') return <StatusMark status="offline" />;
  return <StatusMark status={item.severity === 'CRITICAL' ? 'danger' : item.severity === 'WARNING' ? 'warning' : 'ok'} />;
};

/** colour of the title: only an OPEN event is loud */
export function alertInk(item: Pick<AlertItem, 'severity' | 'status'>, c: { danger: string; warning: string; ink: string; ink2: string }): string {
  if (item.status === 'ACKNOWLEDGED') return c.ink2;
  if (item.status !== 'ACTIVE') return c.ink;
  return item.severity === 'CRITICAL' ? c.danger : item.severity === 'WARNING' ? c.warning : c.ink;
}

