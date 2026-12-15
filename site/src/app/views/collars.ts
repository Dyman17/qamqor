import { $, html, raw, type Safe } from '../../dom';
import { t } from '../../i18n';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { get, listGateways, type CollarDto } from '../api';
import { emptyState, loadInto, offlineGuard, timeEl } from '../common';
import { glyph } from '../glyph';
import { startPolling } from '../poll';

/** "Collars | Bases" switch (Material tabs, system-site.md 1.7). Rendered only where the server has the /gateways route (see mount). Both tabs are real links. */
export function collarsTabs(active: 'collars' | 'gateways'): Safe {
  const tab = (id: 'collars' | 'gateways', href: string, label: string) =>
    html`<a href="${href}" class="t-label-l" ${active === id ? raw('aria-current="page"') : ''}><span>${label}</span></a>`;
  return html`<nav class="tabrow collars-tabs" aria-label="${t('a.gw.tabs')}">${tab('collars', '/app/collars', t('a.co.title'))}${tab('gateways', '/app/collars/gateways', t('a.gw.title'))}</nav>`;
}

export const rssi = (c: CollarDto): string => (c.signalRssi == null ? '—' : t('a.co.rssi', { n: c.signalRssi }));

export const mount: AppView['mount'] = (el, ctx) => {
  ctx.setTitle(t('a.co.title'));
  const setActions = (show: boolean) => ctx.setActions(
    ctx.isOwner && show
      ? html`<a class="btn filled small has-icon t-label-l" href="/app/collars/connect">${raw(icon('plus', 20))}<span class="w-only">${t('a.co.claim')}</span><span class="c-only">${t('a.co.claimShort')}</span></a>`
      : '',
  );
  setActions(true);
  const stop = offlineGuard(document.body);
  const alive = () => el.isConnected;
  let stopPoll: () => void = () => {};
  let lastListHash = '';

  el.innerHTML = html`
    <div id="collars-tabs"></div>
    <div class="in" id="collars-list-wrap"></div>
  `.s;

  const listWrap = $('#collars-list-wrap', el)!;
  // an old server has no /gateways: the tabs simply never appear (no error, no empty section)
  void listGateways().then((g) => { if (g && alive()) $('#collars-tabs', el)!.innerHTML = collarsTabs('collars').s; }).catch(() => undefined);

  function setCount(n: number | null): void {
    const title = $('#page-title');
    title?.querySelector('.count')?.remove();
    if (title && n) title.insertAdjacentHTML('beforeend', ` <span class="count tn">${n}</span>`);
  }

  function renderTableAndCards(list: CollarDto[]): void {
    lastListHash = list.map((c) => `${c.deviceId}:${c.status}:${c.animalId}:${c.lastSeenAt}`).join('|');
    setCount(list.length);
    if (!list.length) {
      setActions(false);
      listWrap.innerHTML = emptyState(
        t('a.co.empty'),
        ctx.isOwner ? t('a.ov.e.s2') : t('a.co.workerHint'),
        ctx.isOwner ? html`<a class="btn filled small has-icon t-label-l" href="/app/collars/connect">${raw(icon('plus', 20))}<span>${t('a.ov.e.b2')}</span></a>` : undefined,
        'broadcast',
      ).s;
      return;
    }
    setActions(true);

    const animalOf = (c: CollarDto): Safe => (c.animalId ? html`<a class="tlink" href="/app/herd/${c.animalId}">${c.animalName}</a>` : html`<span class="q">—</span>`);
    const statusCell = (c: CollarDto): Safe => {
      if (c.status === 'ONLINE') return html`<span class="st q">${t('a.st.online')}</span>`;
      if (c.status === 'UNASSIGNED') return html`<span class="st q">${t('a.st.unassigned')}</span>`;
      return html`<span class="st c-variant">${raw(glyph('offline', 24))}${c.lastSeenAt ? t('a.st.offline') : t('a.st.never')}</span>`;
    };
    const table: Safe = html`
      <div class="tbl-wrap"><table class="tbl collars-table"><caption class="sr-only">${t('a.co.title')}</caption>
        <thead>
          <tr>
            <th scope="col">${t('a.co.id')}</th>
            <th scope="col">${t('a.co.animal')}</th>
            <th scope="col">${t('a.co.status')}</th>
            <th scope="col" class="wide-col">${t('a.co.transport')}</th>
            <th scope="col" class="r">${t('a.co.signal')}</th>
            <th scope="col" class="wide-col">${t('a.co.fw')}</th>
            <th scope="col" class="r">${t('a.co.seen')}</th>
          </tr>
        </thead>
        <tbody>
          ${list.map((c) => html`
            <tr>
              <td><span class="who tn"><a href="/app/collars/${encodeURIComponent(c.deviceId)}">${c.code ?? c.deviceId}</a></span></td>
              <td>${animalOf(c)}</td>
              <td>${statusCell(c)}</td>
              <td class="wide-col">${c.transport ? t(`a.co.tr.${c.transport}` as 'a.co.tr.LORA') : html`<span class="q">—</span>`}</td>
              <td class="r tn">${c.signalRssi == null ? html`<span class="q">—</span>` : rssi(c)}</td>
              <td class="tn wide-col">${c.firmwareVersion ?? html`<span class="q">—</span>`}</td>
              <td class="r tn q">${c.lastSeenAt ? timeEl(c.lastSeenAt) : t('a.rel.never')}</td>
            </tr>`)}
        </tbody>
      </table></div>`;

    const rows: Safe = html`
      <div class="list rows-list">
        ${list.map((c) => html`
          <a class="row link" href="/app/collars/${encodeURIComponent(c.deviceId)}">
            <span class="lead">${c.status === 'OFFLINE' ? raw(glyph('offline', 24)) : raw(icon('broadcast', 24))}</span>
            <span class="main"><span class="t-body-l w-500 tn">${c.code ?? c.deviceId}</span>${c.status === 'OFFLINE' ? html`<span class="t-label-l c-variant">${c.lastSeenAt ? t('a.st.offline') : t('a.st.never')}</span>` : ''}<span class="t-body-m c-variant">${c.animalId ? c.animalName : t('a.st.unassigned')}${c.signalRssi == null ? '' : html` · ${rssi(c)}`}</span></span>
            <span class="trail t-label-m tn when">${c.lastSeenAt ? timeEl(c.lastSeenAt) : t('a.rel.never')}</span>
          </a>`)}
      </div>`;

    listWrap.innerHTML = html`
      <div class="w-only">${table}</div>
      <div class="c-only">${rows}</div>
      <p class="foot-note t-body-m">${t('a.co.offlineRule')}</p>
    `.s;
  }

  void loadInto(listWrap, () => get<CollarDto[]>('/devices'), (list) => renderTableAndCards(list));

  // polling lives outside the render callback: it starts even if the first load failed, and is cleared on unmount
  stopPoll();
  stopPoll = startPolling(async () => {
    if (!alive()) return;
    const fresh = await get<CollarDto[]>('/devices');
    if (!alive()) return;
    const hash = fresh.map((c) => `${c.deviceId}:${c.status}:${c.animalId}:${c.lastSeenAt}`).join('|');
    // also recovers a first load that failed (the error block is still on screen)
    if (hash !== lastListHash || listWrap.querySelector('.state-err')) renderTableAndCards(fresh);
  }, 5000);

  return () => {
    stopPoll();
    stop();
  };
};
