import { $, html, raw, setHtml, type Safe } from '../../dom';
import { t } from '../../i18n';
import { navigate } from '../../router';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { ApiError, commandApi, del, get, listGateways, patch, post, type AnimalDto, type CollarDto, type CommandDto, type GatewayDto } from '../api';
import { KNOWN_COMMAND_STATES, commandDone, commandRejectReason, commandWord, configRejectReason, hwErrText, linkOf, POLL_MAX, POLL_MIN, syncView, transportLabel, type Transport } from '../hw';
import { ssDel, ssGet, ssSet } from '../../storage';
import { loadHerd } from '../paging';
import { absTime, confirmDialog, errText, loadInto, offlineGuard, timeEl, toast, withBusy } from '../common';
import { glyph } from '../glyph';
import { handOffSecret } from './connect';

export const mount: AppView['mount'] = (el, ctx) => {
  const id = ctx.params.deviceId;
  ctx.setTitle(id);
  ctx.setActions('');
  const stop = offlineGuard(document.body);
  let stopCmd: () => void = () => undefined;
  const reload = () => void navigate(location.pathname, { replace: true, stay: true });

  void loadInto(el, async () => {
    const [c, animals, gateways] = await Promise.all([get<CollarDto>(`/devices/${encodeURIComponent(id)}`), loadHerd().catch(() => [] as AnimalDto[]), listGateways().catch(() => null)]);
    return { c, animals, gateways };
  }, ({ c, animals, gateways }) => {
    const free = animals.filter((a) => !a.collarId);
    // hardware v1 blocks exist only where the server speaks hardware v1 (an old server sends neither the fields nor /gateways)
    const hw = c.geofenceSync !== undefined || gateways !== null;
    const link = linkOf(c.deviceId, c.transport, gateways);
    const lora = link.transport === 'LORA';
    const offlineWord = c.lastSeenAt ? t('a.st.offline') : t('a.st.never');
    const statusWord = c.status === 'ONLINE' ? t('a.st.online') : c.status === 'UNASSIGNED' ? t('a.st.unassigned') : offlineWord;
    setHtml(el, html`<div class="in cols two">
      <div>
        <div class="phead"><span class="lead ${c.status === 'OFFLINE' ? '' : 'c-variant'}">${c.status === 'OFFLINE' ? raw(glyph('offline', 24)) : raw(icon('broadcast', 24))}</span><div class="main"><p class="t-title-m ${c.status === 'OFFLINE' ? 'c-variant' : ''}">${statusWord}</p>
          <p class="t-body-m c-variant">${t('a.co.animal')}: ${c.animalId ? html`<a class="tlink" href="/app/herd/${c.animalId}">${c.animalName}</a>` : t('a.co.unassigned')}</p></div></div>
        ${c.animalId ? '' : html`<div class="form assign-form"><div class="field"><label for="pick">${t('a.co.assign')}</label><select class="select" id="pick"><option value="">${t('a.co.pick')}</option>${free.map((a) => html`<option value="${a.id}">${a.name} · ${a.tag}</option>`)}</select></div><button type="button" class="btn tonal small t-label-l" id="assign" data-write>${t('a.co.save')}</button></div>`}
        ${linkBlock(c, link, gateways, hw)}
        ${hw && c.geofenceSync ? fenceBlock(c, link.transport) : ''}
      </div>
      <div>
        ${hw && ctx.isOwner && lora ? pollBlock() : ''}
        <div class="section"><h2 class="t-title-m">${t('a.co.testTitle')}</h2></div>
        <div id="test-body">${lora ? loraNoTest() : testRows()}</div>
        <p class="sec-note t-body-m" id="queued" role="status"></p>
        ${hw && ctx.isOwner && c.autonomousSignals !== undefined ? autonomousBlock(c) : ''}
        <div class="section"><h2 class="t-title-m">${t('a.co.dangerTitle')}</h2></div>
        <div class="pfoot">
          ${ctx.isOwner ? html`<button type="button" class="btn text small has-icon t-label-l" id="rotate" data-write>${raw(icon('key', 20))}<span>${t('a.co.rotate')}</span></button>` : ''}
          ${c.animalId ? html`<button type="button" class="btn text danger small has-icon t-label-l" id="unassign" data-write>${raw(icon('link-break', 20))}<span>${t('a.co.unassign')}</span></button>` : ''}
          ${ctx.isOwner ? html`<button type="button" class="btn text danger small has-icon t-label-l" id="remove" data-write>${raw(icon('trash', 20))}<span>${t('a.co.delete')}</span></button>` : ''}
        </div>
      </div>
    </div>`);

    $('#unassign', el)?.addEventListener('click', (ev) => withBusy(ev.currentTarget as HTMLElement, async () => { try { await patch(`/devices/${encodeURIComponent(id)}`, { animalId: null }); reload(); } catch (e) { toast(errText(e)); } }));
    $('#assign', el)?.addEventListener('click', (ev) => {
      const v = $<HTMLSelectElement>('#pick', el)!.value;
      if (!v) return;
      return withBusy(ev.currentTarget as HTMLElement, async () => { try { await patch(`/devices/${encodeURIComponent(id)}`, { animalId: v }); reload(); } catch (e) { toast(e instanceof ApiError && e.code === 'CONFLICT' ? e.message : errText(e)); } });
    });
    const test = (signal: 'SPEAKER' | 'BUZZER' | 'VIBRATION') => (ev: Event) => withBusy(ev.currentTarget as HTMLElement, async () => {
      try { await post(`/devices/${encodeURIComponent(id)}/test-signal`, { signal }); $('#queued', el)!.textContent = t('a.co.queued'); } catch (e) {
        if (e instanceof ApiError && e.code === 'LORA_TEST_NOT_SUPPORTED') { $('#test-body', el)!.innerHTML = loraNoTest().s; $('#queued', el)!.textContent = ''; return; } // the transport was unknown: now we know
        toast(hwErrText(e));
      }
    });
    const bindTests = () => {
      $('#t-spk', el)?.addEventListener('click', test('SPEAKER'));
      $('#t-buz', el)?.addEventListener('click', test('BUZZER'));
      $('#t-vib', el)?.addEventListener('click', test('VIBRATION'));
    };
    bindTests();
    stopCmd = bindPoll(el, c, ctx.isOwner);
    bindAutonomous(el, c, reload);
    $('#rotate', el)?.addEventListener('click', async (ev) => {
      if (!await confirmDialog({ title: t('a.co.rotateTitle'), text: t('a.co.rotateText'), confirmLabel: t('a.co.rotate'), danger: true, typeValue: id })) return;
      await withBusy(ev.currentTarget as HTMLElement, async () => {
        try {
          const r = await post<{ deviceSecret: string }>(`/devices/${encodeURIComponent(id)}/rotate-secret`);
          handOffSecret(id, r.deviceSecret);
          void navigate('/app/collars/connect');
        } catch (e) { toast(errText(e)); }
      });
    });
    $('#remove', el)?.addEventListener('click', async (ev) => {
      if (!await confirmDialog({ title: t('a.co.deleteTitle', { id }), text: t('a.co.deleteText'), confirmLabel: t('a.co.delete'), danger: true, typeValue: id })) return;
      await withBusy(ev.currentTarget as HTMLElement, async () => { try { await del(`/devices/${encodeURIComponent(id)}`); void navigate('/app/collars', { replace: true }); } catch (e) { toast(errText(e)); } });
    });
  }, { backHref: '/app/collars', backLabel: t('a.co.back') });
  return () => { stopCmd(); stop(); };
};

