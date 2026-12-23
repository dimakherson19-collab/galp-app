const TOUCH_SELECTOR = [
  'button', 'a', 'summary', '[role="button"]',
  '.drawer-item', '.filter-chip', '.danger-chip',
  '.almond-chip', '.supplies-chip', '.cmd-monitor-btn',
  '.mode-btn', '.tab-trigger',
].join(', ');

function requestFrame(cb) {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return globalThis.requestAnimationFrame(cb);
  }
  return setTimeout(() => cb(Date.now()), 16);
}

function cancelFrame(id) {
  if (typeof globalThis.cancelAnimationFrame === 'function') {
    globalThis.cancelAnimationFrame(id);
    return;
  }
  clearTimeout(id);
}

export function createFrameScheduler() {
  const pending = new Map();
  let rafId = null;
  let scheduled = 0, flushed = 0, coalesced = 0, lastFrameMs = 0;

  function flush() {
    if (rafId !== null) { cancelFrame(rafId); rafId = null; }
    if (pending.size === 0) return 0;

    const start = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    const tasks = [...pending.entries()];
    pending.clear();

    for (const [key, fn] of tasks) {
      try { fn(); }
      catch (err) { console.error(`[CMegaRuntime2B:perf] Помилка у задачі кадру "${key}":`, err); }
      flushed += 1;
    }

    const end = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    lastFrameMs = Number((end - start).toFixed(3));
    return tasks.length;
  }

  function schedule(key, fn) {
    if (typeof fn !== 'function') return;
    if (pending.has(key)) coalesced += 1;
    pending.set(key, fn);
    scheduled += 1;
    if (rafId === null) {
      rafId = requestFrame(() => { rafId = null; flush(); });
    }
  }

  function cancel(key) {
    pending.delete(key);
    if (pending.size === 0 && rafId !== null) { cancelFrame(rafId); rafId = null; }
  }

  function clear() {
    pending.clear();
    if (rafId !== null) { cancelFrame(rafId); rafId = null; }
  }

  function getStats() {
    return { scheduled, flushed, coalesced, pendingCount: pending.size, lastFrameMs };
  }

  return { schedule, cancel, flush, clear, getStats };
}

export function applyTouchOptimizations(root) {
  const scope = root || (typeof document !== 'undefined' ? document : null);
  if (!scope || typeof scope.querySelectorAll !== 'function') return 0;
  const nodes = scope.querySelectorAll(TOUCH_SELECTOR);
  let count = 0;
  for (const el of nodes) {
    if (el instanceof HTMLElement) {
      if (!el.style.touchAction) el.style.touchAction = 'manipulation';
      el.style.webkitTapHighlightColor = 'transparent';
      count += 1;
    }
  }
  return count;
}