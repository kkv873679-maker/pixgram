const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  hashPassword,
  verifyPassword,
  parseCookies,
  buildSessionCookie,
  buildClearCookie,
} = require('../utils/auth');
const { HttpError, sendJson, readJsonBody, serveFileWithRanges } = require('../utils/http');
const {
  getOwnerSetting,
  setOwnerSetting,
  getOwnerSigningSecret,
  encryptForOwner,
  decryptForOwner,
  getEffectiveOtpConfig,
  getOtpSettingsSummary,
  getReelsSettingsSummary,
} = require('../utils/ownerCrypto');
const {
  getClientIp,
  isWeakOwnerSecret,
  generateTotpSecret,
  verifyTotp,
  buildOtpAuthUri,
} = require('../utils/security');
const { isValidEmail, normalizePhone, isValidPhone } = require('../utils/validate');
const { hasEmailProvider, sendPasswordResetEmail } = require('../utils/mailer');
const { hasSmsProvider, sendPasswordResetSms } = require('../utils/sms');
const {
  createVaultSnapshot,
  restoreVaultSnapshot,
  syncVaultToGitHub,
  restoreVaultFromGitHub,
  scheduleVaultSync,
} = require('../utils/vault');

const OWNER_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 60 * 1000;
const GITHUB_RELEASES_CACHE_MS = 60 * 1000;

const failedLoginMaps = new WeakMap();
let githubReleaseCache = { ts: 0, repo: '', data: null };

function getFailedLoginMap(db) {
  let map = failedLoginMaps.get(db);
  if (!map) {
    map = new Map();
    failedLoginMaps.set(db, map);
  }
  return map;
}

