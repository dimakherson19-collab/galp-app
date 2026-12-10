const crypto = require('node:crypto');

let getConnectorStatus = () => ({ ok: true, mode: 'vercel', status: 'online' });
for (const candidate of ['../connector', '../server/connector']) {
  try {
    const mod = require(candidate);
    if (mod && typeof mod.getConnectorStatus === 'function') {
      getConnectorStatus = mod.getConnectorStatus;
      break;
    }
  } catch {}
}

const CHALLENGE_TTL_MS = 3 * 60 * 1000;
const TOKEN_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS_PER_WINDOW = 5;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MIN_HOLD_DURATION_MS = 4500;

const SERVER_SECRET = process.env.SERVER_SECRET || 'galp-static-secret-key-2026';

const challenges = new Map();
const usedChallenges = new Map();
const issuedTokens = new Map();
const attemptBuckets = new Map();

let checkCounter = 0;

function cleanupExpired() {
  const now = Date.now();
  for (const [id, item] of challenges.entries()) {
    if (now > item.expiresAt || item.used) challenges.delete(id);
  }
  for (const [id, exp] of usedChallenges.entries()) {
    if (now > exp) usedChallenges.delete(id);
  }
  for (const [token, info] of issuedTokens.entries()) {
    if (now > info.expiresAt) issuedTokens.delete(token);
  }
  for (const [key, bucket] of attemptBuckets.entries()) {
    if (now - bucket.windowStart > RATE_LIMIT_WINDOW_MS && now > bucket.blockedUntil) {
      attemptBuckets.delete(key);
    }
  }
}

function getClientKey(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'remote';
}

function checkRateLimit(clientKey) {
  const now = Date.now();
  let bucket = attemptBuckets.get(clientKey);

  if (!bucket || now - bucket.windowStart > RATE_LIMIT_WINDOW_MS) {
    bucket = { count: 0, windowStart: now, blockedUntil: 0 };
  }

  if (bucket.blockedUntil > now) {
    const retryAfterSec = Math.ceil((bucket.blockedUntil - now) / 1000);
    return {
      allowed: false,
      retryAfterSec,
      reason: `Ліміт спроб вичерпано (${MAX_ATTEMPTS_PER_WINDOW}/хв). Зачекайте ${retryAfterSec} сек.`,
    };
  }

  bucket.count += 1;
  if (bucket.count > MAX_ATTEMPTS_PER_WINDOW) {
    bucket.blockedUntil = now + RATE_LIMIT_WINDOW_MS;
    attemptBuckets.set(clientKey, bucket);
    const retryAfterSec = Math.ceil((bucket.blockedUntil - now) / 1000);
    return {
      allowed: false,
      retryAfterSec,
      reason: `Ліміт спроб вичерпано (${MAX_ATTEMPTS_PER_WINDOW}/хв). Зачекайте ${retryAfterSec} сек.`,
    };
  }

  attemptBuckets.set(clientKey, bucket);
  return { allowed: true, remaining: MAX_ATTEMPTS_PER_WINDOW - bucket.count };
}

function calculateSuspicionScore({ trapName, trapCode, trapExtra, trapTriggered, forceMode }) {
  if (
    trapTriggered ||
    (trapName && trapName.trim()) ||
    (trapCode && trapCode.trim()) ||
    (trapExtra && trapExtra.trim())
  ) {
    return 0.1;
  }
  if (forceMode === 'block' || forceMode === '0.1' || forceMode === '0.0') return 0.1;
  if (forceMode === 'captcha' || forceMode === '0.5') return 0.5;
  if (forceMode === 'allow' || forceMode === '1.0') return 1.0;

  checkCounter += 1;
  return checkCounter % 2 === 0 ? 0.5 : 0.9;
}

function signData(payloadBase64) {
  return crypto.createHmac('sha256', SERVER_SECRET).update(payloadBase64).digest('base64url');
}

function createChallenge(now = Date.now()) {
  const expiresAt = now + CHALLENGE_TTL_MS;
  const rawId = crypto.randomBytes(12).toString('hex');
  const payload = {
    id: rawId,
    iat: now,
    exp: expiresAt,
  };
  const payloadBase64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = signData(payloadBase64);
  const challengeId = `${payloadBase64}.${sig}`;

  challenges.set(challengeId, { createdAt: now, expiresAt, used: false });
  return challengeId;
}

function consumeChallenge(challengeId) {
  if (!challengeId || typeof challengeId !== 'string') {
    return { ok: false, reason: 'Відсутній challengeId.' };
  }

  if (usedChallenges.has(challengeId)) {
    return { ok: false, reason: 'Завдання вже використане.' };
  }

  const parts = challengeId.split('.');
  if (parts.length !== 2) {
    return { ok: false, reason: 'Некоректний формат challengeId.' };
  }

  const [payloadBase64, sig] = parts;
  const expectedSig = signData(payloadBase64);
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);

  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { ok: false, reason: 'Недійсний підпис challengeId.' };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadBase64, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'Пошкоджені дані challengeId.' };
  }

  if (!payload || typeof payload.exp !== 'number') {
    return { ok: false, reason: 'Неповні дані challengeId.' };
  }

  const localEntry = challenges.get(challengeId);
  if (localEntry?.used) {
    return { ok: false, reason: 'Завдання вже використане.' };
  }

  const effectiveExp = Math.min(payload.exp, localEntry?.expiresAt || payload.exp);
  if (Date.now() > effectiveExp) {
    return { ok: false, reason: 'Час дії завдання сплив.' };
  }

  challenges.delete(challengeId);
  usedChallenges.set(challengeId, payload.exp);

  return { ok: true };
}

