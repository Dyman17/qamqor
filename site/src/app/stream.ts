import { onLang, t } from '../i18n';
import { authHeaders } from './api';
import { connectionHealthy, wakeDecision } from './stream-logic';

/**
 * Server-Sent Events over fetch + ReadableStream. Native EventSource cannot send the Authorization and
 * x-farm-id headers the server requires (GET /api/v1/device/stream, max 5 streams per user).
 * Reconnects with a jittered backoff (2 s -> 30 s) that goes back to 2 s only after the stream has delivered a message or has lived
 * 30 s (a server that accepts and drops at once is not hammered); stops for good only on 401 (the normal request/session logic takes over)
 * and after close(). 403 is retried at the maximum delay (a role or farm change can fix it); 429 waits a minute (or its Retry-After). A 45 s silence
 * (no data and no heartbeat) aborts the connection and reconnects.
 * Only default ("message") events are delivered, like EventSource.onmessage.
 * Wake-ups: when the tab becomes visible, the network comes back or the page returns from the back/forward cache, the connection is
 * dropped and re-opened at once and `refetch` (the view's own snapshot poll) runs. After 3 connections in a row that delivered nothing
 * (stalls or failures) the stream is treated as unavailable: `refetch` runs every 15 s and a small status says so; the stream keeps
 * trying with the normal backoff and the status goes away with its first message.
 */
export interface StreamHandle { close(): void }
export interface StreamHooks { refetch?: () => void }

const URL_BASE = '/api/v1/device/stream';
const MIN_DELAY = 2000;
const MAX_DELAY = 30000;
const STALL_MS = 45000;
const RATE_LIMIT_DELAY = 60000;
const POLL_FALLBACK_MS = 15000;
const FAILS_BEFORE_POLLING = 3;

// one small status for all streams that are currently degraded
let degraded = 0;
function renderStatus(): void {
  let el = document.getElementById('live-status');
  if (degraded <= 0) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.id = 'live-status';
    el.className = 'live-status t-label-m';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = t('a.live.polling');
}

onLang(() => renderStatus()); // the status text follows a language switch

