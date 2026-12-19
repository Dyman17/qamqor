import { $, html, raw, setHtml, type Safe } from '../../dom';
import { t } from '../../i18n';
import { openModal } from '../../ui/dialog';
import { setLeaveGuard } from '../../router';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { ApiError, gatewayApi, listGateways, type GatewayDto } from '../api';
import { confirmDialog, copyText, emptyState, errText, errorState, offlineGuard, skeleton, timeEl, toast, withBusy } from '../common';
import { glyph } from '../glyph';
import { formModal } from '../forms';
import { startPolling } from '../poll';
import { collarsTabs } from './collars';

const BACKHAUL = ['CELL', 'WIFI', 'ETHERNET', 'UNKNOWN'] as const;
/** a future backhaul value is shown as "unknown", never as a raw enum */
const backhaulLabel = (b: GatewayDto['backhaul']): string => (b && (BACKHAUL as readonly string[]).includes(b) ? t(`a.gw.bh.${b}` as 'a.gw.bh.CELL') : t('a.gw.bh.UNKNOWN'));

/** The status word of a base: only a deviation is written (a base on the air is the normal case); the shape comes with the word. */
function linkWord(g: GatewayDto): string {
  if (g.status === 'REVOKED') return t('a.gw.link.REVOKED');
  if (g.linkStatus === 'ONLINE') return '';
  return g.linkStatus === 'OFFLINE' ? t('a.gw.link.OFFLINE') : t('a.gw.link.NEVER_SEEN');
}

/** The opener may be gone (the list is drawn again after a key is made or rotated): keep the keyboard user on a control of the page, never on <body>. */
function backToPage(): void {
  const a = document.activeElement;
  if (a && a !== document.body && a.isConnected) return;
  document.querySelector<HTMLElement>('#gw-add, #gw-add-empty, .gw-list [data-act], .gw-list a')?.focus();
}

/** The key is shown exactly once: copy button, clear warning; no scrim click, Esc or Back dismissal: only the button closes it. */
function showKey(g: GatewayDto, key: string, opener: HTMLElement | null): void {
  const id = `gk-${Math.random().toString(36).slice(2, 8)}`;
  const wrap = document.createElement('div');
  wrap.className = 'scrim';
  wrap.hidden = true;
  wrap.innerHTML = html`<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="${id}-t" aria-describedby="${id}-d">
    <h2 id="${id}-t">${t('a.gw.keyTitle', { name: g.name })}</h2>
    <div class="banner warn" id="${id}-d" role="alert">${raw(icon('warning-circle', 24))}<span><b class="w-500">${t('a.gw.keyWarn')}</b></span></div>
    <div class="field"><span class="fl" id="${id}-l">${t('a.gw.keyLabel')}</span><div class="keybox" id="${id}-k" role="group" aria-labelledby="${id}-l" tabindex="0"><span>${key}</span></div></div>
    <div class="dbtns"><button type="button" class="btn text small" data-act="copy">${raw(icon('copy', 20))}<span>${t('a.gw.copy')}</span></button><button type="button" class="btn filled small" data-act="done">${t('a.gw.keyDone')}</button></div>
  </div>`.s;
  document.body.appendChild(wrap);
  // Back must not render another page under the key (it is shown once): the router asks this guard first and stays
  setLeaveGuard(() => false);
  const handle = openModal(wrap, { opener, dismissible: false, initialFocus: wrap.querySelector<HTMLElement>('[data-act="copy"]'), onClose: () => { setLeaveGuard(null); wrap.remove(); backToPage(); } });
  wrap.querySelector('[data-act="copy"]')!.addEventListener('click', async () => {
    toast((await copyText(key)) ? t('a.copied') : t('a.copy.fail'));
  });
  wrap.querySelector('[data-act="done"]')!.addEventListener('click', () => handle.close());
}