// ---------------------------------------------------------------- hardware v1 blocks

function linkBlock(c: CollarDto, link: ReturnType<typeof linkOf>, gateways: GatewayDto[] | null, hw: boolean): Safe {
  const rssiVal = link.rssi ?? c.signalRssi;
  const signal = rssiVal == null ? '—' : `${t('a.co.rssi', { n: rssiVal })}${link.snr != null ? ` · ${t('a.co.snr', { n: link.snr })}` : ''}`;
  return html`<div class="section"><h2 class="t-title-m" id="lk-h">${t('a.co.linkTitle')}</h2></div>
    <dl aria-labelledby="lk-h">
      ${hw ? kv(t('a.co.transport'), transportLabel(link.transport)) : ''}
      ${hw && gateways !== null ? kv(t('a.co.base'), link.gatewayName ?? '—') : ''}
      ${kv(t('a.co.signal'), html`<span class="tn">${signal}</span>`)}
      ${kv(hw ? t('a.co.lastPacket') : t('a.co.seen'), timeEl(c.lastSeenAt))}
      ${c.firmwareVersion ? kv(t('a.co.fw'), html`<span class="tn">${c.firmwareVersion}</span>`) : ''}
    </dl>
    ${link.transport === 'LORA' ? html`<p class="sec-note t-body-m pt-2">${t('a.co.loraNotRealtime')}</p>` : ''}
    <p class="sec-note t-body-m pt-2">${t('a.co.offlineRule')}</p>`;
}
const kv = (k: string, v: Safe | string): Safe => html`<div class="kv"><dt class="k t-body-m">${k}</dt><dd class="v t-body-l">${v}</dd></div>`;

