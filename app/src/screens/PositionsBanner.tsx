import React, { useMemo } from 'react';
import { View } from 'react-native';
import { Banner } from '../ui/Feedback';
import { useI18n } from '../i18n/provider';
import { computeHeadline } from '../services/positionsHeadline';
import { headlineWarning } from '../services/hw';
import { positionConfidence } from '../map/confidence';
import type { Animal, Gateway, AlertItem } from '../types';

/**
 * Honest note above the herd: shown only when positions may be outdated (a base is offline, a collar has been silent, a critical alert is open)
 * or not every animal is confirmed in place. It never says "all in place" itself.
 */
export const PositionsBanner: React.FC<{ animals: Animal[]; gateways: Gateway[] | null; alerts?: AlertItem[]; /** the read of the bases FAILED (not "there are none"): said out loud, never shown as an empty list of bases */ gatewaysFailed?: boolean; /** false where the animals outside the zone are already said by their own row (the map sheet): no duplicate */ withOutside?: boolean; /** the small sheet: ONE short line (what is stale, by name or by number), the full text only in the expanded sheet; text is never cut */ compact?: boolean }> = ({ animals, gateways, alerts = [], gatewaysFailed = false, withOutside = true, compact = false }) => {
  const { t, fmt } = useI18n();
  const { text, full } = useMemo(() => {
    const h = computeHeadline(animals, gateways, alerts, Date.now());
    const fullText = headlineWarning(h, withOutside && h.counts.danger > 0 ? [t('headline.outside', { n: h.counts.danger })] : [], t, fmt);
    if (compact && h.kind === 'unknown') {
      const short = (() => {
        if (h.reasons.includes('gateway')) return t('headline.gateway');
        if (h.reasons.includes('stale')) {
          const now = Date.now();
          const stale = animals.filter((a) => positionConfidence(a, now) === 'stale');
          return stale.length === 1 ? t('headline.staleName', { name: stale[0].name }) : t('headline.staleMany', { n: h.counts.stale });
        }
        if (h.reasons.includes('critical')) return t('headline.critical');
        return null;
      })();
      if (short) return { text: short, full: fullText };
    }
    return { text: fullText, full: null as string | null };
  }, [animals, gateways, alerts, t, fmt, withOutside, compact]);
  if (!text && !gatewaysFailed) return null;
  return (
    <View>
      {!!text && (full ? <View accessible accessibilityLabel={full}><Banner kind="warning" text={text} /></View> : <Banner kind="warning" text={text} />)}
      {gatewaysFailed && <Banner kind="warning" text={t('gw.readFailed')} />}
    </View>
  );
};