export const mount: AppView['mount'] = (el, ctx) => {
  ctx.setTitle(t('a.gw.title'));
  ctx.setActions('');
  el.classList.add('bases-page');
  const cabEl = el.closest('.cab');
  cabEl?.classList.add('cab--bases');
  const stopGuard = offlineGuard(document.body);
  const alive = () => el.isConnected;
  let list: GatewayDto[] = [];
  let lastHash = '';

  setHtml(el, html`${collarsTabs('gateways')}<div class="in"><div id="gw-body" class="gw-list"></div></div>`);
  const body = $('#gw-body', el)!;

  const hashOf = (l: GatewayDto[]) => JSON.stringify(l.map((g) => [g.id, g.name, g.status, g.linkStatus, g.lastHeartbeatAt, g.backhaul, g.backhaulRssi, g.queueDepth, g.firmwareVersion, g.collarsHeard.map((c) => [c.code, c.rssi, c.lastHeardAt]), g.unknownHeard.map((u) => u.code)]));

  function line(label: string, value: Safe | string): Safe { return html`<span class="t-body-m c-variant">${label}: ${value}</span>`; }

  function card(g: GatewayDto): Safe {
    const revoked = g.status === 'REVOKED';
    const offline = g.linkStatus === 'OFFLINE' && !revoked;
    const word = linkWord(g);
    const heard = g.collarsHeard.length
      ? html`${g.collarsHeard.map((c, i) => html`${i ? ', ' : ''}<a class="tlink tn" href="/app/collars/${encodeURIComponent(c.deviceId)}">${c.code}</a>${c.animalName ? html` (${c.animalName})` : ''}${c.rssi != null ? html` <span class="tn">${t('a.co.rssi', { n: c.rssi })}</span>` : ''}`)}`
      : html`${t('a.gw.heardNone')}`;
    const unknown = !revoked && g.unknownHeard.length ? html`
      <div class="banner gw-unknown" role="group" aria-label="${t('a.gw.unknownTitle')}">${raw(icon('info', 24))}<span><b class="w-500">${t('a.gw.unknownTitle')}</b><span class="t2">${t('a.gw.unknownHint')}${ctx.isOwner ? '' : html` ${t('a.gw.claimOwner')}`}</span></span></div>
      <ul class="list gw-unknown-list">${g.unknownHeard.map((u) => html`<li class="row one"><span class="lead">${raw(icon('cpu', 24))}</span><span class="main t-body-l"><span class="tn">${u.code}</span> <span class="t-body-m c-variant">${timeEl(u.lastHeardAt)}</span></span>${ctx.isOwner ? html`<span class="trail"><a class="btn text small t-label-l" href="/app/collars/connect?code=${u.code}">${t('a.gw.claim')}</a></span>` : ''}</li>`)}</ul>` : '';
    return html`
      <li class="gw-card ${revoked ? 'gw-revoked' : ''}" data-id="${g.id}">
        <div class="row${ctx.isOwner && !revoked ? ' row--acts' : ''}" role="group" aria-labelledby="gw-h-${g.id}">
          <span class="lead">${offline ? raw(glyph('offline', 24)) : raw(icon('cell-tower', 24))}</span>
          <span class="main"><span class="t-body-l w-500" id="gw-h-${g.id}">${g.name}</span>${word ? html`<span class="t-label-l c-variant">${word}</span>` : ''}
            <span class="t-body-m c-variant">${t('a.gw.keyPrefix', { prefix: g.keyPrefix })}</span>
            ${revoked ? html`<span class="t-body-m">${t('a.gw.revokedNote')}</span>` : html`
              ${line(t('a.gw.backhaul'), g.backhaul || g.backhaulRssi != null ? `${backhaulLabel(g.backhaul)}${g.backhaulRssi != null ? ` · ${t('a.co.rssi', { n: g.backhaulRssi })}` : ''}` : '—')}
              ${line(t('a.gw.lastHb'), g.lastHeartbeatAt ? timeEl(g.lastHeartbeatAt) : t('a.gw.never'))}
              ${g.queueDepth != null ? line(t('a.gw.queue'), String(g.queueDepth)) : ''}
              ${g.firmwareVersion ? line(t('a.co.fw'), html`<span class="tn">${g.firmwareVersion}</span>`) : ''}
              <span class="t-body-m c-variant">${t('a.gw.heard', { n: g.collarsHeard.length })}: ${heard}</span>
              ${offline ? html`<span class="t-body-m pt-2">${t('a.gw.offlineNote')}</span>` : ''}`}
          </span>
          ${ctx.isOwner && !revoked ? html`<span class="acts">
            <button type="button" class="btn text small has-icon t-label-l" data-act="rename" data-write>${raw(icon('pencil-simple', 20))}<span>${t('a.gw.rename')}</span></button>
            <button type="button" class="btn text small has-icon t-label-l" data-act="rotate" data-write>${raw(icon('key', 20))}<span>${t('a.gw.rotate')}</span></button>
            <button type="button" class="btn text danger small has-icon t-label-l" data-act="revoke" data-write>${raw(icon('trash', 20))}<span>${t('a.gw.revoke')}</span></button></span>` : ''}
        </div>
        ${unknown}
      </li>`;
  }

  function draw(): void {
    ctx.setActions(ctx.isOwner && list.length ? html`<button type="button" class="btn filled small has-icon t-label-l" id="gw-add" data-write>${raw(icon('plus', 20))}<span>${t('a.gw.add')}</span></button>` : '');
    $('#gw-add')?.addEventListener('click', add);
    if (!list.length) {
      setHtml(body, emptyState(t('a.gw.empty'), ctx.isOwner ? t('a.gw.emptyHint') : t('a.gw.workerHint'),
        ctx.isOwner ? html`<button type="button" class="btn filled small has-icon t-label-l" id="gw-add-empty" data-write>${raw(icon('plus', 20))}<span>${t('a.gw.add')}</span></button>` : undefined, 'cell-tower'));
      $('#gw-add-empty', body)?.addEventListener('click', add);
    } else {
      const f = document.activeElement as HTMLElement | null;
      const keep = f && body.contains(f) ? { id: f.closest<HTMLElement>('[data-id]')?.dataset.id, act: f.dataset.act } : null;
      setHtml(body, html`<p class="sec-note t-body-m gw-intro">${t('a.gw.intro')}</p><ul class="list gw-list-rows">${list.map(card)}</ul>`);
      if (keep?.id && keep.act) body.querySelector<HTMLElement>(`[data-id="${CSS.escape(keep.id)}"] [data-act="${keep.act}"]`)?.focus({ preventScroll: true });
    }
    if (document.body.classList.contains('is-offline')) body.querySelectorAll<HTMLButtonElement>('[data-write]').forEach((b) => { b.disabled = true; b.title = t('a.offline.disabled'); });
  }

  const byId = (id: string) => list.find((g) => g.id === id);
  async function refresh(): Promise<void> {
    const fresh = await listGateways();
    if (!alive()) return;
    if (fresh === null) { renderUnsupported(); return; }
    list = fresh;
    lastHash = hashOf(list);
    draw();
  }
  function renderUnsupported(): void {
    setHtml(el, html`${emptyState(t('a.gw.unsupported'), t('a.gw.unsupportedHint'), html`<a class="btn tonal small t-label-l" href="/app/collars">${t('a.co.back')}</a>`)}`);
  }

  function add(): void {
    formModal({
      title: t('a.gw.add'),
      submitLabel: t('a.gw.create'),
      body: html`<div class="field"><label for="gw-name">${t('a.gw.nameLabel')}</label><input class="input" id="gw-name" name="name" required maxlength="80" autocomplete="off" aria-describedby="gw-name-h"><p class="hint" id="gw-name-h">${t('a.gw.nameHint')}</p></div>`,
      async onSubmit(form) {
        const name = (form.elements.namedItem('name') as HTMLInputElement).value.trim();
        if (!name) return t('a.err.required');
        const known = new Set(list.map((g) => g.id));
        let created: Awaited<ReturnType<typeof gatewayApi.create>>;
        try {
          created = await gatewayApi.create({ name });
        } catch (er) {
          if (!(er instanceof ApiError && er.network)) throw er;
          // the answer may have been lost after the base was created: look at the list before the user presses again
          const msg = form.querySelector<HTMLElement>('[data-err]');
          if (msg) { msg.textContent = t('a.err.maybeSaved'); msg.hidden = false; }
          const fresh = await listGateways().catch(() => null);
          const dup = fresh?.find((g) => !known.has(g.id) && g.name === name);
          if (!fresh || !dup) throw er;
          // it exists, but its key was in the lost answer and is shown only once: say so and point to the key renewal
          window.setTimeout(() => { toast(t('a.gw.createdKeyLost')); void refresh().catch(() => undefined); }, 0);
          return;
        }
        // formModal closes right after this returns and puts focus back on the opener; the key dialog opens after that
        window.setTimeout(() => { showKey(created.gateway, created.key, null); toast(t('a.gw.created')); void refresh().catch(() => undefined); }, 0);
      },
    });
  }

  function rename(g: GatewayDto): void {
    formModal({
      title: t('a.gw.renameTitle'),
      submitLabel: t('a.animal.save'),
      body: html`<div class="field"><label for="gw-name">${t('a.gw.nameLabel')}</label><input class="input" id="gw-name" name="name" required maxlength="80" value="${g.name}" autocomplete="off"></div>`,
      async onSubmit(form) {
        const name = (form.elements.namedItem('name') as HTMLInputElement).value.trim();
        if (!name) return t('a.err.required');
        if (name !== g.name) await gatewayApi.rename(g.id, name);
        await refresh();
      },
    });
  }

  body.addEventListener('click', async (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-act]');
    const g = btn ? byId(btn.closest<HTMLElement>('[data-id]')?.dataset.id ?? '') : undefined;
    if (!btn || !g) return;
    if (btn.dataset.act === 'rename') rename(g);
    else if (btn.dataset.act === 'rotate') {
      if (!await confirmDialog({ title: t('a.gw.rotateTitle', { name: g.name }), text: t('a.gw.rotateText'), confirmLabel: t('a.gw.rotateDo'), danger: true })) return;
      await withBusy(btn, async () => {
        try { const r = await gatewayApi.rotate(g.id); showKey(r.gateway, r.key, btn); await refresh(); } catch (er) { toast(errText(er)); }
      });
    } else if (btn.dataset.act === 'revoke') {
      if (!await confirmDialog({ title: t('a.gw.revokeTitle', { name: g.name }), text: t('a.gw.revokeText'), confirmLabel: t('a.gw.revokeDo'), danger: true, typeValue: g.name })) return;
      await withBusy(btn, async () => {
        try { await gatewayApi.revoke(g.id); toast(t('a.gw.revoked')); await refresh(); } catch (er) { toast(errText(er)); }
      });
    }
  });

  async function firstLoad(): Promise<void> {
    body.innerHTML = skeleton(3).s; ctx.setActions('');
    try { await refresh(); } catch (e) {
      if (!alive()) return;
      body.innerHTML = errorState(e).s;
      $('#retry', body)?.addEventListener('click', () => void firstLoad());
    }
  }
  void firstLoad();

  const stopPoll = startPolling(async () => {
    if (!alive() || body.querySelector('.state-err')) return;
    const fresh = await listGateways();
    if (!alive() || fresh === null) return;
    const h = hashOf(fresh);
    if (h !== lastHash) { list = fresh; lastHash = h; draw(); }
  }, 15000);
  return () => { stopPoll(); stopGuard(); cabEl?.classList.remove('cab--bases'); };
};
