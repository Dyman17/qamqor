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
    const attrRe = /([\w-]+)="([^"]*)"/g;
    let x;
    while ((x = attrRe.exec(m[1]))) a[x[1]] = decode(x[2]);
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
