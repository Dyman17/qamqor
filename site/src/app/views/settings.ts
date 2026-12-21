import { $, $$, html, raw, setHtml, type Safe } from '../../dom';
import { getLang, langSwitcherHtml, bindLangSwitch, applyI18n, t } from '../../i18n';
import { navigate } from '../../router';
import { icon } from '../../ui/icons';
import type { AppCtx, AppView } from '../app';
import { ApiError, type AuthResponse, del, get, patch, post, put, setSession, simApi, type AnimalDto, type CollarResponseDto, type DataMode, type FarmDto, type InvitationDto, type MembersResponse, type PenDto, type SignalLimitDto, type SimEvent, type SimSpeed, type SimulationDto } from '../api';
import { fmtClock } from '../datefmt';
import { loadHerd } from '../paging';
import { collarResponseText, modeName, retryBusy, setSim } from '../demo';
import { confirmDialog, copyText, errText, fmtAt, loadInto, offlineGuard, timeEl, toast, withBusy } from '../common';
import { lsDel, lsGet, lsSet } from '../../storage';
import { KEYS, readPrefs, reliefWanted } from '../map-mode';
import { resetDemFailure } from '../map-terrain';
import { probeGpu } from '../webgl';

type Tab = 'farm' | 'data' | 'people' | 'signals' | 'account' | 'map';
const TAB_ICONS: Record<Tab, string> = { map: 'map-trifold', farm: 'barn', people: 'users', signals: 'speaker-high', data: 'database', account: 'user' };

// local flat-earth geometry: a point `insideM` metres inside the nearest border of the pen
function nearestBorderInside(pen: PenDto, lat: number, lng: number, insideM: number): { lat: number; lng: number } | null {
  if (!pen.polygon?.coordinates?.[0]) return null;
  const ring = pen.polygon.coordinates[0];
  const kx = Math.cos((lat * Math.PI) / 180) * 111320;
  const ky = 110574;
  const P = { x: lng * kx, y: lat * ky };
  let best: { x: number; y: number; d: number } | null = null;
  for (let i = 0; i < ring.length - 1; i++) {
    const A = { x: ring[i][0] * kx, y: ring[i][1] * ky };
    const B = { x: ring[i + 1][0] * kx, y: ring[i + 1][1] * ky };
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const len2 = dx * dx + dy * dy || 1;
    const u = Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / len2));
    const Q = { x: A.x + u * dx, y: A.y + u * dy };
    const d = Math.hypot(P.x - Q.x, P.y - Q.y);
    if (!best || d < best.d) best = { ...Q, d };
  }
  if (!best) return null;
  const d = best.d || 1;
  const ux = (P.x - best.x) / d;
  const uy = (P.y - best.y) / d;
  return { lat: (best.y + uy * insideM) / ky, lng: (best.x + ux * insideM) / kx };
}

export const mount: AppView['mount'] = (el, ctx) => {
  ctx.setTitle(t('a.set.title'));
  ctx.setActions('');
  const stop = offlineGuard(document.body);
  // the demonstration modes are the last tab: a farm with real collars should not meet them first
  const tabs: Tab[] = ctx.isOwner ? ['farm', 'people', 'signals', 'map', 'account', 'data'] : ['map', 'account', 'data'];
  let tab: Tab = (ctx.query.get('tab') as Tab) && tabs.includes(ctx.query.get('tab') as Tab) ? (ctx.query.get('tab') as Tab) : tabs[0];
  const titleKey = (x: Tab) => (x === 'people' ? 'a.set.members' : x === 'map' ? 'a.set.map.title' : `a.set.${x}`) as 'a.set.members';
  setHtml(el, html`<div class="in set-grid settings">
    ${tabs.length > 1 ? html`<nav class="subnav" aria-label="${t('a.set.title')}">${tabs.map((x) => html`<button type="button" class="tab t-label-l ${x === tab ? 'on' : ''}" data-tab="${x}" aria-current="${x === tab}">${raw(icon(TAB_ICONS[x], 20, '', x === tab ? 'fill' : 'regular'))}<span>${t(titleKey(x))}</span></button>`)}</nav>` : ''}
    <section><div class="section"><h2 class="t-title-l" id="set-h"></h2></div><div class="tab-body" id="tab-body"></div></section></div>`);
  const body = $('#tab-body', el)!;
  const go = (x: Tab) => {
    tab = x;
    $$('.tab', el).forEach((b) => { const on = b.dataset.tab === x; b.setAttribute('aria-current', String(on)); b.classList.toggle('on', on); const ic = $('svg', b); if (ic) ic.outerHTML = icon(TAB_ICONS[b.dataset.tab as Tab], 20, '', on ? 'fill' : 'regular'); });
    $('#set-h', el)!.textContent = x === 'data' ? t('a.set.data.title') : t(titleKey(x));
    if (x === 'farm') farmTab(body, ctx); else if (x === 'data') dataTab(body, ctx); else if (x === 'people') peopleTab(body, ctx); else if (x === 'signals') signalsTab(body, ctx); else if (x === 'map') mapTab(body, ctx); else accountTab(body, ctx);
  };
  $$('.tab', el).forEach((b) => b.addEventListener('click', () => go(b.dataset.tab as Tab)));
  go(tab);
  return stop;
};

