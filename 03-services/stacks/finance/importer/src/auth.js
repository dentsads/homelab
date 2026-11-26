'use strict';

const crypto = require('node:crypto');
const { safeEqual } = require('./util');

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(String(password), salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  let salt;
  let expected;
  try {
    salt = Buffer.from(parts[1], 'base64url');
    expected = Buffer.from(parts[2], 'base64url');
  } catch {
    return false;
  }
  if (salt.length !== 16 || expected.length !== KEY_LEN) return false;
  const derived = crypto.scryptSync(String(password), salt, expected.length, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return safeEqual(derived.toString('hex'), expected.toString('hex'));
}

function verifyLogin(config, password) {
  if (config.security.appPasswordHash) {
    return verifyPassword(password, config.security.appPasswordHash);
  }
  if (config.security.appPassword) {
    return safeEqual(String(password), String(config.security.appPassword));
  }
  return false;
}

function sign(config, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', config.security.sessionSecret)
    .update(body)
    .digest('base64url');
  return `${body}.${signature}`;
}

function createSession(config) {
  const csrf = crypto.randomBytes(24).toString('base64url');
  const exp = Date.now() + config.sessionTtlMs;
  return {
    token: sign(config, { v: 1, exp, csrf }),
    csrf,
    exp,
  };
}

function verifySession(config, token) {
  if (!token || typeof token !== 'string') return null;
  const [body, signature] = token.split('.');
  if (!body || !signature) return null;

  const expected = crypto
    .createHmac('sha256', config.security.sessionSecret)
    .update(body)
    .digest('base64url');

  if (!safeEqual(signature, expected)) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (!payload || payload.v !== 1 || !payload.exp || payload.exp < Date.now()) return null;
  if (!payload.csrf) return null;
  return payload;
}

function createLoginLimiter() {
  const attempts = new Map();
  const WINDOW_MS = 5 * 60 * 1000;
  const MAX_ATTEMPTS = 10;

  function prune(now) {
    for (const [key, value] of attempts) {
      if (value.resetAt <= now) attempts.delete(key);
    }
  }

  return {
    allowed(ip) {
      const now = Date.now();
      prune(now);
      const entry = attempts.get(ip);
      return !entry || entry.count < MAX_ATTEMPTS;
    },
    fail(ip) {
      const now = Date.now();
      const entry = attempts.get(ip);
      if (!entry || entry.resetAt <= now) {
        attempts.set(ip, { count: 1, resetAt: now + WINDOW_MS });
      } else {
        entry.count += 1;
      }
    },
    succeed(ip) {
      attempts.delete(ip);
    },
  };
}

module.exports = {
  hashPassword,
  verifyPassword,
  verifyLogin,
  createSession,
  verifySession,
  createLoginLimiter,
};