function createSignedToken(score, blocked) {
  const now = Date.now();
  const payload = {
    iat: now,
    exp: now + TOKEN_TTL_MS,
    score,
    blocked: Boolean(blocked),
    nonce: crypto.randomBytes(6).toString('hex'),
  };
  const payloadBase64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = signData(payloadBase64);
  const token = `${payloadBase64}.${sig}`;

  issuedTokens.set(token, {
    createdAt: now,
    expiresAt: payload.exp,
    score,
    blocked: Boolean(blocked),
  });

  return token;
}

function verifySignedToken(token) {
  if (!token || typeof token !== 'string') return { valid: false, reason: 'Відсутній токен.' };
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false, reason: 'Некоректний формат токена.' };

  const [payloadBase64, sig] = parts;
  const expectedSig = signData(payloadBase64);
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);

  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { valid: false, reason: 'Недійсний підпис токена.' };
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadBase64, 'base64url').toString('utf8'));
    if (Date.now() > payload.exp) return { valid: false, reason: 'Термін дії токена сплив.' };
    if (payload.blocked) return { valid: false, reason: 'Доступ заблоковано.' };
    return { valid: true, score: payload.score };
  } catch {
    return { valid: false, reason: 'Пошкоджені дані токена.' };
  }
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function parseJsonBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 64) {
        reject(new Error('Завеликий запит'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Некоректний JSON'));
      }
    });
    req.on('error', reject);
  });
}

module.exports = async (req, res) => {
  cleanupExpired();

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  const fullUrl = String(req.url || '');
  const clientKey = getClientKey(req);

  if (req.method === 'GET' && fullUrl.includes('/challenge')) {
    const limit = checkRateLimit(clientKey);
    if (!limit.allowed) {
      return sendJson(res, 429, { ok: false, retryAfterSec: limit.retryAfterSec, reason: limit.reason });
    }
    const now = Date.now();
    const challengeId = createChallenge(now);
    return sendJson(res, 200, {
      ok: true,
      challengeId,
      expiresInMs: CHALLENGE_TTL_MS,
      remainingAttempts: limit.remaining,
    });
  }

  if (req.method === 'GET' && fullUrl.includes('/connector/status')) {
    try {
      return sendJson(res, 200, getConnectorStatus());
    } catch (err) {
      return sendJson(res, 500, { ok: false, reason: err.message || 'Помилка статусу коннектора.' });
    }
  }

  if (req.method === 'POST' && fullUrl.includes('/verify-human')) {
    const limit = checkRateLimit(clientKey);
    if (!limit.allowed) {
      return sendJson(res, 429, { ok: false, retryAfterSec: limit.retryAfterSec, reason: limit.reason });
    }
    try {
      const body = await parseJsonBody(req);
      const { challengeId, trapName, trapCode, trapExtra, trapTriggered, holdCompleted, holdDurationMs, forceMode } = body || {};

      const challengeCheck = consumeChallenge(challengeId);
      if (!challengeCheck.ok) {
        return sendJson(res, 400, { ok: false, reason: challengeCheck.reason });
      }

      const score = calculateSuspicionScore({ trapName, trapCode, trapExtra, trapTriggered, forceMode });

      if (score <= 0.1) {
        const token = createSignedToken(score, true);
        return sendJson(res, 200, { ok: true, status: 'blocked', score, token, reason: 'Заблоковано (низький бал підозрілості).' });
      }

      if (score === 0.5) {
        const validHold = Boolean(holdCompleted) && typeof holdDurationMs === 'number' && holdDurationMs >= MIN_HOLD_DURATION_MS;
        if (!validHold) {
          const nextChallengeId = createChallenge(Date.now());
          return sendJson(res, 200, { ok: true, status: 'extra_check', score: 0.5, nextChallengeId });
        }
        const token = createSignedToken(0.85, false);
        return sendJson(res, 200, { ok: true, status: 'confirmed', score: 0.85, token });
      }

      const token = createSignedToken(score, false);
      return sendJson(res, 200, { ok: true, status: 'confirmed', score, token });
    } catch (err) {
      return sendJson(res, 400, { ok: false, reason: err.message || 'Помилка запиту.' });
    }
  }

  if (req.method === 'POST' && fullUrl.includes('/verify-token')) {
    try {
      const body = await parseJsonBody(req);
      const result = verifySignedToken(body?.token);
      if (!result.valid) return sendJson(res, 401, { ok: false, reason: result.reason });
      return sendJson(res, 200, { ok: true, score: result.score });
    } catch {
      return sendJson(res, 400, { ok: false, reason: 'Помилка перевірки токена.' });
    }
  }

  sendJson(res, 404, { ok: false, reason: 'Не знайдено: ' + fullUrl });
};
