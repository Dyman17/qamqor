import { $, $$, html, raw, setHtml, type Safe } from '../../dom';
import { getLang, t } from '../../i18n';
import { navigate } from '../../router';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { request, get, listGateways, type AnimalDto, type GatewayDto, type PenDto } from '../api';
import { computeHeadline } from '../headline';
import { headlineText } from '../hw';
import { startPolling } from '../poll';
import { absTime, emptyState, errorState, offlineGuard, pulseThreatBadge, skeleton, speciesName, statusPill, statusWord, timeEl } from '../common';
import { demoTag } from '../demo';
import { openAnimalForm } from './animal';

// the four statuses of the server filter (GET /animals?status=); the Overview KPI cards link here with ?status=
const CHIPS = ['', 'ok', 'warning', 'danger', 'offline'] as const;

export const mount: AppView['mount'] = (el, ctx) => {
  ctx.setTitle(t('a.herd.title'));
  el.classList.add('herd-page');
  ctx.setActions(html`<button type="button" class="btn btn-primary btn-sm" id="add" data-write>${raw(icon('plus', 20))}${t('a.herd.add')}</button>`);
  const stopGuard = offlineGuard(document.body);
  const fromUrl = ctx.query.get('status') ?? '';
  const st = { search: '', status: (CHIPS as readonly string[]).includes(fromUrl) ? fromUrl : '', pen: '', items: [] as AnimalDto[], next: null as string | null, loading: false, loaded: false };
  let pens: PenDto[] = [];
  let seq = 0;
  let lastHash = '';
  let paged = false; // "Load more" was used: the list is longer than page 1
  const hashOf = (items: AnimalDto[], next: string | null) => items.map((a) => `${a.id}|${a.name}|${a.tag}|${a.status}|${a.penId}|${a.collarId}|${a.lastHeartRate}|${a.pulseThreat?.level}|${a.lastSeenAt}`).join(';') + `#${next ?? ''}`;
  const penName = (id: string | null) => pens.find((p) => p.id === id)?.name ?? t('a.herd.noPen');
  const alive = () => el.isConnected;
  const clock = new Intl.DateTimeFormat(getLang(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function contact(a: AnimalDto): Safe {
    const date = a.lastSeenAt ? Date.parse(a.lastSeenAt) : NaN;
    const text = t('a.herd.contact', { time: Number.isFinite(date) ? clock.format(date) : t('a.rel.never') });
    return Number.isFinite(date) ? html`<time datetime="${a.lastSeenAt}" title="${absTime(a.lastSeenAt)}">${text}</time>` : html`${text}`;
  }

  setHtml(el, html`
    <div class="toolbar">
      <div class="search"><label class="sr-only" for="q">${t('a.herd.search')}</label>${raw(icon('magnifying-glass', 20, 'search-ico'))}<input class="input" id="q" type="search" placeholder="${t('a.herd.search')}" autocomplete="off"><button type="button" class="icon-btn" id="q-clear" aria-label="${t('a.herd.clear')}" hidden>${raw(icon('x', 18))}</button></div>
      <div class="chips" role="group" aria-label="${t('a.herd.title')}">
        ${CHIPS.map((s) => html`<button type="button" class="chip-btn" data-status="${s}" aria-pressed="${s === st.status}">${s === '' ? t('a.herd.all') : statusWord(s)}</button>`)}
      </div>
      <div class="field inline"><label class="sr-only" for="pen">${t('a.herd.pen')}</label><select class="select" id="pen"><option value="">${t('a.herd.anyPen')}</option></select></div>
    </div>
    <div id="results" aria-live="polite"></div>`);
  const results = $('#results', el)!;
  const q = $<HTMLInputElement>('#q', el)!;
  const clear = $('#q-clear', el)!;
  const penSelect = $<HTMLSelectElement>('#pen', el);

  // Load pens asynchronously without blocking initial render
  void get<PenDto[]>('/geofences').then((p) => {
    if (!alive()) return;
    pens = p;
    if (penSelect) {
      const keep = penSelect.value || st.pen;
      penSelect.innerHTML = html`<option value="">${t('a.herd.anyPen')}</option>${pens.map((x) => html`<option value="${x.id}">${x.name}</option>`)}`.s;
      penSelect.value = keep;
    }
    if (st.loaded) draw();
  }).catch(() => {});

  const rowsDesktop = (items: AnimalDto[]): Safe => html`
    <div class="table-wrap herd-table-wrap"><table class="table herd-table"><thead><tr>${(['tag', 'name', 'species', 'pen', 'status', 'pulse', 'seen'] as const).map((c) => html`<th scope="col">${t(`a.herd.c.${c}`)}</th>`)}</tr></thead>
    <tbody>${items.map((a) => html`<tr class="row-link"><td class="num"><a class="row-a" href="/app/herd/${a.id}">${a.tag}</a></td><td><strong>${a.name}</strong> ${demoTag(a.isDemo)}<small class="caption muted herd-collar">${a.collarId ?? t('a.herd.noCollar')}</small></td><td>${speciesName(a.species)}</td><td>${penName(a.penId)}</td><td>${statusPill(a.status)}</td><td>${a.lastHeartRate != null ? html`<span class="num">${a.lastHeartRate}</span> ${pulseThreatBadge(a.pulseThreat)}` : '—'}</td><td class="muted">${timeEl(a.lastSeenAt)}</td></tr>`)}</tbody></table></div>`;
  const rowsCards = (items: AnimalDto[]): Safe => html`
    <ul class="cards herd-cards">${items.map((a) => html`<li><a class="card-row" href="/app/herd/${a.id}"><span class="herd-card-title"><strong>${a.name}</strong> <span class="caption muted num">${a.tag}</span> ${demoTag(a.isDemo)}</span><span class="herd-card-status">${statusPill(a.status)}</span><span class="caption muted herd-card-detail">${speciesName(a.species)} · ${penName(a.penId)} · ${contact(a)}${a.lastHeartRate != null ? html` · ${t('a.animal.bpm', { n: a.lastHeartRate })} ${pulseThreatBadge(a.pulseThreat)}` : ''}</span></a></li>`)}</ul>`;

  function syncChips(): void { $$('.chip-btn', el).forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.status ?? '') === st.status))); }
  function syncStatusUrl(): void {
    const url = new URL(location.href);
    if (st.status) url.searchParams.set('status', st.status);
    else url.searchParams.delete('status');
    history.replaceState(history.state, '', url);
    syncChips();
  }

  let gateways: GatewayDto[] | null = null;
  /** Only a warning, never a reassurance: positions may be outdated (a base is offline or a collar has been silent). */
  function staleNote(): Safe {
    const h = computeHeadline(st.items, gateways, [], Date.now());
    return h.kind === 'unknown' ? html`<div class="warn-box gw-stale" role="note">${raw(icon('warning', 24))}<p>${headlineText(h, [], (iso) => absTime(iso))}</p></div>` : html``;
  }
  void listGateways().then((g) => { gateways = g; if (alive() && st.loaded && g) draw(); }).catch(() => undefined);

  function draw(): void {
    if (!st.loaded) { results.innerHTML = skeleton(6).s; return; }
    if (!st.items.length) {
      const filtered = st.search || st.status || st.pen;
      results.innerHTML = (filtered
        ? emptyState(t('a.herd.noMatch'), undefined, html`<button type="button" class="btn btn-secondary" id="reset">${t('a.herd.reset')}</button>`)
        : emptyState(t('a.herd.empty'), undefined, html`<button type="button" class="btn btn-primary" id="empty-add" data-write>${t('a.herd.add')}</button>`)).s;
      $('#reset', results)?.addEventListener('click', () => { st.search = ''; st.status = ''; st.pen = ''; q.value = ''; clear.hidden = true; $<HTMLSelectElement>('#pen', el)!.value = ''; syncStatusUrl(); void load(true); });
      $('#empty-add', results)?.addEventListener('click', () => openAnimalForm(ctx, undefined, () => { void load(true, true); ctx.refreshChrome(); }));
      return;
    }
    results.innerHTML = (html`${staleNote()}${rowsDesktop(st.items)}${rowsCards(st.items)}${st.next ? html`<p class="more"><button type="button" class="btn btn-secondary" id="more">${t('a.herd.more')}</button></p>` : ''}`).s;
    $('#more', results)?.addEventListener('click', () => void load(false));
    $$('tr.row-link', results).forEach((tr) => tr.addEventListener('click', (e) => { if (!(e.target as Element).closest('a')) { const a = $('a', tr) as HTMLAnchorElement; void navigate(a.pathname); } }));
  }

  async function load(reset: boolean, silent = false): Promise<void> {
    if (st.loading && !reset) return;
    const my = ++seq;
    st.loading = true;
    if (reset && silent) paged = false; // refresh after a mutation: keep the rows and scroll until the fresh page arrives
    else if (reset) { st.items = []; st.next = null; st.loaded = false; paged = false; draw(); } else paged = true;
    const p = new URLSearchParams({ limit: '50' });
    if (st.search) p.set('search', st.search);
    if (st.status) p.set('status', st.status);
    if (st.pen) p.set('penId', st.pen);
    if (!reset && st.next) p.set('cursor', st.next);
    try {
      const r = await request<AnimalDto[]>('GET', `/animals?${p}`);
      if (my !== seq || !alive()) return;
      st.items = reset ? r.data : st.items.concat(r.data);
      st.next = r.next;
      st.loaded = true;
      lastHash = hashOf(st.items, st.next);
      draw();
    } catch (e) {
      if (my !== seq || !alive()) return;
      results.innerHTML = errorState(e).s;
      $('#retry', results)?.addEventListener('click', () => void load(true));
    } finally { if (my === seq) st.loading = false; }
  }

  let timer = 0;
  q.addEventListener('input', () => { clear.hidden = !q.value; window.clearTimeout(timer); timer = window.setTimeout(() => { st.search = q.value.trim(); void load(true); }, 300); });
  clear.addEventListener('click', () => { q.value = ''; clear.hidden = true; st.search = ''; void load(true); q.focus(); });
  $$('.chip-btn', el).forEach((b) => b.addEventListener('click', () => { st.status = b.dataset.status ?? ''; syncStatusUrl(); void load(true); }));
  $<HTMLSelectElement>('#pen', el)!.addEventListener('change', (e) => { st.pen = (e.target as HTMLSelectElement).value; void load(true); });
  $('#add')!.addEventListener('click', () => openAnimalForm(ctx, undefined, () => { void load(true, true); ctx.refreshChrome(); }));
  void load(true);

  // Фоновое автообновление списка каждые 5 секунд (как в остальных разделах) без потери фокуса/поиска
  // not while a manual load is running, not past page 1 ("Load more" was used: a refresh would drop the extra pages), never overlapping
  const stopPolling = startPolling(async () => {
    if (!alive() || st.loading || st.search || paged) return;
    const mySeq = seq;
    try {
      const p = new URLSearchParams({ limit: '50' });
      if (st.status) p.set('status', st.status);
      if (st.pen) p.set('penId', st.pen);
      const r = await request<AnimalDto[]>('GET', `/animals?${p}`);
      // a filter/search change (seq bump) while this request was in flight makes the response stale
      if (!alive() || st.search || st.loading || paged || mySeq !== seq) return;
      const h = hashOf(r.data, r.next);
      if (h === lastHash) return;
      lastHash = h;
      st.items = r.data;
      st.next = r.next;
      draw();
    } catch { /* the shell banner reports the network state */ }
  }, 5000);

  return () => { window.clearTimeout(timer); stopPolling(); stopGuard(); seq++; };
};
