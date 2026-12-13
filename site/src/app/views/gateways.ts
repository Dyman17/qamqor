import { $, html, raw, setHtml, type Safe } from '../../dom';
import { t } from '../../i18n';
import { openModal } from '../../ui/dialog';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { gatewayApi, listGateways, type GatewayDto } from '../api';
import { confirmDialog, copyText, emptyState, errText, errorState, offlineGuard, skeleton, statusBadge, timeEl, toast, withBusy } from '../common';
import { formModal } from '../forms';
import { startPolling } from '../poll';
import { collarsTabs } from './collars';

const BACKHAUL = ['CELL', 'WIFI', 'ETHERNET', 'UNKNOWN'] as const;
/** a future backhaul value is shown as "unknown", never as a raw enum */
const backhaulLabel = (b: GatewayDto['backhaul']): string => (b && (BACKHAUL as readonly string[]).includes(b) ? t(`a.gw.bh.${b}` as 'a.gw.bh.CELL') : t('a.gw.bh.UNKNOWN'));

function linkBadge(g: GatewayDto): Safe {
  if (g.status === 'REVOKED') return statusBadge('none', t('a.gw.link.REVOKED'));
  if (g.linkStatus === 'ONLINE') return statusBadge('online', t('a.gw.link.ONLINE'));
  if (g.linkStatus === 'OFFLINE') return statusBadge('offline', t('a.gw.link.OFFLINE'));
  return statusBadge('none', t('a.gw.link.NEVER_SEEN'));
}

/** The key is shown exactly once: copy button, clear warning, no scrim-click dismissal. */
function showKey(g: GatewayDto, key: string, opener: HTMLElement | null): void {
  const id = `gk-${Math.random().toString(36).slice(2, 8)}`;
  const wrap = document.createElement('div');
  wrap.className = 'modal-scrim';
  wrap.hidden = true;
  wrap.innerHTML = html`<div class="modal" role="dialog" aria-modal="true" aria-labelledby="${id}-t" aria-describedby="${id}-d">
    <h2 class="title-2" id="${id}-t">${t('a.gw.keyTitle', { name: g.name })}</h2>
    <div class="warn-box" id="${id}-d" role="alert">${raw(icon('warning-circle', 24))}<p><strong>${t('a.gw.keyWarn')}</strong></p></div>
    <p class="label" id="${id}-l">${t('a.gw.keyLabel')}</p>
    <code class="secret-val gw-key" id="${id}-k" aria-labelledby="${id}-l" tabindex="0">${key}</code>
    <div class="modal-actions"><button type="button" class="btn btn-secondary" data-act="copy">${raw(icon('copy', 18))} ${t('a.gw.copy')}</button><button type="button" class="btn btn-primary" data-act="done">${t('a.gw.keyDone')}</button></div>
  </div>`.s;
  document.body.appendChild(wrap);
  const handle = openModal(wrap, { opener, initialFocus: wrap.querySelector<HTMLElement>('[data-act="copy"]'), onClose: () => wrap.remove() });
  wrap.querySelector('[data-act="copy"]')!.addEventListener('click', async () => {
    toast((await copyText(key)) ? t('a.copied') : t('a.copy.fail'));
  });
  wrap.querySelector('[data-act="done"]')!.addEventListener('click', () => handle.close());
}

