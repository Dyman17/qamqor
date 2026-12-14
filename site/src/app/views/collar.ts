import { $, html, raw, setHtml, type Safe } from '../../dom';
import { t } from '../../i18n';
import { navigate } from '../../router';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { ApiError, commandApi, del, get, listGateways, patch, post, type AnimalDto, type CollarDto, type CommandDto, type GatewayDto } from '../api';
import { KNOWN_COMMAND_STATES, commandDone, commandRejectReason, commandWord, configRejectReason, hwErrText, linkOf, POLL_MAX, POLL_MIN, syncView, transportLabel, type Transport } from '../hw';
import { ssDel, ssGet, ssSet } from '../../storage';
import { loadHerd } from '../paging';
import { absTime, collarBadge, confirmDialog, statusBadge, errText, loadInto, offlineGuard, timeEl, toast, withBusy } from '../common';
import { rssi } from './collars';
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
    setHtml(el, html`
      <div class="collar-detail">
      <a class="btn btn-ghost collar-back" href="/app/collars">${raw(icon('arrow-left', 18))} ${t('a.co.back')}</a>
      <div class="grid-2">
        <section class="panel-block"><h2 class="title-2">${t('a.co.animal')}</h2>
          <p>${c.animalId ? html`<a href="/app/herd/${c.animalId}">${c.animalName}</a>` : t('a.co.unassigned')}</p>
          ${c.animalId
            ? html`<button type="button" class="btn btn-secondary btn-sm" id="unassign" data-write>${t('a.co.unassign')}</button>`
            : html`<div class="field"><label for="pick">${t('a.co.assign')}</label><select class="select" id="pick"><option value="">${t('a.co.pick')}</option>${free.map((a) => html`<option value="${a.id}">${a.name} · ${a.tag}</option>`)}</select></div><button type="button" class="btn btn-secondary btn-sm" id="assign" data-write>${t('a.co.save')}</button>`}</section>
        <section class="panel-block"><div class="collar-status"><h2 class="title-2">${t('a.co.status')}</h2><div>${collarBadge(c)}</div></div>
          <dl class="kv">
            <div><dt>${t('a.co.seen')}</dt><dd>${timeEl(c.lastSeenAt)}</dd></div>
            <div><dt>${t('a.co.signal')}</dt><dd class="num">${rssi(c)}</dd></div>
            ${c.firmwareVersion ? html`<div><dt>${t('a.co.fw')}</dt><dd>${c.firmwareVersion}</dd></div>` : ''}
          </dl>
          <p class="caption muted">${t('a.co.offlineRule')}</p></section>
      </div>
      ${hw ? linkBlock(c, link, gateways) : ''}
      ${hw && c.geofenceSync ? fenceBlock(c, link.transport) : ''}
      ${hw && ctx.isOwner && lora ? pollBlock() : ''}
      <section class="panel-block" id="test-block"><h2 class="title-2">${t('a.co.testTitle')}</h2>
        ${lora ? loraNoTest() : testButtons()}
        <p class="muted" id="queued" role="status"></p></section>
      ${hw && ctx.isOwner && c.autonomousSignals !== undefined ? autonomousBlock(c) : ''}
      ${ctx.isOwner ? html`<section class="panel-block danger-zone"><h2 class="title-2">${t('a.co.dangerTitle')}</h2><div class="row-actions"><button type="button" class="btn btn-secondary" id="rotate" data-write>${t('a.co.rotate')}</button><button type="button" class="btn btn-danger" id="remove" data-write>${t('a.co.delete')}</button></div></section>` : ''}
      </div>`);

    $('#unassign', el)?.addEventListener('click', (ev) => withBusy(ev.currentTarget as HTMLElement, async () => { try { await patch(`/devices/${encodeURIComponent(id)}`, { animalId: null }); reload(); } catch (e) { toast(errText(e)); } }));
    $('#assign', el)?.addEventListener('click', (ev) => {
      const v = $<HTMLSelectElement>('#pick', el)!.value;
      if (!v) return;
      return withBusy(ev.currentTarget as HTMLElement, async () => { try { await patch(`/devices/${encodeURIComponent(id)}`, { animalId: v }); reload(); } catch (e) { toast(e instanceof ApiError && e.code === 'CONFLICT' ? e.message : errText(e)); } });
    });
    const test = (signal: 'SPEAKER' | 'BUZZER' | 'VIBRATION') => (ev: Event) => withBusy(ev.currentTarget as HTMLElement, async () => {
      try { await post(`/devices/${encodeURIComponent(id)}/test-signal`, { signal }); $('#queued', el)!.textContent = t('a.co.queued'); } catch (e) {
        if (e instanceof ApiError && e.code === 'LORA_TEST_NOT_SUPPORTED') { $('#test-block .row-actions', el)!.outerHTML = loraNoTest().s; $('#queued', el)!.textContent = ''; return; } // the transport was unknown: now we know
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

function linkBlock(c: CollarDto, link: ReturnType<typeof linkOf>, gateways: GatewayDto[] | null): Safe {
  const rssiVal = link.rssi ?? c.signalRssi;
  const signal = rssiVal == null ? '—' : `${t('a.co.rssi', { n: rssiVal })}${link.snr != null ? ` · ${t('a.co.snr', { n: link.snr })}` : ''}`;
  return html`<section class="panel-block" aria-labelledby="lk-h"><h2 class="title-2" id="lk-h">${t('a.co.linkTitle')}</h2>
    <dl class="kv">
      <div><dt>${t('a.co.transport')}</dt><dd>${transportLabel(link.transport)}</dd></div>
      ${gateways !== null ? html`<div><dt>${t('a.co.base')}</dt><dd>${link.gatewayName ?? '—'}</dd></div>` : ''}
      <div><dt>${t('a.co.signal')}</dt><dd class="num">${signal}</dd></div>
      <div><dt>${t('a.co.lastPacket')}</dt><dd>${timeEl(c.lastSeenAt)}</dd></div>
    </dl>
    ${link.transport === 'LORA' ? html`<p class="caption muted">${t('a.co.loraNotRealtime')}</p>` : ''}</section>`;
}

function fenceBlock(c: CollarDto, transport: Transport | null): Safe {
  const s = c.geofenceSync!;
  const v = syncView(s, c.status === 'ONLINE', Date.now(), transport);
  const word = t(`a.co.sync.${v.key}` as 'a.co.sync.synced');
  const hint = t(`a.co.sync.${v.key}H` as 'a.co.sync.syncedH');
  const kind = v.tone === 'ok' ? 'online' : v.tone === 'warn' ? 'warning' : v.tone === 'off' ? 'offline' : 'none';
  return html`<section class="panel-block" aria-labelledby="fs-h"><h2 class="title-2" id="fs-h">${t('a.co.fenceTitle')}</h2>
    <p>${statusBadge(kind, word)}</p><p class="caption muted">${hint}</p>
    ${v.reason && configRejectReason(v.reason) ? html`<p class="caption muted">${t('a.co.rej.reason', { reason: configRejectReason(v.reason) })}${s.rejection ? html` · ${timeEl(s.rejection.at)}` : ''}</p>` : ''}
    ${s.configVersion !== null ? html`<p class="caption muted num">${t('a.co.fenceVer', { server: s.configVersion, collar: s.appliedVersion ?? '—' })}${s.appliedAt ? html` · ${timeEl(s.appliedAt)}` : ''}</p>` : ''}</section>`;
}

const testButtons = (): Safe => html`<div class="row-actions">
  <button type="button" class="btn btn-secondary" id="t-spk" data-write>${raw(icon('speaker-high', 18))} ${t('a.co.testSpeaker')}</button>
  <button type="button" class="btn btn-secondary" id="t-buz" data-write>${raw(icon('bell-ringing', 18))} ${t('a.co.testBuzzer')}</button>
  <button type="button" class="btn btn-secondary" id="t-vib" data-write>${raw(icon('vibrate', 18))} ${t('a.co.testVib')}</button></div>`;
/** LoRa has no radio command for sound or vibration (server: 409 LORA_TEST_NOT_SUPPORTED): no buttons, only the reason. */
const loraNoTest = (): Safe => html`<div class="row-actions"><div class="warn-box" role="note">${raw(icon('info', 24))}<p>${t('a.co.loraNoTest')}</p></div></div>`;

function pollBlock(): Safe {
  return html`<section class="panel-block" aria-labelledby="pl-h"><h2 class="title-2" id="pl-h">${t('a.co.pollTitle')}</h2>
    <p class="caption muted">${t('a.co.pollHint', { min: POLL_MIN })}</p>
    <form class="row-actions poll-form" id="poll-form" novalidate>
      <div class="field"><label for="poll-sec">${t('a.co.pollLabel')}</label><input class="input num" id="poll-sec" type="number" inputmode="numeric" min="${POLL_MIN}" max="${POLL_MAX}" step="1" value="300" aria-describedby="poll-err"></div>
      <button type="submit" class="btn btn-secondary" id="poll-go" data-write>${raw(icon('clock-countdown', 18))} ${t('a.co.pollSend')}</button>
    </form>
    <p class="field-error" id="poll-err" role="alert" hidden></p>
    <p id="poll-state" role="status" aria-live="polite"></p></section>`;
}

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
    state.innerHTML = html`${statusBadge(cmd.state === 'EXECUTED' ? 'online' : cmd.state === 'EXPIRED' || cmd.state === 'REJECTED' ? 'danger' : 'warning', done)}${seconds && cmd.state !== 'REJECTED' ? html` <span class="caption muted">${t('a.co.pollSecs', { n: seconds })}</span>` : ''}
      <span class="caption muted"> ${t(`a.cmd.${KNOWN_COMMAND_STATES.includes(cmd.state) ? cmd.state : 'unknown'}H` as 'a.cmd.QUEUEDH')}</span>${why ? html` <span class="caption muted">${t('a.cmd.reasonLine', { reason: why })}</span>` : ''}`.s;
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
      else { state.innerHTML = html`${statusBadge('warning', t('a.cmd.lost'))}`.s; }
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
  return html`<section class="panel-block" aria-labelledby="au-h"><h2 class="title-2" id="au-h">${t('a.co.autoTitle')}</h2>
    <label class="check"><input type="checkbox" id="auto-sw" ${c.autonomousSignals ? raw('checked') : ''} aria-describedby="auto-h" data-write><span>${t('a.co.autoLabel')}</span></label>
    <p class="hint" id="auto-h">${t('a.co.autoHint')}</p><p class="field-error" id="auto-err" role="alert" hidden></p></section>`;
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
