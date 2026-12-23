const DEFAULT_FALLBACK_CODE = 'GALP-CONN-20-FB';

export function resolveApiBase() {
  if (typeof window !== 'undefined' && window.location && window.location.port === '5500') {
    return 'http://127.0.0.1:3000';
  }
  return '';
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createNetworkClient(options = {}) {
  const apiBase = typeof options.apiBase === 'string' ? options.apiBase : resolveApiBase();
  const defaultTimeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : 2500;
  const defaultRetries = typeof options.retries === 'number' ? options.retries : 1;
  const fallbackCode = options.fallbackCode || DEFAULT_FALLBACK_CODE;

  let requests = 0, retriesUsed = 0, failures = 0, lastLatencyMs = 0;

  async function requestRaw(url, init = {}, reqOptions = {}) {
    const timeoutMs = typeof reqOptions.timeoutMs === 'number' ? reqOptions.timeoutMs : defaultTimeoutMs;
    const retries = typeof reqOptions.retries === 'number' ? reqOptions.retries : defaultRetries;
    const retryDelayMs = typeof reqOptions.retryDelayMs === 'number' ? reqOptions.retryDelayMs : 250;
    let lastErr = null;

    for (let attempt = 0; attempt <= retries; attempt += 1) {
      requests += 1;
      if (attempt > 0) retriesUsed += 1;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const started = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();

      try {
        const res = await fetch(url, { cache: 'no-store', ...init, signal: controller.signal });
        const ended = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
        lastLatencyMs = Number((ended - started).toFixed(2));
        return res;
      } catch (err) {
        lastErr = err;
        if (attempt < retries) await delay(retryDelayMs * (attempt + 1));
      } finally {
        clearTimeout(timer);
      }
    }

    failures += 1;
    throw lastErr || new Error('Мережева помилка');
  }

  async function ping(url, timeoutMs = 2000, retries = 1) {
    if (!url || typeof url !== 'string' || !url.trim()) return false;
    try {
      const res = await requestRaw(url.trim(), { method: 'GET' }, { timeoutMs, retries });
      return Boolean(res && res.ok);
    } catch { return false; }
  }

  async function probeDataCenterWithFallback() {
    const primaryOk = await ping(`${apiBase}/api/connector/status`, 2000, 1);
    if (primaryOk) return { responded: true, viaFallback: false };
    const fallbackOk = await ping(`${apiBase}/api/connector/fallback`, 1500, 0);
    return { responded: fallbackOk, viaFallback: true, fallbackCode };
  }

  async function requestChallenge() {
    try {
      const res = await requestRaw(`${apiBase}/api/challenge`, { method: 'GET' }, { timeoutMs: 3000, retries: 1 });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) return { ok: false, reason: data?.reason || 'Сервер недоступний.' };
      return { ok: true, challengeId: data.challengeId };
    } catch { return { ok: false, reason: 'Сервер недоступний.' }; }
  }

  async function verifyHuman(payload) {
    try {
      const res = await requestRaw(
        `${apiBase}/api/verify-human`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
        { timeoutMs: 4000, retries: 0 },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        if (data?.reason) {
          return { ok: false, reason: data.reason.startsWith('Помилка перевірки') ? data.reason : `Помилка перевірки: ${data.reason}` };
        }
        if (res.status === 404) return { ok: false, reason: 'Помилка перевірки: маршрут /api/verify-human не знайдено (404).' };
        if (res.status === 429) return { ok: false, reason: 'Помилка перевірки: занадто багато запитів (429).' };
        return { ok: false, reason: `Помилка перевірки: сервер повернув статус HTTP ${res.status}.` };
      }
      return data;
    } catch (err) {
      return { ok: false, reason: `Помилка перевірки: не вдалося з’єднатися з сервером (${err?.message || 'мережева помилка'}).` };
    }
  }

  async function verifyToken(token) {
    if (!token) return { ok: false };
    try {
      const res = await requestRaw(
        `${apiBase}/api/verify-token`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) },
        { timeoutMs: 3000, retries: 1 },
      );
      return await res.json().catch(() => ({ ok: false }));
    } catch { return { ok: false }; }
  }

  function getStats() {
    return { apiBase: apiBase || '(same-origin)', requests, retriesUsed, failures, lastLatencyMs };
  }

  return { apiBase, fallbackCode, ping, probeDataCenterWithFallback, requestChallenge, verifyHuman, verifyToken, getStats };
}