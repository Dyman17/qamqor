// Parsers for adb / dumpsys / logcat text. Pure functions, tested against fixtures.

/** "requested permissions:" block of `dumpsys package <pkg>`: the permission names, without the ": granted=.." suffix. */
export function requestedPermissions(dumpsys) {
  const lines = dumpsys.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*requested permissions:\s*$/.test(l));
  if (start < 0) return null;
  const indent = lines[start].match(/^\s*/)[0].length;
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) break;
    if (l.match(/^\s*/)[0].length <= indent) break;
    out.push(l.trim().split(/[:\s]/)[0]);
  }
  return out;
}

export const isLocationPermission = (p) => /LOCATION/i.test(p);

/** `am start -W` output -> { totalMs, waitMs, state, ok } (null where absent). */
export function parseStartW(out) {
  const num = (k) => { const m = new RegExp(`^${k}:\\s*(\\d+)`, 'm').exec(out); return m ? Number(m[1]) : null; };
  const st = /^LaunchState:\s*(\w+)/m.exec(out);
  return { totalMs: num('TotalTime'), waitMs: num('WaitTime'), state: st ? st[1] : null, ok: /^Status:\s*ok/m.test(out) && !/Error/i.test(out) };
}

/** Is `pkg` the resumed / focused app according to dumpsys activity / window text. */
export function isForeground(text, pkg) {
  const re = new RegExp(`(topResumedActivity|mResumedActivity|ResumedActivity|mCurrentFocus|mFocusedApp)[^\\n]*\\b${pkg.replace(/\./g, '\\.')}/`);
  return re.test(text);
}

/** Soft keyboard visible according to `dumpsys input_method`. null = the output has no known field. */
export function keyboardShown(text) {
  if (/mInputShown=true/.test(text) || /isInputShown=true/.test(text)) return true;
  if (/mInputShown=false/.test(text) || /isInputShown=false/.test(text)) return false;
  return null;
}

/** logcat (threadtime) -> problems of the app under test. */
export function analyzeLogcat(text, pkg, cuts = []) {
  const lines = text.split(/\r?\n/);
  const fatal = [];
  const anr = [];
  const js = [];
  const warn = [];
  const allowed = [];
  const classInit = [];
  const tileErrors = [];
  const seenTiles = new Set();
  lines.forEach((l, i) => {
    if (/FATAL EXCEPTION/.test(l)) {
      const ctx = lines.slice(i, i + 6).join('\n');
      if (ctx.includes(`Process: ${pkg}`)) fatal.push(ctx.split("\n").slice(0, 4).join(" | "));
    }
    // a class whose static initialiser failed stays unusable for the whole process (a poisoned MapLibre class made the map dead once)
    if (/NoClassDefFoundError|ExceptionInInitializerError/.test(l) && !/^\S+\s+\S+\s+\d+\s+\d+\s+[VDI]\s/.test(l)) classInit.push(l.trim().slice(0, 240));
    if (new RegExp(`ANR in ${pkg.replace(/\./g, '\\.')}`).test(l)) anr.push(l.trim());
    const m = /^\S+\s+\S+\s+\d+\s+\d+\s+([VDIWEF])\s+ReactNativeJS\s*:\s*(.*)$/.exec(l);
    if (m && m[1] === 'E') {
      if (TILE_NETWORK_PATTERN.test(m[2])) {
        // a slow tile host at any time: counted once per TILE (MapLibre logs the same failure twice, the second time with a stack), judged by the caller
        const id = /Failed to load tile (\S+)/.exec(m[2])?.[1] ?? m[2];
        if (!seenTiles.has(id)) { seenTiles.add(id); tileErrors.push(m[2].slice(0, 200)); }
      }
      else if (CUT_PATTERNS.some((re) => re.test(m[2])) && inCutWindow(l, cuts)) allowed.push(m[2].slice(0, 200));
      else js.push(m[2].slice(0, 300));
    }
    if (m && m[1] === 'W') warn.push(m[2].slice(0, 200));
  });
  return { fatal, anr, js, warn, allowed, classInit, tileErrors };
}

/** Does the text contain the host (case-insensitive)? */
export const mentionsHost = (text, host) => text.toLowerCase().includes(host.toLowerCase());

/** `dumpsys meminfo <pkg>` -> KB figures (null where the line is absent). */
export function parseMeminfo(text) {
  const row = (label) => { const m = new RegExp(`^\\s*${label}:?\\s+(\\d+)`, 'm').exec(text); return m ? Number(m[1]) : null; };
  const totalRow = /^\s*TOTAL\s+(\d+)/m.exec(text);
  return { totalPssKb: row('TOTAL PSS') ?? (totalRow ? Number(totalRow[1]) : null), javaHeapKb: row('Java Heap'), nativeHeapKb: row('Native Heap'), graphicsKb: row('Graphics') };
}

/**
 * Top and bottom edge (px) of the VISIBLE soft keyboard from `dumpsys window`: the InsetsSource of type ime that is visible. (The frame of
 * the InputMethod WINDOW is not it: that window is larger than the keyboard and starts near the top of the screen.)
 * Reads lines like `InsetsSource id=... type=ime frame=[0,1517][1080,2400] visible=true`; null when no visible ime source is found.
 */
