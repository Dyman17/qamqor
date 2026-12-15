import { $, html, raw, setHtml, type Safe } from '../../dom';
import { t } from '../../i18n';
import { setLeaveGuard } from '../../router';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { ApiError, DEVICE_CODE_RE, get, net, onNet, patch, registerCollarByCode, type AnimalDto, type CollarDto } from '../api';
import { loadHerd } from '../paging';
import { confirmDialog, copyText, errText, forbiddenState, offlineGuard } from '../common';

const POLL_MS = 10_000;
const GIVE_UP_MS = 15 * 60_000; // the contract treats a collar as offline after 3 x 300 s of silence

/** Hand-off from the collar card ("Обновить ключ"): lives in memory only, consumed once. */
let pending: { deviceId: string; secret: string } | null = null;
export function handOffSecret(deviceId: string, secret: string): void { pending = { deviceId, secret }; }

const groups4 = (s: string): string[] => s.match(/.{1,4}/g) ?? [s];

/** "Step 2 of 3" and a bar of equal segments (system-site.md 3.3). */
function stepper(n: number, total: number): Safe {
  const label = t('a.cn.step', { n, total });
  return html`<div class="inset steps-head"><p class="t-body-m c-variant step-label">${label}</p><div class="steps" aria-hidden="true">${Array.from({ length: total }, (_x, k) => k + 1).map((i) => html`<i class="${i <= n ? 'on' : ''}"></i>`)}</div></div>`;
}
const title = (key: 'a.cn.s1' | 'a.cn.s2' | 'a.cn.s3'): Safe => html`<div class="section"><h2 class="t-title-l step-title">${t(key)}</h2></div>`;