function farmTab(el: HTMLElement, ctx: AppCtx): void {
  const f = ctx.farm;
  setHtml(el, html`<form class="form" id="ff" novalidate>
    <div class="field"><label for="fn">${t('a.set.farmName')}</label><input class="input" id="fn" value="${f.name}" required maxlength="120"></div>
    <div class="field"><label for="fd">${t('a.set.farmDesc')}</label><input class="input" id="fd" value="${f.description ?? ''}" maxlength="500"></div>
    <div class="field"><label for="ftz">${t('a.set.tz')}</label><input class="input" id="ftz" value="${f.timezone}"></div>
    <label class="switch-row" for="fw"><span class="main"><span class="t-body-l">${t('a.set.workerEdit')}</span><span class="t-body-m c-variant" id="fw-h">${t('a.set.workerEditHint')}</span></span><input type="checkbox" class="switch" role="switch" id="fw" ${f.workerCanEditBoundaries ? raw('checked') : ''} aria-describedby="fw-h"></label>
    <p class="field-error" id="ferr" role="alert" hidden></p><p class="form-ok" id="fok" role="status" hidden></p>
    <button class="btn filled t-title-m btn-save" type="submit" data-write>${t('a.set.save')}</button></form>`);
  $<HTMLFormElement>('#ff', el)!.addEventListener('submit', (e) => {
    e.preventDefault();
    return withBusy($('.btn-save', el), async () => {
    const err = $('#ferr', el)!, ok = $('#fok', el)!;
    err.hidden = true; ok.hidden = true;
    const name = $<HTMLInputElement>('#fn', el)!.value.trim();
    if (!name) { err.textContent = t('a.err.required'); err.hidden = false; return; }
    const tz = $<HTMLInputElement>('#ftz', el)!.value.trim(); // an empty time zone is left out, never sent as ""
    try {
      const nf = await patch<FarmDto>(`/farms/${f.id}`, { name, description: $<HTMLInputElement>('#fd', el)!.value.trim(), ...(tz ? { timezone: tz } : {}), workerCanEditBoundaries: $<HTMLInputElement>('#fw', el)!.checked });
      Object.assign(ctx.farm, nf);
      ctx.refreshChrome(); // sidebar farm name
      ok.textContent = t('a.set.saved'); ok.hidden = false;
    } catch (er) { err.textContent = errText(er); err.hidden = false; }
    });
  });
}

const MODES: DataMode[] = ['REAL', 'MANUAL', 'AUTO'];
const SPEEDS: SimSpeed[] = [1, 2, 5, 10];
const EVENTS: SimEvent[] = ['BREACH', 'ESCAPE', 'RETURN', 'GPS_LOST', 'COLLAR_OFFLINE', 'COLLAR_ONLINE'];

