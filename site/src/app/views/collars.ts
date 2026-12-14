import { $, html, raw, type Safe } from '../../dom';
import { t } from '../../i18n';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { ApiError, get, listGateways, post, type CollarDto } from '../api';
import { collarBadge, emptyState, errText, loadInto, offlineGuard, timeEl, toast } from '../common';
import { startPolling } from '../poll';

/** "Collars | Bases" switch. Rendered only where the server has the /gateways route (see mount). */
export function collarsTabs(active: 'collars' | 'gateways'): Safe {
  const tab = (id: 'collars' | 'gateways', href: string, label: string, ico: string) =>
    html`<a class="tab" href="${href}" ${active === id ? raw('aria-current="true"') : ''}>${raw(icon(ico, 18))} ${label}</a>`;
  return html`<nav class="tabs collars-tabs" aria-label="${t('a.gw.tabs')}">${tab('collars', '/app/collars', t('a.co.title'), 'tag')}${tab('gateways', '/app/collars/gateways', t('a.gw.title'), 'broadcast')}</nav>`;
}

export const rssi = (c: CollarDto): string => (c.signalRssi == null ? '—' : t('a.co.rssi', { n: c.signalRssi }));

export const mount: AppView['mount'] = (el, ctx) => {
  ctx.setTitle(t('a.co.title'));
  ctx.setActions(
    ctx.isOwner
      ? html`
        <a class="btn btn-primary btn-sm" href="/app/collars/connect">${raw(icon('plus', 18))} ${t('a.co.claim')}</a>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-toggle-add" aria-controls="add-collar-panel" aria-expanded="false">${t('a.co.quickAdd')}</button>`
      : '',
  );
  const stop = offlineGuard(document.body);
  const alive = () => el.isConnected;
  let stopPoll: () => void = () => {};
  let adding = false;
  let busy = false;
  let lastListHash = '';

  const addBox: Safe = ctx.isOwner
    ? html`
      <div id="add-collar-panel" class="panel-block collar-quick-add" hidden>
        <h2 class="title-2">${t('a.co.quickAdd')}</h2>
        <p class="caption muted">${t('a.co.codeHint')}</p>
        <form id="collar-code-form" class="row-actions" novalidate>
          <label class="sr-only" for="collar-code-input">${t('a.cn.idLabel')}</label>
          <input type="text" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" class="input font-mono num" id="collar-code-input" placeholder="${t('a.co.codePlaceholder')}" aria-describedby="code-err" autocomplete="off" required>
          <button type="submit" class="btn btn-primary" id="btn-submit-code">${t('a.co.addBtn')}</button>
        </form>
        <p class="field-error" id="code-err" role="alert" hidden></p>
      </div>`
    : html``;

  el.innerHTML = html`
    <div id="collars-tabs"></div>
    ${addBox}
    <div id="collars-list-wrap" class="collars-list"></div>
  `.s;

  const listWrap = $('#collars-list-wrap', el)!;
  // an old server has no /gateways: the tabs simply never appear (no error, no empty section)
  void listGateways().then((g) => { if (g && alive()) $('#collars-tabs', el)!.innerHTML = collarsTabs('collars').s; }).catch(() => undefined);
  const panel = $('#add-collar-panel', el);
  const form = $<HTMLFormElement>('#collar-code-form', el);
  const codeInp = $<HTMLInputElement>('#collar-code-input', el);
  const errEl = $('#code-err', el);

  const toggleButton = $('#btn-toggle-add');
  const setAdding = (open: boolean) => {
    adding = open;
    if (panel) panel.hidden = !adding;
    toggleButton?.setAttribute('aria-expanded', String(adding));
    $('#btn-empty-add', listWrap)?.setAttribute('aria-expanded', String(adding));
    if (adding && codeInp) codeInp.focus();
  };
  const toggle = () => setAdding(!adding);

  toggleButton?.addEventListener('click', toggle);

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!codeInp || busy) return;
    const code = codeInp.value.trim().replace(/[^0-9]/g, '');
    if (code.length !== 8) {
      if (errEl) { errEl.textContent = t('a.co.codeBad'); errEl.hidden = false; }
      return;
    }
    if (errEl) errEl.hidden = true;
    busy = true;
    const btn = $('#btn-submit-code', el) as HTMLButtonElement | null;
    if (btn) btn.disabled = true;
    try {
      await post<{ collar: CollarDto }>('/devices', { code });
      toast(t('a.co.added', { code }));
      setAdding(false);
      codeInp.value = '';
      const fresh = await get<CollarDto[]>('/devices');
      renderTableAndCards(fresh);
      ctx.refreshChrome();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err instanceof ApiError && err.code === 'CONFLICT' ? t('a.cn.idTaken') : errText(err);
        errEl.hidden = false;
      }
    } finally {
      busy = false;
      if (btn) btn.disabled = false;
    }
  });

  function renderTableAndCards(list: CollarDto[]): void {
    lastListHash = list.map((c) => `${c.deviceId}:${c.status}:${c.animalId}:${c.lastSeenAt}`).join('|');
    if (!list.length) {
      listWrap.innerHTML = emptyState(
        t('a.co.empty'),
        ctx.isOwner ? t('a.co.codeHint') : t('a.co.workerHint'),
        ctx.isOwner ? html`<div class="row-actions"><a class="btn btn-primary" href="/app/collars/connect">${t('a.co.claim')}</a><button type="button" class="btn btn-secondary" id="btn-empty-add" aria-controls="add-collar-panel" aria-expanded="${adding}">${t('a.co.quickAdd')}</button></div>` : undefined,
      ).s;
      $('#btn-empty-add', listWrap)?.addEventListener('click', toggle);
      return;
    }

    const showFw = list.some((c) => c.firmwareVersion);
    const table: Safe = html`
      <div class="table-wrap collars-table-wrap"><table class="table collars-table">
        <thead>
          <tr>
            <th scope="col">${t('a.co.id')}</th>
            <th scope="col">${t('a.co.animal')}</th>
            <th scope="col">${t('a.co.status')}</th>
            <th scope="col">${t('a.co.signal')}</th>
            ${showFw ? html`<th scope="col">${t('a.co.fw')}</th>` : ''}
            <th scope="col">${t('a.co.seen')}</th>
            <th scope="col"></th>
          </tr>
        </thead>
        <tbody>
          ${list.map((c) => html`
            <tr class="row-link">
              <td><a class="row-a font-mono num" href="/app/collars/${encodeURIComponent(c.deviceId)}"><strong>${c.code ?? c.deviceId}</strong></a></td>
              <td>${c.animalId ? html`<a href="/app/herd/${c.animalId}">${c.animalName}</a>` : html`<span class="muted">${t('a.co.unassigned')}</span>`}</td>
              <td>${collarBadge(c)}</td>
              <td class="num">${rssi(c)}</td>
              ${showFw ? html`<td>${c.firmwareVersion ?? '—'}</td>` : ''}
              <td>${timeEl(c.lastSeenAt)}</td>
              <td class="collar-profile-link">
                ${c.animalId ? html`<a class="btn btn-ghost btn-sm" href="/app/herd/${c.animalId}">${t('a.co.toProfile')}</a>` : ''}
              </td>
            </tr>`)}
        </tbody>
      </table></div>`;

    const cards: Safe = html`
      <ul class="cards collars-cards">
        ${list.map((c) => html`
          <li>
            <div class="card-row">
              <span class="card-main">
                <a class="row-a font-mono num" href="/app/collars/${encodeURIComponent(c.deviceId)}">
                  ${c.code ?? c.deviceId}
                </a>
                <span class="caption muted">
                  ${c.animalId ? html`<a href="/app/herd/${c.animalId}">${c.animalName}</a>` : t('a.co.unassigned')} · ${rssi(c)} · ${timeEl(c.lastSeenAt)}
                </span>
              </span>
              <span class="card-side">
                ${collarBadge(c)}
                ${c.animalId ? html`<a class="btn btn-secondary btn-sm" href="/app/herd/${c.animalId}">${t('a.co.toProfile')}</a>` : ''}
              </span>
            </div>
          </li>`)}
      </ul>`;

    listWrap.innerHTML = html`
      ${table}
      ${cards}
      <p class="caption muted rule">${t('a.co.offlineRule')}</p>
    `.s;

    listWrap.querySelectorAll<HTMLElement>('tr.row-link').forEach((tr) => {
      tr.addEventListener('click', (e) => {
        if (!(e.target as Element).closest('a')) {
          ($('a', tr) as HTMLElement)?.click();
        }
      });
    });
  }

  void loadInto(listWrap, () => get<CollarDto[]>('/devices'), (list) => renderTableAndCards(list));

  // polling lives outside the render callback: it starts even if the first load failed, and is cleared on unmount
  stopPoll();
  stopPoll = startPolling(async () => {
    if (!alive() || busy) return;
    const fresh = await get<CollarDto[]>('/devices');
    if (!alive() || busy) return;
    const hash = fresh.map((c) => `${c.deviceId}:${c.status}:${c.animalId}:${c.lastSeenAt}`).join('|');
    // also recovers a first load that failed (the error block is still on screen)
    if (hash !== lastListHash || listWrap.querySelector('.state-block.error')) renderTableAndCards(fresh);
  }, 5000);

  return () => {
    stopPoll();
    stop();
  };
};
