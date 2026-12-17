import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editorStatus, edgeLabel, coordError } from './status.ts';
import { animalsOutside } from './outside.ts';
import { createEditor, addPoint, type EditorState } from './editor.ts';
import { createT } from '../i18n/translate.ts';
import type { Pt } from './geometry.ts';

const ru = createT('ru');
const kk = createT('kk');
const ed = (pts: Pt[], existing = false): EditorState => createEditor(pts, existing);
const SQ: Pt[] = [[51.6, 43.9], [51.61, 43.9], [51.61, 43.91], [51.6, 43.91]];

test('status: 0, 1-2, normal, 64 points', () => {
  assert.deepEqual([editorStatus(ed([]), ru).title, editorStatus(ed([]), ru).blocks], ['Наведите прицел на первый угол загона', true]);
  const two = editorStatus(ed([SQ[0], SQ[1]]), ru);
  assert.deepEqual([two.title, two.sub, two.blocks, two.tone], ['Точек: 2', 'Нужно не меньше 3, чтобы продолжить.', true, 'neutral']);
  const ok = editorStatus(ed(SQ), ru);
  // no figures given: the plain counter without the limit and no hint (the dashed line is explained with the first point only)
  assert.deepEqual([ok.title, ok.sub, ok.blocks], ['Точек: 4', '', false]);
  const meas = editorStatus(ed(SQ), ru, { area: '85,2\u00A0га', side: '84\u00A0м' });
  assert.deepEqual([meas.title, meas.sub], ['Точек: 4 · 85,2\u00A0га', 'Следующая сторона: 84\u00A0м']);
  assert.equal(editorStatus(ed([SQ[0]]), ru).sub, 'Нужно не меньше 3. Пунктир показывает, куда встанет новая точка.');
  const near: Pt[] = Array.from({ length: 58 }, (_, i) => [51.6 + 0.01 * Math.cos((i / 58) * 2 * Math.PI), 43.9 + 0.01 * Math.sin((i / 58) * 2 * Math.PI)] as Pt);
  assert.equal(editorStatus(ed(near), ru, { area: '85,2\u00A0га', side: '84\u00A0м' }).title, 'Точек: 58 из 64');
  const circle: Pt[] = Array.from({ length: 64 }, (_, i) => [51.6 + 0.01 * Math.cos((i / 64) * 2 * Math.PI), 43.9 + 0.01 * Math.sin((i / 64) * 2 * Math.PI)] as Pt);
  const max = editorStatus(ed(circle), ru);
  assert.deepEqual([max.title, max.blocks], ['Точек: 64 из 64', false]);
  assert.match(max.sub, /удалите другую/);
});

test('status: a self-crossing border names both sides and lists the red points and edges', () => {
  const bow: Pt[] = [[51.6, 43.9], [51.61, 43.91], [51.61, 43.9], [51.6, 43.91]]; // 1-2 crosses 3-4
  const s = editorStatus(ed(bow), ru);
  assert.equal(s.title, 'Граница пересекает себя');
  assert.match(s.sub, /Стороны 1–2 и 3–4\./);
  assert.equal(s.tone, 'error');
  assert.equal(s.blocks, true);
  assert.deepEqual(s.badEdges, [0, 2]);
});

test('status: duplicates (1-based names), zero area, extent, read-only', () => {
  const dup = editorStatus(ed([SQ[0], SQ[1], SQ[1], SQ[2]]), ru);
  assert.equal(dup.title, 'Точки 2 и 3 стоят в одном месте');
  assert.deepEqual(dup.badPoints, [1, 2]);
  assert.equal(editorStatus(ed([[51.6, 43.9], [51.61, 43.9], [51.62, 43.9]]), ru).title, 'Точки лежат на одной линии');
  assert.equal(editorStatus(ed([[51.0, 43.0], [52.5, 43.0], [51.5, 44.0]]), ru).title, 'Загон слишком большой');
  const many: Pt[] = Array.from({ length: 80 }, (_, i) => [51.6 + 0.01 * Math.cos((i / 80) * 2 * Math.PI), 43.9 + 0.01 * Math.sin((i / 80) * 2 * Math.PI)] as Pt);
  const ro = editorStatus(ed(many, true), ru);
  assert.equal(ro.title, 'В этой границе 80\u00A0точек');
  assert.equal(ro.blocks, true);
});

test('status: every message exists in ru and kk, no raw key and no unfilled hole', () => {
  const states = [ed([]), ed([SQ[0]]), ed(SQ), ed([[51.6, 43.9], [51.61, 43.91], [51.61, 43.9], [51.6, 43.91]]), ed([SQ[0], SQ[1], SQ[1], SQ[2]]), ed([[51.6, 43.9], [51.61, 43.9], [51.62, 43.9]]), ed([[51.0, 43.0], [52.5, 43.0], [51.5, 44.0]])];
  for (const t of [ru, kk]) for (const s of states) {
    const l = editorStatus(s, t);
    for (const text of [l.title, l.sub]) assert.ok(!text.includes('{') && !text.includes('fe.'), text);
    assert.ok(l.title.length > 3);
  }
  for (const t of [ru, kk]) for (const [c, a] of [['BAD_COORDINATE', 'lat'], ['OUT_OF_RANGE', 'lat'], ['OUT_OF_RANGE', 'lng']] as const) assert.ok(coordError(t, c, a).length > 10);
});

test('edgeLabel: the closing edge runs from the last point to the first', () => {
  assert.deepEqual(edgeLabel(0, 4), [1, 2]);
  assert.deepEqual(edgeLabel(3, 4), [4, 1]);
});

test('status: adding points through the editor keeps the line consistent (3 points is enough, undo-able)', () => {
  let s = ed([]);
  for (const p of [SQ[0], SQ[1], SQ[2]]) { const r = addPoint(s, p); assert.ok(r.ok); s = r.state; }
  assert.equal(editorStatus(s, ru).blocks, false);
});

test('animalsOutside: inside the server border and outside the draft; no position, already outside, or a new pen: nobody', () => {
  const server = SQ;
  const draft: Pt[] = [[51.6, 43.9], [51.605, 43.9], [51.605, 43.91], [51.6, 43.91]]; // the right half only
  const a = (id: string, lng: number | null, lat: number | null) => ({ id, name: id, lat, lng, lastSeenAt: null });
  const r = animalsOutside(draft, server, [a('in', 51.602, 43.905), a('cut', 51.608, 43.905), a('far', 51.7, 43.905), a('nopos', null, null)]);
  assert.deepEqual(r.map((x) => x.id), ['cut']);
  assert.deepEqual(animalsOutside(draft, null, [a('cut', 51.608, 43.905)]), []);
  assert.deepEqual(animalsOutside([draft[0], draft[1]], server, [a('cut', 51.608, 43.905)]), []);
});