/** Data mode & simulation controls (matching mobile ModeSection.tsx). Owners switch and test, workers inspect. */
function dataTab(el: HTMLElement, ctx: AppCtx): void {
  const fid = ctx.farm.id;
  let selectedId: string | null = null;
  let latS = '';
  let lngS = '';
  let speed: SimSpeed = 1;
  let last: CollarResponseDto | null = null;
  let busy = false;
  let msg: { text: string; error?: boolean } | null = null;

  void loadInto(el, async () => {
    const [s, animals, pens] = await Promise.all([
      simApi.get(fid),
      loadHerd().catch(() => [] as AnimalDto[]),
      get<PenDto[]>('/geofences').catch(() => [] as PenDto[]),
    ]);
    return { s, animals, pens };
  }, ({ s: s0, animals: a0, pens: p0 }) => {
    let s: SimulationDto = s0;
    let animals: AnimalDto[] = a0;
    let pens: PenDto[] = p0;
    setSim(s, fid);
    speed = (s.speed as SimSpeed) || 1;

    const reloadData = async () => {
      try {
        const [freshS, freshA, freshP] = await Promise.all([
          simApi.get(fid),
          loadHerd().catch(() => [] as AnimalDto[]),
          get<PenDto[]>('/geofences').catch(() => [] as PenDto[]),
        ]);
        s = freshS; animals = freshA; pens = freshP;
        setSim(s, fid);
        draw();
      } catch {}
    };

    const run = async (fn: () => Promise<string | void>) => {
      busy = true; msg = null;
      draw();
      try {
        const text = await fn();
        ctx.refreshChrome(); // badge, connection counter, demo strip follow the new data mode
        if (text) msg = { text };
      } catch (e) {
        msg = { text: errText(e), error: true };
      } finally {
        busy = false;
        draw();
      }
    };

    const draw = () => {
      // the fields are re-rendered by every draw (a busy flag, a message): what was typed in them is kept
      const typedLat = $<HTMLInputElement>('#sim-lat', el), typedLng = $<HTMLInputElement>('#sim-lng', el);
      if (typedLat && typedLng) { latS = typedLat.value; lngS = typedLng.value; }
      const demoAnimals = animals.filter((a) => a.isDemo);
      if (!selectedId && demoAnimals.length > 0) {
        selectedId = demoAnimals[0].id;
      }
      const current = demoAnimals.find((a) => a.id === selectedId);
      if (current && current.lat != null && current.lng != null && !latS && !lngS) {
        latS = current.lat.toFixed(5);
        lngS = current.lng.toFixed(5);
      }

      const locked = !ctx.isOwner || !s.enabled;

      setHtml(el, html`
        <p class="sec-note t-body-m">${t('a.set.data.intro')}</p>
        <div class="list" role="radiogroup" aria-label="${t('a.set.data.title')}">
          ${MODES.map((m) => html`<button type="button" class="row" role="radio" aria-checked="${m === s.dataMode}" data-mode="${m}" ${locked ? raw('disabled') : ''}><span class="lead"><span class="radio ${m === s.dataMode ? 'on' : ''}" aria-hidden="true">${m === s.dataMode ? raw('<i></i>') : ''}</span></span><span class="main"><span class="t-body-l w-500">${modeName(m)}</span><span class="t-body-m c-variant">${t(`a.set.data.${m}.d` as 'a.set.data.REAL.d')}</span></span></button>`)}
        </div>
        ${s.dataMode === 'AUTO' ? html`
          <div class="section"><h2 class="t-title-m">${s.running ? t('a.demo.running') : t('a.demo.stopped')}</h2></div>
          <p class="sec-note t-body-m num">${t('a.set.data.demoCounts', { animals: s.demo.animals, alerts: s.demo.alerts })}${s.until ? html` · ${t('a.demo.left')}: ${fmtClock(new Date(s.until), getLang())}` : ''}</p>
          <div class="inset"><p class="t-label-l c-variant">${t('a.demo.speed')}</p><div class="chips">${SPEEDS.map((sp) => html`<button type="button" class="chip-btn t-label-l" aria-pressed="${speed === sp}" data-speed="${sp}">x${sp}</button>`)}</div></div>
          <div class="pfoot">${s.running
            ? html`<button type="button" class="btn tonal t-title-m" id="btn-stop-sim" ${busy ? raw('disabled') : ''}>${t('a.demo.stop')}</button>`
            : html`<button type="button" class="btn filled t-title-m" id="btn-start-sim" ${busy ? raw('disabled') : ''}>${t('a.demo.start')}</button>`}
            <button type="button" class="btn text danger t-title-m" id="btn-reset-sim" ${busy ? raw('disabled') : ''}>${t('a.demo.reset')}</button></div>
        ` : ''}
        ${s.dataMode === 'MANUAL' ? html`
          <div class="section"><h2 class="t-title-m">${t('a.demo.animal')}</h2></div>
          <div class="inset"><div class="chips">${demoAnimals.map((da) => html`<button type="button" class="chip-btn t-label-l" aria-pressed="${selectedId === da.id}" data-select-demo="${da.id}">${da.name}</button>`)}
            <button type="button" class="btn tonal small t-label-l" id="btn-add-demo" ${busy ? raw('disabled') : ''}>+ ${t('a.demo.add')}</button></div></div>
          ${current ? html`
            <p class="sec-note t-body-m"><b class="w-500">${current.name}</b> · ${t('a.demo.pos')}: <span class="tn">${current.lat != null && current.lng != null ? `${current.lat.toFixed(5)}, ${current.lng.toFixed(5)}` : t('a.map.noPos')}</span></p>
            <div class="form">
              <div class="field"><label for="sim-lat">${t('a.demo.lat')}</label><input type="text" class="input tn" id="sim-lat" inputmode="decimal" value="${latS}"></div>
              <div class="field"><label for="sim-lng">${t('a.demo.lng')}</label><input type="text" class="input tn" id="sim-lng" inputmode="decimal" value="${lngS}"></div>
              <div class="acts"><button type="button" class="btn filled t-title-m" id="btn-send-pos" ${busy ? raw('disabled') : ''}>${t('a.demo.send')}</button>
                <button type="button" class="btn tonal t-title-m" id="btn-to-border" ${busy ? raw('disabled') : ''}>${t('a.demo.stepBorder')}</button>
                <button type="button" class="btn tonal t-title-m" id="btn-out-border" ${busy ? raw('disabled') : ''}>${t('a.demo.stepOut')}</button></div>
            </div>
            <div class="section"><h2 class="t-title-m">${t('a.demo.events')}</h2></div>
            <div class="inset"><div class="chips">${EVENTS.map((ev) => html`<button type="button" class="btn tonal small t-label-l" data-fire-event="${ev}" ${busy ? raw('disabled') : ''}>${t(`a.demo.ev.${ev}` as 'a.demo.ev.BREACH')}</button>`)}</div></div>
            ${last ? html`<p class="sec-note t-body-m tn">${t('a.demo.r.prefix', { text: collarResponseText(last) })}</p>` : ''}
          ` : ''}
        ` : ''}
        ${msg ? html`<p class="${msg.error ? 'field-error' : 'form-ok'} t-body-m" role="status">${msg.text}</p>` : ''}
      `);

      // Event handlers
      $$('[data-mode]', el).forEach((btn) => btn.addEventListener('click', async () => {
        const m = (btn as HTMLElement).dataset.mode as DataMode;
        if (m === s.dataMode || busy) return;
        if (m === 'REAL' && !await confirmDialog({ title: t('a.set.data.confirmTitle'), text: t('a.set.data.confirmText'), confirmLabel: t('a.set.data.confirm'), danger: true })) return;
        void run(async () => {
          if (m === 'AUTO') {
            s = await retryBusy(() => simApi.start(fid, { speed }), () => toast(t('a.demo.retrying')));
          } else {
            s = await retryBusy(() => simApi.setMode(fid, m), () => toast(t('a.demo.retrying')));
          }
          ctx.farm.dataMode = s.dataMode;
          await reloadData();
          return t('a.set.data.done', { mode: modeName(s.dataMode) });
        });
      }));

      $$('[data-speed]', el).forEach((btn) => btn.addEventListener('click', () => {
        const sp = Number((btn as HTMLElement).dataset.speed) as SimSpeed;
        speed = sp;
        void run(async () => {
          if (s.running) s = await simApi.setSpeed(fid, sp);
        });
      }));

      $('#btn-start-sim', el)?.addEventListener('click', () => void run(async () => {
        s = await simApi.start(fid, { speed });
        await reloadData();
        return t('a.demo.running');
      }));

      $('#btn-stop-sim', el)?.addEventListener('click', () => void run(async () => {
        s = await simApi.stop(fid);
        await reloadData();
        return t('a.demo.stopped');
      }));

      $('#btn-reset-sim', el)?.addEventListener('click', async () => {
        if (!await confirmDialog({ title: t('a.demo.resetTitle'), text: t('a.demo.resetText'), confirmLabel: t('a.demo.reset'), danger: true })) return;
        void run(async () => {
          s = await simApi.reset(fid);
          await reloadData();
          return t('a.demo.resetDone');
        });
      });

      $$('[data-select-demo]', el).forEach((btn) => btn.addEventListener('click', () => {
        selectedId = (btn as HTMLElement).dataset.selectDemo!;
        const curr = animals.find((a) => a.id === selectedId);
        if (curr && curr.lat != null && curr.lng != null) {
          latS = curr.lat.toFixed(5);
          lngS = curr.lng.toFixed(5);
        }
        draw();
      }));

      $('#btn-add-demo', el)?.addEventListener('click', () => void run(async () => {
        const added = await simApi.addAnimal(fid, {});
        selectedId = added.id;
        await reloadData();
        return t('a.demo.added', { name: added.name });
      }));

      $('#btn-send-pos', el)?.addEventListener('click', () => {
        const latVal = parseFloat(($('#sim-lat', el) as HTMLInputElement)?.value.replace(',', '.') ?? '');
        const lngVal = parseFloat(($('#sim-lng', el) as HTMLInputElement)?.value.replace(',', '.') ?? '');
        if (!isFinite(latVal) || !isFinite(lngVal) || Math.abs(latVal) > 90 || Math.abs(lngVal) > 180) {
          toast(t('a.demo.coordsBad'));
          return;
        }
        if (!selectedId) return;
        latS = latVal.toFixed(5);
        lngS = lngVal.toFixed(5);
        void run(async () => {
          last = await simApi.telemetry(fid, { animalId: selectedId!, lat: latVal, lng: lngVal });
          await reloadData();
          return t('a.demo.r.ok');
        });
      });

      $('#btn-to-border', el)?.addEventListener('click', () => {
        const pen = pens.find((p) => p.id === current?.penId) ?? pens.find((p) => p.isDemo) ?? pens[0];
        if (!pen || !current || current.lat == null || current.lng == null) {
          toast(t('a.demo.noPen'));
          return;
        }
        const pt = nearestBorderInside(pen, current.lat, current.lng, 3);
        if (!pt) { toast(t('a.demo.noPen')); return; }
        latS = pt.lat.toFixed(5);
        lngS = pt.lng.toFixed(5);
        void run(async () => {
          last = await simApi.telemetry(fid, { animalId: selectedId!, lat: pt.lat, lng: pt.lng });
          await reloadData();
          return t('a.demo.stepBorder');
        });
      });

      $('#btn-out-border', el)?.addEventListener('click', () => {
        if (!selectedId) return;
        void run(async () => {
          const res = await simApi.event(fid, { animalId: selectedId!, event: 'BREACH' });
          last = 'zone' in res ? res : null;
          await reloadData();
          return t('a.demo.stepOut');
        });
      });

      $$('[data-fire-event]', el).forEach((btn) => btn.addEventListener('click', () => {
        const ev = (btn as HTMLElement).dataset.fireEvent as SimEvent;
        if (!selectedId) return;
        void run(async () => {
          const res = await simApi.event(fid, { animalId: selectedId!, event: ev });
          last = 'zone' in res ? res : null;
          await reloadData();
          return t('a.demo.r.ok');
        });
      }));
    };

    draw();
  });
}

