const crypto = require('node:crypto');
const {
  hashPassword,
  verifyPassword,
  parseCookies,
  buildSessionCookie,
  buildClearCookie,
} = require('../utils/auth');
const { HttpError, sendJson, readJsonBody } = require('../utils/http');
const { isValidPassword } = require('../utils/validate');
const {
  getOwnerSetting,
  setOwnerSetting,
  getOwnerSigningSecret,
  encryptForOwner,
  decryptForOwner,
} = require('../utils/ownerCrypto');
const { hasEmailProvider } = require('../utils/mailer');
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

function getClientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  return fwd || req.socket?.remoteAddress || 'local';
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

function signOwnerToken(db, config) {
  const secret = getOwnerSigningSecret(db, config);
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      role: 'owner',
      iat: now,
      exp: now + OWNER_TOKEN_TTL_MS,
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyOwnerToken(db, config, token) {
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
    return parsed?.role === 'owner' && Number(parsed.exp) > Date.now();
  } catch {
    return false;
  }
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
      'User-Agent': 'PixGram-Owner/5.0.01',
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

  const now = Date.now();
  const pendingResets = db
    .prepare(
      `SELECT r.id, r.user_id, r.owner_code_enc, r.expires_at, r.created_at,
              u.username, u.email, u.full_name
       FROM password_resets r
       JOIN users u ON u.id = r.user_id
       WHERE r.used_at = 0 AND r.expires_at > ?
       ORDER BY r.created_at DESC
       LIMIT 30`
    )
    .all(now)
    .map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: r.username,
      email: r.email,
      full_name: r.full_name,
      code: decryptForOwner(db, config, r.owner_code_enc),
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    }));

  const serverDownloadsTotal = Number(dlTotals?.serverDownloadsTotal || 0);
  const githubApkDownloads = Number(githubStats?.totalApkDownloads || 0);

  return {
    ok: true,
    appVersion: '5.0.01',
    generatedAt: new Date().toISOString(),
    emailConfigured: hasEmailProvider(config),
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
    passwordResets: pendingResets,
    users,
  };
}

function recordAppDownload(db, req, rawFilename, source = 'server') {
  try {
    if (!db || !req || req.method !== 'GET') return;
    const range = String(req.headers.range || '').trim();
    if (range && !range.startsWith('bytes=0-')) return;
    const filename = String(rawFilename || 'PixGram-v5.0.01.apk').replace(/^\/+/, '') || 'PixGram-v5.0.01.apk';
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
    sendJson(res, 200, {
      ok: true,
      appVersion: '5.0.01',
      authenticated: isOwnerAuthenticated(req, db, config),
      needsSetup: !pinState.configured,
      pinSource: pinState.source,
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
    if (!verifyOwnerPin(db, config, body.pin)) {
      const prevCount = record && record.lockedUntil <= now ? record.count : 0;
      const nextCount = prevCount + 1;
      if (nextCount >= MAX_FAILED_ATTEMPTS) {
        failedLoginMap.set(clientIp, { count: nextCount, lockedUntil: now + LOCKOUT_MS });
      } else {
        failedLoginMap.set(clientIp, { count: nextCount, lockedUntil: 0 });
      }
      throw new HttpError(401, 'Wrong Owner PIN.');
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

  if (method === 'POST' && pathOnly === '/api/owner/logout') {
    sendJson(
      res,
      200,
      { ok: true },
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
    scheduleVaultSync(db, config);
    sendJson(res, 200, { ok: true });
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

  if (method === 'POST' && pathOnly === '/api/owner/issue-reset') {
    requireOwnerAuth(req, db, config);
    const body = await readJsonBody(req);
    const userId = Number(body.userId || 0);
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new HttpError(400, 'Valid userId is required');
    }
    const targetUser = db.prepare('SELECT id, username, email FROM users WHERE id = ?').get(userId);
    if (!targetUser) {
      throw new HttpError(404, 'User not found');
    }

    const tempPass = String(body.temporaryPassword || '').trim();
    if (tempPass) {
      if (!isValidPassword(tempPass)) {
        throw new HttpError(400, 'Temporary password must be 6-128 characters');
      }
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(tempPass), userId);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      db.prepare('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at = 0').run(Date.now(), userId);
      scheduleVaultSync(db, config);
      sendJson(res, 200, { ok: true, mode: 'password_updated', username: targetUser.username });
      return true;
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const now = Date.now();
    const expiresAt = now + 15 * 60 * 1000;
    db.prepare('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at = 0').run(now, userId);
    db.prepare(
      `INSERT INTO password_resets (user_id, code_hash, owner_code_enc, attempts, expires_at, used_at, created_at)
       VALUES (?, ?, ?, 0, ?, 0, ?)`
    ).run(userId, hashPassword(code), encryptForOwner(db, config, code), expiresAt, now);

    sendJson(res, 201, {
      ok: true,
      mode: 'otp_issued',
      username: targetUser.username,
      email: targetUser.email,
      code,
      expiresAt,
    });
    return true;
  }

  return false;
}

module.exports = {
  handleOwnerRoutes,
  isOwnerAuthenticated,
  getOwnerStatsPayload,
  recordAppDownload,
};
