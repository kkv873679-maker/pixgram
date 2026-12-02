const crypto = require('node:crypto');
const { toPlain } = require('../db');
const {
  hashPassword,
  verifyPassword,
  createSession,
  deleteSession,
  buildSessionCookie,
  buildClearCookie,
} = require('../utils/auth');
const { HttpError, sendJson, readJsonBody } = require('../utils/http');
const {
  normalizeUsername,
  isValidUsername,
  normalizeEmail,
  isValidEmail,
  isValidPassword,
  sanitizeText,
} = require('../utils/validate');
const { getBadgeCounts, getProfileSummary } = require('./helpers');
const { scheduleVaultSync } = require('../utils/vault');

function deriveUniqueUsername(db, rawBase) {
  let base = String(rawBase || '')
    .toLowerCase()
    .replace(/[^a-z0-9._]/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 22);

  if (base.length < 3) {
    base = `user_${crypto.randomBytes(2).toString('hex')}`;
  }

  let candidate = base;
  let counter = 1;
  while (db.prepare('SELECT id FROM users WHERE username = ?').get(candidate)) {
    const suffix = String(counter);
    candidate = `${base.slice(0, 30 - suffix.length)}${suffix}`;
    counter += 1;
  }
  return candidate;
}

async function handleAuthRoutes(ctx) {
  const { req, res, db, config, pathOnly, method, sessionToken, user } = ctx;

  if (method === 'GET' && pathOnly === '/api/auth/config') {
    const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
    sendJson(res, 200, {
      google_enabled: Boolean(clientId),
      google_client_id: clientId,
    });
    return true;
  }

  if (method === 'GET' && pathOnly === '/api/auth/me') {
    if (!user) {
      sendJson(res, 200, {
        user: null,
        badges: { unread_notifications: 0, unread_messages: 0, pending_follow_requests: 0 },
      });
      return true;
    }
    const profile = getProfileSummary(db, user, user.id);
    const badges = getBadgeCounts(db, user.id);
    sendJson(res, 200, { user: profile, badges });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/auth/register') {
    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');
    const rawUsername = normalizeUsername(body.username);
    const fullName = sanitizeText(body.full_name, 60);

    if (!isValidEmail(email)) {
      throw new HttpError(400, 'Please enter a valid email address (e.g. name@gmail.com).');
    }
    if (!isValidPassword(password)) {
      throw new HttpError(400, 'Password must be at least 6 characters long.');
    }

    let username = rawUsername;
    if (username) {
      if (!isValidUsername(username)) {
        throw new HttpError(400, 'Username must be 3-30 characters (letters, numbers, underscores, or single dots).');
      }
      const existingUsername = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
      if (existingUsername) {
        throw new HttpError(409, 'That username is already taken.');
      }
    } else {
      username = deriveUniqueUsername(db, email.split('@')[0]);
    }

    const existingEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existingEmail) {
      throw new HttpError(409, 'An account with this email already exists. Please log in.');
    }

    const passwordHash = hashPassword(password);
    const now = Date.now();
    const avatarUrl = '/seed/avatar_default.png';
    const displayName = fullName || username;

    const info = db
      .prepare(
        `INSERT INTO users (username, email, password_hash, full_name, bio, avatar_url, website, is_verified, created_at)
         VALUES (?, ?, ?, ?, '', ?, '', 0, ?)`
      )
      .run(username, email, passwordHash, displayName, avatarUrl, now);

    const userId = Number(info.lastInsertRowid);
    const { token } = createSession(db, userId, config.sessionTtlMs);
    const createdUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    const profile = getProfileSummary(db, createdUser, userId);
    scheduleVaultSync(db, config);

    sendJson(
      res,
      201,
      { user: profile, badges: getBadgeCounts(db, userId) },
      { 'Set-Cookie': buildSessionCookie(config.cookieName, token, Math.floor(config.sessionTtlMs / 1000), ctx.isSecure) }
    );
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/auth/login') {
    const body = await readJsonBody(req);
    const identifier = String(body.identifier || body.email || body.username || '').trim().toLowerCase();
    const password = String(body.password || '');

    if (!identifier || !password) {
      throw new HttpError(400, 'Email or username and password are required.');
    }

    const row = toPlain(
      db.prepare('SELECT * FROM users WHERE username = ? OR email = ?').get(identifier, identifier)
    );
    if (!row || !verifyPassword(password, row.password_hash)) {
      throw new HttpError(401, 'Invalid email/username or password.');
    }

    const { token } = createSession(db, row.id, config.sessionTtlMs);
    const profile = getProfileSummary(db, row, row.id);

    sendJson(
      res,
      200,
      { user: profile, badges: getBadgeCounts(db, row.id) },
      { 'Set-Cookie': buildSessionCookie(config.cookieName, token, Math.floor(config.sessionTtlMs / 1000), ctx.isSecure) }
    );
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/auth/google') {
    const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
    if (!clientId) {
      throw new HttpError(503, 'Google Sign-In is not configured on this server. Please log in with Email & Password.');
    }
    const body = await readJsonBody(req);
    const idToken = String(body.id_token || '').trim();
    if (!idToken) {
      throw new HttpError(400, 'Google ID token is required.');
    }

    const verifyRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
    );
    if (!verifyRes.ok) {
      throw new HttpError(401, 'Invalid Google token.');
    }
    const payload = await verifyRes.json();
    if (payload.aud !== clientId || payload.email_verified !== 'true') {
      throw new HttpError(401, 'Google account could not be verified.');
    }

    const email = normalizeEmail(payload.email);
    if (!isValidEmail(email)) {
      throw new HttpError(400, 'Google account did not return a valid email.');
    }

    let userRow = toPlain(db.prepare('SELECT * FROM users WHERE email = ?').get(email));
    if (!userRow) {
      const username = deriveUniqueUsername(db, email.split('@')[0]);
      const fullName = sanitizeText(payload.name, 60) || username;
      const randomPassHash = hashPassword(crypto.randomBytes(24).toString('hex'));
      const avatarUrl = sanitizeText(payload.picture, 300) || '/seed/avatar_default.png';
      const now = Date.now();
      const info = db
        .prepare(
          `INSERT INTO users (username, email, password_hash, full_name, bio, avatar_url, website, is_verified, created_at)
           VALUES (?, ?, ?, ?, '', ?, '', 0, ?)`
        )
        .run(username, email, randomPassHash, fullName, avatarUrl, now);
      userRow = toPlain(db.prepare('SELECT * FROM users WHERE id = ?').get(Number(info.lastInsertRowid)));
      scheduleVaultSync(db, config);
    }

    const { token } = createSession(db, userRow.id, config.sessionTtlMs);
    const profile = getProfileSummary(db, userRow, userRow.id);

    sendJson(
      res,
      200,
      { user: profile, badges: getBadgeCounts(db, userRow.id) },
      { 'Set-Cookie': buildSessionCookie(config.cookieName, token, Math.floor(config.sessionTtlMs / 1000), ctx.isSecure) }
    );
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/auth/logout') {
    if (sessionToken) {
      deleteSession(db, sessionToken);
    }
    sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': buildClearCookie(config.cookieName, ctx.isSecure) }
    );
    return true;
  }

  return false;
}

module.exports = { handleAuthRoutes };