function peopleTab(el: HTMLElement, ctx: AppCtx): void {
  const fid = ctx.farm.id;
  void loadInto(el, () => get<MembersResponse>(`/farms/${fid}/members`), (m) => {
    const pending = m.invitations.filter((i: InvitationDto) => i.status === 'PENDING');
    setHtml(el, html`
      <ul class="list">${m.members.map((x) => html`<li class="row member"><span class="lead">${raw(icon('user', 24))}</span><span class="main"><span class="t-body-l w-500">${x.fullName}</span><span class="t-body-m c-variant">${x.email} · ${x.role === 'OWNER' ? t('a.set.owner') : t('a.set.worker')}</span></span>${x.role === 'WORKER' ? html`<span class="acts"><button type="button" class="btn text danger small t-label-l" data-remove="${x.userId}" data-name="${x.fullName}" data-write>${t('a.set.remove')}</button></span>` : ''}</li>`)}</ul>
      <div class="section"><h2 class="t-title-m">${t('a.set.invites')}</h2></div>
      ${m.invitations.length ? html`<ul class="list">${m.invitations.map((i) => html`<li class="row member"><span class="lead">${raw(icon('envelope-simple', 24))}</span><span class="main"><span class="t-body-l">${i.email}</span><span class="t-body-m c-variant">${t(`a.set.inv.${i.status}` as 'a.set.inv.PENDING')} · ${timeEl(i.expiresAt)}</span></span>${i.status === 'PENDING' ? html`<span class="acts"><button type="button" class="btn text danger small t-label-l" data-revoke="${i.id}" data-write>${t('a.set.revoke')}</button></span>` : ''}</li>`)}</ul>` : ''}
      <form class="form inv-form" id="inv" novalidate><div class="field"><label for="ie">${t('a.set.inviteEmail')}</label><input class="input" id="ie" type="email" autocomplete="off" inputmode="email" maxlength="254" placeholder="name@example.kz"><p class="field-error" id="ierr" role="alert" hidden></p></div>
        <div id="iresult" role="status"></div>
        <button class="btn tonal t-title-m btn-save" type="submit" data-write id="inv-go">${t('a.set.inviteSend')}</button></form>`);
    let inviting = false;
    void pending;
    const reload = () => peopleTab(el, ctx);
    $$('[data-remove]', el).forEach((b) => b.addEventListener('click', async () => {
      if (!await confirmDialog({ title: t('a.set.removeTitle'), text: t('a.set.removeText', { name: b.dataset.name! }), confirmLabel: t('a.set.remove'), danger: true })) return;
      await withBusy(b, async () => { try { await del(`/farms/${fid}/members/${b.dataset.remove}`); reload(); } catch (e) { toast(errText(e)); } });
    }));
    $$('[data-revoke]', el).forEach((b) => b.addEventListener('click', () => withBusy(b, async () => { try { await del(`/farms/${fid}/invitations/${b.dataset.revoke}`); reload(); } catch (e) { toast(errText(e)); } })));
    $<HTMLFormElement>('#inv', el)!.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (inviting) return;
      const err = $('#ierr', el)!, res = $('#iresult', el)!;
      err.hidden = true; res.innerHTML = '';
      const email = $<HTMLInputElement>('#ie', el)!.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { err.textContent = t('a.err.email'); err.hidden = false; return; }
      inviting = true;
      const go = $<HTMLButtonElement>('#inv-go', el)!;
      go.disabled = true; go.setAttribute('aria-busy', 'true');
      try {
        const r = await post<InvitationDto & { delivered: boolean; inviteUrl?: string }>(`/farms/${fid}/invitations`, { email, lang: getLang() });
        if (!r.delivered && r.inviteUrl) {
          // Relative when the server has no APP_BASE_URL; the copied link must work outside this tab.
          const inviteUrl = new URL(r.inviteUrl, location.origin).href;
          res.innerHTML = html`<div class="banner warn" role="note">${raw(icon('warning', 24))}<span>${t('a.set.noMail')}</span></div><div class="keybox"><span>${inviteUrl}</span></div><button type="button" class="btn text small has-icon t-label-l" id="copy-inv">${raw(icon('copy', 20))}<span>${t('a.set.copyLink')}</span></button>`.s;
          $('#copy-inv', res)!.addEventListener('click', async (ev) => { const b = ev.currentTarget as HTMLElement; if (await copyText(inviteUrl)) { const sp = $('span', b); if (sp) sp.textContent = t('a.copied'); } else toast(t('a.copy.fail')); });
        } else { toast(t('a.set.invited')); reload(); }
      } catch (er) { err.textContent = er instanceof ApiError && er.status === 409 ? er.message : errText(er); err.hidden = false; }
      finally { inviting = false; if (go.isConnected) { go.disabled = false; go.removeAttribute('aria-busy'); } }
    });
  });
}

