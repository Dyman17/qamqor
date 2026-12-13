/**
 * Polling for views: one request at a time (the next wait starts after the previous one ends), nothing while the tab is hidden,
 * and an immediate refresh when it becomes visible again. `tick` may return early to skip a round; its errors are swallowed
 * (the shell banner reports the network state). Returns a stop function.
 */
export function startPolling(tick: () => Promise<void>, ms: number): () => void {
  let timer = 0;
  let running = false;
  let stopped = false;
  let due = false; // a round was skipped because the tab was hidden
  const arm = () => { window.clearTimeout(timer); if (!stopped) timer = window.setTimeout(() => void run(), ms); };
  async function run(): Promise<void> {
    if (stopped || running) return;
    if (document.hidden) { due = true; return; }
    due = false;
    running = true;
    try { await tick(); } catch { /* see above */ } finally { running = false; arm(); }
  }
  const onVisible = () => { if (!stopped && due && !document.hidden && !running) void run(); };
  document.addEventListener('visibilitychange', onVisible);
  arm();
  return () => { stopped = true; window.clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
}
