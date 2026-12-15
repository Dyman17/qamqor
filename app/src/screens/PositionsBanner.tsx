import React, { useMemo } from 'react';
import { View } from 'react-native';
import { Banner } from '../ui/Feedback';
import { useI18n } from '../i18n/provider';
import { computeHeadline } from '../services/positionsHeadline';
import { headlineWarning } from '../services/hw';
import type { Animal, Gateway, AlertItem } from '../types';

/**
 * Honest note above the herd: shown only when positions may be outdated (a base is offline, a collar has been silent, a critical alert is open)
 * or not every animal is confirmed in place. It never says "all in place" itself.
 */
export const PositionsBanner: React.FC<{ animals: Animal[]; gateways: Gateway[] | null; alerts?: AlertItem[]; /** the read of the bases FAILED (not "there are none"): said out loud, never shown as an empty list of bases */ gatewaysFailed?: boolean; /** false where the animals outside the zone are already said by their own row (the map sheet): no duplicate */ withOutside?: boolean }> = ({ animals, gateways, alerts = [], gatewaysFailed = false, withOutside = true }) => {
  const { t, fmt } = useI18n();
  const text = useMemo(() => {
    const h = computeHeadline(animals, gateways, alerts, Date.now());
    return headlineWarning(h, withOutside && h.counts.danger > 0 ? [t('headline.outside', { n: h.counts.danger })] : [], t, fmt);
  }, [animals, gateways, alerts, t, fmt, withOutside]);
  if (!text && !gatewaysFailed) return null;
  return (
    <View>
      {!!text && <Banner kind="warning" text={text} />}
      {gatewaysFailed && <Banner kind="warning" text={t('gw.readFailed')} />}
    </View>
  );
};
