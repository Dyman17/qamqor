import React, { useMemo, useState } from 'react';
import { serverNow } from '../services/serverClock';
import { View, Text, ScrollView, useWindowDimensions } from 'react-native';
import { CaretDown } from 'phosphor-react-native/lib/module/icons/CaretDown';
import { CaretUp } from 'phosphor-react-native/lib/module/icons/CaretUp';
import { PathIcon as Path } from 'phosphor-react-native/lib/module/icons/Path';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { useLoad } from '../state/useLoad';
import { useTopPad } from '../state/useTopPad';
import { useLayout } from '../navigation/useLayout';
import { Banner, Button, Divider, EmptyState, ListRow, Segmented, Skeleton, TopBar } from '../ui';
import { LazySurface } from '../map/LazySurface';
import { toMapAnimals, toMapFences } from '../map/convert';
import { buildTrack, durationText, type TrackModel, type TrackPart, type TrackRange } from '../track/segments';
import { useTrack } from '../track/useTrack';
import type { TrackPoint } from '../types';
import type { TFn } from '../i18n/types';

const NOOP = () => {};

/** the sample of how a part is drawn on the map (the key to the line): ink line, red line when it ends outside, a grey ring for an unreliable time, grey dots for the rest */
const Swatch: React.FC<{ part: TrackPart }> = ({ part }) => {
  const { colors } = useTheme();
  if (part.kind === 'line') return <View importantForAccessibility="no" style={{ width: 24, height: 4, borderRadius: 2, backgroundColor: part.outsideNow ? colors.danger : colors.ink }} />;
  if (part.kind === 'unreliable') return <View importantForAccessibility="no" style={{ width: 14, height: 14, borderRadius: 7, borderWidth: 3, borderColor: colors.offline }} />;
  return <View importantForAccessibility="no" style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: part.outsideNow ? colors.danger : colors.offline }} />;
};
const NO_IDS: ReadonlySet<string> = new Set();
const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

/** the line under the time of a part: what kind of points these are and what the collar knew about them */
function partLine(tr: TFn, p: TrackPart): string {
  const points = tr('track.points', { n: p.points.length });
  switch (p.kind) {
    case 'unreliable': return tr('track.line.unreliable', { points });
    case 'unlinked': return tr('track.line.unlinked', { points });
    case 'manual': return tr('track.line.manual', { points });
    default:
      return p.source === 'DEMO' ? tr('track.line.demo', { points }) : p.source === 'GPS' ? tr('track.line.gps', { points }) : tr('track.line.unknownSrc', { points });
  }
}

/**
 * The path of one animal (next.md section 3): a map with the line drawn only inside one segment, and a list of the same segments as the
 * accessible alternative. Gaps are told in words ("Нет точек 2 ч 14 мин"). No distance and no speed: the server gives points, not movement.
 */
