// uiautomator hierarchy parsing and element lookup. Pure functions, no I/O: tested against fixtures/*.xml.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e];
  });

/** All <node> elements, document order. bounds -> {l,t,r,b,w,h,cx,cy}. */
export function parseHierarchy(xml) {
  const nodes = [];
  const tagRe = /<node\b([^>]*?)\/?>/g;
  let m;
  while ((m = tagRe.exec(xml))) {
    const a = {};
    // uiautomator writes a value that contains a double quote with SINGLE quotes (content-desc='Шаруа "Маңғыстау" ...'), everything else with double quotes
    const attrRe = /([\w-]+)=(?:"([^"]*)"|'([^']*)')/g;
    let x;
    while ((x = attrRe.exec(m[1]))) a[x[1]] = decode(x[2] ?? x[3]);
    const b = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(a.bounds || '');
    const bounds = b ? { l: +b[1], t: +b[2], r: +b[3], b: +b[4] } : { l: 0, t: 0, r: 0, b: 0 };
    bounds.w = bounds.r - bounds.l;
    bounds.h = bounds.b - bounds.t;
    bounds.cx = Math.round((bounds.l + bounds.r) / 2);
    bounds.cy = Math.round((bounds.t + bounds.b) / 2);
    nodes.push({
      text: a.text || '', id: a['resource-id'] || '', desc: a['content-desc'] || '', cls: a.class || '', pkg: a.package || '',
      clickable: a.clickable === 'true', enabled: a.enabled !== 'false', focused: a.focused === 'true', selected: a.selected === 'true',
      password: a.password === 'true', bounds,
    });
  }
  return nodes;
}

export const isVisible = (n) => n.bounds.w > 0 && n.bounds.h > 0;

const eq = (pat, val) => (pat instanceof RegExp ? pat.test(val) : pat === val);

/**
 * Matcher: { id, desc, text, any, cls, clickable, password }. Each given field must match; strings are exact, RegExps are tested.
 * `id` matches the full resource-id or its part after ":id/" (React Native puts testID there as is).
 * `any` matches text OR content-desc.
 */
export function matches(n, m) {
  if (!isVisible(n)) return false;
  if (m.id !== undefined) {
    const short = n.id.includes(':id/') ? n.id.split(':id/').pop() : n.id;
    if (!(eq(m.id, n.id) || eq(m.id, short))) return false;
  }
  if (m.desc !== undefined && !eq(m.desc, n.desc)) return false;
  if (m.text !== undefined && !eq(m.text, n.text)) return false;
  if (m.any !== undefined && !(eq(m.any, n.text) || eq(m.any, n.desc))) return false;
  if (m.cls !== undefined && !eq(m.cls, n.cls)) return false;
  if (m.password !== undefined && n.password !== m.password) return false;
  if (m.clickable !== undefined && n.clickable !== m.clickable) return false;
  return true;
}

/** First node for the first matcher that finds one (matchers are in priority order, so a testID beats a text fallback). */
export function find(nodes, matchers) {
  for (const m of [].concat(matchers)) {
    const n = nodes.find((x) => matches(x, m));
    if (n) return n;
  }
  return null;
}

export const findAll = (nodes, m) => nodes.filter((x) => matches(x, m));

/** Screen size as the root node reports it (first node with a positive area). */
export function screenSize(nodes) {
  const r = nodes.find(isVisible);
  return r ? { w: r.bounds.r, h: r.bounds.b } : null;
}

/** Compact listing for failure reports. */
export function summarize(nodes, max = 120) {
  return nodes
    .filter((n) => isVisible(n) && (n.text || n.desc || n.id))
    .slice(0, max)
    .map((n) => `${n.cls.split('.').pop()} id=${JSON.stringify(n.id)} text=${JSON.stringify(n.text)} desc=${JSON.stringify(n.desc)} [${n.bounds.l},${n.bounds.t},${n.bounds.r},${n.bounds.b}]`)
    .join('\n');
}

/**
 * Short single-word labels that were laid out across several lines ("Ош/ейн/ики"): a word of 4+ letters in a text node that is
 * narrower than its own height allows for one line. One line of an n-letter word is at least about 0.4 * n * height wide
 * (glyph advance ~0.5 em, line ~1.2 em); a word broken letter by letter is about 0.06..0.15 * n * height. The limit 0.2 sits
 * between them. Density independent (only the node's own width and height are compared). Words inside a wider box
 * (a stretched label) cannot be broken and are never flagged; neither is a space-free token whose box spans 60 % of the screen width or more (a long tag). Returns [{ text, w, h, bounds }].
 */
export function brokenWords(nodes) {
  const out = [];
  // the screen width: the widest right edge in the dump (a real device is 300+ px wide; a hand-made fixture of a few small nodes is not a screen)
  const screenW = Math.max(0, ...nodes.filter(isVisible).map((n) => n.bounds.r));
  const screen = screenW >= 300 ? { w: screenW } : null;
  for (const n of nodes) {
    if (!isVisible(n) || !n.text || /\s/.test(n.text)) continue;
    const letters = Array.from(n.text).length;
    if (letters < 4) continue;
    // a token with no spaces that fills most of the line (a farm tag, a code) is longer than the line: breaking it is unavoidable, not a fault. A short word broken letter by letter is a narrow box.
    if (screen && n.bounds.w >= 0.6 * screen.w) continue;
    if (n.bounds.w < 0.2 * letters * n.bounds.h) out.push({ text: n.text, w: n.bounds.w, h: n.bounds.h, bounds: n.bounds });
  }
  return out;
}