export const mount: AppView['mount'] = (el, ctx) => {
  ctx.setTitle(t('a.gw.title'));
  ctx.setActions(ctx.isOwner ? html`<button type="button" class="btn btn-primary btn-sm" id="gw-add" data-write>${raw(icon('plus', 18))} ${t('a.gw.add')}</button>` : '');
  const stopGuard = offlineGuard(document.body);
  const alive = () => el.isConnected;
  let list: GatewayDto[] = [];
  let lastHash = '';

  setHtml(el, html`${collarsTabs('gateways')}<div id="gw-body" class="gw-list"></div>`);
  const body = $('#gw-body', el)!;

  const hashOf = (l: GatewayDto[]) => JSON.stringify(l.map((g) => [g.id, g.name, g.status, g.linkStatus, g.lastHeartbeatAt, g.backhaul, g.backhaulRssi, g.queueDepth, g.firmwareVersion, g.collarsHeard.map((c) => [c.code, c.rssi, c.lastHeardAt]), g.unknownHeard.map((u) => u.code)]));

  function row(label: string, value: Safe | string): Safe { return html`<div><dt>${label}</dt><dd>${value}</dd></div>`; }

  function card(g: GatewayDto): Safe {
    const revoked = g.status === 'REVOKED';
    const heard = g.collarsHeard.length
      ? html`<ul class="gw-heard">${g.collarsHeard.map((c) => html`<li><a class="font-mono num" href="/app/collars/${encodeURIComponent(c.deviceId)}">${c.code}</a>${c.animalName ? html` <span class="muted">${c.animalName}</span>` : ''} <span class="caption muted num">${c.rssi != null ? t('a.co.rssi', { n: c.rssi }) : ''}</span></li>`)}</ul>`
      : html`<span class="muted">${t('a.gw.heardNone')}</span>`;
    const unknown = g.unknownHeard.length ? html`
      <div class="gw-unknown" role="group" aria-label="${t('a.gw.unknownTitle')}">
        <p class="gw-unknown-head">${raw(icon('info', 18))}<strong>${t('a.gw.unknownTitle')}</strong></p>
        <p class="caption muted">${t('a.gw.unknownHint')}</p>
        <ul class="gw-unknown-list">${g.unknownHeard.map((u) => html`<li><span class="font-mono num">${u.code}</span> <span class="caption muted">${timeEl(u.lastHeardAt)}</span>
          ${ctx.isOwner ? html`<a class="btn btn-secondary btn-sm" href="/app/collars/connect?code=${u.code}">${t('a.gw.claim')}</a>` : ''}</li>`)}</ul>
        ${ctx.isOwner ? '' : html`<p class="caption muted">${t('a.gw.claimOwner')}</p>`}
      </div>` : '';
    return html`
      <section class="panel-block gw-card ${revoked ? 'gw-revoked' : ''}" data-id="${g.id}" aria-labelledby="gw-h-${g.id}">
        <div class="gw-head"><h2 class="title-2" id="gw-h-${g.id}">${raw(icon('broadcast', 22))} ${g.name}</h2>${linkBadge(g)}</div>
        <p class="caption muted">${t('a.gw.keyPrefix', { prefix: g.keyPrefix })}</p>
        ${revoked ? html`<p class="muted">${t('a.gw.revokedNote')}</p>` : html`
        <dl class="kv">
          ${row(t('a.gw.lastHb'), g.lastHeartbeatAt ? timeEl(g.lastHeartbeatAt) : t('a.gw.never'))}
          ${row(t('a.gw.backhaul'), g.backhaul || g.backhaulRssi != null ? `${backhaulLabel(g.backhaul)}${g.backhaulRssi != null ? ` · ${t('a.co.rssi', { n: g.backhaulRssi })}` : ''}` : '—')}
          ${row(t('a.gw.queue'), g.queueDepth != null ? String(g.queueDepth) : '—')}
          ${g.firmwareVersion ? row(t('a.co.fw'), g.firmwareVersion) : ''}
          ${row(t('a.gw.heard', { n: g.collarsHeard.length }), heard)}
        </dl>
        ${g.linkStatus === 'OFFLINE' ? html`<div class="warn-box" role="note">${raw(icon('warning', 24))}<p>${t('a.gw.offlineNote')}</p></div>` : ''}
        ${unknown}`}
        ${ctx.isOwner && !revoked ? html`<div class="row-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-act="rename" data-write>${raw(icon('pencil-simple', 16))} ${t('a.gw.rename')}</button>
          <button type="button" class="btn btn-secondary btn-sm" data-act="rotate" data-write>${raw(icon('key', 16))} ${t('a.gw.rotate')}</button>
          <button type="button" class="btn btn-danger btn-sm" data-act="revoke" data-write>${raw(icon('trash', 16))} ${t('a.gw.revoke')}</button></div>` : ''}
      </section>`;
  }

  function draw(): void {
    if (!list.length) {
      setHtml(body, emptyState(t('a.gw.empty'), ctx.isOwner ? t('a.gw.emptyHint') : t('a.gw.workerHint'),
        ctx.isOwner ? html`<button type="button" class="btn btn-primary" id="gw-add-empty" data-write>${t('a.gw.add')}</button>` : undefined));
      $('#gw-add-empty', body)?.addEventListener('click', add);
    } else {
      const f = document.activeElement as HTMLElement | null;
      const keep = f && body.contains(f) ? { id: f.closest<HTMLElement>('[data-id]')?.dataset.id, act: f.dataset.act } : null;
      setHtml(body, html`<p class="caption muted gw-intro">${t('a.gw.intro')}</p>${list.map(card)}`);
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
    setHtml(el, html`${emptyState(t('a.gw.unsupported'), t('a.gw.unsupportedHint'), html`<a class="btn btn-secondary" href="/app/collars">${t('a.co.back')}</a>`)}`);
  }

  function add(): void {
    formModal({
      title: t('a.gw.add'),
      submitLabel: t('a.gw.create'),
      body: html`<div class="field"><label for="gw-name">${t('a.gw.nameLabel')}</label><input class="input" id="gw-name" name="name" required maxlength="80" autocomplete="off" aria-describedby="gw-name-h"><p class="hint" id="gw-name-h">${t('a.gw.nameHint')}</p></div>`,
      async onSubmit(form) {
        const name = (form.elements.namedItem('name') as HTMLInputElement).value.trim();
        if (!name) return t('a.err.required');
        const created = await gatewayApi.create({ name });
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
  $('#gw-add')?.addEventListener('click', add);

  async function firstLoad(): Promise<void> {
    body.innerHTML = skeleton(3).s;
    try { await refresh(); } catch (e) {
      if (!alive()) return;
      body.innerHTML = errorState(e).s;
      $('#retry', body)?.addEventListener('click', () => void firstLoad());
    }
  }
  void firstLoad();

  const stopPoll = startPolling(async () => {
    if (!alive() || body.querySelector('.state-block.error')) return;
    const fresh = await listGateways();
    if (!alive() || fresh === null) return;
    const h = hashOf(fresh);
    if (h !== lastHash) { list = fresh; lastHash = h; draw(); }
  }, 15000);
  return () => { stopPoll(); stopGuard(); };
};
