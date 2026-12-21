import { $, $$, html, raw, setHtml, type Safe } from '../../dom';
import { t } from '../../i18n';
import { navigate } from '../../router';
import type { AppCtx, AppView } from '../app';
import { ApiError, type AnimalStatus, collarControlApi, del, get, net, onNet, patch, post, type AlertDto, type AnimalDto, type CollarControlMode, type CollarDto, type EventsDto, type PenDto, type SignalsDto, type TrackDto } from '../api';
import { nowMs } from '../clock';
import { absTime, confirmDialog, controlModeLabel, errText, errorState, fmtAt, loadInto, pulseThreatBadge, refreshOnRoleDenied, skeleton, SPECIES, speciesName, statusWord, timeAgo, timeEl, toast, withBusy } from '../common';
import { glyph } from '../glyph';
import { isDemoMode } from '../demo';
import { createMiniMap } from '../mini-map';
import { webgl2Available } from '../webgl';
import { buildPath } from '../track-logic';
import { formModal } from '../forms';
import { alertBody, alertTitle, hwErrText, protWeakText } from '../hw';
import { icon } from '../../ui/icons';
import { enterGpsManual } from '../manual-place';
import { openStream, type StreamHandle } from '../stream';
import { commitLivePosition, decideLiveEvent } from '../live-order';

/** Create or edit an animal in a modal form (POST /animals, PATCH /animals/:id). */
export async function openAnimalForm(ctx: AppCtx, animal: AnimalDto | undefined, onSaved: () => void): Promise<void> {
  let pens: PenDto[] = [];
  let collars: CollarDto[] = [];
  try { [pens, collars] = await Promise.all([get<PenDto[]>('/geofences'), get<CollarDto[]>('/devices')]); } catch { /* the selects stay empty */ }
  const canEditPen = ctx.isOwner || ctx.farm.workerCanEditBoundaries;
  const free = collars.filter((c) => c.deviceId === animal?.collarId || (!c.animalId && Boolean(c.isDemo) === Boolean(animal?.isDemo)));
  formModal({
    title: animal ? t('a.animal.editTitle') : t('a.animal.new'),
    submitLabel: t('a.animal.save'),
    body: html`
      <div class="field"><label for="af-name">${t('a.animal.f.name')}</label><input class="input" id="af-name" name="name" required maxlength="120" value="${animal?.name ?? ''}" autocomplete="off"></div>
      <div class="field"><label for="af-tag">${t('a.animal.f.tag')}</label><input class="input" id="af-tag" name="tag" required maxlength="60" value="${animal?.tag ?? ''}" autocomplete="off"></div>
      <div class="field"><label for="af-breed">${t('a.animal.f.breed')}</label><input class="input" id="af-breed" name="breed" maxlength="120" value="${animal?.breed ?? ''}" autocomplete="off"></div>
      <div class="field"><label for="af-sp">${t('a.animal.f.species')}</label><select class="select" id="af-sp" name="species">${SPECIES.map((s) => html`<option value="${s}" ${animal?.species === s ? raw('selected') : ''}>${speciesName(s)}</option>`)}</select></div>
      <div class="field"><label for="af-pen">${t('a.animal.f.pen')}</label><select class="select" id="af-pen" name="penId" ${canEditPen ? '' : raw('disabled aria-describedby="af-pen-rights"')}>
        <option value="">${t('a.animal.f.none')}</option>
        ${animal?.penId && !pens.some((p) => p.id === animal.penId) ? html`<option value="${animal.penId}" selected>${animal.penId}</option>` : ''}
        ${pens.map((p) => html`<option value="${p.id}" ${animal?.penId === p.id ? raw('selected') : ''}>${p.name}</option>`)}
      </select>${canEditPen ? '' : html`<p class="caption muted" id="af-pen-rights">${t('a.fence.readonly')}</p>`}</div>
      <div class="field"><label for="af-col">${t('a.animal.f.collar')}</label><select class="select" id="af-col" name="collarId">
        ${!animal?.collarId ? html`<option value="">${t('a.animal.f.none')}</option>` : ''}
        ${animal?.collarId && !free.some((c) => c.deviceId === animal.collarId) ? html`<option value="${animal.collarId}" selected>${animal.collarId}</option>` : ''}
        ${free.map((c) => html`<option value="${c.deviceId}" ${animal?.collarId === c.deviceId ? raw('selected') : ''}>${c.deviceId}</option>`)}
      </select></div>`,
    async onSubmit(form) {
      const v = (n: string) => (form.elements.namedItem(n) as HTMLInputElement).value.trim();
      if (!v('name') || !v('tag')) return t('a.err.required');
      try {
        if (!animal) {
          const body: Record<string, string> = { name: v('name'), tag: v('tag'), species: v('species') };
          if (v('breed')) body.breed = v('breed');
          if (canEditPen && v('penId')) body.penId = v('penId');
          if (v('collarId')) body.collarId = v('collarId');
          await post<AnimalDto>('/animals', body);
        } else {
          const body: Record<string, string | null> = {};
          if (v('name') !== animal.name) body.name = v('name');
          if (v('tag') !== animal.tag) body.tag = v('tag');
          if (v('breed') !== (animal.breed ?? '')) body.breed = v('breed');
          if (v('species') !== animal.species) body.species = v('species');
          if (canEditPen && (v('penId') || null) !== animal.penId) body.penId = v('penId') || null;
          if ((v('collarId') || null) !== animal.collarId && v('collarId')) body.collarId = v('collarId');
          if (Object.keys(body).length) await patch<AnimalDto>(`/animals/${animal.id}`, body);
        }
      } catch (e) {
        if (e instanceof ApiError && e.code === 'CONFLICT') return t('a.animal.tagTaken');
        throw e;
      }
      onSaved();
    },
  });
}

