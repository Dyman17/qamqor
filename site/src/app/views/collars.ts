import { $, html, raw, type Safe } from '../../dom';
import { getLang, t } from '../../i18n';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { get, listGateways, type CollarDto } from '../api';
import { emptyState, loadInto, offlineGuard, timeAgo, timeEl } from '../common';
import { glyph } from '../glyph';
import { protWeakText } from '../hw';
import { startPolling } from '../poll';

/** "Collars | Bases" switch (Material tabs, system-site.md 1.7). Rendered only where the server has the /gateways route (see mount). Both tabs are real links. */
export function collarsTabs(active: 'collars' | 'gateways'): Safe {
  const tab = (id: 'collars' | 'gateways', href: string, label: string) =>
    html`<a href="${href}" class="t-label-l" ${active === id ? raw('aria-current="page"') : ''}><span>${label}</span></a>`;
  return html`<nav class="tabrow collars-tabs" aria-label="${t('a.gw.tabs')}">${tab('collars', '/app/collars', t('a.co.title'))}${tab('gateways', '/app/collars/gateways', t('a.gw.title'))}</nav>`;
}

export const rssi = (c: CollarDto): string => (c.signalRssi == null ? '—' : t('a.co.rssi', { n: c.signalRssi }));

/** "3,92 В · 2 ч назад": volts as the server measured them, never a percentage (the server does not compute one). */
export const batteryText = (c: CollarDto): string | null => {
  const b = c.battery;
  if (!b || !Number.isFinite(b.mv)) return null;
  const v = (b.mv / 1000).toFixed(2);
  return t('a.co.batteryV', { v: getLang() === 'en' ? v : v.replace('.', ','), ago: timeAgo(b.measuredAt) });
};

const hashOf = (list: CollarDto[]): string => list.map((c) => `${c.deviceId}:${c.status}:${c.animalId}:${c.lastSeenAt}:${c.transport}:${c.firmwareVersion}:${c.signalRssi}:${c.battery?.mv}:${c.battery?.measuredAt}:${c.protectionWeak}:${c.protectionWeakSince}`).join('|');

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
    lastListHash = hashOf(list);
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
    // a column with nothing in any row is not shown (5.4); the battery column appears only when the server sends a battery at all
    const showTransport = list.some((c) => c.transport);
    const showFw = list.some((c) => c.firmwareVersion);
    const showBattery = list.some((c) => c.battery);
    const batt = new Map(list.map((c) => [c.deviceId, batteryText(c)] as const)); // computed once per row, used by the table and by the cards
    const online = list.filter((c) => c.status === 'ONLINE').length;
    const free = list.filter((c) => c.status === 'UNASSIGNED').length;
    const statusIcon = (c: CollarDto): Safe => (c.status === 'ONLINE' ? raw(glyph('ok', 24)) : c.status === 'UNASSIGNED' ? raw(icon('link-break', 24)) : raw(glyph('offline', 24)));
    const prot = (c: CollarDto): Safe => { const x = protWeakText(c, ctx.farm.timezone); return x ? html`<span class="d-block t-label-m c-warning prot-weak">${x}</span>` : html``; };
    const statusCell = (c: CollarDto): Safe => {
      if (c.status === 'ONLINE') return html`<span class="st q">${t('a.st.online')}</span>${prot(c)}`;
      if (c.status === 'UNASSIGNED') return html`<span class="st q">${t('a.st.unassigned')}</span>`;
      return html`<span class="st c-variant">${c.lastSeenAt ? t('a.st.offline') : t('a.st.never')}</span>${prot(c)}`;
    };
    const table: Safe = html`
      <div class="tbl-wrap"><table class="tbl collars-table"><caption class="sr-only">${t('a.co.title')}</caption>
        <thead>
          <tr>
            <th scope="col" class="ic"><span class="sr-only">${t('a.co.status')}</span></th>
            <th scope="col">${t('a.co.id')}</th>
            <th scope="col">${t('a.co.animal')}</th>
            <th scope="col">${t('a.co.status')}</th>
            ${showTransport ? html`<th scope="col" class="wide-col">${t('a.co.transport')}</th>` : ''}
            <th scope="col" class="r">${t('a.co.signal')}</th>
            ${showFw ? html`<th scope="col" class="wide-col">${t('a.co.fw')}</th>` : ''}
            ${showBattery ? html`<th scope="col" class="r">${t('a.co.battery')}</th>` : ''}
            <th scope="col" class="r">${t('a.co.seen')}</th>
          </tr>
        </thead>
        <tbody>
          ${list.map((c) => html`
            <tr>
              <td class="ic">${statusIcon(c)}</td>
              <td><span class="who tn"><a href="/app/collars/${encodeURIComponent(c.deviceId)}">${c.code ?? c.deviceId}</a></span></td>
              <td>${animalOf(c)}</td>
              <td>${statusCell(c)}</td>
              ${showTransport ? html`<td class="wide-col">${c.transport ? t(`a.co.tr.${c.transport}` as 'a.co.tr.LORA') : html`<span class="q">—</span>`}</td>` : ''}
              <td class="r tn">${c.signalRssi == null ? html`<span class="q">—</span>` : rssi(c)}</td>
              ${showFw ? html`<td class="tn wide-col">${c.firmwareVersion ?? html`<span class="q">—</span>`}</td>` : ''}
              ${showBattery ? html`<td class="r tn">${batt.get(c.deviceId) ?? html`<span class="q">—</span>`}</td>` : ''}
              <td class="r tn q">${c.lastSeenAt ? timeEl(c.lastSeenAt) : t('a.rel.never')}</td>
            </tr>`)}
        </tbody>
      </table></div>`;

    const rows: Safe = html`
      <div class="list rows-list">
        ${list.map((c) => html`
          <a class="row link" href="/app/collars/${encodeURIComponent(c.deviceId)}">
            <span class="lead">${statusIcon(c)}</span>
            <span class="main"><span class="t-body-l w-500 tn">${c.code ?? c.deviceId}</span>${c.status === 'OFFLINE' ? html`<span class="t-label-l c-variant">${c.lastSeenAt ? t('a.st.offline') : t('a.st.never')}</span>` : ''}<span class="t-body-m c-variant">${c.animalId ? c.animalName : t('a.st.unassigned')}${c.signalRssi == null ? '' : html` · ${rssi(c)}`}${batt.get(c.deviceId) ? html` · ${batt.get(c.deviceId)}` : ''}</span>${prot(c)}</span>
            <span class="trail t-label-m tn when">${c.lastSeenAt ? timeEl(c.lastSeenAt) : t('a.rel.never')}</span>
          </a>`)}
      </div>`;

    listWrap.innerHTML = html`
      <p class="co-sum t-body-m c-variant" id="co-sum">${t('a.co.sum', { on: online, all: list.length, free })}</p>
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
    const hash = hashOf(fresh);
    // also recovers a first load that failed (the error block is still on screen)
    if (hash !== lastListHash || listWrap.querySelector('.state-err')) renderTableAndCards(fresh);
  }, 5000);

  return () => {
    stopPoll();
    stop();
  };
};
