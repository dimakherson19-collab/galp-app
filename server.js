const http = require('node:http');
const crypto = require('node:crypto');
const { getConnectorStatus } = require('./connector');

const PORT = 3000;
const HOST = '127.0.0.1';

const CHALLENGE_TTL_MS = 3 * 60 * 1000; // 3 хвилини
const TOKEN_TTL_MS = 10 * 60 * 1000; // 10 хвилин
const MAX_ATTEMPTS_PER_WINDOW = 5;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MIN_HOLD_DURATION_MS = 4500; // 5 поділок по ~1 сек

const SERVER_SECRET = process.env.SERVER_SECRET
  ? Buffer.from(process.env.SERVER_SECRET, 'utf8')
  : crypto.randomBytes(32);

const challenges = new Map();
const issuedTokens = new Map();
const attemptBuckets = new Map();

let checkCounter = 0;

function cleanupExpired() {
  const now = Date.now();
  for (const [id, item] of challenges.entries()) {
    if (now > item.expiresAt || item.used) {
      challenges.delete(id);
    }
  }
  for (const [token, info] of issuedTokens.entries()) {
    if (now > info.expiresAt) {
      issuedTokens.delete(token);
    }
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
  return req.socket?.remoteAddress || 'local';
}

function checkRateLimit(clientKey) {
  const now = Date.now();
  let bucket = attemptBuckets.get(clientKey);

  if (!bucket || now - bucket.windowStart > RATE_LIMIT_WINDOW_MS) {
    bucket = {
      count: 0,
      windowStart: now,
      blockedUntil: 0,
    };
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
  return {
    allowed: true,
    remaining: MAX_ATTEMPTS_PER_WINDOW - bucket.count,
  };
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
  if (forceMode === 'block' || forceMode === '0.1' || forceMode === '0.0') {
    return 0.1;
  }
  if (forceMode === 'captcha' || forceMode === '0.5') {
    return 0.5;
  }
  if (forceMode === 'allow' || forceMode === '1.0') {
    return 1.0;
  }

  checkCounter += 1;
  if (checkCounter % 2 === 0) {
    return 0.5;
  }
  return 0.9;
}

function signToken(payloadBase64) {
  return crypto
    .createHmac('sha256', SERVER_SECRET)
    .update(payloadBase64)
    .digest('base64url');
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
  const sig = signToken(payloadBase64);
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
  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'Відсутній токен.' };
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'Некоректний формат токена.' };
  }

  const [payloadBase64, sig] = parts;
  const expectedSig = signToken(payloadBase64);
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);

  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { valid: false, reason: 'Недійсний підпис токена.' };
  }

  const record = issuedTokens.get(token);
  if (!record) {
    return { valid: false, reason: 'Токен не знайдено на сервері.' };
  }

  if (Date.now() > record.expiresAt) {
    issuedTokens.delete(token);
    return { valid: false, reason: 'Термін дії токена сплив.' };
  }

  if (record.blocked) {
    return { valid: false, reason: 'Доступ заблоковано.' };
  }

  return {
    valid: true,
    score: record.score,
  };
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

const server = http.createServer(async (req, res) => {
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

  const urlPath = new URL(req.url, `http://${HOST}:${PORT}`).pathname;
  const clientKey = getClientKey(req);

  if (req.method === 'GET' && urlPath === '/api/challenge') {
    const limit = checkRateLimit(clientKey);
    if (!limit.allowed) {
      return sendJson(res, 429, {
        ok: false,
        retryAfterSec: limit.retryAfterSec,
        reason: limit.reason,
      });
    }

    const challengeId = crypto.randomBytes(16).toString('hex');
    const now = Date.now();

    challenges.set(challengeId, {
      createdAt: now,
      expiresAt: now + CHALLENGE_TTL_MS,
      used: false,
    });

    return sendJson(res, 200, {
      ok: true,
      challengeId,
      expiresInMs: CHALLENGE_TTL_MS,
      remainingAttempts: limit.remaining,
    });
  }

  if (req.method === 'GET' && urlPath === '/api/connector/status') {
    return sendJson(res, 200, getConnectorStatus());
  }

  if (req.method === 'POST' && urlPath === '/api/verify-human') {
    const limit = checkRateLimit(clientKey);
    if (!limit.allowed) {
      return sendJson(res, 429, {
        ok: false,
        retryAfterSec: limit.retryAfterSec,
        reason: limit.reason,
      });
    }

    try {
      const body = await parseJsonBody(req);
      const {
        challengeId,
        trapName,
        trapCode,
        trapExtra,
        trapTriggered,
        holdCompleted,
        holdDurationMs,
        forceMode,
      } = body || {};

      if (!challengeId || typeof challengeId !== 'string') {
        return sendJson(res, 400, {
          ok: false,
          reason: 'Відсутній challengeId.',
        });
      }

      const challenge = challenges.get(challengeId);
      if (!challenge) {
        return sendJson(res, 400, {
          ok: false,
          reason: 'Завдання не знайдено або вже використане.',
        });
      }

      challenges.delete(challengeId);

      if (challenge.used || Date.now() > challenge.expiresAt) {
        return sendJson(res, 400, {
          ok: false,
          reason: 'Час дії завдання сплив.',
        });
      }

      const score = calculateSuspicionScore({
        trapName,
        trapCode,
        trapExtra,
        trapTriggered,
        forceMode,
      });

      if (score <= 0.1) {
        const token = createSignedToken(score, true);
        return sendJson(res, 200, {
          ok: true,
          status: 'blocked',
          score,
          token,
          reason: 'Заблоковано (низький бал підозрілості).',
        });
      }

      if (score === 0.5) {
        const validHold =
          Boolean(holdCompleted) &&
          typeof holdDurationMs === 'number' &&
          holdDurationMs >= MIN_HOLD_DURATION_MS;

        if (!validHold) {
          const nextChallengeId = crypto.randomBytes(16).toString('hex');
          const now = Date.now();
          challenges.set(nextChallengeId, {
            createdAt: now,
            expiresAt: now + CHALLENGE_TTL_MS,
            used: false,
          });

          return sendJson(res, 200, {
            ok: true,
            status: 'extra_check',
            score: 0.5,
            nextChallengeId,
          });
        }

        const token = createSignedToken(0.85, false);
        return sendJson(res, 200, {
          ok: true,
          status: 'confirmed',
          score: 0.85,
          token,
        });
      }

      const token = createSignedToken(score, false);
      return sendJson(res, 200, {
        ok: true,
        status: 'confirmed',
        score,
        token,
      });
    } catch (err) {
      return sendJson(res, 400, {
        ok: false,
        reason: err.message || 'Помилка запиту.',
      });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/verify-token') {
    try {
      const body = await parseJsonBody(req);
      const result = verifySignedToken(body?.token);
      if (!result.valid) {
        return sendJson(res, 401, {
          ok: false,
          reason: result.reason,
        });
      }
      return sendJson(res, 200, {
        ok: true,
        score: result.score,
      });
    } catch {
      return sendJson(res, 400, {
        ok: false,
        reason: 'Помилка перевірки токена.',
      });
    }
  }

  sendJson(res, 404, { ok: false, reason: 'Не знайдено.' });
});

server.listen(PORT, HOST, () => {
  console.log(`[galpOS 1.0] Сервер GALP v0.9 запущено: http://${HOST}:${PORT}`);
});