import { nowMs } from '../clock';
import { $, $$, html, raw, setHtml, type Safe } from '../../dom';
import { t } from '../../i18n';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { request, get, listGateways, type AnimalDto, type AnimalStatus, type GatewayDto, type PenDto } from '../api';
import { computeHeadline } from '../headline';
import { headlineText } from '../hw';
import { startPolling } from '../poll';
import { absTime, emptyState, errorState, offlineGuard, pulseThreatBadge, skeleton, speciesName, statusWord, timeAgo } from '../common';
import { glyph } from '../glyph';
import { demoTag } from '../demo';
import { openAnimalForm } from './animal';

// the four statuses of the server filter (GET /animals?status=); the map panel trouble rows link here with ?status=
const CHIPS = ['', 'danger', 'warning', 'offline', 'ok'] as const;

const WORD_CLS: Record<AnimalStatus, string> = { danger: 'c-danger', warning: 'c-warning', offline: 'c-variant', ok: '' };
const ORDER: Record<AnimalStatus, number> = { danger: 0, warning: 1, offline: 2, ok: 3 };
const chipWord = (s: string): string => (s === '' ? t('a.herd.all') : s === 'danger' ? t('a.herd.out') : s === 'offline' ? t('a.herd.off') : s === 'ok' ? t('a.st.ok') : statusWord(s as AnimalStatus));

