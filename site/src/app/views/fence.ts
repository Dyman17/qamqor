import { $, $$, html, raw, setHtml } from '../../dom';
import { getLang, t } from '../../i18n';
import { setLeaveGuard } from '../../router';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { ApiError, del, get, net, onNet, patch, post, type AnimalDto, type PenDetailDto, type PenDto } from '../api';
import { confirmDialog, emptyState, errText, errorState, skeleton, speciesName, toast } from '../common';
import { loadHerd } from '../paging';
import { formModal } from '../forms';
import { createFenceMap, type Vertex } from '../fence-map';
import { webgl2Available } from '../webgl';
import { cssVar } from '../map-shared';

const NEW_ID = '__new__';
/** The collar limits (server/src/geofences/collar-fit.ts): at most 64 points and a box of at most 1 degree per axis. The server's `collarFit` is the verdict; this is the warning while drawing. */
const COLLAR_MAX_POINTS = 64;
const COLLAR_MAX_SPAN_DEG = 1;
/** crypto.randomUUID needs a secure context; the fallback builds a v4 id from getRandomValues. */
const uuid = (): string => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
const draftFits = (pts: [number, number][]): boolean => {
  if (pts.length > COLLAR_MAX_POINTS) return false;
  const lngs = pts.map((p) => p[0]), lats = pts.map((p) => p[1]);
  return Math.max(...lngs) - Math.min(...lngs) <= COLLAR_MAX_SPAN_DEG && Math.max(...lats) - Math.min(...lats) <= COLLAR_MAX_SPAN_DEG;
};