export const TrackScreen: React.FC<{ route: any; navigation: any }> = ({ route, navigation }) => {
  const animalId: string = route?.params?.animalId;
  const { colors, typography, radius } = useTheme();
  const { t: tr, fmt } = useI18n();
  const topPad = useTopPad(0);
  const layout = useLayout();
  const { height } = useWindowDimensions();
  const [range, setRange] = useState<TrackRange>('day');
  const [openId, setOpenId] = useState<string | null>(null);
  const animal = useLoad(() => api.getAnimal(animalId), navigation, animalId);
  const pens = useLoad(() => api.getGeofences(), navigation);
  const { state, reload, older } = useTrack(animalId, range);
  const model: TrackModel = useMemo(() => buildTrack(state.points), [state.points]);
  const a = animal.data;
  const name = a ? (a.isDemo ? tr('map.demoName', { name: a.name }) : a.name) : '';
  const pen = a && pens.data ? pens.data.find((p) => p.id === a.penId) ?? null : null;
  const fences = useMemo(() => (pen ? toMapFences([pen], (p) => p.name) : []), [pen]);
  const mapAnimals = useMemo(
    () => (a ? toMapAnimals([a], serverNow(), { label: () => name, a11y: () => name }) : []),
    [a, name],
  );
  const two = !!layout.panes;
  // the sheet below overlaps the map by its corner radius: the credit sits above that edge
  const mapInsets = useMemo(() => (two ? ZERO_INSETS : { ...ZERO_INSETS, bottom: radius.sheet }), [two, radius.sheet]);
  const mapH = two ? undefined : Math.round(Math.max(220, height * 0.4));

  const onSelectAnimal = React.useCallback(() => {}, []);
  const labels = useMemo(() => ({ zoomIn: tr('map.ctl.zoomIn'), zoomOut: tr('map.ctl.zoomOut'), showHerd: tr('map.ctl.showHerd'), surface: tr('track.map.a11y', { name }), attribution: tr('map.attribution') }), [tr, name]);
  const map = (
    <View testID="track-map" style={{ flex: two ? 1 : undefined, height: mapH, backgroundColor: colors.mapLand, overflow: 'hidden' }}>
      <LazySurface
        animals={mapAnimals}
        fences={fences}
        selectedId={null}
        insets={mapInsets}
        scopeKey={`${animalId}:${range}`}
        placing={null}
        draggableIds={NO_IDS}
        fixedView={false}
        onSelectAnimal={onSelectAnimal}
        onPlace={NOOP}
        onBaseState={NOOP}
        onUsable={NOOP}
        onCapabilities={NOOP}
        onSkipped={NOOP}
        labels={labels}
        track={model}
      />
    </View>
  );

  const hhmm = (ms: number) => fmt.time(new Date(ms).toISOString());
  const partTitle = (p: TrackPart): string => {
    if (p.kind === 'unreliable') return tr('track.approx', { when: fmt.stamp(new Date(p.startMs).toISOString()) });
    return p.points.length === 1 ? hhmm(p.startMs) : `${hhmm(p.startMs)}–${hhmm(p.endMs)}`;
  };
  const outLine = (p: TrackPart): string | null => {
    if (p.outsideFrom == null) return null;
    if (p.outsideNow && p.outsideSince != null) return tr('track.outSince', { when: hhmm(p.outsideSince) });
    if (p.points.length === 1) return tr('track.outPoint');
    return p.outsideFrom === p.outsideTo ? tr('track.outPoint') : tr('track.outRange', { from: hhmm(p.outsideFrom), to: hhmm(p.outsideTo as number) });
  };
  // an operator-set position (MANUAL) has no measured accuracy, and 0 is not a measurement either
  const pointRow = (pt: TrackPart['points'][number], i: number, manual: boolean) => (
    <View key={`${pt.at}-${i}`} style={{ paddingLeft: 56, paddingRight: 16, paddingVertical: 6 }}>
      <Text style={[typography.bodySm, typography.tabular, { color: colors.ink }]}>
        {hhmm(pt.ms)} · {pt.lat.toFixed(5)}, {pt.lng.toFixed(5)}{!manual && pt.accuracyM != null && pt.accuracyM > 0 ? ` · ${tr('track.accuracy', { n: Math.round(pt.accuracyM) })}` : ''}
      </Text>
      {pt.isOutside ? <Text style={[typography.bodySm, { color: colors.danger }]}>{tr('track.outPoint')}</Text> : null}
      {pt.backfill ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('track.backfill')}</Text> : null}
    </View>
  );

  // newest first; a gap sits between the two parts it separates
  const gapAfter = new Map(model.gaps.map((g) => [g.after, g.ms]));
  const rows: React.ReactNode[] = [];
  let day = '';
  for (let i = model.parts.length - 1; i >= 0; i--) {
    const p = model.parts[i];
    const iso = new Date(p.startMs).toISOString();
    const d = fmt.date(iso);
    if (range === 'week' && d !== day) {
      day = d;
      rows.push(<Text key={`d-${d}`} accessibilityRole="header" style={[typography.bodySm, { color: colors.ink2, fontWeight: '500', paddingHorizontal: 16, paddingTop: 16, paddingBottom: 4 }]}>{d}</Text>);
    }
    const out = outLine(p);
    const expandable = p.points.length > 1;
    const open = openId === p.id;
    rows.push(
      <View key={`p-${p.id}`}>
        <ListRow
          testID={`track-part-${p.id}`}
          leading={<Swatch part={p} />}
          onPress={expandable ? () => setOpenId(open ? null : p.id) : undefined}
          trailing={expandable ? (open ? <CaretUp size={20} color={colors.ink2} weight="regular" /> : <CaretDown size={20} color={colors.ink2} weight="regular" />) : undefined}
          accessibilityLabel={expandable ? `${partTitle(p)}. ${partLine(tr, p)}. ${tr(open ? 'track.seg.hide' : 'track.seg.toggle')}` : undefined}
          accessibilityState={expandable ? { expanded: open } : undefined}
        >
          <Text style={[typography.bodyL, typography.tabular, { fontWeight: '500' }]}>{partTitle(p)}</Text>
          <Text style={[typography.bodySm, { color: colors.ink2 }]}>{partLine(tr, p)}</Text>
          {out ? <Text style={[typography.bodySm, { color: colors.danger, fontWeight: '500' }]}>{out}</Text> : null}
        </ListRow>
        {open ? p.points.slice().reverse().map((pt, k) => pointRow(pt, k, p.source === 'MANUAL')) : null}
        {i > 0 && gapAfter.has(i - 1) ? (
          <Text testID="track-gap" style={[typography.bodySm, { color: colors.ink2, paddingHorizontal: 16, paddingVertical: 8 }]}>{tr('track.gap', { span: durationText(gapAfter.get(i - 1) as number, tr) })}</Text>
        ) : (
          i > 0 ? <Divider inset={16} /> : null
        )}
      </View>,
    );
  }

  const ready = state.status === 'ready';
  const hasPoints = ready && model.total > 0;
  const lastKnown = a?.lastSeenAt ?? null;
  const summary = hasPoints
    ? tr(model.gapCount > 0 ? 'track.sum.gaps' : 'track.sum.range', {
        points: tr('track.points', { n: model.total }),
        from: hhmm(model.firstMs as number),
        to: hhmm(model.lastMs as number),
        gaps: tr('track.gaps', { n: model.gapCount }),
      })
    : null;
  const firstShown = state.points[0]?.at ?? null;

  // the key to the line, once, above the list: the same strokes as the rows below (a red stroke is the part outside the pen); only the kinds that are drawn
  const hasIn = model.parts.some((p) => p.drawn.some((d) => d.kind === 'in'));
  const hasOut = model.parts.some((p) => p.drawn.some((d) => d.kind === 'out'));
  const legend = hasPoints && (hasIn || hasOut) ? (
    <View testID="track-legend" accessible accessibilityLabel={`${tr('track.legend.a11y')}: ${[hasOut ? tr('track.legend.out') : null, hasIn ? tr('track.legend.in') : null].filter(Boolean).join(', ')}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 24, rowGap: 4, paddingHorizontal: 16, paddingBottom: 8 }}>
      {hasOut ? (
        <View importantForAccessibility="no" style={{ flexDirection: 'row', alignItems: 'center', columnGap: 8 }}>
          {/* dashed like the line on the map: three dashes of 6 dp with 3 dp between (the line is dashed too, so it reads without colour) */}
          <View style={{ width: 24, height: 4, flexDirection: 'row', columnGap: 3 }}>
            {[0, 1, 2].map((k) => <View key={k} style={{ width: 6, height: 4, backgroundColor: colors.danger }} />)}
          </View>
          <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('track.legend.out')}</Text>
        </View>
      ) : null}
      {hasIn ? (
        <View importantForAccessibility="no" style={{ flexDirection: 'row', alignItems: 'center', columnGap: 8 }}>
          <View style={{ width: 24, height: 4, borderRadius: 2, backgroundColor: colors.ink }} />
          <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('track.legend.in')}</Text>
        </View>
      ) : null}
    </View>
  ) : null;

  const panel = (
    <ScrollView testID="track-list" style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 64 }}>
      <View style={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 }}>
        <Segmented
          label={tr('track.range.a11y')}
          value={range}
          onChange={(k) => {
            setOpenId(null);
            setRange(k as TrackRange);
          }}
          options={[
            { key: 'day', label: tr('track.range.day'), testID: 'track-range-day' },
            { key: 'week', label: tr('track.range.week'), testID: 'track-range-week' },
          ]}
        />
      </View>
      {legend}
      {state.status === 'loading' ? <Skeleton rows={4} label={tr('count.loading')} /> : null}
      {state.status === 'error' ? <Banner kind="danger" text={tr('track.error')} actionLabel={tr('common.retry')} onAction={reload} testID="track-error" /> : null}
      {ready && state.stale ? <Banner kind="warning" text={tr('track.errorStale', { when: fmt.stamp(new Date(state.at as number).toISOString()) })} actionLabel={tr('common.retry')} onAction={reload} /> : null}
      {summary ? <Text testID="track-summary" accessibilityLiveRegion="polite" style={[typography.bodySm, typography.tabular, { color: colors.ink2, paddingHorizontal: 16, paddingBottom: 8 }]}>{summary}</Text> : null}
      {hasPoints && model.total === 1 ? <Text style={[typography.bodySm, { color: colors.ink2, paddingHorizontal: 16, paddingBottom: 8 }]}>{tr('track.one.note')}</Text> : null}
      {ready && model.total === 0 ? (
        <EmptyState
          icon={Path}
          testID="track-empty"
          title={a && !a.collarId ? tr('track.noCollar') : tr(range === 'day' ? 'track.empty.day' : 'track.empty.week')}
          text={a && !a.collarId ? undefined : lastKnown ? tr('track.empty.last', { when: fmt.stamp(lastKnown) }) : tr('track.empty.noLast')}
          action={range === 'day' && a?.collarId ? <Button variant="text" testID="track-empty-week" label={tr('track.empty.more')} onPress={() => setRange('week')} /> : undefined}
        />
      ) : null}
      {hasPoints ? <View accessibilityLabel={tr('track.list.a11y')}>{rows}</View> : null}
      {hasPoints && state.truncated && firstShown ? (
        <View style={{ paddingHorizontal: 16, paddingTop: 12, rowGap: 4 }}>
          <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('track.limit', { when: fmt.stamp(firstShown) })}</Text>
          {state.more === 'failed' ? <Text style={[typography.bodySm, { color: colors.danger }]}>{tr('track.olderFail')}</Text> : null}
          <Button variant="text" testID="track-older" label={tr('track.older')} onPress={older} disabled={state.more === 'loading'} />
        </View>
      ) : null}
      {hasPoints && state.more === 'none' ? <Text style={[typography.bodySm, { color: colors.ink2, paddingHorizontal: 16, paddingTop: 12 }]}>{tr('track.olderNone')}</Text> : null}
    </ScrollView>
  );

  const bar = <TopBar title={tr('track.title')} sub={name || undefined} onBack={() => navigation.goBack()} backLabel={tr('common.back')} backTestID="track-back" />;
  return (
    <View testID="track-screen" style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: topPad }}>
      {bar}
      {animal.error && !a ? <Banner kind="danger" text={animal.error} actionLabel={tr('common.retry')} onAction={animal.reload} /> : null}
      {two ? (
        <View style={{ flex: 1, flexDirection: 'row' }}>
          <View style={{ width: 400 }}>{panel}</View>
          <View style={{ width: 1, backgroundColor: colors.line }} />
          {map}
        </View>
      ) : (
        <View style={{ flex: 1 }}>
          {map}
          <View style={{ flex: 1, marginTop: -radius.sheet, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, backgroundColor: colors.surface0, overflow: 'hidden' }}>
            {panel}
          </View>
        </View>
      )}
    </View>
  );
};
