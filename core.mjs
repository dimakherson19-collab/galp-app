/**
 * CMegaRuntime/core.mjs
 * Головне ядро: життєвий цикл, шина подій, реєстр модулів, стан і журнал команд.
 * Без зовнішніх залежностей — працює і в браузері (Vite), і в Node.js.
 */

export const KERNEL_STATES = Object.freeze({
  IDLE: 'idle',
  INITIALIZING: 'initializing',
  BOOTING: 'booting',
  READY: 'ready',
  DEGRADED: 'degraded',
  STOPPED: 'stopped',
});

export class CMegaCore {
  /** @type {string} */
  status = KERNEL_STATES.IDLE;

  /** @type {number} */
  startedAt = 0;

  /** @type {Record<string, any>} */
  manifest = {
    name: 'CMegaRuntime',
    version: '1.0.0',
    modules: {},
  };

  /** @type {Map<string, Set<Function>>} */
  #listeners = new Map();

  /** @type {Map<string, { name: string, enabled: boolean, instance: any, started: boolean }>} */
  #modules = new Map();

  /** @type {Map<string, any>} */
  #state = new Map();

  /** @type {Array<{ text: string, state: string, ts: number }>} */
  #commands = [];

  /** @type {number} */
  #maxCommands = 120;

  /** @type {{ kind: 'js' | 'wasm', exports: any }} */
  #backend = { kind: 'js', exports: null };

  constructor(manifest) {
    if (manifest && typeof manifest === 'object') {
      this.manifest = { ...this.manifest, ...manifest };
    }
  }

  on(event, handler) {
    if (typeof handler !== 'function') return () => {};
    if (!this.#listeners.has(event)) {
      this.#listeners.set(event, new Set());
    }
    this.#listeners.get(event).add(handler);
    return () => this.off(event, handler);
  }

  once(event, handler) {
    const off = this.on(event, (payload) => {
      off();
      handler(payload);
    });
    return off;
  }

  off(event, handler) {
    const bucket = this.#listeners.get(event);
    if (!bucket) return;
    bucket.delete(handler);
    if (bucket.size === 0) this.#listeners.delete(event);
  }

  emit(event, payload) {
    const bucket = this.#listeners.get(event);
    if (!bucket) return;
    for (const handler of [...bucket]) {
      try {
        handler(payload);
      } catch (err) {
        console.error(`[CMegaRuntime] Помилка в обробнику події "${event}":`, err);
      }
    }
  }

  async init(manifestOverride) {
    if (manifestOverride && typeof manifestOverride === 'object') {
      this.manifest = { ...this.manifest, ...manifestOverride };
    }
    if (this.status !== KERNEL_STATES.IDLE && this.status !== KERNEL_STATES.STOPPED) {
      return this.getDiagnostics();
    }

    this.#setStatus(KERNEL_STATES.INITIALIZING);
    this.startedAt = Date.now();

    for (const mod of this.#modules.values()) {
      if (!mod.enabled) continue;
      if (mod.instance && typeof mod.instance.init === 'function') {
        try {
          await mod.instance.init(this);
          mod.started = true;
          this.emit('module:ready', { name: mod.name });
        } catch (err) {
          this.#setStatus(KERNEL_STATES.DEGRADED);
          this.emit('module:error', { name: mod.name, error: err });
        }
      } else {
        mod.started = true;
      }
    }

    this.emit('core:init', this.getDiagnostics());
    return this.getDiagnostics();
  }

