import { $, $$, html, raw, setHtml } from '../../dom';
import { getLang, t } from '../../i18n';
import { setLeaveGuard } from '../../router';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { del, get, net, onNet, patch, type PenDto } from '../api';
import { confirmDialog, emptyState, errText, errorState, skeleton, toast } from '../common';
import { formModal } from '../forms';
import { createFenceMap, type Vertex } from '../fence-map';
import { cssVar } from '../map-shared';

export const mount: AppView['mount'] = (el, ctx) => {
  const canEdit = ctx.isOwner || ctx.farm.workerCanEditBoundaries;
  const addHref = '/app/map?draw=1&from=fence';
  ctx.setTitle(t('a.fence.title'));
  ctx.setActions(canEdit ? html`<a class="btn btn-primary btn-sm" id="fence-new" href="${addHref}">${raw(icon('plus', 20))}${t('a.fence.new')}</a>` : '');
  setHtml(el, html`
    <p class="fence-notice" id="fence-offline" role="status" hidden>${t('a.fence.offline')}</p>
    ${!canEdit ? html`<p class="fence-notice" id="fence-readonly">${t('a.fence.readonly')}</p>` : ''}
    <div class="fence-layout">
      <section class="fence-map-panel" aria-label="${t('a.fence.map')}">
        <div class="fence-map-frame">
          <div class="fence-map" id="fence-map"></div>
          <p class="fence-map-state" id="fence-map-loading" role="status">${t('a.map.loading')}</p>
          <div class="fence-map-state" id="fence-map-error" hidden><p role="alert">${t('a.fence.mapError')}</p><button class="btn btn-secondary btn-sm" type="button" id="fence-map-retry">${t('a.state.retry')}</button></div>
          <div class="fence-tools" id="fence-tools" hidden>
            ${([['plus', 'a.map.zoomIn', 'in'], ['minus', 'a.map.zoomOut', 'out'], ['corners-out', 'a.fence.fit', 'fit'], ['crosshair-simple', 'a.map.locate', 'locate']] as const).map(([glyph, label, action]) => html`<button class="icon-btn" type="button" data-map-tool="${action}" aria-label="${t(label)}">${raw(icon(glyph, 22))}</button>`)}
          </div>
        </div>
        <p class="fence-attribution caption muted">${t('a.map.attr')}</p>
      </section>
      <section class="panel-block fence-list" aria-labelledby="fence-list-title">
        <h2 class="title-2" id="fence-list-title" tabindex="-1">${t('a.fence.list')}</h2>
        <div id="fence-zones">${skeleton(4)}</div>
      </section>
    </div>
    <div class="fence-edit panel-block" id="fence-edit" hidden>
      <p id="fence-keys" class="caption muted">${t('a.fence.keys')}</p>
      <p id="fence-minimum" class="caption muted">${t('a.fence.minimum')}</p>
      <p id="fence-save-error" class="field-error" role="alert" hidden></p>
      <div class="row-actions">
        <button class="btn btn-primary btn-sm" id="fence-save" type="button">${t('a.fence.saveButton')}</button>
        <button class="btn btn-secondary btn-sm" id="fence-discard" type="button">${t('cancel')}</button>
      </div>
    </div>
    <p class="sr-only" id="fence-status" role="status"></p>`);

  const list = $('#fence-zones', el)!;
  const edit = $('#fence-edit', el)!;
  const save = $<HTMLButtonElement>('#fence-save', el)!;
  const discard = $<HTMLButtonElement>('#fence-discard', el)!;
  const saveError = $('#fence-save-error', el)!;
  const add = $<HTMLAnchorElement>('#fence-new');
  let zones: PenDto[] = [];
  let selected: string | undefined;
  let draft: Vertex[] | null = null;
  let loaded = false;
  let ready = false;
  let busy = false;
  let confirming = false;
  let dirty = false;
  let disposed = false;
  let map: ReturnType<typeof createFenceMap> | undefined;
  const abort = new AbortController();
  const activeZone = () => zones.find((z) => z.id === selected);
  const zonePath = (z: PenDto) => `/geofences/${encodeURIComponent(z.id)}`;
  const editingAllowed = () => canEdit && !busy && !net.offline;

  function warnBeforeUnload(event: BeforeUnloadEvent): void {
    event.preventDefault();
    event.returnValue = true;
  }

  function setDirty(value: boolean): void {
    if (dirty === value) return;
    dirty = value;
    if (dirty) window.addEventListener('beforeunload', warnBeforeUnload);
    else window.removeEventListener('beforeunload', warnBeforeUnload);
  }

  function syncControls(): void {
    $('#fence-offline', el)!.hidden = !net.offline;
    if (add) {
      add.setAttribute('aria-disabled', String(net.offline));
      if (net.offline) add.removeAttribute('href'); else add.href = addHref;
    }
    for (const b of $$<HTMLButtonElement>('[data-fence-write]', list)) {
      b.disabled = !editingAllowed() || !!draft || (b.dataset.fenceWrite === 'edit' && !ready);
    }
    save.disabled = !editingAllowed() || !dirty;
    discard.disabled = busy;
    map?.enableHandles(editingAllowed());
  }

  function drawList(): void {
    setHtml(list, zones.length ? html`<ul class="fence-zones">${zones.map((z) => {
      const color = /^#[\da-f]{6}$/i.test(z.color) ? z.color : 'var(--ok)';
      const area = Number.isFinite(z.areaHa) ? new Intl.NumberFormat(getLang(), { maximumFractionDigits: 2 }).format(z.areaHa) : null;
      return html`<li class="fence-zone" style="border-inline-start-color:${color}">
        <button class="fence-zone-name" type="button" data-zone="${z.id}" aria-pressed="${z.id === selected}" aria-disabled="${!!draft}">${z.name}${raw(icon('crosshair-simple', 18))}</button>
        ${area != null || z.animalsCount != null ? html`<p class="caption muted">${[area == null ? '' : t('a.fence.area', { n: area }), z.animalsCount == null ? '' : t('a.fence.animals', { n: z.animalsCount })].filter(Boolean).join(' · ')}</p>` : ''}
        ${canEdit ? html`<div class="row-actions">
          <button class="btn btn-secondary btn-sm" type="button" data-fence-write="edit">${t('a.fence.edit')}</button>
          <button class="icon-btn" type="button" data-fence-write="rename" aria-label="${t('a.fence.rename')}" title="${t('a.fence.rename')}">${raw(icon('pencil-simple', 20))}</button>
          ${ctx.isOwner ? html`<button class="icon-btn" type="button" data-fence-write="delete" aria-label="${t('a.fence.delete')}" title="${t('a.fence.delete')}">${raw(icon('trash', 20))}</button>` : ''}
        </div>` : ''}
      </li>`;
    })}</ul>` : emptyState(t('a.fence.empty'), t(canEdit ? 'a.fence.emptyHint' : 'a.fence.emptyOwner')));
    syncControls();
  }

  function select(id: string): void {
    if (draft || selected === id) return;
    selected = id;
    for (const button of $$('[data-zone]', list)) button.setAttribute('aria-pressed', String(button.dataset.zone === id));
    map?.update(zones, selected, draft, true);
  }

  function begin(z: PenDto): void {
    if (!editingAllowed() || draft || !ready) return;
    const ring = z.polygon.coordinates[0];
    if (!ring || ring.length < 4) return;
    selected = z.id;
    draft = ring.slice(0, -1).map(([lng, lat]) => [lng, lat]);
    edit.hidden = false;
    drawList();
    map?.update(zones, selected, draft, true);
    map?.focusVertex(0);
    setLeaveGuard(async () => !busy && (!dirty || await askDiscard()));
  }

  function change(points: Vertex[]): void {
    draft = points;
    const ring = activeZone()?.polygon.coordinates[0];
    setDirty(!ring || ring.length !== points.length + 1 || points.some(([lng, lat], i) => lng !== ring[i][0] || lat !== ring[i][1]));
    saveError.hidden = true;
    syncControls();
  }

  const askDiscard = () => confirmDialog({ title: t('a.fence.discard'), text: t('a.fence.discardText'), confirmLabel: t('a.fence.discard') });

  function finish(): void {
    draft = null;
    setDirty(false);
    edit.hidden = true;
    saveError.hidden = true;
    setLeaveGuard(null);
    drawList();
    map?.update(zones, selected, null);
    const row = $$('[data-zone]', list).find((b) => b.dataset.zone === selected);
    const button = $<HTMLButtonElement>('[data-fence-write="edit"]', row?.parentElement ?? undefined);
    (button && !button.disabled ? button : row)?.focus();
  }

  async function confirmEdit(commit: boolean): Promise<void> {
    const z = activeZone();
    if (!draft || !z || busy || confirming || (commit && (!dirty || !editingAllowed()))) return;
    confirming = true;
    const confirmed = await (commit
      ? confirmDialog({ title: t('a.fence.save'), text: z.animalsCount ? t('a.fence.saveAnimals', { n: z.animalsCount }) : t('a.fence.saveText'), confirmLabel: t('a.fence.saveButton') })
      : askDiscard());
    confirming = false;
    if (!confirmed || disposed || !draft) return;
    if (!commit) { finish(); return; }
    if (!editingAllowed()) return;

    busy = true;
    saveError.hidden = true;
    syncControls();
    const polygon = { type: 'Polygon', coordinates: [[...draft, draft[0]]] };
    try {
      const updated = await patch<PenDto>(zonePath(z), { polygon });
      if (!disposed) {
        zones = zones.map((p) => p.id === z.id ? updated : p);
        busy = false;
        finish();
        $('#fence-status', el)!.textContent = t('a.fence.saved');
        toast(t('a.fence.saved'));
      }
    } catch (e) {
      if (disposed) return;
      saveError.textContent = errText(e);
      saveError.hidden = false;
      saveError.tabIndex = -1;
      saveError.focus();
    } finally {
      busy = false;
      if (!disposed) syncControls();
    }
  }

  function rename(z: PenDto): void {
    formModal({
      title: t('a.fence.rename'), submitLabel: t('a.fence.saveButton'),
      body: html`
        <div class="field"><label for="fence-name">${t('a.map.penName')}</label><input class="input" id="fence-name" name="name" required maxlength="120" value="${z.name}"></div>
        <div class="field"><label for="fence-color">${t('a.map.penColor')}</label><input id="fence-color" name="color" type="color" value="${/^#[\da-f]{6}$/i.test(z.color) ? z.color : cssVar('--ok')}"></div>`,
      async onSubmit(form) {
        if (net.offline) return t('a.fence.offline');
        const values = new FormData(form);
        const name = String(values.get('name')).trim();
        if (!name) return t('a.err.required');
        const updated = await patch<PenDto>(zonePath(z), { name, color: values.get('color') });
        if (!disposed) {
          zones = zones.map((p) => p.id === z.id ? updated : p);
          updateZones();
          window.requestAnimationFrame(() => {
            if (!disposed) $$('[data-zone]', list).find((button) => button.dataset.zone === z.id)
              ?.closest('li')?.querySelector<HTMLButtonElement>('[data-fence-write="rename"]')?.focus();
          });
          toast(t('a.fence.saved'));
        }
      },
    });
  }

  async function remove(z: PenDto): Promise<void> {
    if (!ctx.isOwner || !await confirmDialog({ title: t('a.fence.delete'), text: t('a.fence.deleteText', { name: z.name }), confirmLabel: t('a.fence.delete'), danger: true })) return;
    if (disposed || !editingAllowed()) return;
    busy = true;
    syncControls();
    try {
      await del(zonePath(z));
      if (disposed) return;
      zones = zones.filter((p) => p.id !== z.id);
      if (selected === z.id) selected = undefined;
      updateZones(true);
      $('#fence-list-title', el)?.focus();
    } catch (e) {
      if (!disposed) toast(errText(e));
    } finally {
      busy = false;
      if (!disposed) syncControls();
    }
  }

  list.addEventListener('click', (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (button?.id === 'fence-retry') { void load(); return; }
    const id = button?.closest('.fence-zone')?.querySelector<HTMLElement>('[data-zone]')?.dataset.zone;
    const z = zones.find((p) => p.id === id);
    if (!button || !z || draft) return;
    if (button.dataset.zone) select(z.id);
    else if (editingAllowed() && button.dataset.fenceWrite === 'edit') begin(z);
    else if (editingAllowed() && button.dataset.fenceWrite === 'rename') rename(z);
    else if (editingAllowed() && button.dataset.fenceWrite === 'delete') void remove(z);
  });
  save.addEventListener('click', () => void confirmEdit(true));
  discard.addEventListener('click', () => void confirmEdit(false));
  $('#fence-map-retry', el)!.addEventListener('click', initMap);
  $$('[data-map-tool]', el).forEach((button) => button.addEventListener('click', () => map?.tool(button.dataset.mapTool!)));

  function updateZones(fit = false): void {
    drawList();
    map?.update(zones, selected, draft, fit);
  }

  function showMapState(state: 'loading' | 'ready' | 'error'): void {
    ready = state === 'ready';
    $('#fence-map-loading', el)!.hidden = state !== 'loading';
    $('#fence-map-error', el)!.hidden = state !== 'error';
    $('#fence-tools', el)!.hidden = !ready;
    syncControls();
  }

  function initMap(): void {
    map?.destroy();
    showMapState('loading');
    map = createFenceMap($('#fence-map', el)!, {
      select, change, confirm: confirmEdit, state: showMapState,
      announce: (message) => { $('#fence-status', el)!.textContent = message; },
    });
    map.update(zones, selected, draft, true);
    syncControls();
  }

  async function load(): Promise<void> {
    setHtml(list, skeleton(4));
    try {
      zones = await get<PenDto[]>('/geofences', { signal: abort.signal });
      if (disposed) return;
      loaded = true;
      updateZones(true);
      if (!map) initMap();
    } catch (e) {
      if (!disposed) {
        setHtml(list, errorState(e, 'fence-retry'));
        if (!map) $('#fence-map-loading', el)!.hidden = true;
      }
    }
  }

  const stopNet = onNet(() => {
    syncControls();
    if (!net.offline && !loaded && $('#fence-retry', el)) void load();
  });
  syncControls();
  void load();
  return () => {
    disposed = true;
    setDirty(false);
    if (draft) setLeaveGuard(null);
    abort.abort();
    stopNet();
    map?.destroy();
  };
};