export const mount: AppView['mount'] = (el, ctx) => {
  ctx.setTitle(t('a.herd.title'));
  el.classList.add('herd-page');
  ctx.setActions(html`<button type="button" class="btn filled small has-icon t-label-l w-only" id="add" data-write>${raw(icon('plus', 20))}<span>${t('a.herd.add')}</span></button>`);
  const stopGuard = offlineGuard(document.body);
  const fromUrl = ctx.query.get('status') ?? '';
  const st = { search: '', status: (CHIPS as readonly string[]).includes(fromUrl) ? fromUrl : '', pen: '', items: [] as AnimalDto[], next: null as string | null, loading: false, loaded: false, failed: null as unknown };
  let counts: Record<string, number> | null = null; // from the last load without any filter: the chip counters
  let pens: PenDto[] = [];
  let seq = 0;
  let lastHash = '';
  let paged = false; // "Load more" was used: the list is longer than page 1
  const hashOf = (items: AnimalDto[], next: string | null) => items.map((a) => `${a.id}|${a.name}|${a.tag}|${a.status}|${a.penId}|${a.collarId}|${a.lastHeartRate}|${a.pulseThreat?.level}|${a.lastSeenAt}`).join(';') + `#${next ?? ''}`;
  const penName = (id: string | null) => pens.find((p) => p.id === id)?.name ?? t('a.herd.noPen');
  const alive = () => el.isConnected;

  setHtml(el, html`<div class="in">
    <p class="sec-note t-body-m offline-note">${t('a.offline.disabled')}</p>
    <div class="tools">
      <label class="search t-body-l" for="q">${raw(icon('magnifying-glass', 24))}<span class="sr-only">${t('a.herd.search')}</span><input id="q" type="search" placeholder="${t('a.herd.search')}" autocomplete="off" maxlength="120"><button type="button" class="icon-btn" id="q-clear" aria-label="${t('a.herd.clear')}" hidden>${raw(icon('x', 20))}</button></label>
      <div class="chips" role="group" aria-label="${t('a.herd.title')}" id="chips"></div>
      <label class="pick t-label-l"><span class="sr-only">${t('a.herd.pen')}</span><select id="pen"><option value="">${t('a.herd.anyPen')}</option></select>${raw(icon('caret-down', 20))}</label>
    </div>
    <div id="results" aria-live="polite"></div>
  </div>
  <button type="button" class="fab t-label-l" id="fab-add" data-write>${raw(icon('plus', 24))}<span>${t('a.herd.fabAnimal')}</span></button>`);
  const results = $('#results', el)!;
  const q = $<HTMLInputElement>('#q', el)!;
  const clear = $('#q-clear', el)!;
  const penSelect = $<HTMLSelectElement>('#pen', el);
  const chipsEl = $('#chips', el)!;

  function drawChips(): void {
    chipsEl.innerHTML = CHIPS.map((s) => {
      const on = s === st.status;
      const n = counts ? (s === '' ? counts.all : counts[s]) : null;
      return `<button type="button" class="chip t-label-l${on ? ' on' : ''}" data-status="${s}" aria-pressed="${on}"><span>${chipWord(s)}</span>${n != null ? ` <span class="n tn">${n}</span>` : ''}</button>`;
    }).join('');
    $$('.chip', chipsEl).forEach((b) => b.addEventListener('click', () => { st.status = b.dataset.status ?? ''; syncStatusUrl(); void load(true); }));
  }
  drawChips();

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

  const stCell = (a: AnimalDto): Safe => a.status === 'ok' ? html`<span class="st q">${t('a.st.ok')}</span>` : html`<span class="st ${WORD_CLS[a.status]}">${statusWord(a.status)}</span>`;
  const rowsTable = (items: AnimalDto[]): Safe => html`
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th scope="col">${t('a.herd.c.name')}</th><th scope="col" class="wide-col">${t('a.herd.c.tag')}</th><th scope="col" class="wide-col">${t('a.herd.c.species')}</th><th scope="col">${t('a.herd.c.status')}</th><th scope="col">${t('a.herd.c.pen')}</th><th scope="col" class="wide-col">${t('a.herd.c.collar')}</th><th scope="col" class="r wide-col">${t('a.herd.c.pulse')}</th><th scope="col" class="r">${t('a.herd.c.seen')}</th></tr></thead>
    <tbody>${items.map((a) => html`<tr><td><span class="who">${raw(glyph(a.status, 24))}<span><a href="/app/herd/${a.id}">${a.name}</a>${demoTag(a.isDemo)}<span class="sub tn narrow-col">${a.tag}</span></span></span></td><td class="tn wide-col">${a.tag}</td><td class="wide-col">${speciesName(a.species)}</td><td>${stCell(a)}</td><td>${penName(a.penId)}</td><td class="tn q wide-col">${a.collarId ?? '—'}</td><td class="r q wide-col">${a.lastHeartRate != null ? html`<span class="tn">${a.lastHeartRate}</span> ${pulseThreatBadge(a.pulseThreat)}` : '—'}</td><td class="r tn q">${a.lastSeenAt ? timeAgo(a.lastSeenAt) : t('a.rel.never')}</td></tr>`)}</tbody></table></div>`;
  const rowsList = (items: AnimalDto[]): Safe => html`
    <div class="list rows-list">${items.map((a) => html`<a class="row link" href="/app/herd/${a.id}"><span class="lead">${raw(glyph(a.status, 24))}</span><span class="main"><span class="t-body-l w-500">${a.name}${demoTag(a.isDemo)}</span>${a.status !== 'ok' ? html`<span class="t-label-l ${WORD_CLS[a.status]}">${statusWord(a.status)}</span>` : ''}<span class="t-body-m c-variant">${t('a.map.penAnimalTag', { tag: a.tag })}</span></span><span class="trail t-label-m tn when">${a.lastSeenAt ? timeAgo(a.lastSeenAt) : ''}</span></a>`)}</div>`;

  function syncChips(): void { $$('.chip', chipsEl).forEach((b) => { const on = (b.dataset.status ?? '') === st.status; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); }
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
    const h = computeHeadline(st.items, gateways, [], nowMs());
    return h.kind === 'unknown' ? html`<div class="banner compact t-body-m gw-stale" role="note">${raw(icon('warning', 24))}<span>${headlineText(h, [], (iso) => absTime(iso))}</span></div>` : html``;
  }
  void listGateways().then((g) => { gateways = g; if (alive() && st.loaded && g) draw(); }).catch(() => undefined);

  function setCount(): void {
    const title = $('#page-title');
    if (!title) return;
    title.querySelector('.count')?.remove();
    if (st.loaded && !st.status && !st.search && !st.pen && !st.next && st.items.length) title.insertAdjacentHTML('beforeend', ` <span class="count tn">${st.items.length}</span>`);
  }

  function draw(): void {
    setCount();
    if (st.failed) {
      results.innerHTML = (html`${errorState(st.failed)}${st.items.length ? html`<div class="list stale">${rowsTable(st.items)}${rowsList(st.items)}</div>` : ''}`).s;
      $('#retry', results)?.addEventListener('click', () => void load(true));
      return;
    }
    if (!st.loaded) { results.innerHTML = skeleton(7).s; return; }
    if (!st.items.length) {
      const filtered = st.search || st.status || st.pen;
      results.innerHTML = (filtered
        ? emptyState(t('a.herd.noMatch'), undefined, html`<button type="button" class="btn tonal small t-label-l" id="reset">${t('a.herd.reset')}</button>`, 'magnifying-glass')
        : emptyState(t('a.herd.empty'), t('a.ov.e.s3'), html`<button type="button" class="btn filled small has-icon t-label-l" id="empty-add" data-write>${raw(icon('plus', 20))}<span>${t('a.herd.add')}</span></button>`, 'cow')).s;
      $('#reset', results)?.addEventListener('click', () => { st.search = ''; st.status = ''; st.pen = ''; q.value = ''; clear.hidden = true; $<HTMLSelectElement>('#pen', el)!.value = ''; syncStatusUrl(); void load(true); });
      $('#empty-add', results)?.addEventListener('click', () => openAnimalForm(ctx, undefined, () => { void load(true, true); ctx.refreshChrome(); }));
      return;
    }
    const sorted = st.items.map((a, i) => ({ a, i })).sort((x, y) => ORDER[x.a.status] - ORDER[y.a.status] || x.i - y.i).map((x) => x.a); // trouble first
    results.innerHTML = (html`${staleNote()}<div class="w-only">${rowsTable(sorted)}</div><div class="c-only">${rowsList(sorted)}</div>${st.next ? html`<div class="more"><button type="button" class="btn tonal small t-label-l" id="more">${t('a.herd.more')}</button></div>` : ''}`).s;
    $('#more', results)?.addEventListener('click', () => void load(false));
  }

  async function load(reset: boolean, silent = false): Promise<void> {
    if (st.loading && !reset) return;
    const my = ++seq;
    st.loading = true;
    st.failed = null;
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
      st.items = reset ? r.data : st.items.concat(r.data.filter((n) => !st.items.some((o) => o.id === n.id)));
      st.next = r.next;
      st.loaded = true;
      lastHash = hashOf(st.items, st.next);
      if (!st.search && !st.status && !st.pen && !r.next) {
        counts = { all: st.items.length, danger: 0, warning: 0, offline: 0, ok: 0 };
        for (const a of st.items) counts[a.status]++;
        drawChips();
      }
      draw();
    } catch (e) {
      if (my !== seq || !alive()) return;
      st.failed = e;
      st.loaded = true;
      draw();
    } finally { if (my === seq) st.loading = false; }
  }

  let timer = 0;
  q.addEventListener('input', () => { clear.hidden = !q.value; window.clearTimeout(timer); timer = window.setTimeout(() => { st.search = q.value.trim(); void load(true); }, 300); });
  clear.addEventListener('click', () => { q.value = ''; clear.hidden = true; st.search = ''; void load(true); q.focus(); });
  $<HTMLSelectElement>('#pen', el)!.addEventListener('change', (e) => { st.pen = (e.target as HTMLSelectElement).value; void load(true); });
  const add = () => openAnimalForm(ctx, undefined, () => { void load(true, true); ctx.refreshChrome(); });
  $('#add')!.addEventListener('click', add);
  $('#fab-add', el)!.addEventListener('click', add);
  void load(true);

  // background refresh every 5 seconds without losing focus or the search; not while a load runs, not past page 1, never overlapping
  const stopPolling = startPolling(async () => {
    if (!alive() || st.loading || st.search || paged) return;
    const mySeq = seq;
    try {
      const p = new URLSearchParams({ limit: '50' });
      if (st.status) p.set('status', st.status);
      if (st.pen) p.set('penId', st.pen);
      const r = await request<AnimalDto[]>('GET', `/animals?${p}`);
      if (!alive() || st.search || st.loading || paged || mySeq !== seq) return;
      const h = hashOf(r.data, r.next);
      if (h === lastHash && !st.failed) return;
      lastHash = h;
      st.failed = null;
      st.items = r.data;
      st.next = r.next;
      st.loaded = true;
      if (!st.status && !st.pen && !r.next) { counts = { all: st.items.length, danger: 0, warning: 0, offline: 0, ok: 0 }; for (const a of st.items) counts[a.status]++; drawChips(); }
      draw();
    } catch { /* the shell banner reports the network state */ }
  }, 5000);

  return () => { window.clearTimeout(timer); stopPolling(); stopGuard(); seq++; };
};
