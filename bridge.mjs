import { CMegaCore2B, KERNEL_STATES } from './core.mjs';
import { createFrameScheduler, applyTouchOptimizations } from './perf/scheduler.mjs';
import { createNetworkClient } from './network/client.mjs';

const VALID_THEMES = ['dark', 'light', 'yellow', 'newyear', 'gasmask'];
const VALID_LANGS = ['uk', 'en', 'de', 'fr', 'pl', 'ja', 'zh', 'es', 'pt', 'ko', 'it', 'tr'];

export function createRuntimeBridge(options = {}) {
  const core = new CMegaCore2B(options.manifest);
  const scheduler = createFrameScheduler();
  const network = createNetworkClient(options.network);

  core.registerModule('commands', { init() { core.setState('commandsReady', true); } });
  core.registerModule('ui', {
    init() {
      if (!core.getState('theme')) core.setState('theme', 'dark');
      if (!core.getState('lang')) core.setState('lang', 'uk');
      if (!core.getState('screen')) core.setState('screen', 'screen-studio');
      if (!core.getState('tab')) core.setState('tab', 'home');
    },
  });
  core.registerModule('filters', {
    init() {
      if (!core.getState('filters')) {
        core.setState('filters', { dangers: [], almond: 'all', supplies: 'all' });
      }
    },
  });
  core.registerModule('security', {
    init() {
      core.setState('security', { challengeId: null, token: null, blocked: false, forceMode: 'allow' });
    },
  });
  core.registerModule('perf', {
    init() { core.setState('perfReady', true); },
    destroy() { scheduler.clear(); },
  });
  core.registerModule('network', { init() { core.setState('networkReady', true); } });
  core.registerModule('wasm', { init() { core.setState('wasmAttached', false); } });

  async function tryAttachWasm(wasmUrl) {
    const rawUrl = wasmUrl || core.manifest?.backend?.wasmEntry;
    if (!rawUrl || typeof WebAssembly === 'undefined') return { attached: false, backend: 'js' };
    const resolvedUrl = rawUrl.startsWith('./') ? new URL(rawUrl, import.meta.url).href : rawUrl;
    try {
      if (typeof fetch !== 'function' || !(/^https?:\/\//i.test(resolvedUrl) || resolvedUrl.startsWith('/'))) {
        return { attached: false, backend: 'js' };
      }
      const res = await fetch(resolvedUrl, { cache: 'no-store' });
      if (!res.ok) return { attached: false, backend: 'js' };
      const bytes = await res.arrayBuffer();
      if (!WebAssembly.validate(bytes)) return { attached: false, backend: 'js' };

      const { instance } = await WebAssembly.instantiate(bytes, {});
      core.attachBackend('wasm', instance.exports);
      core.setState('wasmAttached', true);
      core.pushCommand(
        `wasm_core --attached="${rawUrl}" --v=${instance.exports.cmega_version_major?.() ?? 2}.${instance.exports.cmega_version_minor?.() ?? 1}`,
        'done',
      );
      return { attached: true, backend: 'wasm', exports: Object.keys(instance.exports || {}) };
    } catch {
      core.attachBackend('js', null);
      core.setState('wasmAttached', false);
      return { attached: false, backend: 'js' };
    }
  }

  function attachWasmBytes(bytes) {
    return WebAssembly.instantiate(bytes, {}).then(({ instance }) => {
      core.attachBackend('wasm', instance.exports);
      core.setState('wasmAttached', true);
      return { attached: true, backend: 'wasm', exports: Object.keys(instance.exports || {}) };
    });
  }

  function computeChecksum(text) {
    const backend = core.getBackend();
    if (backend.kind === 'wasm' && typeof backend.exports?.cmega_checksum === 'function') {
      const input = String(text || '');
      let acc = 2166136261;
      for (let i = 0; i < input.length; i += 1) {
        acc = backend.exports.cmega_checksum(acc, input.charCodeAt(i) & 0xff);
      }
      return (acc >>> 0).toString(16).padStart(8, '0');
    }
    const s = String(text || '');
    let hash = 2166136261;
    for (let i = 0; i < s.length; i += 1) {
      hash ^= s.charCodeAt(i) & 0xff;
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function matchFilterMask(itemMask, requiredMask) {
    const backend = core.getBackend();
    if (backend.kind === 'wasm' && typeof backend.exports?.cmega_filter_match === 'function') {
      return backend.exports.cmega_filter_match(itemMask >>> 0, requiredMask >>> 0) === 1;
    }
    return ((itemMask & requiredMask) >>> 0) === (requiredMask >>> 0);
  }

  const bridge = {
    STATES: KERNEL_STATES,
    core,
    perf: scheduler,
    network,

    async init(manifestOverride) {
      const diag = await core.init(manifestOverride);
      core.pushCommand(`cmega_2b_init --v=${diag.version}`, 'done');
      return diag;
    },
    async boot(steps) { return core.runBootPipeline(steps); },
    async stop() { scheduler.clear(); return core.stop(); },

    on(event, handler) { return core.on(event, handler); },
    once(event, handler) { return core.once(event, handler); },
    off(event, handler) { return core.off(event, handler); },

    schedule(key, fn) { scheduler.schedule(key, fn); },
    cancelScheduled(key) { scheduler.cancel(key); },
    flushScheduled() { return scheduler.flush(); },
    applyTouchOptimizations(root) { return applyTouchOptimizations(root); },
    getPerfStats() { return scheduler.getStats(); },
    getNetworkStats() { return network.getStats(); },

    setTheme(theme) { return core.setState('theme', VALID_THEMES.includes(theme) ? theme : 'dark'); },
    setLanguage(lang) { return core.setState('lang', VALID_LANGS.includes(lang) ? lang : 'uk'); },
    setScreen(screenId) { return core.setState('screen', String(screenId || 'screen-studio')); },
    setTab(tabId) { return core.setState('tab', String(tabId || 'home')); },
    setFilters(filters) {
      return core.setState('filters', {
        dangers: Array.isArray(filters?.dangers) ? [...filters.dangers] : [],
        almond: typeof filters?.almond === 'string' ? filters.almond : 'all',
        supplies: typeof filters?.supplies === 'string' ? filters.supplies : 'all',
      });
    },
    resetFilters() { return core.setState('filters', { dangers: [], almond: 'all', supplies: 'all' }); },
    setSecurity(patch) {
      const prev = core.getState('security') || { challengeId: null, token: null, blocked: false, forceMode: 'allow' };
      return core.setState('security', { ...prev, ...(patch || {}) });
    },
    setForceMode(mode) { return bridge.setSecurity({ forceMode: mode === '0.5' ? '0.5' : 'allow' }); },

    pushCommand(text, state = 'active') { return core.pushCommand(text, state); },
    updateLastCommand(text, state = 'active') { return core.updateLastCommand(text, state); },
    getCommands() { return core.getCommands(); },
    getCommandCount() { return core.getCommandCount(); },

    tryAttachWasm,
    attachWasmBytes,
    computeChecksum,
    matchFilterMask,

    getSnapshot() { return core.getState(); },
    getDiagnostics() {
      return {
        ...core.getDiagnostics(),
        perf: scheduler.getStats(),
        network: network.getStats(),
        cppSource: core.manifest?.backend?.cppSource || './cpp/cmega_core_2b.cpp',
      };
    },
  };

  return bridge;
}

export default createRuntimeBridge;