function signalsTab(el: HTMLElement, ctx: AppCtx): void {
  const fid = ctx.farm.id;
  void loadInto(el, () => get<SignalLimitDto[]>(`/farms/${fid}/signal-limits`), (all) => {
    const levels = [['SOUND', t('a.set.sound')], ['VIBRATION', t('a.set.vibration')]] as const;
    const find = (l: string) => all.find((x) => x.level === l);
    setHtml(el, html`<p class="sec-note t-body-m">${t('a.set.limits')}</p><form class="form" id="sl" novalidate>
      ${levels.map(([lvl, name]) => { const x = find(lvl); const un = x?.unlimited ?? false; return html`<fieldset class="limit-row"><legend class="t-title-m">${name}</legend>
        <div class="field"><label for="l-${lvl}">${t('a.set.limit')}</label><input class="input tn" id="l-${lvl}" type="number" min="1" max="1000" step="1" inputmode="numeric" value="${x?.dailyLimit ?? ''}" ${un ? raw('disabled') : ''} aria-describedby="e-${lvl}"><p class="field-error" id="e-${lvl}" hidden></p></div>
        <label class="switch-row" for="u-${lvl}"><span class="main"><span class="t-body-l">${t('a.set.unlimited')}</span></span><input type="checkbox" class="switch" role="switch" id="u-${lvl}" data-un="${lvl}" ${un ? raw('checked') : ''}></label></fieldset>`; })}
      <p class="field-error" id="serr" role="alert" hidden></p><p class="form-ok" id="sok" role="status" hidden></p>
      <button class="btn filled t-title-m btn-save" type="submit" data-write>${t('a.set.save')}</button></form>`);
    $$('[data-un]', el).forEach((c) => c.addEventListener('change', () => { $<HTMLInputElement>(`#l-${c.dataset.un}`, el)!.disabled = (c as HTMLInputElement).checked; }));
    $<HTMLFormElement>('#sl', el)!.addEventListener('submit', async (e) => {
      e.preventDefault();
      $('#sok', el)!.hidden = true; $('#serr', el)!.hidden = true;
      const out: SignalLimitDto[] = [];
      let bad = false;
      for (const [lvl] of levels) {
        const un = $<HTMLInputElement>(`[data-un="${lvl}"]`, el)!.checked;
        const inp = $<HTMLInputElement>(`#l-${lvl}`, el)!;
        const err = $(`#e-${lvl}`, el)!;
        err.hidden = true;
        if (un) { out.push({ level: lvl, dailyLimit: null, unlimited: true }); continue; }
        const v = inp.value.trim() === '' ? null : Number(inp.value);
        if (v !== null && (!Number.isInteger(v) || v < 1 || v > 1000)) { err.textContent = t('a.set.limitBad'); err.hidden = false; inp.setAttribute('aria-invalid', 'true'); bad = true; continue; }
        inp.removeAttribute('aria-invalid');
        out.push({ level: lvl, dailyLimit: v, unlimited: false });
      }
      if (bad) return;
      const imp = find('IMPULSE'); if (imp) out.push(imp); // not shown, sent back unchanged
      const sb = $('.btn-save', el) as HTMLButtonElement; sb.disabled = true; sb.setAttribute('aria-busy', 'true');
      try { await put<SignalLimitDto[]>(`/farms/${fid}/signal-limits`, out); const ok = $('#sok', el)!; ok.textContent = t('a.set.saved'); ok.hidden = false; }
      catch (er) { const se = $('#serr', el)!; se.textContent = errText(er); se.hidden = false; }
      finally { sb.disabled = false; sb.removeAttribute('aria-busy'); }
    });
  });
}

