const QUIET_MS = 600;
const FALLBACK_MS = 4000;

// The LCP API emits candidates, but has no final-entry event. After load, allow
// a quiet window for late paints. Trusted input ends LCP reporting in Chromium.
export function afterLandingLcp(root: HTMLElement, onReady: () => void): () => void {
  let observer: PerformanceObserver | undefined;
  let loaded = false;
  let hasCandidate = false;
  let quietTimer = 0;
  let fallbackTimer = 0;
  let finished = false;
  let checkingImages = false;
  const checkedSources = new WeakMap<HTMLImageElement, string>();

  function cleanup(): void {
    observer?.disconnect();
    clearTimeout(quietTimer);
    clearTimeout(fallbackTimer);
    window.removeEventListener('load', onLoad);
    window.removeEventListener('click', onInput, true);
    window.removeEventListener('keydown', onInput, true);
  }

  function finish(reason: 'input' | 'quiet' | 'timeout' | 'unsupported'): void {
    if (finished) return;
    finished = true;
    cleanup();
    performance.mark('landing-lcp-finalized', { detail: reason });
    onReady();
  }

  function onInput(event: Event): void {
    if (!event.isTrusted) return;
    if (event instanceof KeyboardEvent && ['Alt', 'Control', 'Meta', 'Shift'].includes(event.key)) return;
    finish('input');
  }

  function waitForQuiet(): void {
    if (!loaded || !hasCandidate || checkingImages) return;
    clearTimeout(quietTimer);
    quietTimer = window.setTimeout(onQuiet, QUIET_MS);
  }

  function onQuiet(): void {
    // On a deep link or tall screen the storyboard can produce a later LCP
    // candidate. Give its visible images a paint and another quiet window.
    const images = [...root.querySelectorAll<HTMLImageElement>('img[data-near-src][src], .stage-poster.on[src]')].filter(image => {
      if (checkedSources.get(image) === image.currentSrc) return false;
      const rect = image.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight;
    });
    if (images.length) {
      checkingImages = true;
      void Promise.allSettled(images.map(image => image.decode())).then(() => {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (finished) return;
          images.forEach(image => checkedSources.set(image, image.currentSrc));
          checkingImages = false;
          waitForQuiet();
        }));
      });
      return;
    }
    // A candidate may be queued for delivery when the timer runs.
    if (observer?.takeRecords().length) waitForQuiet();
    else finish('quiet');
  }

  function onLoad(): void {
    loaded = true;
    if (!observer) {
      finish('unsupported');
      return;
    }
    fallbackTimer = window.setTimeout(() => finish('timeout'), FALLBACK_MS);
    waitForQuiet();
  }

  if (typeof PerformanceObserver !== 'undefined' &&
      PerformanceObserver.supportedEntryTypes?.includes('largest-contentful-paint')) {
    observer = new PerformanceObserver((entries) => {
      if (!entries.getEntries().length) return;
      hasCandidate = true;
      waitForQuiet();
    });
    observer.observe({ type: 'largest-contentful-paint', buffered: true });
    window.addEventListener('click', onInput, { capture: true, passive: true });
    window.addEventListener('keydown', onInput, true);
  }
  if (document.readyState === 'complete') onLoad();
  else window.addEventListener('load', onLoad, { once: true });

  return () => {
    finished = true;
    cleanup();
  };
}
