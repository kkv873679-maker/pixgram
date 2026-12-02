const crypto = require('node:crypto');
const { HttpError } = require('./http');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const FALLBACK_SCOPE = Object.freeze({});

const rateLimitStores = new WeakMap();
const bruteForceStores = new WeakMap();

const WEAK_SECRETS = new Set([
  '0000',
  '1111',
  '2222',
  '3333',
  '4444',
  '5555',
  '6666',
  '7777',
  '8888',
  '9999',
  '1234',
  '4321',
  '000000',
  '111111',
  '123456',
  '654321',
  '123123',
  '121212',
  '012345',
  '12345',
  '54321',
  '12345678',
  '87654321',
  'password',
  'passcode',
  'pixgram',
  'owner',
  'admin',
  'qwerty',
  'letmein',
  'test1234',
]);

const SCANNER_EXACT_PATHS = new Set([
  '/.env',
  '/.git',
  '/.svn',
  '/.hg',
  '/.aws',
  '/.ssh',
  '/.htaccess',
  '/.htpasswd',
  '/.ds_store',
  '/wp-login.php',
  '/wp-config.php',
  '/xmlrpc.php',
  '/wp-admin',
  '/phpmyadmin',
  '/pma',
  '/adminer',
  '/adminer.php',
  '/server-status',
  '/cgi-bin',
  '/actuator',
]);

const SCANNER_PREFIXES = [
  '/.env.',
  '/.git/',
  '/.svn/',
  '/.hg/',
  '/.aws/',
  '/.ssh/',
  '/wp-admin/',
  '/wp-content/',
  '/wp-includes/',
  '/phpmyadmin/',
  '/cgi-bin/',
  '/actuator/',
  '/vendor/phpunit/',
];

function getScopeStore(weakMap, db) {
  const scope = db && typeof db === 'object' ? db : FALLBACK_SCOPE;
  let store = weakMap.get(scope);
  if (!store) {
    store = new Map();
    weakMap.set(scope, store);
  }
  return store;
}

function pruneExpired(store, now, field) {
  if (store.size < 2000) return;
  for (const [k, entry] of store.entries()) {
    if (!entry || (entry[field] || 0) <= now) {
      store.delete(k);
    }
  }
}

/**
 * Extract best-effort client IP from reverse proxy headers or socket.
 */
function getClientIp(req) {
  const forwarded = String(req?.headers?.['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  if (forwarded) return forwarded;
  const realIp = String(req?.headers?.['x-real-ip'] || '').trim();
  if (realIp) return realIp;
  return String(req?.socket?.remoteAddress || 'unknown');
}

/**
 * Fixed-window per-db rate limiter isolated across test DB instances.
 */
function consumeRateLimit(db, bucket, limit, windowMs) {
  const store = getScopeStore(rateLimitStores, db);
  const now = Date.now();
  pruneExpired(store, now, 'resetAt');

  let entry = store.get(bucket);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    store.set(bucket, entry);
  }
  entry.count += 1;

  const remaining = Math.max(0, limit - entry.count);
  const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  return {
    allowed: entry.count <= limit,
    remaining,
    retryAfterSeconds,
    resetAt: entry.resetAt,
  };
}

function enforceRateLimit(db, bucket, limit, windowMs, message = 'Too many requests') {
  const result = consumeRateLimit(db, bucket, limit, windowMs);
  if (!result.allowed) {
    throw new HttpError(429, `${message}. Try again in ${result.retryAfterSeconds}s`);
  }
  return result;
}

function checkBruteForce(db, key) {
  const store = getScopeStore(bruteForceStores, db);
  const now = Date.now();
  const entry = store.get(key);
  if (!entry) return;
  if (entry.lockedUntil && entry.lockedUntil > now) {
    const waitSeconds = Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000));
    throw new HttpError(429, `Too many failed attempts. Try again in ${waitSeconds}s`);
  }
  if (entry.lockedUntil && entry.lockedUntil <= now) {
    store.delete(key);
  }
}

function recordBruteFailure(db, key, maxAttempts = 8, lockMs = 60_000) {
  const store = getScopeStore(bruteForceStores, db);
  const now = Date.now();
  pruneExpired(store, now, 'expiresAt');

  const existing = store.get(key);
  const fails = existing && (!existing.expiresAt || existing.expiresAt > now) ? existing.fails + 1 : 1;
  if (fails >= maxAttempts) {
    const lockedUntil = now + lockMs;
    store.set(key, { fails, lockedUntil, expiresAt: lockedUntil + lockMs });
    return { locked: true, retryAfterSeconds: Math.ceil(lockMs / 1000), attemptsLeft: 0 };
  }
  store.set(key, { fails, lockedUntil: 0, expiresAt: now + lockMs * 2 });
  return { locked: false, attemptsLeft: maxAttempts - fails };
}