export const mount: AppView['mount'] = (el, ctx) => {
  const canEdit = ctx.isOwner || ctx.farm.workerCanEditBoundaries;
  ctx.setTitle(t('a.fence.title'));
  ctx.setBar(false);
  el.classList.add('fence-page');
  const cabEl = el.closest('.cab'); // class hook for browsers without :has()
  cabEl?.classList.add('cab--fence');
  setHtml(el, html`
    <div class="fe-wrap">
      <aside class="fe-side" aria-label="${t('a.fence.list')}">
        <header class="bar fe-bar"><h1 class="title t-title-l" id="fence-list-title" tabindex="-1">${t('a.fence.title')}</h1>${canEdit ? html`<div class="acts"><button type="button" class="btn filled small has-icon t-label-l w-only" id="fence-new" data-fence-new>${raw(icon('plus', 20))}<span>${t('a.fence.new')}</span></button></div>` : ''}</header>
        <div class="fe-scroll">
          <div class="banner compact t-body-m" id="fence-offline" role="status" hidden>${raw(icon('cloud-slash', 24))}<span>${t('a.fence.offline')}</span></div>
          ${!canEdit ? html`<div class="banner compact t-body-m" id="fence-readonly">${raw(icon('lock-simple', 24))}<span>${t('a.fence.readonly')}</span></div>` : ''}
          <div id="fence-zones">${skeleton(4)}</div>
        </div>
      </aside>
      <div class="fe-stage" role="region" aria-label="${t('a.fence.map')}">
        <div class="fence-map" id="fence-map"></div>
        <p class="empty t-body-l fe-state" id="fence-map-loading" role="status">${t('a.map.loading')}</p>
        <div class="fe-state fe-error" id="fence-map-error" hidden><div class="banner compact danger t-body-m" role="alert">${raw(icon('warning-circle', 24, '', 'fill'))}<span id="fence-map-error-text">${t('a.fence.mapError')}</span><button class="btn text small t-label-l" type="button" id="fence-map-retry">${t('a.state.retry')}</button></div></div>
        <div class="map-ctl" id="fence-tools" hidden>
          <div class="zoom" role="group" aria-label="${t('a.fence.map')}">
            <button type="button" class="icon-btn" data-map-tool="in" aria-label="${t('a.map.zoomIn')}" title="${t('a.map.zoomIn')}">${raw(icon('plus', 24))}</button>
            <button type="button" class="icon-btn" data-map-tool="out" aria-label="${t('a.map.zoomOut')}" title="${t('a.map.zoomOut')}">${raw(icon('minus', 24))}</button>
          </div>
          <button type="button" class="fab-map" data-map-tool="fit" aria-label="${t('a.fence.fit')}" title="${t('a.fence.fit')}">${raw(icon('corners-out', 24))}</button>
          <button type="button" class="fab-map only-wide" data-map-tool="locate" aria-label="${t('a.map.locate')}" title="${t('a.map.locate')}">${raw(icon('crosshair-simple', 24))}</button>
        </div>
        <p class="fe-attr t-label-m">${t('a.map.attr')}</p>
      </div>
      <div class="edit-bar fence-edit" id="fence-edit" role="group" aria-label="${t('a.fence.edit')}" hidden>
        <div class="grow"><p class="t-title-m" id="fence-edit-name"></p><p id="fence-keys" class="t-body-m c-variant keys">${t('a.fence.keys')}</p><p id="fence-minimum" class="t-body-m c-variant keys">${t('a.fence.minimum')}</p><p id="fence-fit-warn" class="t-body-m c-warning keys" role="status" hidden>${t('a.fence.fitWarn')}</p><p id="fence-save-error" class="field-error t-body-m" role="alert" hidden></p></div>
        <div class="acts"><button class="btn text small t-label-l" id="fence-discard" type="button">${t('a.fence.discard')}</button><button class="btn filled small t-label-l" id="fence-save" type="button">${t('a.fence.saveButton')}</button></div>
      </div>
    </div>
    ${canEdit ? html`<button type="button" class="fab t-label-l" id="fence-fab" data-fence-new>${raw(icon('plus', 24))}<span>${t('a.fence.new')}</span></button>` : ''}
    <p class="sr-only" id="fence-status" role="status"></p>`);

  const list = $('#fence-zones', el)!;
  const edit = $('#fence-edit', el)!;
  const save = $<HTMLButtonElement>('#fence-save', el)!;
  const discard = $<HTMLButtonElement>('#fence-discard', el)!;
  const saveError = $('#fence-save-error', el)!;
  const addButtons = $$<HTMLButtonElement>('[data-fence-new]', el);
  let zones: PenDto[] = [];
  let selected: string | undefined;
  let draft: Vertex[] | null = null;
  let loaded = false;
  let ready = false;
  let busy = false;
  let confirming = false;
  let modalOpen = false; // one form dialog at a time (a double click on "New pen" / "Rename" must not stack two)
  let editToken: string | undefined; // version of the pen being edited, sent back with every PATCH
  let saveOp: string | null = null; // operationId of the current save attempt: reused on a retry, dropped when the draft or the base changes
  let openedNew = false;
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
    for (const b of addButtons) b.disabled = !editingAllowed() || !!draft || !ready;
    for (const b of $$<HTMLButtonElement>('[data-fence-write]', list)) {
      b.disabled = !editingAllowed() || !!draft || (b.dataset.fenceWrite === 'edit' && !ready);
    }
    save.disabled = !editingAllowed() || !dirty;
    discard.disabled = busy;
    map?.enableHandles(editingAllowed());
  }

  function drawList(): void {
    setHtml(list, zones.length ? html`<div class="list fence-zones">${zones.map((z) => {
      const area = Number.isFinite(z.areaHa) ? new Intl.NumberFormat(getLang() === 'en' ? 'en' : 'ru', { maximumFractionDigits: 2 }).format(z.areaHa) : null;
      const color = /^#[\da-f]{6}$/i.test(z.color) ? z.color : 'var(--fence)';
      const isNew = z.id === NEW_ID;
      const sub = [area == null ? '' : t('a.fence.area', { n: area }), z.animalsCount == null ? '' : t('a.fence.animals', { n: z.animalsCount })].filter(Boolean).join(' · ');
      return html`<div class="row fence-zone ${canEdit && !isNew ? 'row--acts ' : ''}${z.id === selected ? 'sel' : ''}"><span class="lead" style="color:${color}">${raw(icon('polygon', 24))}</span><span class="main"><button class="fence-zone-name t-body-l w-500" type="button" data-zone="${z.id}" aria-pressed="${z.id === selected}" aria-disabled="${!!draft}">${z.name}</button>${sub && !isNew ? html`<span class="t-body-m c-variant">${sub}</span>` : ''}</span>${canEdit && !isNew ? html`<span class="acts">
          <button class="btn tonal small has-icon t-label-l" type="button" data-fence-write="edit">${raw(icon('pencil-simple', 20))}<span>${t('a.fence.edit')}</span></button>
          <button class="btn text small t-label-l" type="button" data-fence-write="rename">${t('a.fence.rename')}</button>
          ${ctx.isOwner ? html`<button class="btn text danger small t-label-l" type="button" data-fence-write="delete">${t('a.fence.delete')}</button>` : ''}
        </span>` : ''}</div>`;
    })}</div>` : emptyState(t('a.fence.empty'), t(canEdit ? 'a.fence.emptyHint' : 'a.fence.emptyOwner'), canEdit ? html`<button type="button" class="btn filled small has-icon t-label-l" data-fence-new id="fence-empty-new">${raw(icon('plus', 20))}<span>${t('a.fence.new')}</span></button>` : undefined, 'polygon'));
    for (const b of $$<HTMLButtonElement>('[data-fence-new]', list)) b.addEventListener('click', () => void startNew());
    syncControls();
  }

  function select(id: string): void {
    if (draft || selected === id) return;
    selected = id;
    for (const button of $$('[data-zone]', list)) button.setAttribute('aria-pressed', String(button.dataset.zone === id));
    map?.update(zones, selected, draft, true);
  }

  /** The current server version of a pen (shape, name, colour, `editToken`): read before an edit so a change by someone else is noticed on save. */
  async function readDetail(z: PenDto): Promise<PenDetailDto | null> {
    busy = true; syncControls();
    try {
      const d = await get<PenDetailDto>(zonePath(z), { signal: abort.signal });
      if (disposed) return null;
      zones = zones.map((p) => p.id === z.id ? { ...p, ...d } : p);
      return d;
    } catch (e) {
      if (!disposed) toast(errText(e));
      return null;
    } finally {
      busy = false;
      if (!disposed) syncControls();
    }
  }

  async function begin(z0: PenDto): Promise<void> {
    if (!editingAllowed() || draft || !ready) return;
    const d = await readDetail(z0);
    if (!d || disposed || draft) return;
    const z = zones.find((p) => p.id === z0.id) ?? z0;
    editToken = d.editToken;
    saveOp = null;
    const ring = z.polygon.coordinates[0];
    if (!ring || ring.length < 4) return;
    selected = z.id;
    draft = ring.slice(0, -1).map(([lng, lat]) => [lng, lat]);
    showFit();
    edit.hidden = false;
    $('#fence-edit-name', el)!.textContent = z.name;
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
    saveOp = null; // another shape is another save
    showFit();
    syncControls();
  }

  /** Warns while drawing when the shape will not fit a LoRa collar (the server judges the saved shape: `collarFit`). */
  function showFit(): void {
    $('#fence-fit-warn', el)!.hidden = !draft || draftFits(draft);
  }

  const askDiscard = () => confirmDialog({ title: t('a.fence.discard'), text: t('a.fence.discardText'), confirmLabel: t('a.fence.discard') });

  function finish(): void {
    if (selected === NEW_ID) { zones = zones.filter((p) => p.id !== NEW_ID); selected = undefined; }
    draft = null;
    editToken = undefined; saveOp = null;
    setDirty(false);
    edit.hidden = true;
    showFit();
    saveError.hidden = true;
    setLeaveGuard(null);
    drawList();
    map?.update(zones, selected, null);
    const row = $$('[data-zone]', list).find((b) => b.dataset.zone === selected);
    const button = $<HTMLButtonElement>('[data-fence-write="edit"]', row?.closest<HTMLElement>('.fence-zone') ?? undefined);
    (button && !button.disabled ? button : row)?.focus();
  }

  async function confirmEdit(commit: boolean): Promise<void> {
    const z = activeZone();
    if (!draft || !z || busy || confirming || (commit && (!dirty || !editingAllowed()))) return;
    confirming = true;
    const isNew = z.id === NEW_ID;
    const confirmed = await (commit
      ? isNew ? true : confirmDialog({ title: t('a.fence.save'), text: z.animalsCount ? t('a.fence.saveAnimals', { n: z.animalsCount }) : t('a.fence.saveText'), confirmLabel: t('a.fence.saveButton') })
      : askDiscard());
    confirming = false;
    if (!confirmed || disposed || !draft) return;
    if (!commit) { finish(); return; }
    if (!editingAllowed()) return;

    busy = true;
    saveError.hidden = true;
    syncControls();
    const polygon = { type: 'Polygon', coordinates: [[...draft, draft[0]]] };
    // one id per save attempt: a retry after a lost answer is the same operation, so the server never makes a second pen
    const operationId = (saveOp ??= uuid());
    try {
      const updated = isNew
        ? await post<PenDetailDto>('/geofences', { name: z.name, color: z.color, polygon, operationId, ...(newAnimalIds.length ? { animalIds: newAnimalIds } : {}) })
        : await patch<PenDetailDto>(zonePath(z), { polygon, editToken, operationId });
      if (!disposed) {
        zones = zones.map((p) => p.id === z.id ? updated : p);
        if (isNew) selected = updated.id;
        busy = false;
        finish();
        // the server says whether the saved shape fits a LoRa collar; a plain "saved" would hide that it will not reach the collar
        const noFit = updated.collarFit ? !updated.collarFit.fits : false;
        const msg = noFit ? t('a.fence.savedNoFit') : t('a.fence.saved');
        $('#fence-status', el)!.textContent = msg;
        toast(msg);
      }
    } catch (e) {
      if (disposed) return;
      if (e instanceof ApiError && e.status === 409 && e.reason === 'EDIT_CONFLICT') {
        // someone else changed the pen: take their current version as the new base (the drawing stays in the editor) and let the user decide
        const cur = e.current as PenDetailDto | undefined;
        if (cur && typeof cur.id === 'string' && cur.id === z.id) { zones = zones.map((p) => p.id === z.id ? { ...p, ...cur } : p); editToken = cur.editToken; }
        saveOp = null;
        saveError.textContent = t('a.fence.conflict');
      } else if (e instanceof ApiError && e.network) {
        // the answer was lost: the save may have gone through; saving again is safe (same operation id)
        saveError.textContent = t('a.fence.maybeSaved');
      } else saveError.textContent = errText(e);
      saveError.hidden = false;
      saveError.tabIndex = -1;
      saveError.focus();
    } finally {
      busy = false;
      if (!disposed) syncControls();
    }
  }

  let newAnimalIds: string[] = [];
  /** A new zone starts from a small square in the middle of the map; its corners are then moved like those of any zone. */
  async function startNew(): Promise<void> {
    if (!canEdit || !editingAllowed() || draft || !ready || modalOpen) return;
    modalOpen = true;
    let animals: AnimalDto[] = [];
    try { animals = await loadHerd(); } catch { /* the zone can still be created without the list */ }
    if (disposed) return;
    formModal({
      onClose: () => { modalOpen = false; },
      title: t('a.map.penTitle'), submitLabel: t('a.cn.next'),
      body: html`
        <div class="field"><label for="pen-name">${t('a.map.penName')}</label><input class="input" id="pen-name" name="name" required maxlength="120" placeholder="${t('a.map.penNamePh')}" autocomplete="off"></div>
        <div class="field"><label for="pen-color">${t('a.map.penColor')}</label><input type="color" class="color-input" id="pen-color" name="color" value="${cssVar('--fence')}"></div>
        ${animals.length ? html`<div class="field"><span class="fl t-label-l">${t('a.map.penAnimals')}</span><div class="pen-animals">${animals.map((a) => html`<label class="check"><input type="checkbox" name="animalId" value="${a.id}"><span><strong>${a.name}</strong> · ${t('a.map.penAnimalTag', { tag: a.tag })} (${speciesName(a.species)})</span></label>`)}</div></div>` : ''}`,
      async onSubmit(form) {
        if (net.offline) return t('a.fence.offline');
        const name = String((form.elements.namedItem('name') as HTMLInputElement).value).trim();
        if (!name) return t('a.err.required');
        const color = (form.elements.namedItem('color') as HTMLInputElement).value || cssVar('--fence');
        newAnimalIds = Array.from(form.querySelectorAll<HTMLInputElement>('input[name="animalId"]:checked')).map((cb) => cb.value);
        const [lng, lat] = map?.center() ?? [51.15, 43.65];
        const dLat = 60 / 111320, dLng = 60 / (111320 * Math.cos((lat * Math.PI) / 180));
        const square: Vertex[] = [[lng - dLng, lat + dLat], [lng + dLng, lat + dLat], [lng + dLng, lat - dLat], [lng - dLng, lat - dLat]];
        const temp: PenDto = { id: NEW_ID, farmId: '', name, color, polygon: { type: 'Polygon', coordinates: [[...square, square[0]]] }, animalsCount: newAnimalIds.length, areaHa: NaN };
        zones = [...zones.filter((p) => p.id !== NEW_ID), temp];
        selected = NEW_ID;
        draft = square;
        editToken = undefined; saveOp = null;
        showFit();
        edit.hidden = false;
        $('#fence-edit-name', el)!.textContent = name;
        setDirty(true);
        drawList();
        map?.update(zones, selected, draft, true);
        map?.focusVertex(0);
        setLeaveGuard(async () => !busy && (!dirty || await askDiscard()));
      },
    });
  }

  async function rename(z0: PenDto): Promise<void> {
    if (modalOpen) return;
    modalOpen = true;
    const d = await readDetail(z0);
    if (!d || disposed) { modalOpen = false; return; }
    const z = zones.find((p) => p.id === z0.id) ?? z0;
    let token = d.editToken;
    formModal({
      onClose: () => { modalOpen = false; },
      title: t('a.fence.rename'), submitLabel: t('a.fence.saveButton'),
      body: html`
        <div class="field"><label for="fence-name">${t('a.map.penName')}</label><input class="input" id="fence-name" name="name" required maxlength="120" value="${z.name}"></div>
        <div class="field"><label for="fence-color">${t('a.map.penColor')}</label><input id="fence-color" name="color" type="color" value="${/^#[\da-f]{6}$/i.test(z.color) ? z.color : cssVar('--ok')}"></div>`,
      async onSubmit(form) {
        if (net.offline) return t('a.fence.offline');
        const values = new FormData(form);
        const name = String(values.get('name')).trim();
        if (!name) return t('a.err.required');
        let updated: PenDetailDto;
        try {
          updated = await patch<PenDetailDto>(zonePath(z), { name, color: values.get('color'), editToken: token });
        } catch (er) {
          if (er instanceof ApiError && er.status === 409 && er.reason === 'EDIT_CONFLICT') {
            const cur = er.current as PenDetailDto | undefined;
            if (cur && cur.id === z.id) { token = cur.editToken; zones = zones.map((p) => p.id === z.id ? { ...p, ...cur } : p); if (!disposed) updateZones(); }
            return t('a.fence.conflict');
          }
          throw er;
        }
        if (!disposed) {
          zones = zones.map((p) => p.id === z.id ? updated : p);
          updateZones();
          window.requestAnimationFrame(() => {
            if (!disposed) $$('[data-zone]', list).find((button) => button.dataset.zone === z.id)
              ?.closest('.fence-zone')?.querySelector<HTMLButtonElement>('[data-fence-write="rename"]')?.focus();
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
    else if (editingAllowed() && button.dataset.fenceWrite === 'edit') void begin(z);
    else if (editingAllowed() && button.dataset.fenceWrite === 'rename') void rename(z);
    else if (editingAllowed() && button.dataset.fenceWrite === 'delete') void remove(z);
  });
  for (const b of addButtons) b.addEventListener('click', () => void startNew());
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
    if (ready && ctx.query.get('new') === '1' && !openedNew) { openedNew = true; if (canEdit && loaded) void startNew(); }
    $('#fence-map-loading', el)!.hidden = state !== 'loading';
    $('#fence-map-error', el)!.hidden = state !== 'error';
    if (state === 'error' && !webgl2Available()) {
      $('#fence-map-error-text', el)!.textContent = t('a.map.noGl');
      $('#fence-map-retry', el)!.hidden = true; // retrying cannot help without WebGL
    }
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
      else if (ready && ctx.query.get('new') === '1' && !openedNew) { openedNew = true; void startNew(); }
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
    el.classList.remove('fence-page');
    cabEl?.classList.remove('cab--fence');
    ctx.setBar(true);
    map?.destroy();
  };
};
