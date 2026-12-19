import { $, $$, html, raw, setHtml, type Safe } from '../../dom';
import { t } from '../../i18n';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { patch, post, request, type AlertDto, type AnimalStatus } from '../api';
import { demoTag } from '../demo';
import { startPolling } from '../poll';
import { ALERT_TYPES, alertBody, alertTitle, alertVisual, isGatewayAlert } from '../hw';
import { glyph } from '../glyph';
import { emptyState, errText, errorState, offlineGuard, skeleton, timeEl, toast, withBusy } from '../common';

const FILTERS = { '': 'a.al.all', ACTIVE: 'a.al.active', ACKNOWLEDGED: 'a.al.ack', RESOLVED: 'a.al.resolved' } as const;
type StatusFilter = keyof typeof FILTERS;

/** The shape of an alert row: the same four shapes as the herd (system.md 5). An event the client does not know reads as "no link". */
const TONE_STATUS: Record<string, AnimalStatus> = { danger: 'danger', warning: 'warning', ok: 'ok', offline: 'offline' };
const alertGlyph = (a: AlertDto): AnimalStatus => TONE_STATUS[alertVisual(a.type).tone] ?? 'offline';

export const mount: AppView['mount'] = (el, ctx) => {
  ctx.setTitle(t('a.al.title'));
  ctx.setActions(html`<button type="button" class="btn text small t-label-l w-only" data-read-all data-write>${t('a.al.readAll')}</button>`);
  el.classList.add('alerts-page');
  const cabEl = el.closest('.cab');
  cabEl?.classList.add('cab--alerts');
  const stop = offlineGuard(document.body);
  const st = { status: 'ACTIVE' as StatusFilter, type: '', items: [] as AlertDto[], next: null as string | null, loaded: false };
  let seq = 0;
  let lastHash = '';
  let paged = false; // "Show more" was used: the list is longer than page 1
  const hashOf = (items: AlertDto[], next: string | null) => items.map((a) => `${a.id}:${a.status}:${a.isRead}:${a.severity}`).join('|') + `#${next ?? ''}`;

  setHtml(el, html`<div class="in">
    <div class="tools">
      <div class="chips" role="group" aria-label="${t('a.al.status')}">${(Object.keys(FILTERS) as StatusFilter[]).map((s) => html`<button type="button" class="chip t-label-l${s === st.status ? ' on' : ''}" data-status="${s}" aria-pressed="${s === st.status}"><span>${t(FILTERS[s])}</span></button>`)}</div>
      <label class="pick t-label-l"><span class="sr-only">${t('a.al.type')}</span><select id="al-type"><option value="">${t('a.al.anyType')}</option>${ALERT_TYPES.map((x) => html`<option value="${x}">${alertTitle(x)}</option>`)}</select>${raw(icon('caret-down', 20))}</label>
    </div>
    <div class="inset c-only read-all-c"><button type="button" class="btn text small t-label-l" data-read-all data-write>${t('a.al.readAll')}</button></div>
    <div id="list" aria-live="polite"></div>
  </div>`);
  const list = $('#list', el)!;

  const row = (a: AlertDto, offline: boolean): Safe => {
    const who = a.animalId && a.animalName ? html`<a class="tlink" href="/app/herd/${a.animalId}">${a.animalName}</a>` : a.animalName ?? '';
    const sub = [a.animalName ? who : '', a.penName ?? ''].filter((x) => x !== '');
    const off = offline ? raw(' disabled title="' + t('a.offline.disabled').replace(/"/g, '&quot;') + '"') : '';
    const done = a.status === 'RESOLVED';
    const title = alertTitle(a.type);
    const body = alertBody(a);
    return html`<li class="row${done ? ' done' : ' row--acts'}" data-id="${a.id}">
      <span class="lead">${done ? html`<span class="c-variant">${raw(icon('check', 24))}</span><span class="sr-only">${t('a.al.resolved1')}</span>` : raw(glyph(alertGlyph(a), 24))}</span>
      <span class="main"><span class="t-body-l${a.isRead ? '' : ' w-500'}">${alertTitle(a.type)}${demoTag(a.isDemo)}</span>${a.isRead ? '' : html`<span class="sr-only">${t('a.al.unread')}</span>`}
        ${sub.length ? html`<span class="t-body-m c-variant">${sub.map((x, i) => html`${i ? ' · ' : ''}${x}`)}</span>` : ''}${body && (body !== title || !sub.length) ? html`<span class="t-body-m c-variant">${body}</span>` : ''}</span>
      <span class="trail t-label-m tn when">${timeEl(a.createdAt)}</span>
      ${done ? '' : html`<span class="acts">
        ${a.status === 'ACKNOWLEDGED' ? html`<span class="state t-label-l c-variant">${raw(icon('check', 20))}${t('a.al.accepted')}</span>` : html`<button type="button" class="btn tonal small t-label-l" data-set="ACKNOWLEDGED" data-write ${off}>${t('a.al.accept')}</button>`}
        <button type="button" class="btn text small t-label-l" data-set="RESOLVED" data-write ${off}>${t('a.al.close')}</button>
        ${a.lat != null && a.lng != null ? html`<a class="btn text small t-label-l" href="/app/map?at=${a.lat},${a.lng}${a.animalId ? `&animal=${a.animalId}` : ''}">${t('a.map.showOnMap')}</a>` : ''}
        ${isGatewayAlert(a.type) ? html`<a class="btn text small t-label-l" href="/app/collars/gateways">${t('a.al.toGateways')}</a>` : ''}
      </span>`}
    </li>`;
  };

  function draw(): void {
    if (!st.loaded) { list.innerHTML = skeleton(5).s; return; }
    if (!st.items.length) {
      setHtml(list, emptyState(t('a.al.empty'), undefined, undefined, 'bell-simple'));
      return;
    }
    const offline = document.body.classList.contains('is-offline');
    list.innerHTML = html`<ul class="list alert-list">${st.items.map((item) => row(item, offline))}</ul>${st.next ? html`<div class="more"><button type="button" class="btn tonal small t-label-l" id="more">${t('a.al.more')}</button></div>` : ''}`.s;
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
        } catch (e) { toast(errText(e)); }
      });
    }));
  }

  async function load(reset: boolean): Promise<void> {
    const my = ++seq;
    if (reset) { st.items = []; st.next = null; st.loaded = false; paged = false; draw(); } else paged = true;
    const p = new URLSearchParams({ limit: '50' });
    if (st.status) p.set('status', st.status);
    if (st.type) p.set('type', st.type);
    if (!reset && st.next) p.set('cursor', st.next);
    try {
      const r = await request<AlertDto[]>('GET', `/alerts?${p}`);
      if (my !== seq || !el.isConnected) return;
      st.items = reset ? r.data : st.items.concat(r.data.filter((n) => !st.items.some((o) => o.id === n.id)));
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

  $$('.chip', el).forEach((b) => b.addEventListener('click', () => {
    st.status = b.dataset.status as typeof st.status;
    $$('.chip', el).forEach((x) => { x.setAttribute('aria-pressed', String(x === b)); x.classList.toggle('on', x === b); });
    void load(true);
  }));
  $<HTMLSelectElement>('#al-type', el)!.addEventListener('change', (e) => { st.type = (e.target as HTMLSelectElement).value; void load(true); });
  // two buttons, one per layout (the title bar from 600, a line under the filters on phones); only one of them is ever visible
  const readAll = (ev: Event) => withBusy(ev.currentTarget as HTMLElement, async () => {
    try { await post('/alerts/read-all'); await load(true); ctx.refreshChrome(); } catch (e) { toast(errText(e)); }
  });
  $$('[data-read-all]').forEach((b) => b.addEventListener('click', readAll));
  void load(true);

  // Auto-refresh alerts every 5 s: always the first page. While only page 1 is shown it replaces the list; after "Show more" the
  // new and changed items are merged into the longer list by id (a new breach appears on top, the loaded pages and the cursor stay).
  const stopPolling = startPolling(async () => {
    if (!st.loaded || !el.isConnected) return;
    const my = seq; // not bumped: a poll must not cancel a "Show more" that is in flight (a reset load bumps seq and so drops this answer)
    const p = new URLSearchParams({ limit: '50' });
    if (st.status) p.set('status', st.status);
    if (st.type) p.set('type', st.type);
    const wasPaged = paged;
    const r = await request<AlertDto[]>('GET', `/alerts?${p}`);
    if (my !== seq || !el.isConnected || paged !== wasPaged) return;
    if (!paged) {
      // unchanged list: leave the DOM (and the buttons under the cursor) alone
      const h = hashOf(r.data, r.next);
      if (h !== lastHash) { lastHash = h; st.items = r.data; st.next = r.next; draw(); ctx.refreshChrome(); }
      return;
    }
    const known = new Map(st.items.map((x) => [x.id, x]));
    const fits = (x: AlertDto): boolean => !st.status || x.status === st.status;
    const fresh = r.data.filter((x) => !known.has(x.id) && fits(x));
    const changed = r.data.filter((x) => { const o = known.get(x.id); return o && (o.status !== x.status || o.isRead !== x.isRead || o.severity !== x.severity); });
    if (!fresh.length && !changed.length) return;
    const upd = new Map(r.data.map((x) => [x.id, x]));
    // an alert whose new status no longer matches the active filter leaves the list
    st.items = [...fresh, ...st.items.map((x) => upd.get(x.id) ?? x).filter(fits)];
    lastHash = hashOf(st.items, st.next);
    draw();
    ctx.refreshChrome();
  }, 5000);
  return () => { seq++; stopPolling(); stop(); cabEl?.classList.remove('cab--alerts'); };
};