function fenceBlock(c: CollarDto, transport: Transport | null): Safe {
  const s = c.geofenceSync!;
  const v = syncView(s, c.status === 'ONLINE', Date.now(), transport);
  const word = t(`a.co.sync.${v.key}` as 'a.co.sync.synced');
  const hint = t(`a.co.sync.${v.key}H` as 'a.co.sync.syncedH');
  const lead = v.tone === 'ok' ? html`<span class="lead c-primary">${raw(icon('check-circle', 24))}</span>` : v.tone === 'warn' ? html`<span class="lead c-warning">${raw(icon('clock', 24))}</span>` : v.tone === 'off' ? html`<span class="lead">${raw(glyph('offline', 24))}</span>` : html`<span class="lead c-variant">${raw(icon('info', 24))}</span>`;
  return html`<div class="section"><h2 class="t-title-m" id="fs-h">${t('a.co.fenceTitle')}</h2></div>
    <div class="row" role="group" aria-labelledby="fs-h">${lead}<span class="main"><span class="t-body-l w-500">${word}</span><span class="t-body-m c-variant">${hint}</span>
    ${v.reason && configRejectReason(v.reason) ? html`<span class="t-body-m c-variant">${t('a.co.rej.reason', { reason: configRejectReason(v.reason) })}${s.rejection ? html` · ${timeEl(s.rejection.at)}` : ''}</span>` : ''}
    ${s.configVersion !== null ? html`<span class="t-body-m c-variant tn pt-2">${t('a.co.fenceVer', { server: s.configVersion, collar: s.appliedVersion ?? '—' })}${s.appliedAt ? html` · ${timeEl(s.appliedAt)}` : ''}</span>` : ''}</span></div>`;
}

const testRow = (ic: string, label: string, id: string): Safe => html`<div class="row one test"><span class="lead">${raw(icon(ic, 24))}</span><span class="main t-body-l">${label}</span><button type="button" class="btn tonal small t-label-l" id="${id}" data-write>${t('a.animal.testBtn')}</button></div>`;
const testRows = (): Safe => html`<div class="list">${testRow('speaker-high', t('a.co.testSpeaker'), 't-spk')}${testRow('bell-ringing', t('a.co.testBuzzer'), 't-buz')}${testRow('vibrate', t('a.co.testVib'), 't-vib')}</div>`;
/** LoRa has no radio command for sound or vibration (server: 409 LORA_TEST_NOT_SUPPORTED): no buttons, only the reason. */
const loraNoTest = (): Safe => html`<div class="banner inset-banner" role="note">${raw(icon('info', 24))}<span>${t('a.co.loraNoTest')}</span></div>`;

function pollBlock(): Safe {
  return html`<div class="section"><h2 class="t-title-m" id="pl-h">${t('a.co.pollTitle')}</h2></div>
    <p class="sec-note t-body-m">${t('a.co.pollHint', { min: POLL_MIN })}</p>
    <form class="form inline poll-form" id="poll-form" novalidate>
      <div class="field"><label for="poll-sec">${t('a.co.pollLabel')}</label><input class="input tn" id="poll-sec" type="number" inputmode="numeric" min="${POLL_MIN}" max="${POLL_MAX}" step="1" value="300" aria-describedby="poll-err"><p class="field-error t-body-m" id="poll-err" role="alert" hidden></p></div>
      <button type="submit" class="btn tonal small has-icon t-label-l" id="poll-go" data-write>${raw(icon('clock-countdown', 20))}<span>${t('a.co.pollSend')}</span></button>
    </form>
    <p class="sec-note t-body-m" id="poll-state" role="status" aria-live="polite"></p>`;
}