  registerModule(name, instance, options = {}) {
    const manifestEntry = this.manifest?.modules?.[name];
    const enabled =
      typeof options.enabled === 'boolean'
        ? options.enabled
        : typeof manifestEntry?.enabled === 'boolean'
          ? manifestEntry.enabled
          : true;

    this.#modules.set(name, {
      name,
      enabled,
      instance: instance || null,
      started: false,
    });
    this.emit('module:registered', { name, enabled });
    return this;
  }

  getModule(name) {
    return this.#modules.get(name)?.instance ?? null;
  }

  listModules() {
    return [...this.#modules.values()].map((m) => ({
      name: m.name,
      enabled: m.enabled,
      started: m.started,
    }));
  }

  attachBackend(kind, exportsObj = null) {
    this.#backend = {
      kind: kind === 'wasm' && exportsObj ? 'wasm' : 'js',
      exports: exportsObj || null,
    };
    this.emit('backend:change', { kind: this.#backend.kind });
    return this.#backend.kind;
  }

  getBackend() {
    return { ...this.#backend };
  }

  getState(key) {
    if (typeof key === 'string') return this.#state.get(key);
    return Object.fromEntries(this.#state.entries());
  }

  setState(key, value) {
    const prev = this.#state.get(key);
    this.#state.set(key, value);
    this.emit('state:change', { key, value, prev });
    this.emit(`state:${key}`, value);
    return value;
  }

  pushCommand(text, state = 'active') {
    for (const item of this.#commands) {
      if (item.state === 'active') item.state = 'done';
    }
    const entry = {
      text: String(text),
      state: state === 'active' || state === 'warn' || state === 'done' ? state : 'active',
      ts: Date.now(),
    };
    this.#commands.push(entry);
    if (this.#commands.length > this.#maxCommands) {
      this.#commands = this.#commands.slice(this.#commands.length - this.#maxCommands);
    }
    this.emit('commands:update', this.getCommands());
    return entry;
  }

  updateLastCommand(text, state = 'active') {
    if (this.#commands.length === 0) {
      return this.pushCommand(text, state);
    }
    const last = this.#commands[this.#commands.length - 1];
    last.text = String(text);
    last.state = state === 'active' || state === 'warn' || state === 'done' ? state : last.state;
    last.ts = Date.now();
    this.emit('commands:update', this.getCommands());
    return last;
  }

  getCommands() {
    return this.#commands.map((c) => ({ ...c }));
  }

  async runBootPipeline(steps = []) {
    this.#setStatus(KERNEL_STATES.BOOTING);
    this.emit('boot:start', { count: steps.length });

    for (const step of steps) {
      if (this.status === KERNEL_STATES.STOPPED) break;
      const name = step?.name || 'step';
      this.emit('boot:step:start', { name });
      try {
        const result = typeof step?.run === 'function' ? await step.run(this) : undefined;
        this.emit('boot:step:done', { name, result });
        if (result && result.halt === true) {
          this.#setStatus(KERNEL_STATES.DEGRADED);
          this.emit('boot:halted', { name, reason: result.reason || 'blocked' });
          return { ok: false, haltedAt: name };
        }
      } catch (err) {
        this.emit('boot:step:error', { name, error: err });
        this.#setStatus(KERNEL_STATES.DEGRADED);
        return { ok: false, error: err, failedAt: name };
      }
    }

    this.#setStatus(KERNEL_STATES.READY);
    this.emit('boot:ready', this.getDiagnostics());
    return { ok: true };
  }

  async stop() {
    for (const mod of this.#modules.values()) {
      if (mod.started && mod.instance && typeof mod.instance.destroy === 'function') {
        try {
          await mod.instance.destroy(this);
        } catch (err) {
          console.error(`[CMegaRuntime] Помилка зупинки модуля "${mod.name}":`, err);
        }
      }
      mod.started = false;
    }
    this.#setStatus(KERNEL_STATES.STOPPED);
    this.emit('core:stop', { ts: Date.now() });
  }

  getDiagnostics() {
    return {
      name: this.manifest?.name || 'CMegaRuntime',
      version: this.manifest?.version || '1.0.0',
      codename: this.manifest?.codename || 'MEGA-CORE',
      status: this.status,
      backend: this.#backend.kind,
      uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
      commandCount: this.#commands.length,
      modules: this.listModules(),
      state: this.getState(),
    };
  }

  #setStatus(next) {
    const prev = this.status;
    this.status = next;
    if (prev !== next) {
      this.emit('core:status', { prev, next });
    }
  }
}

export function createCore(manifest) {
  return new CMegaCore(manifest);
}