function clearBruteFailures(db, key) {
  const store = getScopeStore(bruteForceStores, db);
  store.delete(key);
}

/**
 * Reject trivial, easily guessed PINs or passcodes.
 */
function isWeakOwnerSecret(rawPin) {
  const pin = String(rawPin || '').trim();
  if (!pin) return true;
  const lower = pin.toLowerCase();
  if (WEAK_SECRETS.has(lower)) return true;
  if (/^(.)\1+$/.test(pin)) return true;

  // Detect pure ascending or descending monotonic digit runs (e.g. "2345", "6543")
  if (/^\d{4,}$/.test(pin)) {
    let asc = true;
    let desc = true;
    for (let i = 1; i < pin.length; i += 1) {
      const diff = Number(pin[i]) - Number(pin[i - 1]);
      if (diff !== 1) asc = false;
      if (diff !== -1) desc = false;
    }
    if (asc || desc) return true;
  }
  return false;
}

/**
 * Match common automated vulnerability scanner and secret-hunting paths.
 */
function isScannerProbePath(pathOnly) {
  const p = String(pathOnly || '').toLowerCase();
  if (!p) return false;
  if (SCANNER_EXACT_PATHS.has(p)) return true;
  return SCANNER_PREFIXES.some((prefix) => p.startsWith(prefix));
}

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function base32Decode(str) {
  const clean = String(str || '')
    .toUpperCase()
    .replace(/[\s\-=]+/g, '');
  if (!clean) return null;
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateHotp(secretBuf, counter, digits = 6) {
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);
  const digest = crypto.createHmac('sha1', secretBuf).update(counterBuf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binCode =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  const mod = 10 ** digits;
  return String(binCode % mod).padStart(digits, '0');
}

function generateTotpSecret(byteLength = 20) {
  return base32Encode(crypto.randomBytes(byteLength));
}

function generateTotpCode(secretBase32, timestampMs = Date.now(), stepSeconds = 30, digits = 6) {
  const secretBuf = base32Decode(secretBase32);
  if (!secretBuf || !secretBuf.length) {
    throw new Error('Invalid Base32 TOTP secret');
  }
  const counter = Math.floor(Math.floor(timestampMs / 1000) / stepSeconds);
  return generateHotp(secretBuf, counter, digits);
}

function verifyTotp(secretBase32, code, options = {}) {
  const digits = options.digits || 6;
  const cleanCode = String(code || '').replace(/[\s-]+/g, '');
  if (!new RegExp(`^\\d{${digits}}$`).test(cleanCode)) {
    return false;
  }
  const secretBuf = base32Decode(secretBase32);
  if (!secretBuf || !secretBuf.length) return false;
  const stepSeconds = options.stepSeconds || 30;
  const timestampMs = options.timestampMs ?? Date.now();
  const window = Number.isInteger(options.window) ? options.window : 1;
  const baseCounter = Math.floor(Math.floor(timestampMs / 1000) / stepSeconds);
  const providedBuf = Buffer.from(cleanCode, 'utf8');
  let matched = false;
  for (let delta = -window; delta <= window; delta += 1) {
    const c = baseCounter + delta;
    if (c < 0) continue;
    const expected = generateHotp(secretBuf, c, digits);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      matched = true;
    }
  }
  return matched;
}

function buildOtpAuthUri({ secret, label = 'Owner', issuer = 'PixGram Owner' }) {
  const cleanIssuer = String(issuer || 'PixGram Owner').trim();
  const cleanLabel = String(label || 'Owner').trim();
  return (
    `otpauth://totp/${encodeURIComponent(cleanIssuer)}:${encodeURIComponent(cleanLabel)}` +
    `?secret=${encodeURIComponent(secret)}` +
    `&issuer=${encodeURIComponent(cleanIssuer)}` +
    '&algorithm=SHA1&digits=6&period=30'
  );
}

module.exports = {
  getClientIp,
  consumeRateLimit,
  enforceRateLimit,
  checkBruteForce,
  recordBruteFailure,
  clearBruteFailures,
  isWeakOwnerSecret,
  isScannerProbePath,
  base32Encode,
  base32Decode,
  generateTotpSecret,
  generateTotpCode,
  verifyTotp,
  buildOtpAuthUri,
};
