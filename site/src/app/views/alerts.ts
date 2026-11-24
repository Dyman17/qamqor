import { $, $$, html, raw, setHtml, type Safe } from '../../dom';
import { t } from '../../i18n';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { patch, post, request, type AlertDto, type AlertType } from '../api';
import { demoTag } from '../demo';
import { errorState, offlineGuard, skeleton, timeEl, toast, withBusy } from '../common';

const TYPES: AlertType[] = ['GEOFENCE_BREACH', 'GEOFENCE_RETURN', 'DEVICE_OFFLINE', 'DEVICE_RESTORED', 'SIGNAL_LIMIT_REACHED', 'GPS_LOST'];
const SEVERITY_ICON: Record<AlertDto['severity'], string> = { CRITICAL: 'warning-circle', WARNING: 'warning', INFO: 'info' };
const FILTERS = { '': 'a.al.all', ACTIVE: 'a.al.active', ACKNOWLEDGED: 'a.al.ack', RESOLVED: 'a.al.resolved' } as const;
type StatusFilter = keyof typeof FILTERS;

export const mount: AppView['mount'] = (el, ctx) => {
  ctx.setTitle(t('a.al.title'));
  ctx.setActions(html`<button type="button" class="btn btn-secondary btn-sm" id="read-all" data-write>${t('a.al.readAll')}</button>`);
  const stop = offlineGuard(document.body);
  const st = { status: 'ACTIVE' as StatusFilter, type: '', items: [] as AlertDto[], next: null as string | null, loaded: false };
  let seq = 0;
  let lastHash = '';
  const hashOf = (items: AlertDto[], next: string | null) => items.map((a) => `${a.id}:${a.status}:${a.isRead}:${a.severity}`).join('|') + `#${next ?? ''}`;

  setHtml(el, html`
    <div class="toolbar alerts-toolbar">
      <div class="chips" role="group" aria-label="${t('a.al.title')}">${(Object.keys(FILTERS) as StatusFilter[]).map((s) => html`<button type="button" class="chip-btn" data-status="${s}" aria-pressed="${s === st.status}">${t(FILTERS[s])}</button>`)}</div>
      <div class="field inline"><label class="sr-only" for="al-type">${t('a.al.type')}</label><select class="select" id="al-type"><option value="">${t('a.al.anyType')}</option>${TYPES.map((x) => html`<option value="${x}">${t(`a.al.t.${x}` as 'a.al.t.GPS_LOST')}</option>`)}</select></div>
    </div>
    <div id="list" aria-live="polite"></div>`);
  const list = $('#list', el)!;

  const card = (a: AlertDto, offline: boolean): Safe => html`
    <li class="alert-card sev-${a.severity.toLowerCase()} ${a.isRead ? '' : 'unread'}" data-id="${a.id}">
      <span class="alert-severity" role="img" aria-label="${t(`a.al.severity.${a.severity}` as const)}">${raw(icon(SEVERITY_ICON[a.severity], 22, `severity-${SEVERITY_ICON[a.severity]}`))}</span>
      <div class="alert-copy">
        <h2 class="alert-title">${t(`a.al.t.${a.type}` as 'a.al.t.GPS_LOST')}${demoTag(a.isDemo)}</h2>
        ${a.isRead ? '' : html`<span class="sr-only">${t('a.al.unread')}</span>`}
        <p>${a.message}</p>
        <p class="caption muted">${[a.animalName, a.penName].filter(Boolean).join(' · ')}${a.animalName || a.penName ? ' · ' : ''}${timeEl(a.createdAt)}
          ${a.status === 'ACKNOWLEDGED' ? html` · ${t('a.al.ack')}` : ''}
          ${a.status === 'RESOLVED' ? html` · ${t('a.al.close')}` : ''}
        </p>
      </div>
      <div class="alert-actions">
        ${a.animalId ? html`<a class="btn btn-secondary btn-sm" href="/app/herd/${a.animalId}">${t('a.co.toProfile')}</a>` : ''}
        ${a.lat != null && a.lng != null ? html`<a class="btn btn-ghost btn-sm" href="/app/map?at=${a.lat},${a.lng}${a.animalId ? `&animal=${a.animalId}` : ''}">${t('a.map.showOnMap')}</a>` : ''}
        ${a.status === 'ACTIVE' ? html`<button type="button" class="btn btn-ghost btn-sm" data-set="ACKNOWLEDGED" data-write ${offline ? html`disabled title="${t('a.offline.disabled')}"` : ''}>${t('a.al.accept')}</button>` : ''}
        ${a.status !== 'RESOLVED' ? html`<button type="button" class="btn btn-secondary btn-sm" data-set="RESOLVED" data-write ${offline ? html`disabled title="${t('a.offline.disabled')}"` : ''}>${raw(icon('check', 16))} ${t('a.al.close')}</button>` : ''}
      </div>
    </li>`;

  function draw(): void {
    if (!st.loaded) { list.innerHTML = skeleton(4).s; return; }
    if (!st.items.length) {
      setHtml(list, html`<div class="state-block empty alert-empty">${raw(icon('check-circle', 40))}<h2 class="title-2">${t('a.al.empty')}</h2></div>`);
      return;
    }
    const offline = document.body.classList.contains('is-offline');
    list.innerHTML = html`<ul class="alert-list">${st.items.map((item) => card(item, offline))}</ul>${st.next ? html`<p class="more"><button type="button" class="btn btn-secondary" id="more">${t('a.al.more')}</button></p>` : ''}`.s;
    $('#more', list)?.addEventListener('click', () => void load(false));
    $$('[data-set]', list).forEach((b) => b.addEventListener('click', async () => {
      const id = b.closest<HTMLElement>('[data-id]')!.dataset.id!;
      if ('vibrate' in navigator) { try { navigator.vibrate([25]); } catch {} }
      await withBusy(b, async () => {
        try {
          const updated = await patch<AlertDto>(`/alerts/${id}/status`, { status: b.dataset.set });
          st.items = !st.status || st.status === updated.status
            ? st.items.map((x) => x.id === id ? updated : x)
            : st.items.filter((x) => x.id !== id);
          lastHash = hashOf(st.items, st.next);
          draw();
          ctx.refreshChrome();
        } catch (e) { toast((e as Error).message); }
      });
    }));
  }

  async function load(reset: boolean): Promise<void> {
    const my = ++seq;
    if (reset) { st.items = []; st.next = null; st.loaded = false; draw(); }
    const p = new URLSearchParams({ limit: '50' });
    if (st.status) p.set('status', st.status);
    if (st.type) p.set('type', st.type);
    if (!reset && st.next) p.set('cursor', st.next);
    try {
      const r = await request<AlertDto[]>('GET', `/alerts?${p}`);
      if (my !== seq || !el.isConnected) return;
      st.items = reset ? r.data : st.items.concat(r.data);
      st.next = r.next; st.loaded = true;
      lastHash = hashOf(st.items, st.next);
      draw();
      if (reset && st.status === 'ACTIVE' && !st.type) ctx.refreshChrome(); // nav badge = the same ACTIVE count the list just showed
    } catch (e) {
      if (my !== seq || !el.isConnected) return;
      list.innerHTML = errorState(e).s;
      $('#retry', list)?.addEventListener('click', () => void load(true));
    }
  }

  $$('.chip-btn', el).forEach((b) => b.addEventListener('click', () => {
    st.status = b.dataset.status as typeof st.status;
    $$('.chip-btn', el).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    void load(true);
  }));
  $<HTMLSelectElement>('#al-type', el)!.addEventListener('change', (e) => { st.type = (e.target as HTMLSelectElement).value; void load(true); });
  $('#read-all')!.addEventListener('click', (ev) => withBusy(ev.currentTarget as HTMLElement, async () => {
    try { await post('/alerts/read-all'); await load(true); ctx.refreshChrome(); } catch (e) { toast((e as Error).message); }
  }));
  void load(true);

  // Auto-refresh alerts: 5 s in REAL mode, 10 s in AUTO mode; the first page only, so "load more" is not reset needlessly
  let timer = 0;
  const poll = async () => {
    if (!document.hidden && !st.next && st.loaded && el.isConnected) {
      const my = ++seq;
      const p = new URLSearchParams({ limit: '50' });
      if (st.status) p.set('status', st.status);
      if (st.type) p.set('type', st.type);
      try {
        const r = await request<AlertDto[]>('GET', `/alerts?${p}`);
        if (my === seq && el.isConnected) {
          // unchanged list: leave the DOM (and the buttons under the cursor) alone
          const h = hashOf(r.data, r.next);
          if (h !== lastHash) { lastHash = h; st.items = r.data; st.next = r.next; draw(); ctx.refreshChrome(); }
        }
      } catch { /* the shell banner reports the network state */ }
    }
    if (el.isConnected) timer = window.setTimeout(() => void poll(), 5000);
  };
  timer = window.setTimeout(() => void poll(), 5000);
  return () => { seq++; window.clearTimeout(timer); stop(); };
};