/** "Map" is a setting of this browser (localStorage), not of the farm: terrain shading, "turn 3D on anyway", what the speed guard did. */
function mapTab(el: HTMLElement, ctx: AppCtx): void {
  const probe = probeGpu();
  const wide = window.matchMedia('(min-width: 1024px)').matches;
  const prefs = readPrefs(lsGet);
  const canShade = probe === 'gpu' || prefs.force3d;
  const shaded = canShade && reliefWanted(prefs, wide);
  let auto: { from?: string; at?: string } | null = null;
  try { auto = JSON.parse(lsGet(KEYS.auto) ?? 'null'); } catch { auto = null; }
  const autoNote = auto?.at ? t('a.set.map.autoNote', { date: fmtAt(auto.at, ctx.farm.timezone) }) : '';
  setHtml(el, html`<div class="form">
    <p class="t-body-m c-variant">${t('a.set.map.browser')}</p>
    <label class="switch-row" for="mp-relief"><span class="main"><span class="t-body-l">${t('a.set.map.relief')}</span><span class="t-body-m c-variant" id="mp-relief-h">${t('a.set.map.reliefNote')}${canShade ? '' : html` ${probe === 'none' ? t('a.map.noGl') : t('a.map3d.soft')}`}</span></span><input type="checkbox" class="switch" role="switch" id="mp-relief" ${shaded ? raw('checked') : ''} ${canShade ? '' : raw('disabled')} aria-describedby="mp-relief-h"></label>
    <label class="switch-row" for="mp-force"><span class="main"><span class="t-body-l">${t('a.set.map.force')}</span><span class="t-body-m c-variant" id="mp-force-h">${t('a.set.map.forceNote')}</span></span><input type="checkbox" class="switch" role="switch" id="mp-force" ${prefs.force3d ? raw('checked') : ''} ${probe === 'none' ? raw('disabled') : ''} aria-describedby="mp-force-h"></label>
    <p class="t-body-m c-variant">${t('a.set.map.exagg')}</p>
    ${autoNote ? html`<p class="t-body-m c-warning" id="mp-auto" role="status">${autoNote}</p>` : ''}
  </div>`);
  $<HTMLInputElement>('#mp-relief', el)!.addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    lsSet(KEYS.relief, on ? '1' : '0');
    if (on) resetDemFailure(); // turning the shading on by hand clears an earlier failure of the terrain host: no reload needed
    // switching the shading on by hand wipes the note about the automatic switch-off of the shading (3.8)
    if (on && auto?.from === 'relief') { lsDel(KEYS.auto); $('#mp-auto', el)?.remove(); }
  });
  $<HTMLInputElement>('#mp-force', el)!.addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    if (on) { lsSet(KEYS.force3d, '1'); lsDel(KEYS.auto); $('#mp-auto', el)?.remove(); } else lsDel(KEYS.force3d);
  });
}