/** The state of a command: the shape and the word (a state is never colour alone). */
const cmdState = (kind: 'ok' | 'danger' | 'warning', text: string): Safe => html`<span class="state t-label-l ${kind === 'danger' ? 'c-danger' : kind === 'warning' ? 'c-warning' : 'c-variant'}">${kind === 'ok' ? raw(icon('check-circle', 20)) : raw(glyph(kind === 'danger' ? 'danger' : 'warning', 20))}${text}</span>`;
const cmdKey = (deviceId: string) => `qamqor.cmd.${deviceId}`;
function bindPoll(el: HTMLElement, c: CollarDto, owner: boolean): () => void {
  const form = $<HTMLFormElement>('#poll-form', el);
  if (!form || !owner) return () => undefined;
  const state = $('#poll-state', el)!;
  const err = $('#poll-err', el)!;
  let timer = 0;
  let stopped = false;
  const show = (cmd: Pick<CommandDto, 'state' | 'ackedAt' | 'rejectReason'>, seconds?: number) => {
    const done = cmd.state === 'EXECUTED' && cmd.ackedAt ? t('a.co.cmdExecutedAt', { time: absTime(cmd.ackedAt) }) : commandWord(cmd.state);
    const why = cmd.state === 'REJECTED' ? commandRejectReason(cmd.rejectReason) : '';
    state.innerHTML = html`${cmdState(cmd.state === 'EXECUTED' ? 'ok' : cmd.state === 'EXPIRED' || cmd.state === 'REJECTED' ? 'danger' : 'warning', done)}${seconds && cmd.state !== 'REJECTED' ? html` <span>${t('a.co.pollSecs', { n: seconds })}</span>` : ''}
      <span class="c-variant"> ${t(`a.cmd.${KNOWN_COMMAND_STATES.includes(cmd.state) ? cmd.state : 'unknown'}H` as 'a.cmd.QUEUEDH')}</span>${why ? html` <span class="c-variant">${t('a.cmd.reasonLine', { reason: why })}</span>` : ''}`.s;
  };
  const track = (commandId: string, seconds: number, until: number) => {
    window.clearTimeout(timer);
    const tick = async () => {
      if (stopped || !el.isConnected) return;
      try {
        const cmd = await commandApi.get(c.deviceId, commandId);
        if (stopped || !el.isConnected) return;
        show(cmd, seconds);
        if (commandDone(cmd.state)) { ssDel(cmdKey(c.deviceId)); return; }
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) { ssDel(cmdKey(c.deviceId)); state.textContent = ''; return; }
      }
      if (Date.now() < until) timer = window.setTimeout(() => void tick(), 5000);
      else { state.innerHTML = cmdState('warning', t('a.cmd.lost')).s; }
    };
    void tick();
  };
  const saved = ssGet(cmdKey(c.deviceId));
  if (saved) { try { const o = JSON.parse(saved) as { id: string; sec: number; until: number }; if (Date.now() < o.until) track(o.id, o.sec, o.until); else ssDel(cmdKey(c.deviceId)); } catch { ssDel(cmdKey(c.deviceId)); } }
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const input = $<HTMLInputElement>('#poll-sec', el)!;
    const n = Number(input.value);
    if (!Number.isInteger(n) || n < POLL_MIN || n > POLL_MAX) { err.textContent = t('a.co.pollRange', { min: POLL_MIN, max: POLL_MAX }); err.hidden = false; input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
    err.hidden = true; input.removeAttribute('aria-invalid');
    return withBusy($('#poll-go', el), async () => {
      try {
        const r = await commandApi.setPoll(c.deviceId, n);
        const until = (r.expiresAt ? Date.parse(r.expiresAt) : Date.now() + 15 * 60000) + 60000;
        ssSet(cmdKey(c.deviceId), JSON.stringify({ id: r.commandId, sec: n, until }));
        show({ state: r.state, ackedAt: null }, n);
        track(r.commandId, n, until);
      } catch (e) { err.textContent = hwErrText(e); err.hidden = false; }
    });
  });
  return () => { stopped = true; window.clearTimeout(timer); };
}

function autonomousBlock(c: CollarDto): Safe {
  return html`<div class="section"><h2 class="t-title-m" id="au-h">${t('a.co.autoTitle')}</h2></div>
    <label class="switch-row"><span class="main"><span class="t-body-l">${t('a.co.autoLabel')}</span><span class="t-body-m c-variant" id="auto-h">${t('a.co.autoHint')}</span></span><input type="checkbox" role="switch" class="switch" id="auto-sw" ${c.autonomousSignals ? raw('checked') : ''} aria-describedby="auto-h" data-write></label>
    <p class="field-error t-body-m inset" id="auto-err" role="alert" hidden></p>`;
}
function bindAutonomous(el: HTMLElement, c: CollarDto, reload: () => void): void {
  const sw = $<HTMLInputElement>('#auto-sw', el);
  if (!sw) return;
  sw.addEventListener('change', async () => {
    const want = sw.checked;
    const err = $('#auto-err', el)!;
    err.hidden = true;
    if (want && !await confirmDialog({ title: t('a.co.autoConfirmTitle'), text: t('a.co.autoConfirmText'), confirmLabel: t('a.co.autoConfirmOk'), danger: true })) { sw.checked = false; return; }
    sw.disabled = true;
    try { await commandApi.setAutonomous(c.deviceId, want); reload(); } catch (e) { sw.checked = !want; sw.disabled = false; err.textContent = hwErrText(e); err.hidden = false; }
  });
}
