import React, { useMemo } from 'react';
import { serverNow } from '../services/serverClock';
import { View } from 'react-native';
import { Banner } from '../ui/Feedback';
import { useI18n } from '../i18n/provider';
import { computeHeadline, freshMsOf } from '../services/positionsHeadline';
import { headlineWarning } from '../services/hw';
import { positionConfidence } from '../map/confidence';
import type { Animal, Gateway, AlertItem } from '../types';

/**
 * Honest note above the herd: shown only when positions may be outdated (a base is offline, a collar has been silent, a critical alert is open)
 * or not every animal is confirmed in place. It never says "all in place" itself.
 */
export const PositionsBanner: React.FC<{ animals: Animal[]; gateways: Gateway[] | null; alerts?: AlertItem[]; /** the read of the bases FAILED (not "there are none"): said out loud, never shown as an empty list of bases */ gatewaysFailed?: boolean; /** false where the animals outside the zone are already said by their own row (the map sheet): no duplicate */ withOutside?: boolean; /** the small sheet: ONE short line (what is stale, by name or by number), the full text only in the expanded sheet; text is never cut */ compact?: boolean; /** the herd list: one line of 14/20 in every case; the rows below already say who is out or silent */ short?: boolean }> = ({ animals, gateways, alerts = [], gatewaysFailed = false, withOutside = true, compact = false, short: oneLine = false }) => {
  const { t, fmt } = useI18n();
  const { text, full } = useMemo(() => {
    const h = computeHeadline(animals, gateways, alerts, serverNow());
    if (oneLine) {
      if (h.kind !== 'unknown') return { text: null as string | null, full: null as string | null };
      if (h.reasons.includes('gateway')) return { text: t('headline.gateway'), full: null as string | null };
      if (h.reasons.includes('critical')) return { text: t('headline.critical'), full: null as string | null };
      const now = serverNow();
      const quiet = animals.filter((a) => {
        if (!a.collarId) return false;
        const seen = a.lastSeenAt ? Date.parse(a.lastSeenAt) : NaN;
        return !(Number.isFinite(seen) && now - seen <= freshMsOf(a));
      });
      if (!quiet.length) return { text: null as string | null, full: null as string | null };
      return { text: quiet.length === 1 ? t('headline.staleName', { name: quiet[0].name }) : t('headline.staleMany', { n: quiet.length }), full: null as string | null };
    }
    const fullText = headlineWarning(h, withOutside && h.counts.danger > 0 ? [t('headline.outside', { n: h.counts.danger })] : [], t, fmt);
    if (compact && h.kind === 'unknown') {
      const short = (() => {
        if (h.reasons.includes('gateway')) return t('headline.gateway');
        // collars that went quiet are named by their own row in the sheet ("Жұлдыз: нет связи"): no banner for them, it said the same thing twice
        if (h.reasons.includes('critical')) return t('headline.critical');
        if (h.reasons.includes('stale')) return 'none';
        return null;
      })();
      if (short === 'none') return { text: null as string | null, full: null as string | null };
      if (short) return { text: short, full: fullText };
    }
    return { text: fullText, full: null as string | null };
  }, [animals, gateways, alerts, t, fmt, withOutside, compact, oneLine]);
  if (!text && !gatewaysFailed) return null;
  return (
    <View>
      {!!text && (full ? <View accessible accessibilityLabel={full}><Banner kind="warning" text={text} /></View> : <Banner kind="warning" text={text} />)}
      {gatewaysFailed && <Banner kind="warning" text={t('gw.readFailed')} />}
    </View>
  );
};
