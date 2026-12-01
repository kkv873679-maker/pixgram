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

async function handleAuthRoutes(ctx) {
  const { req, res, db, config, pathOnly, method, sessionToken, user } = ctx;

  if (method === 'GET' && pathOnly === '/api/auth/me') {
    if (!user) {
      sendJson(res, 200, { user: null, badges: { unread_notifications: 0, unread_messages: 0 } });
      return true;
    }
    const profile = getProfileSummary(db, user, user.id);
    const badges = getBadgeCounts(db, user.id);
    sendJson(res, 200, { user: profile, badges });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/auth/register') {
    const body = await readJsonBody(req);
    const username = normalizeUsername(body.username);
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');
    const fullName = sanitizeText(body.full_name, 60) || username;

    if (!isValidUsername(username)) {
      throw new HttpError(400, 'Username must be 3-30 characters (letters, numbers, underscores, or single dots).');
    }
    if (!isValidEmail(email)) {
      throw new HttpError(400, 'Please enter a valid email address.');
    }
    if (!isValidPassword(password)) {
      throw new HttpError(400, 'Password must be at least 6 characters long.');
    }

    const existingUsername = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existingUsername) {
      throw new HttpError(409, 'That username is already taken.');
    }
    const existingEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existingEmail) {
      throw new HttpError(409, 'An account with this email already exists.');
    }

    const passwordHash = hashPassword(password);
    const now = Date.now();
    const avatarUrl = '/seed/avatar_default.png';

    const info = db
      .prepare(
        `INSERT INTO users (username, email, password_hash, full_name, bio, avatar_url, website, is_verified, created_at)
         VALUES (?, ?, ?, ?, '', ?, '', 0, ?)`
      )
      .run(username, email, passwordHash, fullName, avatarUrl, now);

    const userId = Number(info.lastInsertRowid);
    const { token } = createSession(db, userId, config.sessionTtlMs);
    const createdUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    const profile = getProfileSummary(db, createdUser, userId);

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
    const identifier = String(body.identifier || body.username || body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    if (!identifier || !password) {
      throw new HttpError(400, 'Username/email and password are required.');
    }

    const row = toPlain(
      db.prepare('SELECT * FROM users WHERE username = ? OR email = ?').get(identifier, identifier)
    );
    if (!row || !verifyPassword(password, row.password_hash)) {
      throw new HttpError(401, 'Invalid username/email or password.');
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
