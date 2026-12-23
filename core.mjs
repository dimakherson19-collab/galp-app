export const KERNEL_STATES = Object.freeze({
  IDLE: 'idle',
  INITIALIZING: 'initializing',
  BOOTING: 'booting',
  READY: 'ready',
  DEGRADED: 'degraded',
  STOPPED: 'stopped',
});

const STATUS_CODE = Object.freeze({
  idle: 0,
  initializing: 1,
  booting: 2,
  ready: 3,
  degraded: 4,
  stopped: 5,
});

export class CMegaCore2B {
  status = KERNEL_STATES.IDLE;
  startedAt = 0;
  manifest = {
    name: 'CMegaRuntime2B',
    version: '2.1.0-b',
    codename: 'MEGA-CORE-2B',
    modules: {},
  };

  #listeners = new Map();
  #modules = new Map();
  #state = new Map();
  #commands = [];
  #maxCommands = 120;
  #backend = { kind: 'js', exports: null };

  constructor(manifest) {
    if (manifest && typeof manifest === 'object') {
      this.manifest = { ...this.manifest, ...manifest };
    }
  }

  on(event, handler) {
    if (typeof handler !== 'function') return () => {};
    if (!this.#listeners.has(event)) this.#listeners.set(event, new Set());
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
        console.error(`[CMegaRuntime2B] Помилка в обробнику події "${event}":`, err);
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

    this.#modules.set(name, { name, enabled, instance: instance || null, started: false });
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
    if (this.#backend.kind === 'wasm' && typeof this.#backend.exports?.cmega_status_set === 'function') {
      this.#backend.exports.cmega_status_set(STATUS_CODE[this.status] ?? 0);
    }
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

  #normalizeState(state, fallback = 'active') {
    return state === 'active' || state === 'warn' || state === 'done' ? state : fallback;
  }

  pushCommand(text, state = 'active') {
    const finalizedIndices = [];
    for (let i = 0; i < this.#commands.length; i += 1) {
      if (this.#commands[i].state === 'active') {
        this.#commands[i].state = 'done';
        finalizedIndices.push(i);
      }
    }

    const entry = {
      text: String(text),
      state: this.#normalizeState(state, 'active'),
      ts: Date.now(),
    };

    let trimmed = false;
    this.#commands.push(entry);
    if (this.#commands.length > this.#maxCommands) {
      this.#commands.shift();
      trimmed = true;
    }

    if (this.#backend.kind === 'wasm' && typeof this.#backend.exports?.cmega_cmd_push === 'function') {
      const code = entry.state === 'active' ? 0 : entry.state === 'warn' ? 1 : 2;
      this.#backend.exports.cmega_cmd_push(code);
    }

    this.emit('command:added', {
      entry,
      index: this.#commands.length - 1,
      trimmed,
      finalizedIndices,
      count: this.#commands.length,
    });
    return entry;
  }

  updateLastCommand(text, state = 'active') {
    if (this.#commands.length === 0) {
      return this.pushCommand(text, state);
    }
    const lastIdx = this.#commands.length - 1;
    const last = this.#commands[lastIdx];
    last.text = String(text);
    last.state = this.#normalizeState(state, last.state);
    last.ts = Date.now();

    this.emit('command:updated', {
      entry: last,
      index: lastIdx,
      count: this.#commands.length,
    });
    return last;
  }

  getCommands() {
    return this.#commands.map((c) => ({ ...c }));
  }

  getCommandCount() {
    return this.#commands.length;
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
          console.error(`[CMegaRuntime2B] Помилка зупинки модуля "${mod.name}":`, err);
        }
      }
      mod.started = false;
    }
    this.#setStatus(KERNEL_STATES.STOPPED);
    this.emit('core:stop', { ts: Date.now() });
  }

  getDiagnostics() {
    const wasmCount =
      this.#backend.kind === 'wasm' && typeof this.#backend.exports?.cmega_cmd_count === 'function'
        ? this.#backend.exports.cmega_cmd_count()
        : null;
    const wasmVersion =
      this.#backend.kind === 'wasm' &&
      typeof this.#backend.exports?.cmega_version_major === 'function' &&
      typeof this.#backend.exports?.cmega_version_minor === 'function'
        ? `${this.#backend.exports.cmega_version_major()}.${this.#backend.exports.cmega_version_minor()}`
        : null;

    return {
      name: this.manifest?.name || 'CMegaRuntime2B',
      version: this.manifest?.version || '2.1.0-b',
      codename: this.manifest?.codename || 'MEGA-CORE-2B',
      status: this.status,
      backend: this.#backend.kind,
      wasmVersion,
      wasmCommandCount: wasmCount,
      uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
      commandCount: this.#commands.length,
      modules: this.listModules(),
      state: this.getState(),
    };
  }

  #setStatus(next) {
    const prev = this.status;
    this.status = next;
    if (this.#backend.kind === 'wasm' && typeof this.#backend.exports?.cmega_status_set === 'function') {
      this.#backend.exports.cmega_status_set(STATUS_CODE[next] ?? 0);
    }
    if (prev !== next) {
      this.emit('core:status', { prev, next });
    }
  }
}

export function createCore(manifest) {
  return new CMegaCore2B(manifest);
}