function accountTab(el: HTMLElement, ctx: AppCtx): void {
  const u = ctx.user;
  const info: Safe = html`<div class="in-kv"><dl class="kv"><div><dt>${t('a.set.name')}</dt><dd>${u.fullName}</dd></div><div><dt>${t('a.set.email')}</dt><dd>${u.email}</dd></div></dl></div>`;
  setHtml(el, html`${info}
    <div class="form"><div class="field"><span class="fl t-label-l">${t('a.set.lang')}</span>${raw(langSwitcherHtml('on-light'))}</div></div>
    ${ctx.isOwner ? '' : html`<p class="sec-note t-body-m">${t('a.set.workerNote')}</p>`}
    <div class="foot"><button type="button" class="btn text danger has-icon t-title-m" id="out">${raw(icon('sign-out', 24))}<span>${t('a.nav.logout')}</span></button>
    <button type="button" class="btn text danger has-icon t-title-m" id="out-all">${raw(icon('sign-out', 24))}<span>${t('a.set.outAll')}</span></button></div>`);
  bindLangSwitch(el);
  applyI18n(el);
  $('#out', el)!.addEventListener('click', () => { setSession(null); void navigate('/login', { replace: true }); });
  $('#out-all', el)!.addEventListener('click', async (ev) => {
    const button = ev.currentTarget as HTMLElement;
    if (button.hasAttribute('aria-busy')) return;
    if (!await confirmDialog({ title: t('a.set.outAllTitle'), text: t('a.set.outAllText'), confirmLabel: t('a.set.outAll'), danger: true })) return;
    await withBusy(button, async () => {
      try {
        const r = await post<AuthResponse>('/auth/logout-all');
        setSession(r.token);
        toast(t('a.set.outAllOk'));
      } catch (e) { toast(errText(e)); }
    });
  });
}