/** the letters of the Kazakh alphabet that Russian does not have: Ә Ғ Қ Ң Ө Ұ Ү Һ І, lower and upper case */
export const KAZAKH_LOWER = 'әғқңөұүһі';
export const KAZAKH_UPPER = 'ӘҒҚҢӨҰҮҺІ';
/** which of those letters appear in the text / content-description of the nodes (a pass that the screen carries them; NOT proof of a drawn glyph) */
export function kazakhLettersSeen(nodes) {
  const all = nodes.map((n) => `${n.text} ${n.desc}`).join(' ');
  const seen = (set) => Array.from(set).filter((ch) => all.includes(ch)).join('');
  return { lower: seen(KAZAKH_LOWER), upper: seen(KAZAKH_UPPER) };
}

/**
 * Large text (font scale > 1): single-line text boxes that are much narrower than even a LOW estimate of their text needs, i.e. text that is cut (numberOfLines, a fixed-width
 * button). The a11y text keeps the whole string, so only the box can tell. The estimate is deliberately low (0.38 em per letter at 12 sp, the smallest type of the app): it flags heavy cuts
 * and misses mild ones. `k` = px per dp, `fontScale` = the system font scale. Returns [{ text, w, h }].
 */
export function likelyCut(nodes, k = 1, fontScale = 1) {
  const out = [];
  for (const n of nodes) {
    if (!isVisible(n) || !n.text) continue;
    const chars = Array.from(n.text).length;
    if (chars < 8) continue;
    const oneLine = n.bounds.h <= 1.5 * 20 * k * fontScale;
    const need = chars * 0.38 * 12 * k * fontScale;
    if (oneLine && n.bounds.w * 1.1 < need) out.push({ text: n.text, w: n.bounds.w, h: n.bounds.h });
  }
  return out;
}

export const describeBroken = (list) => list.map((b) => `${JSON.stringify(b.text)} ${b.w}x${b.h} at [${b.bounds.l},${b.bounds.t}]`).join('; ');

/** The Settings screen itself (its title and its first section heading, both at the top): not one element that may be below the fold. */
// the title and ANY section heading: the list may be scrolled, and a longer list (Уведомления) pushes the first sections out of the dump
export const isSettingsScreen = (nodes) => !!find(nodes, [{ text: 'Настройки' }]) && !!find(nodes, [{ text: /^(Язык|Доступ|Уведомления|Срочные уведомления|Режим|Аккаунт|Ферма)$/ }]);

/**
 * Hostile-data layout check on the a11y tree (an approximation, not pixels): text nodes only.
 *  - overflow: a text box that leaves the screen sideways (horizontal overflow / clipped at the edge).
 *  - overlap: two text boxes that share more than 4 px in both directions, neither inside the other (text drawn over text).
 *  - manyLines: a text box taller than its words allow, estimated as height / (20 dp line) > words + 1 (a long word broken letter by letter).
 * `k` = px per dp. Returns { overflow, overlap, manyLines } with short descriptions; a screen is fine when all three are empty.
 */
export function layoutProblems(nodes, k = 1, screen = null) {
  const s = screen ?? screenSize(nodes);
  const texts = nodes.filter((n) => isVisible(n) && n.text && n.bounds.w > 0 && n.bounds.h > 0);
  const overflow = s ? texts.filter((n) => n.bounds.l < -2 || n.bounds.r > s.w + 2).map((n) => `${JSON.stringify(n.text.slice(0, 40))} [${n.bounds.l}..${n.bounds.r}] of ${s.w}`) : [];
  const overlap = [];
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i].bounds, b = texts[j].bounds;
      const ix = Math.min(a.r, b.r) - Math.max(a.l, b.l), iy = Math.min(a.b, b.b) - Math.max(a.t, b.t);
      if (ix <= 4 || iy <= 4) continue;
      const inside = (x, y) => x.l >= y.l - 1 && x.r <= y.r + 1 && x.t >= y.t - 1 && x.b <= y.b + 1;
      if (inside(a, b) || inside(b, a)) continue;
      overlap.push(`${JSON.stringify(texts[i].text.slice(0, 30))} x ${JSON.stringify(texts[j].text.slice(0, 30))}`);
    }
  }
  const manyLines = texts
    .filter((n) => {
      const words = n.text.trim().split(/\s+/).length;
      // a single word is judged by brokenWords (letters broken across lines); here its box is often a padded header (a settings section title, 83 px high)
      return words >= 2 && n.bounds.h / (20 * k) > words + 1.5;
    })
    .map((n) => `${JSON.stringify(n.text.slice(0, 40))} ${n.bounds.w}x${n.bounds.h} (~${Math.round(n.bounds.h / (20 * k))} lines for ${n.text.trim().split(/\s+/).length} words)`);
  return { overflow, overlap, manyLines };
}
