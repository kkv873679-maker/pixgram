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
  normalizePhone,
  isValidPhone,
  isValidPassword,
  sanitizeText,
} = require('../utils/validate');
const { getBadgeCounts, getProfileSummary, requireAuth } = require('./helpers');
const { scheduleVaultSync } = require('../utils/vault');
const { getEffectiveOtpConfig } = require('../utils/ownerCrypto');
const { hasEmailProvider, sendPasswordResetEmail } = require('../utils/mailer');
const { hasSmsProvider, sendPasswordResetSms } = require('../utils/sms');
const {
  getClientIp,
  enforceRateLimit,
  checkBruteForce,
  recordBruteFailure,
  clearBruteFailures,
} = require('../utils/security');

const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateBackupRecoveryKey() {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    out += KEY_ALPHABET[bytes[i] % KEY_ALPHABET.length];
  }
  return `PG-${out.slice(0, 4)}-${out.slice(4, 8)}`;
}

function normalizeRecoveryKey(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function normalizeSecurityAnswer(raw) {
  return String(raw || '').trim().toLowerCase();
}

function maskEmail(email) {
  const s = String(email || '').trim();
  const at = s.indexOf('@');
  if (at <= 1) return s;
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  return `${local[0]}${'*'.repeat(Math.min(Math.max(local.length - 1, 2), 5))}@${domain}`;
}

function maskPhone(phone) {
  const s = String(phone || '').trim();
  if (!s) return '';
  if (s.length <= 4) return s;
  return `${s.slice(0, 3)}${'*'.repeat(Math.max(s.length - 7, 3))}${s.slice(-4)}`;
}

function findUserByIdentifier(db, rawIdentifier) {
  const raw = String(rawIdentifier || '').trim();
  const identifier = raw.toLowerCase().replace(/^@/, '');
  if (!identifier) return null;
  const byMain = toPlain(
    db.prepare('SELECT * FROM users WHERE username = ? OR email = ? LIMIT 1').get(identifier, identifier)
  );
  if (byMain) return byMain;
  if (/^[\d+\s()-]{7,18}$/.test(raw)) {
    const phone = normalizePhone(raw);
    if (isValidPhone(phone)) {
      return toPlain(
        db.prepare("SELECT * FROM users WHERE phone = ? AND phone != '' LIMIT 1").get(phone)
      );
    }
  }
  return null;
}

function upsertRecoveryRow(db, userId, updates = {}) {
  const existing = db.prepare('SELECT * FROM account_recovery WHERE user_id = ?').get(userId);
  const question = updates.question !== undefined ? updates.question : existing?.question || '';
  const answerHash = updates.answerHash !== undefined ? updates.answerHash : existing?.answer_hash || '';
  const backupKeyHash =
    updates.backupKeyHash !== undefined ? updates.backupKeyHash : existing?.backup_key_hash || '';
  const now = Date.now();
  db.prepare(
    `INSERT INTO account_recovery (user_id, question, answer_hash, backup_key_hash, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       question = excluded.question,
       answer_hash = excluded.answer_hash,
       backup_key_hash = excluded.backup_key_hash,
       updated_at = excluded.updated_at`
  ).run(userId, question, answerHash, backupKeyHash, now);
}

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
    enforceRateLimit(db, `auth:reg:${getClientIp(req)}`, 20, 5 * 60_000, 'Too many signups from your network');
    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email);
    const phone =
      body.phone !== undefined && String(body.phone || '').trim() !== ''
        ? normalizePhone(body.phone)
        : '';
    const password = String(body.password || '');
    const rawUsername = normalizeUsername(body.username);
    const fullName = sanitizeText(body.full_name, 60);

    if (!isValidEmail(email)) {
      throw new HttpError(400, 'Please enter a valid email address (e.g. name@gmail.com).');
    }
    if (phone && !isValidPhone(phone)) {
      throw new HttpError(400, 'Please enter a valid mobile number (e.g. 9876543210 or +919876543210).');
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
    if (phone) {
      const existingPhone = db.prepare('SELECT id FROM users WHERE phone = ?').get(phone);
      if (existingPhone) {
        throw new HttpError(409, 'An account with this mobile number already exists. Please log in.');
      }
    }

    const passwordHash = hashPassword(password);
    const now = Date.now();
    const avatarUrl = '/seed/avatar_default.png';
    const displayName = fullName || username;

    const info = db
      .prepare(
        `INSERT INTO users (username, email, phone, password_hash, full_name, bio, avatar_url, website, is_verified, created_at)
         VALUES (?, ?, ?, ?, ?, '', ?, '', 0, ?)`
      )
      .run(username, email, phone, passwordHash, displayName, avatarUrl, now);

    const userId = Number(info.lastInsertRowid);
    const recoveryQuestion = sanitizeText(body.recovery_question, 120);
    const recoveryAnswer = normalizeSecurityAnswer(body.recovery_answer);
    if (recoveryQuestion && recoveryAnswer.length < 2) {
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      throw new HttpError(400, 'Recovery secret answer must be at least 2 characters.');
    }

    const backupRecoveryKey = generateBackupRecoveryKey();
    upsertRecoveryRow(db, userId, {
      question: recoveryAnswer.length >= 2 ? recoveryQuestion || 'Your secret recovery hint' : '',
      answerHash: recoveryAnswer.length >= 2 ? hashPassword(recoveryAnswer) : '',
      backupKeyHash: hashPassword(normalizeRecoveryKey(backupRecoveryKey)),
    });

    const { token } = createSession(db, userId, config.sessionTtlMs);
    const createdUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    const profile = getProfileSummary(db, createdUser, userId);
    scheduleVaultSync(db, config);

    sendJson(
      res,
      201,
      {
        user: profile,
        badges: getBadgeCounts(db, userId),
        backup_recovery_key: backupRecoveryKey,
      },
      { 'Set-Cookie': buildSessionCookie(config.cookieName, token, Math.floor(config.sessionTtlMs / 1000), ctx.isSecure) }
    );
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/auth/login') {
    const body = await readJsonBody(req);
    const identifier = String(body.identifier || body.email || body.username || body.phone || '').trim();
    const password = String(body.password || '');

    if (!identifier || !password) {
      throw new HttpError(400, 'Email, mobile number, or username and password are required.');
    }

    const ip = getClientIp(req);
    const loginKey = `auth:login:${ip}:${identifier.toLowerCase()}`;
    const ipKey = `auth:login_ip:${ip}`;
    checkBruteForce(db, loginKey);
    checkBruteForce(db, ipKey);

    const row = findUserByIdentifier(db, identifier);
    if (!row || !verifyPassword(password, row.password_hash)) {
      recordBruteFailure(db, loginKey, 8, 60_000);
      recordBruteFailure(db, ipKey, 25, 60_000);
      throw new HttpError(401, 'Invalid email/mobile/username or password.');
    }
    clearBruteFailures(db, loginKey);
    clearBruteFailures(db, ipKey);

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

  if (method === 'GET' && pathOnly === '/api/auth/recovery') {
    const me = requireAuth(ctx);
    const rec = db.prepare('SELECT question, answer_hash, backup_key_hash, updated_at FROM account_recovery WHERE user_id = ?').get(me.id);
    sendJson(res, 200, {
      hasQuestion: Boolean(rec?.question && rec?.answer_hash),
      question: rec?.question || '',
      hasBackupKey: Boolean(rec?.backup_key_hash),
      updatedAt: Number(rec?.updated_at || 0),
    });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/auth/recovery') {
    const me = requireAuth(ctx);
    const body = await readJsonBody(req);
    const existing = db.prepare('SELECT * FROM account_recovery WHERE user_id = ?').get(me.id);

    const updates = {};
    if (body.question !== undefined || body.answer !== undefined) {
      const q = sanitizeText(body.question, 120);
      const a = normalizeSecurityAnswer(body.answer);
      if (!q || a.length < 2) {
        throw new HttpError(400, 'Security question and answer (at least 2 chars) are required.');
      }
      updates.question = q;
      updates.answerHash = hashPassword(a);
    }

    let generatedKey = '';
    if (body.regenerateBackupKey || !existing?.backup_key_hash) {
      generatedKey = generateBackupRecoveryKey();
      updates.backupKeyHash = hashPassword(normalizeRecoveryKey(generatedKey));
    }

    upsertRecoveryRow(db, me.id, updates);
    scheduleVaultSync(db, config);
    const updated = db.prepare('SELECT question, answer_hash, backup_key_hash, updated_at FROM account_recovery WHERE user_id = ?').get(me.id);

    sendJson(res, 200, {
      ok: true,
      hasQuestion: Boolean(updated?.question && updated?.answer_hash),
      question: updated?.question || '',
      hasBackupKey: Boolean(updated?.backup_key_hash),
      backup_recovery_key: generatedKey || undefined,
    });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/auth/change-password') {
    const me = requireAuth(ctx);
    const body = await readJsonBody(req);
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');
    if (!currentPassword || !isValidPassword(newPassword)) {
      throw new HttpError(400, 'Current password and valid new password (6+ chars) are required.');
    }
    const chgKey = `auth:chgpw:${me.id}`;
    checkBruteForce(db, chgKey);
    const row = toPlain(db.prepare('SELECT * FROM users WHERE id = ?').get(me.id));
    if (!row || !verifyPassword(currentPassword, row.password_hash)) {
      recordBruteFailure(db, chgKey, 6, 60_000);
      throw new HttpError(401, 'Current password is incorrect.');
    }
    clearBruteFailures(db, chgKey);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), me.id);
    if (sessionToken) {
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(me.id, sessionToken);
    }
    scheduleVaultSync(db, config);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/auth/forgot-password/lookup') {
    enforceRateLimit(db, `auth:lookup:${getClientIp(req)}`, 12, 5 * 60_000, 'Too many account recovery lookups');
    const body = await readJsonBody(req);
    const target = findUserByIdentifier(db, body.identifier);
    if (!target) {
      throw new HttpError(404, 'No account found with that Email, Mobile Number, or Username.');
    }
    const rec = db
      .prepare('SELECT question, answer_hash, backup_key_hash FROM account_recovery WHERE user_id = ?')
      .get(target.id);
    const effConfig = getEffectiveOtpConfig(db, config);
    sendJson(res, 200, {
      ok: true,
      username: target.username,
      hasEmail: Boolean(target.email && !target.email.endsWith('.local')),
      maskedEmail: maskEmail(target.email),
      hasPhone: Boolean(target.phone),
      maskedPhone: maskPhone(target.phone),
      hasQuestion: Boolean(rec?.question && rec?.answer_hash),
      question: rec?.question && rec?.answer_hash ? rec.question : '',
      hasBackupKey: Boolean(rec?.backup_key_hash),
      emailConfigured: hasEmailProvider(effConfig),
      smsConfigured: hasSmsProvider(effConfig),
    });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/auth/forgot-password') {
    const body = await readJsonBody(req);
    const target = findUserByIdentifier(db, body.identifier);
    if (!target) {
      throw new HttpError(404, 'No account found with that Email, Mobile Number, or Username.');
    }

    const now = Date.now();
    const fiveMinAgo = now - 5 * 60 * 1000;
    const recentCount = db
      .prepare('SELECT COUNT(*) AS c FROM password_resets WHERE user_id = ? AND created_at >= ?')
      .get(target.id, fiveMinAgo);
    if (Number(recentCount?.c || 0) >= 5) {
      throw new HttpError(429, 'Too many reset code requests. Please wait a few minutes.');
    }

    const rawChannel = String(body.channel || '').trim().toLowerCase();
    const canEmail = Boolean(target.email && !target.email.endsWith('.local'));
    const canSms = Boolean(target.phone);
    const effConfig = getEffectiveOtpConfig(db, config);
    const emailReady = hasEmailProvider(effConfig);
    const smsReady = hasSmsProvider(effConfig);

    let channel = rawChannel;
    if (!channel) {
      if (canEmail && emailReady) channel = 'email';
      else if (canSms && smsReady) channel = 'sms';
      else channel = 'email';
    }

    const wantEmail = channel === 'email' || channel === 'both';
    const wantSms = channel === 'sms' || channel === 'both';
    if (!wantEmail && !wantSms) {
      throw new HttpError(400, 'OTP channel must be email, sms, or both.');
    }

    if (channel === 'email') {
      if (!canEmail) throw new HttpError(400, 'This account has no valid Email ID.');
      if (!emailReady) {
        throw new HttpError(
          503,
          'Email OTP is not configured on this server yet. Owner can paste Gmail Script URL or Brevo Key inside /owner settings, or use Backup Recovery Key / Security Question.'
        );
      }
    }
    if (channel === 'sms') {
      if (!canSms) throw new HttpError(400, 'No mobile number is saved on this account.');
      if (!smsReady) {
        throw new HttpError(
          503,
          'Mobile SMS OTP is not configured on this server yet. Owner can add Fast2SMS or Twilio Key inside /owner settings, or use Email / Backup Key.'
        );
      }
    }
    if (channel === 'both') {
      if ((!canEmail || !emailReady) && (!canSms || !smsReady)) {
        throw new HttpError(
          503,
          'Neither Email OTP nor Mobile SMS OTP gateway is configured on this server yet.'
        );
      }
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const expiresAt = now + 15 * 60 * 1000;
    const sentChannels = [];
    const errors = [];

    if (wantEmail && canEmail && emailReady) {
      try {
        await sendPasswordResetEmail(effConfig, {
          to: target.email,
          username: target.username,
          code,
        });
        sentChannels.push('email');
      } catch (err) {
        errors.push(`Email: ${err.message}`);
      }
    }

    if (wantSms && canSms && smsReady) {
      try {
        await sendPasswordResetSms(effConfig, {
          to: target.phone,
          username: target.username,
          code,
        });
        sentChannels.push('sms');
      } catch (err) {
        errors.push(`SMS: ${err.message}`);
      }
    }

    if (sentChannels.length === 0) {
      throw new HttpError(502, errors.join(' | ') || 'Could not send OTP. Check Email/SMS gateway settings.');
    }

    db.prepare('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at = 0').run(now, target.id);
    db.prepare(
      `INSERT INTO password_resets (user_id, code_hash, owner_code_enc, channel, attempts, expires_at, used_at, created_at)
       VALUES (?, ?, '', ?, 0, ?, 0, ?)`
    ).run(target.id, hashPassword(code), sentChannels.join('+'), expiresAt, now);

    const targetsDesc = sentChannels
      .map((ch) => (ch === 'email' ? maskEmail(target.email) : maskPhone(target.phone)))
      .join(' & ');

    sendJson(res, 200, {
      ok: true,
      sentChannels,
      delivery: sentChannels.join('+'),
      maskedEmail: maskEmail(target.email),
      maskedPhone: maskPhone(target.phone),
      expiresInMinutes: 15,
      message: `6-digit OTP sent to ${targetsDesc}.`,
      partialErrors: errors.length ? errors : undefined,
    });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/auth/reset-password') {
    const ip = getClientIp(req);
    enforceRateLimit(db, `auth:reset_ip:${ip}`, 25, 5 * 60_000, 'Too many password reset attempts');
    const body = await readJsonBody(req);
    const target = findUserByIdentifier(db, body.identifier);
    if (!target) {
      throw new HttpError(404, 'No account found with that Email or Username.');
    }
    const resetKey = `auth:reset:${ip}:${target.id}`;
    checkBruteForce(db, resetKey);

    const newPassword = String(body.newPassword || body.password || '');
    if (!isValidPassword(newPassword)) {
      throw new HttpError(400, 'New password must be at least 6 characters long.');
    }

    const resetMethod = String(body.method || 'otp').trim();
    const secret = String(body.secret || body.code || body.answer || '').trim();
    if (!secret) {
      throw new HttpError(400, 'Verification code or recovery secret is required.');
    }

    if (resetMethod === 'question') {
      const rec = db.prepare('SELECT answer_hash FROM account_recovery WHERE user_id = ?').get(target.id);
      if (!rec?.answer_hash) {
        throw new HttpError(400, 'Security question is not configured on this account.');
      }
      if (!verifyPassword(normalizeSecurityAnswer(secret), rec.answer_hash)) {
        recordBruteFailure(db, resetKey, 5, 60_000);
        throw new HttpError(401, 'Security answer does not match.');
      }
    } else if (resetMethod === 'backup_key') {
      const rec = db.prepare('SELECT backup_key_hash FROM account_recovery WHERE user_id = ?').get(target.id);
      if (!rec?.backup_key_hash) {
        throw new HttpError(400, 'Backup recovery key is not set on this account.');
      }
      if (!verifyPassword(normalizeRecoveryKey(secret), rec.backup_key_hash)) {
        recordBruteFailure(db, resetKey, 5, 60_000);
        throw new HttpError(401, 'Backup recovery key is invalid.');
      }
    } else if (resetMethod === 'otp') {
      const now = Date.now();
      const resetRow = db
        .prepare(
          `SELECT * FROM password_resets
           WHERE user_id = ? AND used_at = 0 AND expires_at > ?
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(target.id, now);
      if (!resetRow) {
        throw new HttpError(400, 'No active reset OTP found or code expired. Request a new code.');
      }
      if (Number(resetRow.attempts || 0) >= 5) {
        throw new HttpError(429, 'Too many wrong OTP attempts. Request a new code.');
      }
      if (!verifyPassword(secret, resetRow.code_hash)) {
        db.prepare('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?').run(resetRow.id);
        recordBruteFailure(db, resetKey, 5, 60_000);
        throw new HttpError(401, 'Wrong 6-digit OTP code.');
      }
      db.prepare('UPDATE password_resets SET used_at = ? WHERE id = ?').run(now, resetRow.id);
    } else {
      throw new HttpError(400, 'Invalid recovery method.');
    }

    clearBruteFailures(db, resetKey);

    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), target.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    const { token } = createSession(db, target.id, config.sessionTtlMs);
    const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(target.id);
    const profile = getProfileSummary(db, updatedUser, target.id);
    scheduleVaultSync(db, config);

    sendJson(
      res,
      200,
      { ok: true, user: profile, badges: getBadgeCounts(db, target.id) },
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
