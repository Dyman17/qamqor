import { acquireInert, releaseInert } from './inert-refs';
import { isTopDialog, pushDialog, removeDialog } from './dialog-stack';

/** Modal helper: focus moves in, Tab is trapped, Esc closes, focus returns to the opener (site-brief 5.3, CLAUDE.md 6). */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface DialogHandle { close(): void; }

export function openModal(modal: HTMLElement, opts: { opener?: HTMLElement | null; onClose?: () => void; /** runs before focus returns to the opener (e.g. to lift `inert` from it) */ beforeClose?: () => void; initialFocus?: HTMLElement | null;
  /** false: Esc and history moves (Back) do not close the dialog; only its own buttons call close() (a one-time secret on screen) */ dismissible?: boolean } = {}): DialogHandle {
  const dismissible = opts.dismissible !== false;
  const opener = opts.opener ?? (document.activeElement as HTMLElement | null);
  modal.hidden = false;
  // everything outside the dialog's top-level container is inert while it is open (screen readers and Tab cannot reach the page behind)
  let top: HTMLElement = modal;
  while (top.parentElement && top.parentElement !== document.body) top = top.parentElement;
  const madeInert: HTMLElement[] = [];
  for (const sib of Array.from(document.body.children)) {
    if (sib === top || !(sib instanceof HTMLElement) || sib.matches('[aria-live], [role="status"], [role="alert"], .toasts') || /^(SCRIPT|STYLE|LINK)$/.test(sib.tagName)) continue;
    if (acquireInert(sib)) madeInert.push(sib);
  }
  // a dialog whose container is removed without close(): release the page anyway
  const watcher = new MutationObserver(() => { if (!top.isConnected) close(); });
  watcher.observe(document.body, { childList: true });
  const items = () => Array.from(modal.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((e) => !e.hidden && e.getClientRects().length > 0); // offsetParent is null for position:fixed boxes
  const first = opts.initialFocus ?? items()[0];
  first?.focus();
  const me = {};
  pushDialog(me);
  const onKey = (e: KeyboardEvent) => {
    if (!isTopDialog(me)) return; // a dialog above this one owns the keyboard
    if (e.key === 'Escape') { e.stopPropagation(); if (dismissible) close(); else e.preventDefault(); return; }
    if (e.key !== 'Tab') return;
    const list = items();
    if (!list.length) { e.preventDefault(); return; }
    const a = list[0], z = list[list.length - 1];
    if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
    else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    else if (!modal.contains(document.activeElement) || document.activeElement?.getAttribute('tabindex') === '-1') { e.preventDefault(); (e.shiftKey ? z : a).focus(); } // focus is on a non-tabbable spot (e.g. a heading with tabindex=-1) or outside
  };
  document.addEventListener('keydown', onKey, true);
  // the browser Back button (or any history move) leaves the screen the dialog belongs to: close it instead of leaving it over another screen
  const onPop = (): void => close();
  if (dismissible) window.addEventListener('popstate', onPop);
  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    removeDialog(me);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('popstate', onPop);
    modal.hidden = true;
    watcher.disconnect();
    for (const el of madeInert) releaseInert(el);
    opts.beforeClose?.();
    opener?.focus();
    opts.onClose?.();
  }
  return { close };
}