export function openStream(query: Record<string, string>, onMessage: (evt: { data: string }) => void, hooks: StreamHooks = {}): StreamHandle {
  let closed = false;
  let running = false;
  let dead = false; // fatal 401: no wake-up revives the stream
  let blockedUntil = 0; // end of the 403 / 429 backoff
  let lastWakeAt = 0;
  let lastByteAt = 0;
  let lastAttemptAt = 0;
  let forced = false; // the current connection is dropped on purpose (wake-up): reconnect at once, not a failure
  let fails = 0; // connections in a row that delivered no message
  let polling = false;
  let pollTimer = 0;
  let ctl: AbortController | null = null;
  let retryTimer = 0;
  let delay = MIN_DELAY;
  let nextDelay = 0; // one-off wait (403)
  const qs = new URLSearchParams(query).toString();

  const setPolling = (on: boolean): void => {
    if (on === polling) return;
    polling = on;
    degraded += on ? 1 : -1;
    window.clearInterval(pollTimer);
    if (on) pollTimer = window.setInterval(() => { if (!document.hidden) hooks.refetch?.(); }, POLL_FALLBACK_MS);
    renderStatus();
  };

  async function run(): Promise<void> {
    if (closed || running) return;
    running = true;
    let gotBytes = false;
    lastByteAt = 0;
    lastAttemptAt = Date.now();
    ctl = new AbortController();
    const mine = ctl;
    let fatal = false;
    let stall = 0;
    const startedAt = Date.now();
    try {
      const sentAuth = authHeaders();
      const res = await fetch(qs ? `${URL_BASE}?${qs}` : URL_BASE, {
        headers: { Accept: 'text/event-stream', ...sentAuth },
        cache: 'no-store',
        signal: mine.signal,
      });
      // fatal only when the rejected token is still the current one; a swapped token (sign out everywhere) just reconnects
      if (res.status === 401) { fatal = JSON.stringify(sentAuth) === JSON.stringify(authHeaders()); return; }
      if (res.status === 403) { nextDelay = MAX_DELAY; throw new Error('stream 403'); }
      if (res.status === 429) {
        const ra = Number(res.headers.get('Retry-After'));
        nextDelay = Number.isFinite(ra) && ra > 0 ? Math.min(Math.max(ra * 1000, MAX_DELAY), 300000) : RATE_LIMIT_DELAY;
        throw new Error('stream 429');
      }
      if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      let data: string[] = [];
      let event = '';
      const arm = (): void => { window.clearTimeout(stall); stall = window.setTimeout(() => mine.abort(), STALL_MS); };
      arm();
      const line = (l: string): void => {
        if (closed) return;
        if (l === '') {
          if (data.length && (event === '' || event === 'message')) {
            delay = MIN_DELAY; // a first real message proves the stream works
            fails = 0; setPolling(false);
            try { onMessage({ data: data.join('\n') }); } catch (e) { console.error('stream handler failed:', e); }
          }
          data = []; event = '';
          return;
        }
        if (l.startsWith(':')) return; // comment / heartbeat
        const i = l.indexOf(':');
        const field = i === -1 ? l : l.slice(0, i);
        let value = i === -1 ? '' : l.slice(i + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'data') data.push(value);
        else if (field === 'event') event = value;
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        arm();
        gotBytes = true; lastByteAt = Date.now();
        if (polling) { fails = 0; setPolling(false); }
        buf += value;
        let m: RegExpExecArray | null;
        while ((m = /\r\n|\n|\r/.exec(buf))) {
          // a lone CR at the very end of a chunk may be the first half of CRLF: wait for the next chunk
          if (m[0] === '\r' && m.index + 1 === buf.length) break;
          line(buf.slice(0, m.index));
          buf = buf.slice(m.index + m[0].length);
        }
      }
    } catch {
      /* aborted by close(), the stall watchdog, or a network failure: reconnect below */
    } finally {
      window.clearTimeout(stall);
      running = false;
      const wasForced = forced;
      forced = false;
      if (!closed && !fatal) {
        const lived = Date.now() - startedAt;
        if (connectionHealthy(gotBytes, lived)) fails = 0;
        else if (!wasForced && ++fails >= FAILS_BEFORE_POLLING) setPolling(true);
        if (lived >= 30000) delay = MIN_DELAY; // lived long enough: a normal drop, not a flapping server
        const wait = wasForced ? 0 : (nextDelay || delay) * (0.75 + Math.random() * 0.5); // jitter: many tabs do not reconnect in the same instant
        if (nextDelay) blockedUntil = Date.now() + nextDelay * 0.75;
        nextDelay = 0;
        retryTimer = window.setTimeout(() => void run(), wait);
        if (!wasForced) delay = Math.min(delay * 2, MAX_DELAY);
      } else if (fatal) { dead = true; setPolling(false); }
    }
  }

  // wake-ups: do not wait for the backoff or the 45 s watchdog
  function wake(): void {
    if (closed) return;
    const now = Date.now();
    const act = wakeDecision({ dead, blockedUntil, lastWakeAt, running, lastByteAt, fails, lastAttemptAt }, now);
    if (act === 'ignore') return;
    lastWakeAt = now;
    hooks.refetch?.();
    if (act === 'refetch') return;
    if (running) { forced = true; ctl?.abort(); return; }
    window.clearTimeout(retryTimer); // the backoff delay itself is kept: a wake only moves one attempt forward
    void run();
  }
  const onVisible = (): void => { if (!document.hidden) wake(); };
  const onPageShow = (e: PageTransitionEvent): void => { if (e.persisted) wake(); };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', onPageShow);

  void run();
  return {
    close() {
      closed = true;
      window.clearTimeout(retryTimer);
      setPolling(false);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', onPageShow);
      ctl?.abort();
    },
  };
}
