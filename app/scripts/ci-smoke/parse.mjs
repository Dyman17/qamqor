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
export function analyzeLogcat(text, pkg) {
  const lines = text.split(/\r?\n/);
  const fatal = [];
  const anr = [];
  const js = [];
  const warn = [];
  lines.forEach((l, i) => {
    if (/FATAL EXCEPTION/.test(l)) {
      const ctx = lines.slice(i, i + 6).join('\n');
      if (ctx.includes(`Process: ${pkg}`)) fatal.push(ctx.split("\n").slice(0, 4).join(" | "));
    }
    if (new RegExp(`ANR in ${pkg.replace(/\./g, '\\.')}`).test(l)) anr.push(l.trim());
    const m = /^\S+\s+\S+\s+\d+\s+\d+\s+([VDIWEF])\s+ReactNativeJS\s*:\s*(.*)$/.exec(l);
    if (m && m[1] === 'E') js.push(m[2].slice(0, 300));
    if (m && m[1] === 'W') warn.push(m[2].slice(0, 200));
  });
  return { fatal, anr, js, warn };
}

/** Does the text contain the host (case-insensitive)? */
export const mentionsHost = (text, host) => text.toLowerCase().includes(host.toLowerCase());

/** `dumpsys meminfo <pkg>` -> KB figures (null where the line is absent). */
export function parseMeminfo(text) {
  const row = (label) => { const m = new RegExp(`^\\s*${label}:?\\s+(\\d+)`, 'm').exec(text); return m ? Number(m[1]) : null; };
  const totalRow = /^\s*TOTAL\s+(\d+)/m.exec(text);
  return { totalPssKb: row('TOTAL PSS') ?? (totalRow ? Number(totalRow[1]) : null), javaHeapKb: row('Java Heap'), nativeHeapKb: row('Native Heap'), graphicsKb: row('Graphics') };
}
