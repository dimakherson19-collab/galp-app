/**
 * CMegaRuntime/bridge.mjs
 * Прошарок між інтерфейсом (index.html / сервер) та ядром core.mjs + майбутнім C/C++ WASM.
 */

import { CMegaCore, KERNEL_STATES } from './core.mjs';

const VALID_THEMES = ['dark', 'light', 'yellow', 'newyear', 'gasmask'];
const VALID_LANGS = ['uk', 'en', 'de', 'fr', 'pl', 'ja', 'zh', 'es', 'pt', 'ko', 'it', 'tr'];

export function createRuntimeBridge(options = {}) {
  const core = new CMegaCore(options.manifest);

  core.registerModule('commands', {
    init() {
      core.setState('commandsReady', true);
    },
  });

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
      core.setState('security', {
        challengeId: null,
        token: null,
        blocked: false,
        forceMode: 'allow',
      });
    },
  });

  async function tryAttachWasm(wasmUrl) {
    const url = wasmUrl || core.manifest?.backend?.wasmEntry;
    if (!url || typeof WebAssembly === 'undefined' || typeof fetch !== 'function') {
      return { attached: false, backend: 'js' };
    }
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return { attached: false, backend: 'js' };
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('wasm')) return { attached: false, backend: 'js' };
      const bytes = await res.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(bytes, {});
      core.attachBackend('wasm', instance.exports);
      core.pushCommand(`wasm_core --attached="${url}"`, 'done');
      return { attached: true, backend: 'wasm', exports: Object.keys(instance.exports || {}) };
    } catch {
      core.attachBackend('js', null);
      return { attached: false, backend: 'js' };
    }
  }

  function computeChecksum(text) {
    const backend = core.getBackend();
    if (backend.kind === 'wasm' && typeof backend.exports?.cmega_checksum === 'function') {
      const input = String(text || '');
      let acc = 0;
      for (let i = 0; i < input.length; i++) {
        acc = backend.exports.cmega_checksum(acc, input.charCodeAt(i));
      }
      return (acc >>> 0).toString(16).padStart(8, '0');
    }
    const s = String(text || '');
    let hash = 2166136261;
    for (let i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  const bridge = {
    STATES: KERNEL_STATES,
    core,

    async init(manifestOverride) {
      const diag = await core.init(manifestOverride);
      core.pushCommand(`cmega_init --v=${diag.version} --backend=${diag.backend}`, 'done');
      return diag;
    },

    async boot(steps) {
      return core.runBootPipeline(steps);
    },

    async stop() {
      return core.stop();
    },

    on(event, handler) { return core.on(event, handler); },
    once(event, handler) { return core.once(event, handler); },
    off(event, handler) { return core.off(event, handler); },

    setTheme(theme) {
      const valid = VALID_THEMES.includes(theme) ? theme : 'dark';
      return core.setState('theme', valid);
    },

    setLanguage(lang) {
      const valid = VALID_LANGS.includes(lang) ? lang : 'uk';
      return core.setState('lang', valid);
    },

    setScreen(screenId) {
      return core.setState('screen', String(screenId || 'screen-studio'));
    },

    setTab(tabId) {
      return core.setState('tab', String(tabId || 'home'));
    },

    setFilters(filters) {
      const next = {
        dangers: Array.isArray(filters?.dangers) ? [...filters.dangers] : [],
        almond: typeof filters?.almond === 'string' ? filters.almond : 'all',
        supplies: typeof filters?.supplies === 'string' ? filters.supplies : 'all',
      };
      return core.setState('filters', next);
    },

    resetFilters() {
      return core.setState('filters', { dangers: [], almond: 'all', supplies: 'all' });
    },

    setSecurity(patch) {
      const prev = core.getState('security') || {
        challengeId: null,
        token: null,
        blocked: false,
        forceMode: 'allow',
      };
      return core.setState('security', { ...prev, ...(patch || {}) });
    },

    setForceMode(mode) {
      return bridge.setSecurity({ forceMode: mode === '0.5' ? '0.5' : 'allow' });
    },

    pushCommand(text, state = 'active') {
      return core.pushCommand(text, state);
    },

    updateLastCommand(text, state = 'active') {
      return core.updateLastCommand(text, state);
    },

    getCommands() {
      return core.getCommands();
    },

    tryAttachWasm,
    computeChecksum,

    getSnapshot() {
      return core.getState();
    },

    getDiagnostics() {
      return core.getDiagnostics();
    },
  };

  return bridge;
}

export default createRuntimeBridge;