export const mount: AppView['mount'] = (el, ctx) => {
  el.classList.add('connect-page');
  ctx.setTitle(t(pending ? 'a.co.connect' : 'a.co.claim'));
  ctx.setActions('');
  const stopGuard = offlineGuard(document.body);
  if (!ctx.isOwner) { setHtml(el, forbiddenState()); return stopGuard; }

  // The secret exists only in this closure. Never stored, never in the URL, never logged.
  let secret: string | null = null;
  let deviceId = '';
  let total = 2; // code flow: enter the code, wait for the first signal. The key hand-off flow (rotate) has 3 steps.
  let saved = false;
  let pollTimer = 0;
  let copyTimer = 0;
  let stopNet: (() => void) | null = null;
  const beforeUnload = (e: BeforeUnloadEvent) => { if (secret && !saved) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);

  function setGuard(): void {
    setLeaveGuard(secret && !saved
      ? () => confirmDialog({ title: t('a.cn.leaveTitle'), text: t('a.cn.leaveText'), confirmLabel: t('a.cn.leave'), cancelLabel: t('a.cn.stay'), danger: true })
      : null);
  }
  function wipe(): void { secret = null; setLeaveGuard(null); }

  // ---------- step 1 ----------
  async function step1(): Promise<void> {
    wipe();
    total = 2;
    const q = ctx.query.get('code') ?? '';
    const prefillCode = DEVICE_CODE_RE.test(q) ? q : '';
    let animals: AnimalDto[] = [];
    try { animals = (await loadHerd()).filter((a) => !a.collarId && !a.isDemo); } catch { /* optional */ }
    setHtml(el, html`<div class="in narrow connect-panel">${stepper(1, total)}${title('a.cn.s1')}<p class="sec-note t-body-m">${t('a.cn.intro')}</p>
      <form id="f1" class="form" novalidate>
        <div class="field"><label for="did">${t('a.cn.idLabel')}</label><input class="input tn" id="did" value="${prefillCode}" inputmode="numeric" pattern="[0-9]{8}" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="8" aria-describedby="did-hint did-err">
          <div class="help t-body-m"><span><span class="hint" id="did-hint">${t('a.cn.idHint')}</span><span class="field-error" id="did-err" hidden></span></span><span class="tn" id="did-count" aria-hidden="true">${prefillCode.length}/8</span></div></div>
        <div class="field"><label for="dan">${t('a.cn.animal')} <span class="opt">(${t('a.reg.optional')})</span></label><select class="select" id="dan"><option value="">${t('a.animal.f.none')}</option>${animals.map((a) => html`<option value="${a.id}">${a.name} · ${a.tag}</option>`)}</select><p class="hint t-body-m">${t('a.cn.animalHint')}</p></div>
        <p class="field-error t-body-m" id="f1-err" role="alert" hidden></p>
        <button class="btn filled t-title-m" type="submit" id="create" data-write>${t('a.cn.create')}</button>
      </form></div>`);
    const input = $<HTMLInputElement>('#did', el)!;
    const err = $('#did-err', el)!;
    const hint = $('#did-hint', el)!;
    const count = $('#did-count', el)!;
    const formErr = $('#f1-err', el)!;
    const create = $<HTMLButtonElement>('#create', el)!;
    let busy = false;
    const sync = (): void => { count.textContent = `${input.value.length}/8`; };
    const check = (): boolean => {
      const ok = DEVICE_CODE_RE.test(input.value);
      input.toggleAttribute('aria-invalid', !ok && input.value.length > 0);
      err.hidden = ok || input.value.length === 0;
      hint.hidden = !err.hidden;
      err.textContent = t('a.cn.idBad');
      return ok;
    };
    input.addEventListener('input', () => { const d = input.value.replace(/\D/g, '').slice(0, 8); if (d !== input.value) input.value = d; check(); sync(); });
    sync();
    $<HTMLFormElement>('#f1', el)!.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      if (!check()) { err.hidden = false; hint.hidden = true; err.textContent = t('a.cn.idBad'); input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
      busy = true; formErr.hidden = true;
      create.disabled = true; create.setAttribute('aria-busy', 'true'); create.textContent = t('a.cn.creating');
      try {
        const animalId = $<HTMLSelectElement>('#dan', el)!.value;
        const r = await registerCollarByCode(input.value, animalId || undefined);
        deviceId = r.collar.deviceId;
        ctx.refreshChrome();
        wipe();
        step3();
      } catch (er) {
        busy = false;
        create.removeAttribute('aria-busy'); create.textContent = t('a.cn.create'); create.disabled = document.body.classList.contains('is-offline'); sync();
        formErr.textContent = er instanceof ApiError && er.code === 'CONFLICT' ? t('a.cn.idTaken')
          : er instanceof ApiError && er.code === 'VALIDATION' ? t('a.cn.idBad')
          : er instanceof ApiError && er.code === 'FORBIDDEN_ROLE' ? t('a.cn.ownerOnly') : errText(er);
        formErr.hidden = false;
      }
    });
    input.focus();
  }

  // ---------- step 2 ----------
  function step2(): void {
    if (!secret) { void step1(); return; }
    const sec = secret;
    setGuard();
    const url = `${location.origin}/api/v1/device/telemetry`;
    const allText = `${t('a.cn.fwId')}: ${deviceId}\n${t('a.cn.fwSecret')}: ${sec}\n${t('a.cn.fwUrl')}: ${url} (POST, Authorization: Bearer ${sec})`;
    const copyBtn = (id: string, label: string): Safe => html`<button type="button" class="icon-btn" id="${id}" aria-label="${label}" title="${label}">${raw(icon('copy', 24))}</button>`;
    setHtml(el, html`<div class="in narrow connect-panel">${stepper(2, total)}${title('a.cn.s2')}
      <div class="banner warn" role="note">${raw(icon('warning', 24))}<span><b class="w-500">${t('a.cn.warn')}</b></span></div>
      <div class="form">
        <div class="field"><span class="fl" id="id-l">${t('a.cn.identifier')}</span><div class="keybox" role="group" aria-labelledby="id-l"><span id="v-id">${deviceId}</span>${copyBtn('copy-id', t('a.cn.copy'))}</div></div>
        <div class="field"><span class="fl" id="sec-label">${t('a.cn.secret')}</span>
          <div class="keybox"><span id="v-secret" role="group" aria-labelledby="sec-label" tabindex="0">${groups4(sec).map((g) => html`<span class="g">${g}</span> `)}</span>
            <button type="button" class="icon-btn" id="toggle" aria-pressed="false" aria-controls="v-secret" aria-label="${t('a.cn.hide')}" title="${t('a.cn.hide')}">${raw(icon('eye-slash', 24))}</button>${copyBtn('copy-secret', t('a.cn.copySecret'))}</div>
          <p class="hint t-body-m" id="copy-hint" hidden>${t('a.cn.ctrlc')}</p>
          <p class="sr-only" id="copy-live" role="status" aria-live="polite"></p></div>
        <div class="field"><span class="fl" id="url-l">${t('a.cn.fwUrl')}</span><div class="keybox" role="group" aria-labelledby="url-l"><span>${url}</span>${copyBtn('copy-url', t('a.cn.copy'))}</div>
          <div class="help t-body-m"><span>${t('a.cn.fwUrlHow', { 'ключ': '…', key: '…' })} ${t('a.cn.fwNote')}</span></div></div>
        <div><button type="button" class="btn text small has-icon t-label-l" id="copy-all">${raw(icon('copy', 20))}<span>${t('a.cn.copyAll')}</span></button></div>
        <p class="field-error t-body-m" id="net-note" role="alert" hidden>${t('a.cn.noNet')}</p>
        <label class="check"><input type="checkbox" id="saved"><span class="t-body-l">${t('a.cn.saved')}</span></label>
        <button type="button" class="btn filled t-title-m" id="next" disabled>${t('a.cn.next')}</button>
      </div></div>`);
    const secEl = $('#v-secret', el)!;
    secEl.addEventListener('copy', (e) => { e.clipboardData?.setData('text/plain', sec); e.preventDefault(); });
    let hidden = false;
    const toggle = $('#toggle', el)!;
    toggle.addEventListener('click', () => {
      hidden = !hidden;
      secEl.innerHTML = hidden ? '<span class="g">••••</span> <span class="g">••••</span> <span class="g">••••</span> <span class="g">••••</span>' : groups4(sec).map((g) => `<span class="g">${g}</span> `).join('');
      const label = hidden ? t('a.cn.show') : t('a.cn.hide');
      toggle.innerHTML = icon(hidden ? 'eye' : 'eye-slash', 24);
      toggle.setAttribute('aria-label', label); toggle.title = label;
      toggle.setAttribute('aria-pressed', String(hidden));
    });
    // the icon buttons say "copied" with a check mark and a live-region word for 3 s
    const flash = (btn: HTMLElement, live: string): void => {
      btn.innerHTML = icon('check', 24);
      $('#copy-live', el)!.textContent = live;
      window.clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => { btn.innerHTML = icon('copy', 24); const l = $('#copy-live', el); if (l) l.textContent = ''; }, 3000);
    };
    $('#copy-secret', el)!.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLElement;
      if (await copyText(sec)) { $('#copy-hint', el)!.hidden = true; flash(btn, t('a.cn.copiedLive')); }
      else { // no Clipboard API: select the key so Ctrl+C works
        if (hidden) toggle.click();
        const sel = window.getSelection();
        sel?.removeAllRanges();
        const r = document.createRange(); r.selectNodeContents(secEl); sel?.addRange(r);
        $('#copy-hint', el)!.hidden = false;
      }
    });
    $('#copy-id', el)!.addEventListener('click', async (e) => { const b = e.currentTarget as HTMLElement; if (await copyText(deviceId)) flash(b, t('a.cn.copied')); });
    $('#copy-url', el)!.addEventListener('click', async (e) => { const b = e.currentTarget as HTMLElement; if (await copyText(url)) flash(b, t('a.cn.copied')); });
    $('#copy-all', el)!.addEventListener('click', async (e) => {
      const b = e.currentTarget as HTMLElement;
      if (await copyText(allText)) { const orig = b.innerHTML; b.innerHTML = `${icon('check', 20)}<span>${t('a.cn.copied')}</span>`; window.clearTimeout(copyTimer); copyTimer = window.setTimeout(() => { b.innerHTML = orig; }, 3000); }
    });
    const next = $<HTMLButtonElement>('#next', el)!;
    $<HTMLInputElement>('#saved', el)!.addEventListener('change', (e) => { saved = (e.target as HTMLInputElement).checked; next.disabled = !saved; setGuard(); });
    next.addEventListener('click', () => { if (saved) { wipe(); step3(); } });
    // losing the network after creation: the key is already on screen and the request is never repeated
    const netNote = $('#net-note', el)!;
    stopNet?.();
    netNote.hidden = !net.offline;
    stopNet = onNet((s) => { netNote.hidden = !s.offline; });
  }

  // after the first signal of a collar without an animal: offer to bind it right away
  async function offerBind(id: string): Promise<void> {
    let free: AnimalDto[] = [];
    try { free = (await loadHerd()).filter((a) => !a.collarId && !a.isDemo); } catch { /* binding is optional */ }
    const box = $('#s3-actions', el);
    if (!box || !el.isConnected) return;
    const link = html`<a class="btn text t-title-m" href="/app/collars/${encodeURIComponent(id)}">${t('a.cn.goCollar')}</a>`;
    if (!free.length) { box.innerHTML = link.s; return; }
    box.innerHTML = html`<div class="field bind-field"><label for="bind-an">${t('a.co.assign')}</label><select class="select" id="bind-an"><option value="">${t('a.co.pick')}</option>${free.map((a) => html`<option value="${a.id}">${a.name} · ${a.tag}</option>`)}</select></div>
      <p class="field-error t-body-m" id="bind-err" role="alert" hidden></p>
      <div class="btns"><button type="button" class="btn filled t-title-m" id="bind-go" disabled>${t('a.cn.bind')}</button>${link}</div>`.s;
    const sel = $<HTMLSelectElement>('#bind-an', el)!, go = $<HTMLButtonElement>('#bind-go', el)!;
    sel.addEventListener('change', () => { go.disabled = !sel.value; });
    go.addEventListener('click', async () => {
      go.disabled = true;
      try {
        await patch(`/devices/${encodeURIComponent(id)}`, { animalId: sel.value });
        box.innerHTML = html`<p class="t-body-l w-500" role="status">${t('a.cn.bound')}</p><div class="btns">${link}</div>`.s;
        ctx.refreshChrome();
      } catch (e) { const er = $('#bind-err', el)!; er.textContent = errText(e); er.hidden = false; go.disabled = false; }
    });
  }

  // ---------- step 3 ----------
  function step3(): void {
    stopNet?.(); stopNet = null;
    const started = Date.now();
    setHtml(el, html`<div class="in narrow connect-panel">${stepper(total, total)}${title('a.cn.s3')}<p class="sec-note t-body-m">${t('a.cn.s3text')}</p>
      <div class="wait" id="live" role="status" aria-live="polite"></div><p class="sec-note t-body-m" id="paused" hidden>${t('a.cn.paused')}</p>
      <div class="cta btns" id="s3-actions"></div></div>`);
    const live = $('#live', el)!;
    const actions = $('#s3-actions', el)!;
    const finish = html`<a class="btn text t-title-m" href="/app/collars">${t('a.cn.finish')}</a>`.s;
    const waiting = () => { live.innerHTML = `<span class="spin" aria-hidden="true"></span><span class="t-body-l">${t('a.cn.waiting')}</span>`; actions.innerHTML = finish; };
    setLeaveGuard(() => confirmDialog({
      title: t('a.cn.leaveWaitTitle'), text: t('a.cn.leaveWaitText'),
      confirmLabel: t('a.cn.leave'), cancelLabel: t('a.cn.stay'),
    }));
    waiting();
    const poll = async () => {
      window.clearTimeout(pollTimer);
      const paused = $('#paused', el);
      if (!paused) return;
      paused.hidden = !net.offline;
      if (!net.offline) {
        try {
          const c = await get<CollarDto>(`/devices/${encodeURIComponent(deviceId)}`);
          if (!el.isConnected) return;
          if (c.status === 'ONLINE' || c.lastSeenAt) { // an unbound collar is UNASSIGNED but has a lastSeenAt once it pinged
            setLeaveGuard(null);
            const unbound = !c.animalId;
            live.innerHTML = `<span class="c-primary">${icon('check-circle', 28)}</span><strong class="t-body-l w-500">${unbound ? t('a.cn.signal') : t('a.cn.online')}</strong>`;
            if (unbound) { await offerBind(c.deviceId); return; }
            actions.innerHTML = `<a class="btn filled t-title-m" href="/app/collars/${encodeURIComponent(deviceId)}">${t('a.cn.goCollar')}</a><a class="btn text t-title-m" href="/app/collars/connect" id="another">${t('a.cn.another')}</a>`;
            $('#another', el)!.addEventListener('click', (ev) => { ev.preventDefault(); void step1(); });
            return;
          }
        } catch { /* keep waiting; the banner shows the network state */ }
      }
      if (Date.now() - started > GIVE_UP_MS) {
        setLeaveGuard(null);
        live.innerHTML = `<div class="banner danger t-body-m" role="alert">${icon('warning-circle', 24)}<span>${t('a.cn.timeout')}</span></div>`;
        actions.innerHTML = `<button type="button" class="btn filled t-title-m" id="again">${t('a.cn.again')}</button><a class="btn text t-title-m" href="/app/collars">${t('a.cn.finish')}</a>`;
        $('#again', el)!.addEventListener('click', () => step3());
        return;
      }
      pollTimer = window.setTimeout(poll, POLL_MS);
    };
    pollTimer = window.setTimeout(poll, 2000);
  }

  if (pending) { total = 3; deviceId = pending.deviceId; secret = pending.secret; pending = null; saved = false; step2(); } else void step1();

  return () => {
    window.removeEventListener('beforeunload', beforeUnload);
    window.clearTimeout(pollTimer); window.clearTimeout(copyTimer);
    stopNet?.();
    wipe();
    stopGuard();
  };
};