function sha256Equal(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function getOwnerTokenVersion(db) {
  return Number(getOwnerSetting(db, 'owner_token_version') || 1);
}

function rotateOwnerTokenVersion(db) {
  const nextVer = getOwnerTokenVersion(db) + 1;
  setOwnerSetting(db, 'owner_token_version', String(nextVer));
  return nextVer;
}

function getTotpState(db, config) {
  const enabled = getOwnerSetting(db, 'totp_enabled') === '1';
  const secretEnc = getOwnerSetting(db, 'totp_secret_enc');
  const secret = secretEnc ? decryptForOwner(db, config, secretEnc) : '';
  return {
    enabled: enabled && Boolean(secret),
    secret,
  };
}

function getPinConfigState(db, config) {
  const envPin = String(config.ownerPin || '').trim();
  if (envPin) {
    return { configured: true, source: 'env', envPin, pinHash: '' };
  }
  const pinHash = getOwnerSetting(db, 'pin_hash');
  if (pinHash) {
    return { configured: true, source: 'db', envPin: '', pinHash };
  }
  return { configured: false, source: 'none', envPin: '', pinHash: '' };
}

function verifyOwnerPin(db, config, rawPin) {
  const pin = String(rawPin || '').trim();
  if (!pin) return false;
  const state = getPinConfigState(db, config);
  if (state.source === 'env') {
    return sha256Equal(pin, state.envPin);
  }
  if (state.source === 'db') {
    return verifyPassword(pin, state.pinHash);
  }
  return false;
}

function signScopedToken(db, config, role = 'owner', ttlMs = OWNER_TOKEN_TTL_MS) {
  const secret = getOwnerSigningSecret(db, config);
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      role,
      ver: getOwnerTokenVersion(db),
      iat: now,
      exp: now + ttlMs,
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyScopedToken(db, config, token, expectedRole = 'owner') {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  const [payloadPart, sigPart] = token.split('.');
  if (!payloadPart || !sigPart) return false;

  const secret = getOwnerSigningSecret(db, config);
  const expectedSig = crypto.createHmac('sha256', secret).update(payloadPart).digest('base64url');
  const bufA = Buffer.from(sigPart);
  const bufB = Buffer.from(expectedSig);
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    if (parsed?.role !== expectedRole || Number(parsed.exp) <= Date.now()) {
      return false;
    }
    if (expectedRole === 'owner') {
      return Number(parsed.ver || 1) === getOwnerTokenVersion(db);
    }
    return true;
  } catch {
    return false;
  }
}

function signOwnerToken(db, config) {
  return signScopedToken(db, config, 'owner', OWNER_TOKEN_TTL_MS);
}

function verifyOwnerToken(db, config, token) {
  return verifyScopedToken(db, config, token, 'owner');
}

function getDownloadCodeState(db, config) {
  const envCode = String(config.ownerDownloadCode || '').trim();
  if (envCode) {
    return { customConfigured: true, source: 'env', envCode, codeHash: '' };
  }
  const codeHash = getOwnerSetting(db, 'download_code_hash');
  if (codeHash) {
    return { customConfigured: true, source: 'db', envCode: '', codeHash };
  }
  return { customConfigured: false, source: 'owner_pin', envCode: '', codeHash: '' };
}

function verifyDownloadGateCode(db, config, rawCode) {
  const code = String(rawCode || '').trim();
  if (!code) return false;
  const dlState = getDownloadCodeState(db, config);
  if (dlState.source === 'env') {
    return sha256Equal(code, dlState.envCode);
  }
  if (dlState.source === 'db') {
    return verifyPassword(code, dlState.codeHash);
  }
  return verifyOwnerPin(db, config, code);
}

function extractOwnerToken(req, config) {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = parseCookies(req.headers.cookie || '');
  return cookies[config.ownerCookieName || 'pg_owner_session'] || '';
}

function isOwnerAuthenticated(req, db, config) {
  const token = extractOwnerToken(req, config);
  return verifyOwnerToken(db, config, token);
}

function requireOwnerAuth(req, db, config) {
  if (!isOwnerAuthenticated(req, db, config)) {
    throw new HttpError(401, 'Owner PIN authentication required');
  }
}

function validatePinFormat(rawPin) {
  const pin = String(rawPin || '').trim();
  if (pin.length < 4 || pin.length > 32) {
    throw new HttpError(400, 'PIN must be between 4 and 32 characters');
  }
  if (isWeakOwnerSecret(pin)) {
    throw new HttpError(
      400,
      'PIN/Code is too weak or easy to guess (avoid 123456, 0000, repeated or sequential digits).'
    );
  }
  return pin;
}

async function fetchGithubReleaseDownloads(config) {
  const repo = config.githubRepo || 'kkv873679-maker/pixgram';
  const now = Date.now();
  if (
    githubReleaseCache.data &&
    githubReleaseCache.repo === repo &&
    now - githubReleaseCache.ts < GITHUB_RELEASES_CACHE_MS
  ) {
    return githubReleaseCache.data;
  }

  try {
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'PixGram-Owner/5.0.05',
    };
    if (config.vaultToken) {
      headers.Authorization = `Bearer ${config.vaultToken}`;
    }
    const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=10`, {
      headers,
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) {
      return { ok: false, error: `GitHub API returned ${res.status}`, totalApkDownloads: 0, releases: [] };
    }
    const releases = await res.json();
    let totalApkDownloads = 0;
    const mapped = (Array.isArray(releases) ? releases : []).map((rel) => {
      const assets = (Array.isArray(rel.assets) ? rel.assets : []).map((asset) => {
        const count = Number(asset.download_count || 0);
        if (String(asset.name || '').toLowerCase().endsWith('.apk')) {
          totalApkDownloads += count;
        }
        return {
          name: asset.name,
          size: Number(asset.size || 0),
          downloadCount: count,
        };
      });
      return {
        tag: rel.tag_name,
        name: rel.name || rel.tag_name,
        publishedAt: rel.published_at,
        assets,
      };
    });

    const result = { ok: true, repo, totalApkDownloads, releases: mapped };
    githubReleaseCache = { ts: now, repo, data: result };
    return result;
  } catch (err) {
    return {
      ok: false,
      error: err.message || 'Could not reach GitHub releases API',
      totalApkDownloads: 0,
      releases: [],
    };
  }
}

function getOwnerStatsPayload(db, config, githubStats) {
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;

  const userSummary = db
    .prepare(
      `SELECT
         COUNT(*) AS totalUsers,
         SUM(CASE WHEN is_verified = 1 THEN 1 ELSE 0 END) AS verifiedUsers,
         SUM(CASE WHEN is_private = 1 THEN 1 ELSE 0 END) AS privateUsers
       FROM users`
    )
    .get();

  const users = db
    .prepare(
      `SELECT
         u.id,
         u.username,
         u.email,
         u.phone,
         u.full_name,
         u.bio,
         u.avatar_url,
         u.is_verified,
         u.is_private,
         u.last_active_at,
         u.created_at,
         (SELECT COUNT(*) FROM posts p WHERE p.user_id = u.id) AS postsCount,
         (SELECT COUNT(*) FROM follows f WHERE f.following_id = u.id) AS followersCount,
         (SELECT COUNT(*) FROM follows f WHERE f.follower_id = u.id) AS followingCount
       FROM users u
       ORDER BY u.id DESC`
    )
    .all();

  const contentCounts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM posts) AS totalPosts,
         (SELECT COUNT(*) FROM posts WHERE media_type = 'video') AS totalReels,
         (SELECT COUNT(*) FROM posts WHERE media_type = 'image') AS totalImages,
         (SELECT COUNT(*) FROM stories WHERE expires_at > ?) AS activeStories,
         (SELECT COUNT(*) FROM comments) AS totalComments,
         (SELECT COUNT(*) FROM likes) AS totalLikes,
         (SELECT COUNT(*) FROM follows) AS totalFollows,
         (SELECT COUNT(*) FROM messages) AS totalMessages`
    )
    .get(Date.now());

  const dlTotals = db
    .prepare(
      `SELECT
         COUNT(*) AS serverDownloadsTotal,
         SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS serverDownloadsToday
       FROM app_downloads`
    )
    .get(dayAgo);

  const downloadsByFile = db
    .prepare(
      `SELECT filename, COUNT(*) AS count, MAX(created_at) AS lastDownloadAt
       FROM app_downloads
       GROUP BY filename
       ORDER BY count DESC`
    )
    .all();

  const recentDownloads = db
    .prepare(
      `SELECT id, filename, source, user_agent, created_at
       FROM app_downloads
       ORDER BY created_at DESC
       LIMIT 25`
    )
    .all();

  const serverDownloadsTotal = Number(dlTotals?.serverDownloadsTotal || 0);
  const githubApkDownloads = Number(githubStats?.totalApkDownloads || 0);
  const effConfig = getEffectiveOtpConfig(db, config);
  const dlCodeState = getDownloadCodeState(db, config);
  const totpState = getTotpState(db, config);

  return {
    ok: true,
    appVersion: '5.0.05',
    generatedAt: new Date().toISOString(),
    totpEnabled: totpState.enabled,
    emailConfigured: hasEmailProvider(effConfig),
    smsConfigured: hasSmsProvider(effConfig),
    downloadCodeCustom: dlCodeState.customConfigured,
    downloadCodeSource: dlCodeState.source,
    otpSettings: getOtpSettingsSummary(db, config),
    reelsSettings: getReelsSettingsSummary(db, config),
    vault: {
      configured: Boolean(config.vaultToken),
      repo: config.vaultRepo,
    },
    counts: {
      totalUsers: Number(userSummary?.totalUsers || 0),
      verifiedUsers: Number(userSummary?.verifiedUsers || 0),
      privateUsers: Number(userSummary?.privateUsers || 0),
      totalPosts: Number(contentCounts?.totalPosts || 0),
      totalReels: Number(contentCounts?.totalReels || 0),
      totalImages: Number(contentCounts?.totalImages || 0),
      activeStories: Number(contentCounts?.activeStories || 0),
      totalComments: Number(contentCounts?.totalComments || 0),
      totalLikes: Number(contentCounts?.totalLikes || 0),
      totalFollows: Number(contentCounts?.totalFollows || 0),
      totalMessages: Number(contentCounts?.totalMessages || 0),
      serverDownloadsTotal,
      serverDownloadsToday: Number(dlTotals?.serverDownloadsToday || 0),
      githubApkDownloads,
      combinedApkDownloads: serverDownloadsTotal + githubApkDownloads,
    },
    downloadsByFile,
    recentDownloads,
    githubReleases: githubStats,
    users,
  };
}