const alertLabel = (a: AlertDto) => alertTitle(a.type);

/** Where a track point came from, said in words: a hand-placed or demo point is never read as a GPS fix; an unsure time or a queued sample is marked. */
function pointNotes(p: TrackDto['points'][number]): Safe {
  const notes = [
    p.source === 'MANUAL' ? t('a.animal.pt.manual') : p.source === 'DEMO' ? t('a.animal.pt.demo') : '',
    p.timeReliable === false ? t('a.animal.pt.timeUnsure') : '',
    p.backfill === true ? t('a.animal.pt.backfill') : '',
  ].filter(Boolean);
  return notes.length ? html` · <span>${notes.join(' · ')}</span>` : html``;
}
const TRACK_MAX_LIMIT = 500; // Matches the server's TrackQueryDto limit.
const PROFILE_REFRESH_MS = 5000;

function formatTtl(iso?: string | null): string {
  if (!iso) return '';
  const ms = new Date(iso).getTime() - nowMs();
  if (ms <= 0) return t('a.units.min', { n: 0 });
  const min = Math.ceil(ms / 60000);
  if (min < 60) return t('a.units.min', { n: min });
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m > 0 ? t('a.units.hmin', { h, m }) : t('a.units.h', { n: h });
}

export const mount: AppView['mount'] = (el, ctx) => {
  ctx.setTitle(t('a.animal.title'));
  ctx.setActions('');
  el.classList.add('animal-page');
  const WORD_CLS: Record<AnimalStatus, string> = { danger: 'c-danger', warning: 'c-warning', offline: 'c-variant', ok: '' };
  let stopNet: (() => void) | undefined;
  let trackRequest: AbortController | undefined;
  const id = ctx.params.id;
  let disposed = false;
  let miniUpdate: ((a: AnimalDto) => void) | null = null;
  let miniDestroy: (() => void) | null = null;
  const alive = () => !disposed && el.isConnected;
  let pollTimer: number | null = null;
  let eventSource: StreamHandle | null = null;
  let lastCritAlertTime = 0;
  const position = (a: AnimalDto): string => a.lat != null && a.lng != null
    ? t('a.animal.coords', { lat: a.lat.toFixed(5), lng: a.lng.toFixed(5) }) : '—';
  const source = (a: AnimalDto): string => a.lat == null || a.lng == null
    ? t('a.animal.gpsUnknown')
    : t(a.status === 'offline' ? 'a.animal.lastKnownOffline' : a.positionSource === 'MANUAL' ? 'a.map.posSourceManual' : 'a.map.posSourceGps');
  const modeBanner = (a: AnimalDto, mode: CollarControlMode): Safe => mode === 'AUTO' ? html`` : html`
    <p class="sec-note t-body-m mode-ttl-badge">${raw(icon('clock', 16))} <b class="w-500">${controlModeLabel(mode)}</b>${a.controlModeSince ? html` · ${t('a.animal.modeSince', { time: absTime(a.controlModeSince) })}` : ''}${a.controlModeExpiresAt ? html` · ${t('a.animal.modeUntil', { time: absTime(a.controlModeExpiresAt) })} · ${t('a.animal.modeAutoTtl', { time: formatTtl(a.controlModeExpiresAt) })}` : ''}</p>`;

  const pulseInfo = (hr: number | null | undefined, at: string | null | undefined) => {
    const isLive = at ? nowMs() - new Date(at).getTime() < 15000 : false;
    const val = hr != null ? t('a.animal.bpm', { n: hr }) : '';
    const sub = at
      ? html`${timeEl(at)} ${isLive ? html`<span class="c-primary" title="${t('a.animal.streamTitle')}">${t('a.animal.livePulse')}</span>` : html`<span class="c-variant">(${t('a.animal.noFinger')})</span>`}`
      : html`${t('a.animal.noPulse')}`;
    return { val, sub, isLive };
  };

  const threatBadge = (pt: AnimalDto['pulseThreat']): Safe => (pt && pt.level !== 'UNKNOWN' ? pulseThreatBadge(pt) : html``);
  const threatDetails = (a: AnimalDto): Safe => {
    const pt = a.pulseThreat;
    const hasNorm = typeof pt?.normalMin === 'number' && typeof pt?.normalMax === 'number';
    if (!pt || pt.level === 'UNKNOWN') {
      return html`${hasNorm ? html`<span class="t-body-m c-variant d-block">${t('a.animal.normSpecies', { species: speciesName(a.species) })} <span class="tn">${pt?.normalMin}–${pt?.normalMax} ${t('a.animal.bpmUnit')}</span> · ${pt?.source ?? 'Merck'}</span>` : ''}<span class="t-body-m c-variant d-block">${t('a.animal.restNote')}</span>`;
    }
    const sign = pt.deltaPercent > 0 ? '+' : '';
    const isCrit = pt.level === 'CRITICAL';
    return html`<span class="t-body-m c-variant d-block">${hasNorm ? html`${t('a.animal.normPlain')} <span class="tn">${pt.normalMin}–${pt.normalMax}</span> ${t('a.animal.bpmUnit')} · ` : ''}${t('a.animal.baseline')} <span class="tn">${pt.baseline}</span> (${sign}${pt.deltaPercent}%) · ${pt.source ?? 'Merck Veterinary Manual'}${pt.isAssumption ? ` (${t('a.animal.pulseAssumption')})` : ''}</span>${pt.sourceNoteRu ? html`<span class="t-body-m c-variant d-block">${pt.sourceNoteRu}</span>` : ''}${isCrit ? html`<span class="t-label-l c-danger d-block pulse-crit-msg">${raw(icon('warning-circle', 16))} ${t('a.animal.pulseCritMsg')}</span>` : ''}`;
  };

  const zoneBadge = (a: AnimalDto, zone?: string | null, inFence?: boolean | null): Safe => {
    const unknown = html``;
    if (a.status === 'offline') return unknown;
    if (zone === 'GREEN' || (inFence && !zone)) {
      return a.status === 'ok' && a.lat != null && a.lng != null && a.penId ? html` · <span class="c-variant">${t('a.animal.zoneSafe')}</span>` : unknown;
    }
    if (zone === 'YELLOW') return html` · <span class="c-warning">${t('a.animal.zoneWarn')}</span>`;
    if (zone === 'ORANGE') return html` · <span class="c-warning">${t('a.animal.zoneCrit')}</span>`;
    if (zone === 'RED' || inFence === false) return html` · <span class="c-danger">${t('a.animal.zoneBreach')}</span>`;
    if (zone === 'ESCAPE') return html` · <span class="c-danger">${t('a.animal.zoneEscape')}</span>`;
    return unknown;
  };
  const inKnownFence = (a: AnimalDto): boolean | null => {
    if (a.lat == null || a.lng == null || !a.penId) return null;
    if (a.status === 'ok') return true;
    return a.status === 'danger' ? false : null;
  };

  void loadInto(el, async () => {
    const [animal, ev, pens, collars, signals] = await Promise.all([
      get<AnimalDto>(`/animals/${id}`),
      get<EventsDto>(`/animals/${id}/events`).catch(() => null),
      get<PenDto[]>('/geofences').catch(() => [] as PenDto[]),
      get<CollarDto[]>('/devices').catch(() => [] as CollarDto[]),
      get<SignalsDto>(`/animals/${id}/signals`).catch(() => null),
    ]);
    return { animal, ev, pens, collars, signals };
  }, ({ animal: a, ev, pens, collars, signals }) => {
    ctx.setTitle(a.name);
    document.title = `${a.name} · ${a.tag} | Qamqor`;
    ctx.setActions(html`<button type="button" class="btn outlined small has-icon t-label-l" id="edit" data-write>${raw(icon('pencil-simple', 20))}<span>${t('a.animal.edit')}</span></button>`);
    const pen = pens.find((p) => p.id === a.penId);
    const sig = signals ?? ev?.signals;
    const lim = (l: number | null) => (l == null ? t('a.animal.noLimit') : t('a.animal.limit', { n: l }));
    const pi = pulseInfo(a.lastHeartRate, a.lastHeartRateAt);
    const freeCollars = collars.filter((c) => !c.animalId && Boolean(c.isDemo) === Boolean(a.isDemo));
    const collar = a.collarId ? collars.find((c) => c.deviceId === a.collarId) : undefined;
    const currentMode: CollarControlMode = a.controlMode ?? collar?.controlMode ?? 'AUTO';
    // the manual control modes are a demonstration tool: shown while the farm is in a demo mode (or while the collar is still in one, so it can be put back to AUTO)
    const demoOn = isDemoMode();
    const showModes = demoOn || currentMode !== 'AUTO';
    const canBind = ctx.isOwner || ctx.farm.workerCanEditBoundaries;
    const modeTabHidden = (m: CollarControlMode): Safe => (demoOn || currentMode === m ? html`` : raw('hidden'));

    const kv = (k: string, v: Safe | string, cls = ''): Safe => html`<div class="kv ${cls}"><dt class="k t-body-m">${k}</dt><dd class="v t-body-l">${v}</dd></div>`;
    const testRow = (ic: string, key: 'a.animal.spkBtn' | 'a.animal.vibBtn', id: string, first: boolean): Safe => html`<div class="row one test ${first ? '' : 'rule'}"><span class="lead">${raw(icon(ic, 24))}</span><span class="main t-body-l">${t(key)}</span><button type="button" class="btn tonal small t-label-l" id="${id}" aria-label="${t(key)}: ${t('a.animal.testBtn')}" ${!a.collarId ? raw('disabled') : ''} data-write>${t('a.animal.testBtn')}</button></div>`;
    const evGlyph = (x: AlertDto): AnimalStatus => (x.type === 'GEOFENCE_RETURN' || x.type === 'DEVICE_RESTORED' || x.type === 'GATEWAY_RESTORED' ? 'ok' : x.severity === 'CRITICAL' ? 'danger' : x.severity === 'WARNING' ? 'warning' : 'offline');
    setHtml(el, html`<div class="in cols two">
      <div>
        <div class="phead"><span class="lead" id="st-glyph">${raw(glyph(a.status, 24))}</span><div class="main"><p class="t-title-m ${WORD_CLS[a.status]}" id="badge-wrap">${statusWord(a.status)}</p><p class="t-body-m c-variant" id="pos-meta">${a.breed ? html`${a.breed} · ` : ''}${t('a.map.penAnimalTag', { tag: a.tag })} · ${speciesName(a.species)} · <span id="pos-seen">${t('a.herd.contact', { time: a.lastSeenAt ? timeAgo(a.lastSeenAt) : t('a.rel.never') })}</span></p></div></div>
        ${!webgl2Available() ? (a.lat != null && a.lng != null ? html`<div class="where-text t-body-m"><span>${t('a.map.coordsText')}: <span class="tn">${a.lat.toFixed(5)}, ${a.lng.toFixed(5)}</span></span> <a class="tlink" href="https://www.openstreetmap.org/?mlat=${a.lat}&amp;mlon=${a.lng}#map=16/${a.lat}/${a.lng}" target="_blank" rel="noopener noreferrer">${t('a.map.openOsm')}</a></div>` : '') : html`<a class="where" href="/app?animal=${a.id}" aria-label="${t('a.map.showOnMap')}"><div class="mini" id="mini" aria-hidden="true"></div><span class="open t-label-l">${raw(icon('map-trifold', 20))}<span>${t('a.map.showOnMap')}</span></span></a>`}
        <div class="section"><h2 class="t-title-m" id="h-pos">${t('a.animal.position')}</h2></div>
        <dl aria-labelledby="h-pos">
          ${kv(t('a.animal.pen'), html`${pen ? html`<a href="/app?pen=${pen.id}">${pen.name}</a>` : t('a.herd.noPen')}<span id="zone-wrap">${zoneBadge(a, null, inKnownFence(a))}</span>`)}
          ${kv(t('a.animal.coordsLabel'), html`<span class="tn" id="pos-val">${a.lat != null && a.lng != null ? `${a.lat.toFixed(5)}, ${a.lng.toFixed(5)}` : '—'}</span>`)}
          ${kv(t('a.animal.accuracy'), html`<span id="pos-sub">${a.accuracyM != null ? t('a.units.m', { n: Math.round(a.accuracyM) }) : '—'} · ${timeEl(a.lastSeenAt)}</span> · <span id="pos-source">${source(a)}</span>`)}
        </dl>
        <div class="section"><h2 class="t-title-m" id="h-track">${t('a.animal.track')}</h2></div>
        <div class="inset trk-open">${webgl2Available()
          ? html`<a class="btn tonal small has-icon t-label-l" id="show-path" href="/app?animal=${a.id}&amp;track=24h">${raw(icon('path', 20))}<span>${t('a.track.show')}</span></a>`
          : html`<button type="button" class="btn tonal small has-icon t-label-l" id="show-path" aria-disabled="true" aria-describedby="show-path-why">${raw(icon('path', 20))}<span>${t('a.track.show')}</span></button><p class="sec-note t-body-m" id="show-path-why">${t('a.map.noGl')}</p>`}</div>
        <div class="inset choice" role="group" aria-label="${t('a.animal.trackPeriod')}" id="track-period">
          <button type="button" class="chip t-label-l on" data-days="1" aria-pressed="true"><span>${t('a.animal.trackHours')}</span></button>
          <button type="button" class="chip t-label-l" data-days="7" aria-pressed="false"><span>${t('a.animal.trackWeek')}</span></button>
        </div>
        <div id="animal-track"></div>
      </div>
      <div>
        <div class="section"><h2 class="t-title-m" id="h-collar">${t('a.animal.collar')}</h2></div>
        ${a.collarId ? html`<dl aria-labelledby="h-collar">
          ${kv(t('a.co.id'), html`<a class="tn collar-id" href="/app/collars/${a.collarId}">${a.collarId}</a>${collar ? html` · ${collar.status === 'ONLINE' ? t('a.st.online') : collar.lastSeenAt ? t('a.st.offline') : t('a.st.never')}` : ''}`)}
          ${kv(t('a.animal.pulse'), html`<span class="tn" id="pulse-val">${pi.val}</span> <span class="c-variant" id="pulse-sub">${pi.sub}</span><span id="pulse-threat-wrap" class="d-block">${threatBadge(a.pulseThreat)}</span><span id="pulse-details" class="d-block">${threatDetails(a)}</span>`, 'stack')}
          ${kv(t('a.animal.signals'), sig ? html`${t('a.animal.sound')}: <span class="tn">${sig.sound.used}</span> (${lim(sig.sound.limit)}) · ${t('a.animal.vibration')}: <span class="tn">${sig.vibration.used}</span> (${lim(sig.vibration.limit)})` : '—', 'stack')}
        </dl>${collar && protWeakText(collar, ctx.farm.timezone) ? html`<p class="sec-note t-body-m c-warning" id="prot-weak">${protWeakText(collar, ctx.farm.timezone)}</p>` : ''}` : html`
          <div class="banner compact t-body-m" role="status">${raw(icon('link-break', 24))}<span>${t('a.animal.noCollarNotice')}</span></div>
          <div class="section"><h2 class="t-title-m">${t('a.animal.assignCollarTitle')}</h2></div>
          ${!canBind ? html`<p class="sec-note t-body-m">${t('a.animal.collarRights')}</p>` : freeCollars.length === 0 ? html`<p class="sec-note t-body-m">${t('a.animal.noFreeCollars')}</p>` : html`<p class="sec-note t-body-m">${t('a.animal.pickFreeCollar')}</p><div class="list" id="assign-card">${freeCollars.map((c, n) => html`<div class="row one test ${n ? 'rule' : ''}"><span class="lead">${raw(icon('cpu', 24))}</span><span class="main t-body-l tn">${c.code ?? c.deviceId}</span><button type="button" class="btn tonal small t-label-l" data-write data-assign-collar="${c.deviceId}">${t('a.animal.assignBtn')}</button></div>`)}</div>`}`}
        <div id="ctrl-mode-card" ${showModes ? '' : raw('hidden')}>
          <div class="section"><h2 class="t-title-m" id="h-mode">${t('a.animal.modeTitle')}</h2></div>
          ${!ctx.isOwner ? html`<p class="sec-note t-body-m">${t('a.animal.ownerModes')}</p>` : ''}
          <div class="inset choice mode-tabs" role="tablist" aria-label="${t('a.animal.modeTitle')}">
            <button type="button" class="chip t-label-l" id="mode-tab-auto" role="tab" data-write aria-controls="mode-content-auto" tabindex="${currentMode === 'AUTO' ? 0 : -1}" aria-selected="${currentMode === 'AUTO'}"><span>${t('a.animal.modeAuto')}</span></button>
            <button type="button" class="chip t-label-l" id="mode-tab-gps-manual" role="tab" data-write aria-controls="mode-content-gps-manual" ${modeTabHidden('GPS_MANUAL')} tabindex="${currentMode === 'GPS_MANUAL' ? 0 : -1}" aria-selected="${currentMode === 'GPS_MANUAL'}"><span>${t('a.animal.modeGpsManual')}</span></button>
            <button type="button" class="chip t-label-l" id="mode-tab-manual" role="tab" data-write aria-controls="mode-content-manual" ${modeTabHidden('MANUAL')} tabindex="${currentMode === 'MANUAL' ? 0 : -1}" aria-selected="${currentMode === 'MANUAL'}"><span>${t('a.animal.modeManual')}</span></button>
          </div>
          <div id="mode-ttl-wrap">${modeBanner(a, currentMode)}</div>
          <div id="mode-content-auto" role="tabpanel" aria-labelledby="mode-tab-auto" ${currentMode === 'AUTO' ? '' : raw('hidden')}><p class="sec-note t-body-m pt-2">${t('a.animal.modeAutoHint')}</p></div>
          <div id="mode-content-gps-manual" role="tabpanel" aria-labelledby="mode-tab-gps-manual" ${currentMode === 'GPS_MANUAL' ? '' : raw('hidden')}>
            <p class="sec-note t-body-m pt-2">${t('a.animal.modeGpsManualHint')} <span class="tn" id="manual-coords">${position(a)}</span></p>
            ${ctx.isOwner && demoOn ? html`<div class="inset"><a class="btn tonal small has-icon t-label-l" href="/app?animal=${a.id}&drag=1" id="animal-drag-link">${raw(icon('crosshair-simple', 20))}<span>${t('a.animal.dragOnMap')}</span></a></div>` : ''}
          </div>
          <div id="mode-content-manual" role="tabpanel" aria-labelledby="mode-tab-manual" ${currentMode === 'MANUAL' ? '' : raw('hidden')}><p class="sec-note t-body-m pt-2">${t('a.animal.modeManualHint')}</p></div>
        </div>
        ${(collar?.transport ?? a.transport) === 'LORA' ? '' : html`<div class="section"><h2 class="t-title-m" id="h-test">${t('a.animal.testTitle')}</h2></div><p class="sec-note t-body-m">${t('a.animal.testHint')}</p>
        <div class="list">${testRow('speaker-high', 'a.animal.spkBtn', 'btn-spk', true)}${testRow('vibrate', 'a.animal.vibBtn', 'btn-vib', false)}</div>
        <p class="status-line t-body-m" id="cmd-status" role="status"></p>`}
        <div class="section"><h2 class="t-title-m" id="h-ev">${t('a.animal.events')}</h2></div>
        ${ev?.alerts.length ? html`<div class="list events-list">${ev.alerts.map((x) => html`<div class="row"><span class="lead">${raw(glyph(evGlyph(x), 24))}</span><span class="main"><span class="t-body-l">${alertLabel(x)}</span><span class="t-body-m c-variant">${alertBody(x)}</span></span><span class="trail t-label-m">${timeEl(x.createdAt)}</span></div>`)}</div>` : html`<p class="sec-note t-body-m">${t('a.animal.noEvents')}</p>`}
        ${canBind || ctx.isOwner ? '' : html`<p class="sec-note t-body-m">${t('a.animal.collarRights')}</p>`}<div class="pfoot">${a.collarId && canBind ? html`<button type="button" class="btn text danger small has-icon t-label-l" id="unlink" data-write>${raw(icon('link-break', 20))}<span>${t('a.animal.unlink')}</span></button>` : ''}${ctx.isOwner ? html`<button type="button" class="btn text danger small has-icon t-label-l" id="remove" data-write>${raw(icon('trash', 20))}<span>${t('a.animal.delete')}</span></button>` : ''}</div>
      </div>
    </div>`);
    const mini = createMiniMap($('#mini', el) ?? document.createElement('div'), a, pen, alive);
    miniUpdate = (x) => mini.update(x);
    miniDestroy = () => mini.destroy();

    const track = $('#animal-track', el)!;
    const period = $('#track-period', el)!;
    let days = 1;
    async function loadTrack(): Promise<void> {
      trackRequest?.abort();
      const request = trackRequest = new AbortController();
      setHtml(track, skeleton(3));
      const from = new Date(nowMs() - days * 86400000).toISOString();
      const query = new URLSearchParams({ from, limit: String(TRACK_MAX_LIMIT) });
      try {
        const { points } = await get<TrackDto>(`/animals/${id}/track?${query}`, { signal: request.signal });
        if (!alive() || request.signal.aborted) return;
        // the summary counts what the player would draw: points with an unreliable time are not in it
        const sumPath = buildPath(points);
        const capped = points.length === TRACK_MAX_LIMIT;
        setHtml(track, points.length
          ? html`
            <p class="sec-note t-body-m" id="track-sum">${t('a.track.sum', { n: sumPath.pts.length, from: fmtAt(points[0].at, ctx.farm.timezone), to: fmtAt(points[points.length - 1].at, ctx.farm.timezone), k: sumPath.exits.length })}${capped ? ' · ' + t('a.track.sumPartial') : ''}</p>
            ${points.length === TRACK_MAX_LIMIT ? html`<p class="sec-note t-body-m">${t('a.animal.trackCapped', { n: points.length })}</p>` : ''}
            <details class="trk-list"><summary class="t-label-l">${t('a.track.list', { n: points.length })}</summary>
            <div class="list animal-track-list">${points.map((p) => html`<div class="row one"><span class="main t-body-m c-variant"><span>${timeEl(p.at)}${pointNotes(p)}</span></span><span class="trail t-body-m tn">${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}</span></div>`)}</div></details>`
          : html`<p class="sec-note t-body-m">${t('a.animal.trackEmpty')}</p>`);
      } catch (e) {
        if (!alive() || request.signal.aborted) return;
        setHtml(track, errorState(e, 'track-retry', '/app/herd'));
        $('#track-retry', track)?.addEventListener('click', () => void loadTrack());
      }
    }
    $$<HTMLElement>('.chip', period).forEach((b) => b.addEventListener('click', () => {
      days = Number(b.dataset.days);
      $$<HTMLElement>('.chip', period).forEach((c) => { const on = c === b; c.classList.toggle('on', on); c.setAttribute('aria-pressed', String(on)); });
      void loadTrack();
    }));
    void loadTrack();

    const renderStatus = (fresh: AnimalDto, zone?: string | null, inFence?: boolean | null) => {
      const word = $('#badge-wrap', el)!;
      word.textContent = statusWord(fresh.status);
      word.className = `t-title-m ${WORD_CLS[fresh.status]}`;
      $('#st-glyph', el)!.innerHTML = glyph(fresh.status, 24);
      $('#pos-source', el)!.textContent = source(fresh);
      const seen = $('#pos-seen', el);
      if (seen) seen.textContent = t('a.herd.contact', { time: fresh.lastSeenAt ? timeAgo(fresh.lastSeenAt) : t('a.rel.never') });
      if (zone !== undefined || inFence !== undefined) {
        setHtml($('#zone-wrap', el)!, zoneBadge(fresh, zone, inFence));
      }
      miniUpdate?.(fresh);
    };

    // Обновление DOM-элементов в реальном времени без перезагрузки всей страницы
    const applyUpdate = (fresh: AnimalDto, zone?: string | null, inFence?: boolean | null) => {
      if (!alive()) return;
      const pFresh = pulseInfo(fresh.lastHeartRate, fresh.lastHeartRateAt);
      const pVal = $('#pulse-val', el);
      const pSub = $('#pulse-sub', el);
      const pThreat = $('#pulse-threat-wrap', el);
      const pDet = $('#pulse-details', el);
      const posVal = $('#pos-val', el);
      const posSub = $('#pos-sub', el);

      if (pVal) {
        pVal.textContent = String(pFresh.val);

      }
      if (pSub) setHtml(pSub, pFresh.sub);
      if (pThreat) setHtml(pThreat, threatBadge(fresh.pulseThreat));
      if (pDet) setHtml(pDet, threatDetails(fresh));
      if (posVal) posVal.textContent = fresh.lat != null && fresh.lng != null ? `${fresh.lat.toFixed(5)}, ${fresh.lng.toFixed(5)}` : '—';
      $('#manual-coords', el)!.textContent = position(fresh);
      if (posSub) setHtml(posSub, html`${t('a.animal.accuracy')}: ${fresh.accuracyM != null ? t('a.units.m', { n: Math.round(fresh.accuracyM) }) : '—'} · ${timeEl(fresh.lastSeenAt)}`);
      renderStatus(fresh, zone, inFence);
    };

    let lastZone: { at: number; zone?: string | null; inFence?: boolean | null } | undefined;
    let breachRevision = 0;
    let refreshing = false;
    let refreshQueued = false;
    function scheduleProfileRefresh(): void {
      pollTimer = window.setTimeout(() => void refreshProfile(), PROFILE_REFRESH_MS);
    }
    async function refreshProfile(early = false): Promise<void> {
      if (!alive()) return;
      if (refreshing) {
        if (early) refreshQueued = true;
        return;
      }
      if (pollTimer != null) window.clearTimeout(pollTimer);
      if (document.hidden || modeBusy) { scheduleProfileRefresh(); return; }
      refreshing = true;
      const breachAtRequest = breachRevision;
      try {
        const fresh = await get<AnimalDto>(`/animals/${id}`);
        if (!alive() || modeBusy || refreshQueued) return;
        // A breach received during this request takes precedence over its snapshot.
        if (breachRevision !== breachAtRequest) fresh.status = 'danger';
        const recentZone = lastZone && Date.now() - lastZone.at < 30000 ? lastZone : undefined;
        // The early read reconciles status without replacing the live pulse and GPS fix.
        if (early) {
          a.status = fresh.status;
          renderStatus(a, recentZone?.zone ?? null, recentZone ? recentZone.inFence : inKnownFence(a));
          return;
        }
        Object.assign(a, fresh);
        updateModeUi(a.controlMode ?? 'AUTO');
        applyUpdate(a, recentZone?.zone ?? null, recentZone ? recentZone.inFence : inKnownFence(a));
      } catch {} finally {
        refreshing = false;
        if (alive()) {
          if (refreshQueued) {
            refreshQueued = false;
            void refreshProfile(true);
          } else scheduleProfileRefresh();
        }
      }
    }

    // 1. Потоковое обновление через Server-Sent Events (SSE) в реальном времени (0 ms задержки)
    try {
      eventSource = openStream({ animalId: id }, (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          // Positions are ordered by their own time (positionAt), the pulse by lastHeartRateAt, operator moves among themselves; a
          // low-accuracy or pulse-only packet never moves the animal. Older servers (no positionAt) keep the lastSeenAt rule.
          const d = msg.type === 'telemetry' ? decideLiveEvent(a, msg) : null;
          if (d && (d.position || d.pulse || d.meta)) {
            if (d.pulse && msg.heartRate != null) {
              a.lastHeartRate = msg.heartRate;
              a.lastHeartRateAt = msg.lastHeartRateAt || msg.serverTime;
            }
            if (d.pulse && msg.pulseThreat) {
              a.pulseThreat = msg.pulseThreat;
              if (msg.pulseThreat.level === 'CRITICAL') {
                const now = Date.now();
                if (now - lastCritAlertTime > 25000) {
                  lastCritAlertTime = now;
                  if ('vibrate' in navigator) { try { navigator.vibrate([150, 75, 150]); } catch {} }
                  toast(t('a.animal.pulseAlarm', { name: a.name, bpm: t('a.animal.bpm', { n: msg.heartRate }) }));
                }
              }
            }
            if (d.position) {
              if (msg.latitude != null) a.lat = msg.latitude;
              if (msg.longitude != null) a.lng = msg.longitude;
              if (msg.accuracyM != null) a.accuracyM = msg.accuracyM;
              commitLivePosition(a, msg);
            }
            if (d.meta) {
              if (msg.positionSource) a.positionSource = msg.positionSource;
              if (msg.controlMode) a.controlMode = msg.controlMode;
              if (msg.controlModeSince !== undefined) a.controlModeSince = msg.controlModeSince;
              if (msg.controlModeExpiresAt !== undefined) a.controlModeExpiresAt = msg.controlModeExpiresAt;
            }
            if (d.position || d.meta) {
              if (msg.inFence === false) {
                a.status = 'danger';
                breachRevision++;
              }
              updateModeUi(a.controlMode ?? currentMode);

              const returnedInside = msg.inFence === true && lastZone?.inFence !== true;
              if (msg.zone != null || msg.inFence != null) lastZone = { at: Date.now(), zone: msg.zone, inFence: msg.inFence };
              applyUpdate(a, msg.zone, msg.inFence);
              // SSE carries fence state without active warnings. It may worsen status, while a return inside
              // prompts an early poll so the server can confirm the new status.
              if (returnedInside) void refreshProfile(true);
            }
          }
        } catch {}
      }, { refetch: () => void refreshProfile(true) });
    } catch {}

    // 2. Фоновый синхронизатор (каждые 5 сек) для обновления относительного времени и подстраховки SSE
    scheduleProfileRefresh();

    // 3. Обработчики ручного управления ошейником (Оператор) с тактильным виброоткликом (Haptic Feedback)
    const triggerSignal = async (signal: 'SPEAKER' | 'VIBRATION', btn: HTMLButtonElement) => {
      if (!a.collarId) return;
      if ('vibrate' in navigator) { try { navigator.vibrate([35]); } catch {} }
      const statusEl = $('#cmd-status', el);
      btn.setAttribute('aria-busy', 'true');
      btn.disabled = true;
      if (statusEl) {
        statusEl.textContent = t('a.animal.cmdWait');
        statusEl.style.color = 'var(--on-surface-variant)';
      }
      try {
        await post(`/devices/${encodeURIComponent(a.collarId)}/test-signal`, { signal });
        if ('vibrate' in navigator) { try { navigator.vibrate([20, 60, 20]); } catch {} }
        if (statusEl) {
          statusEl.textContent = t('a.co.queued');
          statusEl.style.color = 'var(--ok)';
        }
        setTimeout(() => {
          if (statusEl && statusEl.textContent === t('a.co.queued')) statusEl.textContent = '';
          btn.removeAttribute('aria-busy');
          btn.disabled = net.offline;
        }, 3000);
      } catch (e) {
        btn.removeAttribute('aria-busy');
        btn.disabled = net.offline;
        const err = hwErrText(e);
        toast(err);
        if (statusEl) {
          statusEl.textContent = err;
          statusEl.style.color = 'var(--danger)';
        }
      }
    };

    const btnSpk = $<HTMLButtonElement>('#btn-spk', el);
    const btnVib = $<HTMLButtonElement>('#btn-vib', el);

    if (btnSpk) btnSpk.addEventListener('click', () => void triggerSignal('SPEAKER', btnSpk));
    if (btnVib) btnVib.addEventListener('click', () => void triggerSignal('VIBRATION', btnVib));

    // 4. Переключатель 3 режимов: AUTO / GPS_MANUAL / MANUAL
    const tabAuto = $<HTMLButtonElement>('#mode-tab-auto', el);
    const tabGpsManual = $<HTMLButtonElement>('#mode-tab-gps-manual', el);
    const tabManual = $<HTMLButtonElement>('#mode-tab-manual', el);
    const contentAuto = $('#mode-content-auto', el);
    const contentGpsManual = $('#mode-content-gps-manual', el);
    const contentManual = $('#mode-content-manual', el);
    const ttlWrap = $('#mode-ttl-wrap', el);

    const updateModeUi = (m: CollarControlMode) => {
      ([[tabAuto, 'AUTO'], [tabGpsManual, 'GPS_MANUAL'], [tabManual, 'MANUAL']] as const).forEach(([b, v]) => {
        b?.setAttribute('aria-selected', String(m === v));
        if (b) b.tabIndex = m === v || (!ctx.isOwner && v === 'AUTO') ? 0 : -1;
      });

      if (contentAuto) contentAuto.hidden = m !== 'AUTO';
      if (contentGpsManual) contentGpsManual.hidden = m !== 'GPS_MANUAL';
      if (contentManual) contentManual.hidden = m !== 'MANUAL';
      if (ttlWrap) setHtml(ttlWrap, modeBanner(a, m));
    };

    let modeBusy = false;
    const setMode = async (m: CollarControlMode) => {
      if (net.offline || (!ctx.isOwner && m !== 'AUTO')) return;
      if (!a.collarId) {
        toast(t('a.animal.noCollarNotice'));
        return;
      }
      if (modeBusy || (m === 'GPS_MANUAL' && (a.controlMode ?? currentMode) === 'GPS_MANUAL')) return; // re-entering must not move the dragged point
      modeBusy = true;
      if ('vibrate' in navigator) { try { navigator.vibrate([18]); } catch {} }
      try {
        if (m === 'GPS_MANUAL') {
          // switch the mode and put the animal's point on the map (browser geolocation, else pen centre) so it can be dragged there
          const r = await enterGpsManual(a, { alive });
          if (r.skipped) return;
          updateModeUi('GPS_MANUAL');
          applyUpdate(a);
          if (!r.placed && alive()) toast(t('a.animal.modeChanged', { mode: controlModeLabel(m) }));
          return;
        }
        const wasManualGps = a.controlMode === 'GPS_MANUAL' || currentMode === 'GPS_MANUAL' && a.controlMode == null;
        const res = await collarControlApi.setMode(a.collarId, m);
        a.controlMode = m;
        a.controlModeSince = res.controlModeSince ?? null;
        a.controlModeExpiresAt = res.controlModeExpiresAt ?? null;
        a.positionSource = res.positionSource ?? 'GPS';
        if (wasManualGps) {
          // The mode response is a collar DTO. Read the restored GPS fix from the animal.
          const fix = await get<AnimalDto>(`/animals/${id}`).catch(() => null);
          a.lat = fix?.lat ?? null;
          a.lng = fix?.lng ?? null;
          a.lastSeenAt = fix?.lastSeenAt ?? null;
          a.accuracyM = fix?.accuracyM ?? null;
          lastZone = undefined;
        }
        updateModeUi(m);
        applyUpdate(a, null, inKnownFence(a));
        toast(t('a.animal.modeChanged', { mode: controlModeLabel(m) }));
      } catch (e) {
        toast(errText(e));
      } finally {
        modeBusy = false;
      }
    };

    tabAuto?.addEventListener('click', () => void setMode('AUTO'));
    tabGpsManual?.addEventListener('click', () => void setMode('GPS_MANUAL'));
    tabManual?.addEventListener('click', () => void setMode('MANUAL'));
    $('.mode-tabs', el)?.addEventListener('keydown', (e) => {
      const tabs = $$<HTMLButtonElement>('.mode-tabs [role="tab"]:enabled', el).filter((b) => !b.hidden);
      const index = tabs.indexOf(e.target as HTMLButtonElement);
      if (index < 0) return;
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1
        : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (index + 1) % tabs.length
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (index + tabs.length - 1) % tabs.length : -1;
      if (next === -1) return;
      e.preventDefault();
      tabs[next].focus();
    });
    const writeControls = [...$$<HTMLButtonElement>('[data-write]', el), $<HTMLButtonElement>('#edit')!];
    function syncWriteControls(): void {
      for (const b of writeControls) {
        const requiresCollar = b.matches('[role="tab"], #btn-spk, #btn-vib');
        const requiresOwner = b.matches('#mode-tab-gps-manual, #mode-tab-manual');
        b.disabled = net.offline || b.hasAttribute('aria-busy') || (requiresCollar && !a.collarId) || (requiresOwner && !ctx.isOwner);
      }
    }
    updateModeUi(currentMode);
    syncWriteControls();
    stopNet = onNet(syncWriteControls);

    $('#edit')!.addEventListener('click', () => void openAnimalForm(ctx, a, () => void navigate(location.pathname, { replace: true, stay: true })));
    $('#remove')?.addEventListener('click', async (ev) => {
      const button = ev.currentTarget as HTMLElement;
      if (!await confirmDialog({ title: t('a.animal.deleteTitle'), text: t('a.animal.deleteText', { name: a.name }), confirmLabel: t('a.animal.delete'), danger: true })) return;
      if (net.offline || !alive()) return;
      await withBusy(button, async () => { try { await del(`/animals/${a.id}`); void navigate('/app/herd', { replace: true }); } catch (e) { toast(errText(e)); } });
    });
    $('#unlink', el)?.addEventListener('click', async (ev) => {
      const button = ev.currentTarget as HTMLElement;
      if (!await confirmDialog({ title: t('a.animal.unlinkTitle'), text: t('a.animal.unlinkText'), confirmLabel: t('a.animal.unlink'), danger: true })) return;
      if (net.offline || !alive()) return;
      await withBusy(button, async () => {
        try {
          await post(`/animals/${a.id}/unassign-collar`);
          toast(t('a.animal.unlinkedOk'));
          void navigate(location.pathname, { replace: true, stay: true });
        } catch (e) {
          toast(errText(e));
          void refreshOnRoleDenied(e, ctx, () => void navigate(location.pathname, { replace: true, stay: true }));
        }
      });
    });

    $$<HTMLElement>('[data-assign-collar]', el).forEach((btn) => btn.addEventListener('click', async () => {
      const devId = btn.dataset.assignCollar!;
      btn.setAttribute('aria-busy', 'true');
      btn.setAttribute('disabled', 'true');
      try {
        await patch(`/devices/${encodeURIComponent(devId)}`, { animalId: a.id });
        toast(t('a.animal.assignedOk'));
        void navigate(location.pathname, { replace: true, stay: true });
      } catch (err) {
        toast(errText(err));
        btn.removeAttribute('aria-busy');
        syncWriteControls();
        void refreshOnRoleDenied(err, ctx, () => void navigate(location.pathname, { replace: true, stay: true }));
      }
    }));
  }, { alive, backHref: '/app/herd', backLabel: t('a.animal.back') });

  return () => {
    disposed = true;
    miniDestroy?.();
    if (pollTimer != null) window.clearTimeout(pollTimer);
    if (eventSource) eventSource.close();
    trackRequest?.abort();
    stopNet?.();
  };
};
