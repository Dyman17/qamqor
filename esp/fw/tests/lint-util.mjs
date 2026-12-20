// Shared by the check-*.mjs scripts. These checks are LINTS (text patterns), not proofs: they catch the common mistakes and
// give a cheap regression net, they do not guarantee the absence of the forbidden behaviour (macros, generated code, indirect calls).

// Strips comments with a small state machine that understands string and char literals, so "//" inside a string does not start a
// comment and a quote inside a comment does not start a string. Newlines are kept so line numbers stay right.
// blankStrings=true replaces the CONTENT of string/char literals with spaces (the quotes stay); false keeps them.
export function strip(src, blankStrings) {
  let out = ''; let i = 0; const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; } i += 2; continue; }
    if (c === '"' || c === "'") {
      out += c; i++;
      while (i < n && src[i] !== c) {
        if (src[i] === '\\' && i + 1 < n) { out += blankStrings ? '  ' : src[i] + src[i + 1]; i += 2; continue; }
        if (src[i] === '\n') break;
        out += blankStrings ? ' ' : src[i]; i++;
      }
      if (i < n && src[i] === c) { out += c; i++; }
      continue;
    }
    out += c; i++;
  }
  return out;
}