function recordAppDownload(db, req, rawFilename, source = 'server') {
  try {
    if (!db || !req || req.method !== 'GET') return;
    const range = String(req.headers.range || '').trim();
    if (range && !range.startsWith('bytes=0-')) return;
    const filename = String(rawFilename || 'PixGram-v5.0.05.apk').replace(/^\/+/, '') || 'PixGram-v5.0.05.apk';
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 180);
    const ipHash = crypto
      .createHash('sha256')
      .update(getClientIp(req))
      .digest('hex')
      .slice(0, 16);
    db.prepare(
      `INSERT INTO app_downloads (filename, source, user_agent, ip_hash, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(filename, source, userAgent, ipHash, Date.now());
  } catch {
    // Ignore logging errors so APK downloads never fail
  }
}

async function handleOwnerRoutes(ctx) {
  const { req, res, db, config, pathOnly, method } = ctx;

  if (!pathOnly.startsWith('/api/owner')) {
    return false;
  }

  if (method === 'GET' && pathOnly === '/api/owner/status') {
    const pinState = getPinConfigState(db, config);
    const dlState = getDownloadCodeState(db, config);
    const totpState = getTotpState(db, config);
    sendJson(res, 200, {
      ok: true,
      appVersion: '5.0.05',
      authenticated: isOwnerAuthenticated(req, db, config),
      needsSetup: !pinState.configured,
      pinSource: pinState.source,
      totpEnabled: totpState.enabled,
      downloadProtected: pinState.configured || dlState.customConfigured,
      downloadCodeCustom: dlState.customConfigured,
      vaultConfigured: Boolean(config.vaultToken),
      vaultRepo: config.vaultRepo,
      githubRepo: config.githubRepo,
    });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/setup-pin') {
    const pinState = getPinConfigState(db, config);
    if (pinState.configured) {
      throw new HttpError(409, 'Owner PIN is already configured. Please unlock with your PIN.');
    }
    const body = await readJsonBody(req);
    const pin = validatePinFormat(body.pin);
    setOwnerSetting(db, 'pin_hash', hashPassword(pin));
    const token = signOwnerToken(db, config);
    scheduleVaultSync(db, config);

    sendJson(
      res,
      201,
      { ok: true, token, pinSource: 'db' },
      {
        'Set-Cookie': buildSessionCookie(
          config.ownerCookieName || 'pg_owner_session',
          token,
          Math.floor(OWNER_TOKEN_TTL_MS / 1000),
          ctx.isSecure
        ),
      }
    );
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/login') {
    const pinState = getPinConfigState(db, config);
    if (!pinState.configured) {
      throw new HttpError(409, 'Owner PIN is not set up yet. Set a PIN first.');
    }

    const clientIp = getClientIp(req);
    const failedLoginMap = getFailedLoginMap(db);
    const record = failedLoginMap.get(clientIp);
    const now = Date.now();
    if (record && record.lockedUntil > now) {
      const waitSec = Math.ceil((record.lockedUntil - now) / 1000);
      throw new HttpError(429, `Too many wrong PIN attempts. Retry in ${waitSec}s.`);
    }

    const body = await readJsonBody(req);
    const recordFailureAndThrow = (msg) => {
      const prevCount = record && record.lockedUntil <= now ? record.count : 0;
      const nextCount = prevCount + 1;
      if (nextCount >= MAX_FAILED_ATTEMPTS) {
        failedLoginMap.set(clientIp, { count: nextCount, lockedUntil: now + LOCKOUT_MS });
      } else {
        failedLoginMap.set(clientIp, { count: nextCount, lockedUntil: 0 });
      }
      throw new HttpError(401, msg);
    };

    if (!verifyOwnerPin(db, config, body.pin)) {
      recordFailureAndThrow('Wrong Owner PIN.');
    }

    const totpState = getTotpState(db, config);
    if (totpState.enabled) {
      const totpCode = String(body.totpCode || body.otp || '').trim();
      if (!totpCode) {
        recordFailureAndThrow('6-digit Authenticator 2FA code required.');
      }
      if (!verifyTotp(totpState.secret, totpCode)) {
        recordFailureAndThrow('Invalid 6-digit Authenticator 2FA code.');
      }
    }

    failedLoginMap.delete(clientIp);
    const token = signOwnerToken(db, config);
    sendJson(
      res,
      200,
      { ok: true, token },
      {
        'Set-Cookie': buildSessionCookie(
          config.ownerCookieName || 'pg_owner_session',
          token,
          Math.floor(OWNER_TOKEN_TTL_MS / 1000),
          ctx.isSecure
        ),
      }
    );
    return true;
  }

  if (method === 'POST' && (pathOnly === '/api/owner/logout' || pathOnly === '/api/owner/logout-all')) {
    if (pathOnly === '/api/owner/logout-all' || isOwnerAuthenticated(req, db, config)) {
      if (pathOnly === '/api/owner/logout-all') {
        requireOwnerAuth(req, db, config);
      }
      rotateOwnerTokenVersion(db);
    }
    sendJson(
      res,
      200,
      { ok: true, revoked: true },
      { 'Set-Cookie': buildClearCookie(config.ownerCookieName || 'pg_owner_session', ctx.isSecure) }
    );
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/change-pin') {
    requireOwnerAuth(req, db, config);
    const pinState = getPinConfigState(db, config);
    if (pinState.source === 'env') {
      throw new HttpError(400, 'OWNER_PIN env var overrides DB PIN. Update OWNER_PIN in Render settings.');
    }
    const body = await readJsonBody(req);
    if (!verifyOwnerPin(db, config, body.currentPin)) {
      throw new HttpError(401, 'Current PIN is incorrect');
    }
    const nextPin = validatePinFormat(body.newPin);
    setOwnerSetting(db, 'pin_hash', hashPassword(nextPin));
    rotateOwnerTokenVersion(db);
    const token = signOwnerToken(db, config);
    scheduleVaultSync(db, config);
    sendJson(
      res,
      200,
      { ok: true, token },
      {
        'Set-Cookie': buildSessionCookie(
          config.ownerCookieName || 'pg_owner_session',
          token,
          Math.floor(OWNER_TOKEN_TTL_MS / 1000),
          ctx.isSecure
        ),
      }
    );
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/totp/setup') {
    requireOwnerAuth(req, db, config);
    const secret = generateTotpSecret();
    setOwnerSetting(db, 'totp_pending_secret_enc', encryptForOwner(db, config, secret));
    sendJson(res, 200, {
      ok: true,
      secret,
      otpauthUri: buildOtpAuthUri({ secret, label: 'Owner', issuer: 'PixGram Owner' }),
    });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/totp/enable') {
    requireOwnerAuth(req, db, config);
    const body = await readJsonBody(req);
    const pendingEnc = getOwnerSetting(db, 'totp_pending_secret_enc');
    const pendingSecret = pendingEnc ? decryptForOwner(db, config, pendingEnc) : '';
    if (!pendingSecret) {
      throw new HttpError(400, 'Start Authenticator setup first.');
    }
    if (!verifyTotp(pendingSecret, body.code || body.totpCode)) {
      throw new HttpError(401, 'Invalid 6-digit Authenticator code. Please check phone time and retry.');
    }
    setOwnerSetting(db, 'totp_secret_enc', encryptForOwner(db, config, pendingSecret));
    setOwnerSetting(db, 'totp_enabled', '1');
    setOwnerSetting(db, 'totp_pending_secret_enc', '');
    rotateOwnerTokenVersion(db);
    const token = signOwnerToken(db, config);
    scheduleVaultSync(db, config);
    sendJson(
      res,
      200,
      { ok: true, totpEnabled: true, token },
      {
        'Set-Cookie': buildSessionCookie(
          config.ownerCookieName || 'pg_owner_session',
          token,
          Math.floor(OWNER_TOKEN_TTL_MS / 1000),
          ctx.isSecure
        ),
      }
    );
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/totp/disable') {
    requireOwnerAuth(req, db, config);
    const body = await readJsonBody(req);
    if (!verifyOwnerPin(db, config, body.pin)) {
      throw new HttpError(401, 'Current Owner PIN is required to disable 2FA.');
    }
    const totpState = getTotpState(db, config);
    if (totpState.enabled && !verifyTotp(totpState.secret, body.code || body.totpCode)) {
      throw new HttpError(401, 'Valid 6-digit Authenticator code is required to disable 2FA.');
    }
    setOwnerSetting(db, 'totp_enabled', '0');
    setOwnerSetting(db, 'totp_secret_enc', '');
    setOwnerSetting(db, 'totp_pending_secret_enc', '');
    rotateOwnerTokenVersion(db);
    const token = signOwnerToken(db, config);
    scheduleVaultSync(db, config);
    sendJson(
      res,
      200,
      { ok: true, totpEnabled: false, token },
      {
        'Set-Cookie': buildSessionCookie(
          config.ownerCookieName || 'pg_owner_session',
          token,
          Math.floor(OWNER_TOKEN_TTL_MS / 1000),
          ctx.isSecure
        ),
      }
    );
    return true;
  }

  if (method === 'GET' && pathOnly === '/api/owner/stats') {
    requireOwnerAuth(req, db, config);
    const githubStats = await fetchGithubReleaseDownloads(config);
    sendJson(res, 200, getOwnerStatsPayload(db, config, githubStats));
    return true;
  }

  if (method === 'GET' && pathOnly === '/api/owner/export') {
    requireOwnerAuth(req, db, config);
    const snapshot = createVaultSnapshot(db);
    sendJson(res, 200, snapshot, {
      'Content-Disposition': `attachment; filename="pixgram-vault-${Date.now()}.json"`,
    });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/restore') {
    requireOwnerAuth(req, db, config);
    const body = await readJsonBody(req, 32 * 1024 * 1024);
    const result = restoreVaultSnapshot(db, body);
    scheduleVaultSync(db, config);
    sendJson(res, 200, result);
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/sync-vault') {
    requireOwnerAuth(req, db, config);
    if (!config.vaultToken) {
      throw new HttpError(
        400,
        'PIXGRAM_VAULT_TOKEN is not set on Render. Add it in Render Env Vars OR sync from your Phone Owner Server (pnpm owner).'
      );
    }
    const body = await readJsonBody(req);
    const result = await syncVaultToGitHub(db, config, { forceAll: Boolean(body.forceAll) });
    sendJson(res, 200, result);
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/restore-vault') {
    requireOwnerAuth(req, db, config);
    if (!config.vaultToken) {
      throw new HttpError(
        400,
        'PIXGRAM_VAULT_TOKEN is not set on Render. Add it in Render Env Vars OR restore via JSON upload / Phone Owner Server.'
      );
    }
    const result = await restoreVaultFromGitHub(db, config);
    sendJson(res, 200, result);
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/otp-settings') {
    requireOwnerAuth(req, db, config);
    const body = await readJsonBody(req);

    const validateUrlOrEmpty = (raw, label) => {
      const s = String(raw || '').trim();
      if (!s) return '';
      try {
        const u = new URL(s);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') {
          throw new Error('Must be http:// or https://');
        }
        return u.toString();
      } catch {
        throw new HttpError(400, `${label} must be a valid https:// URL`);
      }
    };

    if (body.gmailWebhookUrl !== undefined) {
      setOwnerSetting(db, 'otp_gmail_webhook_url', validateUrlOrEmpty(body.gmailWebhookUrl, 'Gmail Webhook URL'));
    }
    if (body.clearGmailSecret) {
      setOwnerSetting(db, 'otp_gmail_webhook_secret', '');
    } else if (body.gmailWebhookSecret) {
      setOwnerSetting(db, 'otp_gmail_webhook_secret', String(body.gmailWebhookSecret).trim());
    }

    if (body.clearBrevo) {
      setOwnerSetting(db, 'otp_brevo_api_key', '');
    } else if (body.brevoApiKey) {
      setOwnerSetting(db, 'otp_brevo_api_key', String(body.brevoApiKey).trim());
    }

    if (body.clearResend) {
      setOwnerSetting(db, 'otp_resend_api_key', '');
    } else if (body.resendApiKey) {
      setOwnerSetting(db, 'otp_resend_api_key', String(body.resendApiKey).trim());
    }

    if (body.mailFrom !== undefined) {
      setOwnerSetting(db, 'otp_mail_from', String(body.mailFrom || '').trim());
    }

    if (body.clearFast2Sms) {
      setOwnerSetting(db, 'otp_fast2sms_api_key', '');
    } else if (body.fast2smsApiKey) {
      setOwnerSetting(db, 'otp_fast2sms_api_key', String(body.fast2smsApiKey).trim());
    }

    if (body.fast2smsRoute !== undefined) {
      const r = String(body.fast2smsRoute || 'q').trim().toLowerCase();
      setOwnerSetting(db, 'otp_fast2sms_route', ['q', 'otp', 'dlt'].includes(r) ? r : 'q');
    }

    if (body.clearTwilio) {
      setOwnerSetting(db, 'otp_twilio_sid', '');
      setOwnerSetting(db, 'otp_twilio_token', '');
      setOwnerSetting(db, 'otp_twilio_from', '');
    } else {
      if (body.twilioAccountSid) setOwnerSetting(db, 'otp_twilio_sid', String(body.twilioAccountSid).trim());
      if (body.twilioAuthToken) setOwnerSetting(db, 'otp_twilio_token', String(body.twilioAuthToken).trim());
      if (body.twilioFromNumber) setOwnerSetting(db, 'otp_twilio_from', String(body.twilioFromNumber).trim());
    }

    if (body.smsWebhookUrl !== undefined) {
      setOwnerSetting(db, 'otp_sms_webhook_url', validateUrlOrEmpty(body.smsWebhookUrl, 'SMS Webhook URL'));
    }
    if (body.clearSmsSecret) {
      setOwnerSetting(db, 'otp_sms_webhook_secret', '');
    } else if (body.smsWebhookSecret) {
      setOwnerSetting(db, 'otp_sms_webhook_secret', String(body.smsWebhookSecret).trim());
    }

    scheduleVaultSync(db, config);
    const eff = getEffectiveOtpConfig(db, config);
    sendJson(res, 200, {
      ok: true,
      emailConfigured: hasEmailProvider(eff),
      smsConfigured: hasSmsProvider(eff),
      otpSettings: getOtpSettingsSummary(db, config),
    });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/reels-settings') {
    requireOwnerAuth(req, db, config);
    const body = await readJsonBody(req);
    if (body.clearYoutube) {
      setOwnerSetting(db, 'reels_youtube_key', '');
    } else if (body.youtubeApiKey) {
      setOwnerSetting(db, 'reels_youtube_key', String(body.youtubeApiKey).trim());
    }
    if (body.clearPexels) {
      setOwnerSetting(db, 'reels_pexels_key', '');
    } else if (body.pexelsApiKey) {
      setOwnerSetting(db, 'reels_pexels_key', String(body.pexelsApiKey).trim());
    }
    if (body.clearPixabay) {
      setOwnerSetting(db, 'reels_pixabay_key', '');
    } else if (body.pixabayApiKey) {
      setOwnerSetting(db, 'reels_pixabay_key', String(body.pixabayApiKey).trim());
    }
    scheduleVaultSync(db, config);
    sendJson(res, 200, {
      ok: true,
      reelsSettings: getReelsSettingsSummary(db, config),
    });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/test-otp') {
    requireOwnerAuth(req, db, config);
    const body = await readJsonBody(req);
    const channel = String(body.channel || 'email').trim().toLowerCase();
    const toRaw = String(body.to || '').trim();
    const eff = getEffectiveOtpConfig(db, config);
    const testCode = '123456';

    if (channel === 'email') {
      if (!isValidEmail(toRaw.toLowerCase())) {
        throw new HttpError(400, 'Please enter a valid Email ID to test.');
      }
      let resMail;
      try {
        resMail = await sendPasswordResetEmail(eff, {
          to: toRaw.toLowerCase(),
          username: 'pixgram_test',
          code: testCode,
        });
      } catch (err) {
        throw new HttpError(502, err.message || 'Email delivery failed');
      }
      sendJson(res, 200, { ok: true, channel: 'email', provider: resMail.provider, to: toRaw.toLowerCase() });
      return true;
    }

    if (channel === 'sms') {
      const phone = normalizePhone(toRaw);
      if (!isValidPhone(phone)) {
        throw new HttpError(400, 'Please enter a valid 10-digit Mobile Number to test.');
      }
      let resSms;
      try {
        resSms = await sendPasswordResetSms(eff, {
          to: phone,
          username: 'pixgram_test',
          code: testCode,
        });
      } catch (err) {
        throw new HttpError(502, err.message || 'SMS delivery failed');
      }
      sendJson(res, 200, { ok: true, channel: 'sms', provider: resSms.provider, to: phone });
      return true;
    }

    throw new HttpError(400, 'Channel must be email or sms.');
  }

  if (method === 'POST' && pathOnly === '/api/owner/download-code') {
    requireOwnerAuth(req, db, config);
    const body = await readJsonBody(req);
    const code = validatePinFormat(body.code);
    setOwnerSetting(db, 'download_code_hash', hashPassword(code));
    scheduleVaultSync(db, config);
    sendJson(res, 200, { ok: true, downloadCodeCustom: true });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/owner/verify-download-code') {
    const pinState = getPinConfigState(db, config);
    const dlState = getDownloadCodeState(db, config);
    if (!pinState.configured && !dlState.customConfigured) {
      throw new HttpError(403, 'Owner must set an Owner PIN or Download Code on /owner before downloading.');
    }

    const clientIp = getClientIp(req);
    const failedMap = getFailedLoginMap(db);
    const record = failedMap.get(clientIp);
    const now = Date.now();
    if (record && record.lockedUntil > now) {
      const waitSec = Math.ceil((record.lockedUntil - now) / 1000);
      throw new HttpError(429, `Too many wrong code attempts. Retry in ${waitSec}s.`);
    }

    const body = await readJsonBody(req);
    const recordDlFailureAndThrow = (msg) => {
      const prevCount = record && record.lockedUntil <= now ? record.count : 0;
      const nextCount = prevCount + 1;
      failedMap.set(clientIp, {
        count: nextCount,
        lockedUntil: nextCount >= MAX_FAILED_ATTEMPTS ? now + LOCKOUT_MS : 0,
      });
      throw new HttpError(401, msg);
    };

    if (!verifyDownloadGateCode(db, config, body.code)) {
      recordDlFailureAndThrow('Wrong Download Code!');
    }

    const totpState = getTotpState(db, config);
    if (totpState.enabled) {
      const totpCode = String(body.totpCode || body.otp || '').trim();
      if (!totpCode) {
        recordDlFailureAndThrow('6-digit Authenticator 2FA code required.');
      }
      if (!verifyTotp(totpState.secret, totpCode)) {
        recordDlFailureAndThrow('Invalid 6-digit Authenticator 2FA code.');
      }
    }

    failedMap.delete(clientIp);
    const dlToken = signScopedToken(db, config, 'owner-apk-dl', 2 * 60 * 1000);
    sendJson(res, 200, {
      ok: true,
      filename: 'PixGram-Owner-v5.0.05.apk',
      downloadUrl: `/api/owner/download-app?dlToken=${encodeURIComponent(dlToken)}`,
      expiresInSeconds: 120,
    });
    return true;
  }

  if (method === 'GET' && pathOnly === '/api/owner/download-app') {
    const dlToken = String(ctx.query?.get('dlToken') || '').trim();
    const allowed =
      (dlToken && verifyScopedToken(db, config, dlToken, 'owner-apk-dl')) ||
      isOwnerAuthenticated(req, db, config);
    if (!allowed) {
      throw new HttpError(401, 'Secret Download Code required before downloading PixGram Owner APK.');
    }

    const candidatePaths = [
      path.join(config.rootDir, 'dist', 'PixGram-Owner-v5.0.05.apk'),
      path.join(config.rootDir, 'owner-android', 'PixGram-Owner-v5.0.05.apk'),
    ];
    const localApk = candidatePaths.find((p) => fs.existsSync(p));
    if (localApk) {
      res.setHeader('Content-Disposition', 'attachment; filename="PixGram-Owner-v5.0.05.apk"');
      serveFileWithRanges(req, res, localApk);
      return true;
    }

    if (config.vaultToken) {
      const rawUrl = `https://api.github.com/repos/${config.vaultRepo}/contents/apk/PixGram-Owner-v5.0.05.apk`;
      const ghRes = await fetch(rawUrl, {
        headers: {
          Accept: 'application/vnd.github.raw',
          Authorization: `Bearer ${config.vaultToken}`,
          'User-Agent': 'PixGram-Owner-DL/5.0.05',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (ghRes.ok) {
        const buf = Buffer.from(await ghRes.arrayBuffer());
        res.writeHead(200, {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Disposition': 'attachment; filename="PixGram-Owner-v5.0.05.apk"',
          'Content-Length': buf.length,
          'Cache-Control': 'no-store',
        });
        res.end(buf);
        return true;
      }
    }

    throw new HttpError(
      404,
      'Owner APK is stored privately inside pixgram-vault (not public). Set PIXGRAM_VAULT_TOKEN in Render Env or install from your phone.'
    );
  }

  return false;
}

module.exports = {
  handleOwnerRoutes,
  isOwnerAuthenticated,
  getOwnerStatsPayload,
  recordAppDownload,
};