export function imeFrame(text) {
  let best = null;
  for (const l of text.split(/\r?\n/)) {
    if (!/\b(?:m?[Tt]ype)=(?:ime|ITYPE_IME)\b/.test(l) && !/\bimeSource\b/i.test(l)) continue;
    if (/\bvisible=false\b/.test(l) || /\bmVisible=false\b/.test(l)) continue;
    const m = /\b(?:m?[Ff]rame)=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(l);
    if (!m || +m[4] <= +m[2]) continue; // empty frame = nothing shown
    const f = { top: +m[2], bottom: +m[4] };
    if (!best || f.top < best.top) best = f;
  }
  return best;
}

/** "MM-DD HH:MM:SS" -> seconds of the year-less clock (enough to compare lines of one run) */
export function clockSec(s) {
  const m = /(\d\d)-(\d\d)\s+(\d\d):(\d\d):(\d\d)/.exec(s);
  return m ? ((+m[1] * 31 + +m[2]) * 24 + +m[3]) * 3600 + +m[4] * 60 + +m[5] : null;
}

/** The only ReactNativeJS errors that a planned network cut explains: MapLibre cannot resolve or reach the tile host (style, glyph ranges, the vector source).
 *  Seen in the CI logs of the offline-airplane step: with the DNS answer cached the connection itself fails ("Failed to connect to tiles.openfreemap.org/<ip>:443"). */
export const CUT_PATTERNS = [
  /MapLibre Native \[ERROR\] \[Mbgl\].*Failed to load (?:source|glyph range|sprite|style)\b.*Failed to connect to tiles\.openfreemap\.org/,
  /MapLibre Native \[ERROR\] \[Mbgl\].*loading style failed: .*Unable to resolve host/,
  /MapLibre Native \[ERROR\] \[Mbgl\].*Failed to load glyph range .*Unable to resolve host/,
];
/** A single tile that timed out or was reset: a network condition (slow CI link), MapLibre retries. Allowed anywhere in the run, but counted: style, glyph and sprite errors are NOT covered. */
export const TILE_NETWORK_PATTERN = /MapLibre Native \[ERROR\] \[Mbgl\].*Failed to load tile \S+ for source openmaptiles: (?:timeout|timed out|Connection reset|Connection refused|Failed to connect to tiles\.openfreemap\.org)/;
export const inCutWindow = (ts, cuts, slackSec = 8) => {
  const t = clockSec(ts);
  return t !== null && cuts.some((c) => { const a = clockSec(c.from), b = clockSec(c.to); return a !== null && b !== null && t >= a - 1 && t <= b + slackSec; });
};

/** The package that has the input focus according to `dumpsys window` (mCurrentFocus=Window{... u0 pkg/Activity}); null when none is named (a transition, a popup). */
export function focusedPackage(text) {
  const m = /mCurrentFocus=Window\{[^}]*?\s([A-Za-z0-9_.]+)\/[^\s}]+\}/.exec(String(text || ''));
  return m ? m[1] : null;
}
/** Packages that may legitimately be in the foreground during a step (system UI, permission dialogs, launcher, keyboard): anything else is a stray tap that left the app (Chrome, a store, mail). */
const OK_PACKAGES = /^(android|com\.android\.systemui|com\.(google\.)?android\.permissioncontroller|com\.google\.android\.permissioncontroller|com\.google\.android\.apps\.nexuslauncher|com\.android\.launcher3|com\.android\.quickstep|com\.google\.android\.inputmethod\.latin|com\.android\.inputmethod\.latin|com\.google\.android\.gms)$/;
export function isStrayPackage(pkg, own) {
  return !!pkg && pkg !== own && !OK_PACKAGES.test(pkg);
}

const overlap = (r, x1, y1, x2, y2, pad) => !(Math.max(x1, x2) < r.l - pad || Math.min(x1, x2) > r.r + pad || Math.max(y1, y2) < r.t - pad || Math.min(y1, y2) > r.b + pad);
/**
 * Where a swipe may start so that its path (a straight line, horizontal or vertical) does not touch the given rectangles ({l,t,r,b}): a swipe that starts on a
 * link (the attribution) or a control is a tap on it, not a pan. The start is moved sideways (across the direction) in steps, nearest first.
 * Returns {x, y} or null when no place within `limit` is free.
 */
export function freeSwipeStart(rects, x, y, dx, dy, { pad = 16, step = 24, limit = 600, within = null } = {}) {
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  for (let k = 0; k * step <= limit; k++) {
    for (const sign of k === 0 ? [0] : [1, -1]) {
      const o = sign * k * step;
      const sx = horizontal ? x : x + o;
      const sy = horizontal ? y + o : y;
      // `within` ({l,t,r,b}) is where the whole swipe must stay (the map between the farm bar and the sheet)
      if (within && (Math.min(sx, sx + dx) < within.l || Math.max(sx, sx + dx) > within.r || Math.min(sy, sy + dy) < within.t || Math.max(sy, sy + dy) > within.b)) continue;
      if (!rects.some((r) => overlap(r, sx, sy, sx + dx, sy + dy, pad))) return { x: sx, y: sy };
    }
  }
  return null;
}

/** The answer of the mock to a raw HTTP probe sent from the device with nc: any HTTP status line means the device reached the mock. */
export const probeReached = (out) => /^HTTP\/1\.[01] \d{3}/m.test(String(out || ''));
/** `dumpsys input_method` is usable when it has the mInputShown field (the service is up); null/false otherwise. */
export const imeReady = (text) => keyboardShown(text) !== null;
