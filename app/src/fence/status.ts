// The status line under the editor map (next.md 1.4): what the border is now, in words, with the points and sides that are wrong. Pure.
import type { TFn } from '../i18n/types';
import { COLLAR_MAX_VERTICES, MIN_VERTICES, type Problem, type ProblemCode } from './geometry.ts';
import { problems, type EditorState } from './editor.ts';

export interface StatusLine {
  tone: 'neutral' | 'error';
  title: string;
  sub: string;
  /** "Далее" and the review step are closed */
  blocks: boolean;
  /** 0-based indexes to paint red on the map and in the list */
  badPoints: number[];
  badEdges: number[];
}

/** what is said first when several things are wrong at once */
const ORDER: ProblemCode[] = ['DUPLICATE_POINT', 'SELF_INTERSECTION', 'ZERO_AREA', 'EXTENT_TOO_LARGE', 'ANCHOR_LATITUDE', 'TOO_MANY_POINTS', 'BAD_COORDINATE', 'OUT_OF_RANGE', 'TOO_FEW_POINTS'];

/** the label of edge i: "3–4" (points 1-based; the closing edge runs from the last point to the first) */
export const edgeLabel = (i: number, n: number): [number, number] => [i + 1, ((i + 1) % n) + 1];

export function pickProblem(list: readonly Problem[]): Problem | null {
  for (const code of ORDER) {
    const p = list.find((x) => x.code === code);
    if (p) return p;
  }
  return list[0] ?? null;
}

/** the point counter shows its limit only when it is near (from this many points): 64 means nothing to a farmer with 4 */
export const LIMIT_SHOWN_FROM = COLLAR_MAX_VERTICES - 8;

/** `measure`: the area of the border and the length of the next side as words (fence/measure.measureTexts); missing = not shown */
export function editorStatus(state: EditorState, t: TFn, measure?: { area: string | null; side: string | null }): StatusLine {
  const n = state.points.length;
  const all = problems(state);
  const badPoints = [...new Set(all.flatMap((p) => p.points ?? []))].sort((a, b) => a - b);
  const badEdges = [...new Set(all.flatMap((p) => p.edges ?? []))].sort((a, b) => a - b);
  const line = (tone: StatusLine['tone'], title: string, sub: string, blocks: boolean): StatusLine => ({ tone, title, sub, blocks, badPoints, badEdges });
  if (state.readOnly) return line('neutral', t('fe.s.ro.t', { n }), t('fe.s.ro.s'), true);
  if (n === 0) return line('neutral', t('fe.s.empty.t'), t('fe.s.empty.s'), true);
  // the dashed line is explained only while it is new: with the first point; later the length of the side it shows replaces the hint
  if (n < MIN_VERTICES) return line('neutral', t('fe.s.few.t', { n }), n === 1 ? t('fe.s.few1.s') : t('fe.s.few.s'), true);
  const p = pickProblem(all.filter((x) => x.code !== 'TOO_FEW_POINTS'));
  if (!p) {
    if (n >= COLLAR_MAX_VERTICES) return line('neutral', t('fe.s.max.t', { n, max: COLLAR_MAX_VERTICES }), t('fe.s.max.s'), false);
    const sub = measure?.side ? t('fe.s.next', { len: measure.side }) : '';
    if (n >= LIMIT_SHOWN_FROM) return line('neutral', t('fe.s.ok.t', { n, max: COLLAR_MAX_VERTICES }), sub, false);
    return line('neutral', measure?.area ? t('fe.s.ok.area', { n, area: measure.area }) : t('fe.s.few.t', { n }), sub, false);
  }
  switch (p.code) {
    case 'SELF_INTERSECTION': {
      const [e1, e2] = p.edges ?? [];
      if (e1 === undefined || e2 === undefined) return line('error', t('fe.s.cross.t'), '', true);
      const [a, b] = edgeLabel(e1, n);
      const [c, d] = edgeLabel(e2, n);
      return line('error', t('fe.s.cross.t'), t('fe.s.cross.s', { a, b, c, d }), true);
    }
    case 'DUPLICATE_POINT': {
      const [x, y] = p.points ?? [];
      return line('error', t('fe.s.dup.t', { a: (x ?? 0) + 1, b: (y ?? 0) + 1 }), t('fe.s.dup.s'), true);
    }
    case 'ZERO_AREA': return line('error', t('fe.s.zero.t'), t('fe.s.zero.s'), true);
    case 'EXTENT_TOO_LARGE': return line('error', t('fe.s.big.t'), t('fe.s.big.s'), true);
    case 'ANCHOR_LATITUDE': return line('error', t('fe.s.anchor.t'), '', true);
    case 'TOO_MANY_POINTS': return line('error', t('fe.s.max.t', { n, max: COLLAR_MAX_VERTICES }), t('fe.s.max.s'), true);
    default: return line('error', t('fe.s.bad.t'), '', true);
  }
}

/** the words of an input error of a typed coordinate */
export const coordError = (t: TFn, code: 'BAD_COORDINATE' | 'OUT_OF_RANGE', axis: 'lat' | 'lng'): string => (code === 'BAD_COORDINATE' ? t('fe.c.bad') : t(axis === 'lat' ? 'fe.c.lat' : 'fe.c.lng'));
