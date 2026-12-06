const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { getConfig } = require('./config');
const { createDatabase } = require('./db');
const { seedIfEmpty } = require('./seed');
const { getSessionUser, parseCookies } = require('./utils/auth');
const {
  HttpError,
  sendJson,
  resolveSafePath,
  serveFileWithRanges,
} = require('./utils/http');
const { handleAuthRoutes } = require('./routes/auth');
const { handleUserRoutes } = require('./routes/users');
const { handlePostRoutes } = require('./routes/posts');
const { handleStoryRoutes } = require('./routes/stories');
const { handleNotificationRoutes } = require('./routes/notifications');
const { handleMessageRoutes } = require('./routes/messages');
const { handleCallRoutes } = require('./routes/calls');
const { handleAiRoutes } = require('./routes/ai');
const { handleMusicRoutes } = require('./routes/music');
const { handleReelsRoutes } = require('./routes/reels');
const { handleOwnerRoutes, recordAppDownload } = require('./routes/owner');
const { restoreVaultFromGitHub, restoreUploadMediaFromVault } = require('./utils/vault');
const {
  getClientIp,
  enforceRateLimit,
  isScannerProbePath,
} = require('./utils/security');
const pkg = require('../package.json');

const APP_VERSION = String(pkg.version || '5.0.05');
const APK_VERSION_CODE = 12;

function createApp(overrides = {}) {
  const config = getConfig(overrides);
  fs.mkdirSync(config.uploadDir, { recursive: true });

  const db = createDatabase(config.dbPath);
  if (overrides.seed !== false) {
    seedIfEmpty(db);
  }
  if (config.vaultToken && overrides.autoRestore !== false) {
    restoreVaultFromGitHub(db, config)
      .then((info) => {
        if (info?.usersInserted) {
          console.log(`[PixGram Vault] Boot restored ${info.usersInserted} old user(s) from ${info.source}`);
        }
      })
      .catch((err) => {
        console.error('[PixGram Vault] Boot restore skipped:', err.message);
      });
  }

  const routeHandlers = [
    handleAuthRoutes,
    handleUserRoutes,
    handlePostRoutes,
    handleStoryRoutes,
    handleNotificationRoutes,
    handleMessageRoutes,
    handleCallRoutes,
    handleAiRoutes,
    handleMusicRoutes,
    handleReelsRoutes,
    handleOwnerRoutes,
  ];

  function applyCorsHeaders(req, res) {
    if (!config.corsOrigin) return;
    const origin = req.headers.origin;
    if (config.corsOrigin === '*' && origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
    } else if (config.corsOrigin !== '*') {
      res.setHeader('Access-Control-Allow-Origin', config.corsOrigin);
    }
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  }

  function applySecurityHeaders(req, res, pathOnly) {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const isSecure =
      config.cookieSecure === 'true' ||
      (config.cookieSecure === 'auto' && proto === 'https');

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=()');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    if (isSecure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const isOwnerArea =
      pathOnly === '/owner' ||
      pathOnly === '/owner/' ||
      pathOnly === '/owner-download' ||
      pathOnly === '/owner-download/' ||
      pathOnly.startsWith('/api/owner');

    if (isOwnerArea) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
      );
      return isSecure;
    }

    if (pathOnly.startsWith('/uploads/')) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'"
      );
      return isSecure;
    }

    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' https://accounts.google.com https://apis.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; connect-src 'self' https: wss: ws:; frame-src 'self' https://accounts.google.com https://www.youtube.com https://www.youtube-nocookie.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    );
    return isSecure;
  }

  async function handleRequest(req, res) {
    const method = (req.method || 'GET').toUpperCase();
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathOnly = parsedUrl.pathname;
    const query = parsedUrl.searchParams;

    applyCorsHeaders(req, res);
    const reqIsSecure = applySecurityHeaders(req, res, pathOnly);

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (isScannerProbePath(pathOnly)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    if (method === 'GET' && pathOnly === '/api/health') {
      sendJson(res, 200, { ok: true, app: config.appName, version: APP_VERSION, timestamp: Date.now() });
      return;
    }

    if (method === 'GET' && pathOnly === '/api/app-version') {
      const apkFile = `PixGram-v${APP_VERSION}.apk`;
      sendJson(res, 200, {
        app: config.appName,
        version: APP_VERSION,
        apk_version: APP_VERSION,
        apk_version_code: APK_VERSION_CODE,
        apk_size: '110 MB',
        apk_filename: apkFile,
        download_url: `/${apkFile}`,
        external_download_url: `https://github.com/kkv873679-maker/pixgram/releases/latest/download/${apkFile}`,
        changelog: [
          'Global World Reels Feed + Categories, Search & Instant Reel Swipe',
          'Smart Grid Navigation: Photos open Posts, Videos launch Reels Player',
          'Pinch/Double-tap Zoom Lock + 6-Layer Security & Google Authenticator 2FA',
          'Full Instagram Pack: Live Camera, Music Studio, Stories, Calls & PixAI',
        ],
      });
      return;
    }

    if (pathOnly.startsWith('/api/')) {
      enforceRateLimit(
        db,
        `api:${getClientIp(req)}`,
        overrides.rateLimitPerMin || 400,
        60_000,
        'API rate limit exceeded'
      );

      const cookies = parseCookies(req.headers.cookie);
      const sessionToken = cookies[config.cookieName] || null;
      const user = getSessionUser(db, sessionToken);
      if (user) {
        const nowTs = Date.now();
        if (nowTs - Number(user.last_active_at || 0) > 25000) {
          try {
            db.prepare('UPDATE users SET last_active_at = ? WHERE id = ?').run(nowTs, user.id);
            user.last_active_at = nowTs;
          } catch {
            // ignore non-critical activity update error
          }
        }
      }
      const isSecure = reqIsSecure;

      const ctx = {
        req,
        res,
        db,
        config,
        pathOnly,
        method,
        query,
        sessionToken,
        user,
        isSecure,
      };

      for (const handler of routeHandlers) {
        const handled = await handler(ctx);
        if (handled) return;
      }

      throw new HttpError(404, 'API endpoint not found');
    }

    if (method !== 'GET' && method !== 'HEAD') {
      throw new HttpError(405, 'Method not allowed');
    }

    if (pathOnly === '/owner' || pathOnly === '/owner/') {
      if (serveFileWithRanges(req, res, path.join(config.publicDir, 'owner.html'), { noStore: true })) {
        return;
      }
    }

    if (pathOnly === '/owner-download' || pathOnly === '/owner-download/') {
      if (serveFileWithRanges(req, res, path.join(config.publicDir, 'owner-download.html'), { noStore: true })) {
        return;
      }
    }

    if (
      pathOnly === '/PixGram-v5.0.05.apk' ||
      pathOnly === '/PixGram-v5.0.04.apk' ||
      pathOnly === '/PixGram-v5.0.03.apk' ||
      pathOnly === '/PixGram-v5.0.02.apk' ||
      pathOnly === '/PixGram-v5.0.01.apk' ||
      pathOnly === '/PixGram-v5.apk' ||
      pathOnly === '/PixGram-v6.apk' ||
      pathOnly === '/download-apk'
    ) {
      recordAppDownload(
        db,
        req,
        pathOnly === '/download-apk' ? 'PixGram-v5.0.05.apk' : pathOnly,
        'server'
      );
      const apkLatest = path.join(config.rootDir, 'dist', 'PixGram-v5.0.05.apk');
      const apkPrev4 = path.join(config.rootDir, 'dist', 'PixGram-v5.0.04.apk');
      const apkPrev3 = path.join(config.rootDir, 'dist', 'PixGram-v5.0.03.apk');
      const apkPrev2 = path.join(config.rootDir, 'dist', 'PixGram-v5.0.02.apk');
      const apkPrev = path.join(config.rootDir, 'dist', 'PixGram-v5.0.01.apk');
      const apkV6 = path.join(config.rootDir, 'dist', 'PixGram-v6.apk');
      const apkV5 = path.join(config.rootDir, 'dist', 'PixGram-v5.apk');
      const localApk = fs.existsSync(apkLatest)
        ? apkLatest
        : fs.existsSync(apkPrev4)
        ? apkPrev4
        : fs.existsSync(apkPrev3)
        ? apkPrev3
        : fs.existsSync(apkPrev2)
        ? apkPrev2
        : fs.existsSync(apkPrev)
        ? apkPrev
        : fs.existsSync(apkV6)
        ? apkV6
        : fs.existsSync(apkV5)
        ? apkV5
        : null;
      if (localApk) {
        const fname = path.basename(localApk);
        res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
        serveFileWithRanges(req, res, localApk);
        return;
      }
      res.writeHead(302, {
        Location: 'https://github.com/kkv873679-maker/pixgram/releases/latest/download/PixGram-v5.0.05.apk',
      });
      res.end();
      return;
    }

    if (pathOnly.startsWith('/uploads/')) {
      const relPath = pathOnly.slice('/uploads/'.length);
      const filePath = resolveSafePath(config.uploadDir, relPath);
      if (filePath && serveFileWithRanges(req, res, filePath, { immutable: true })) {
        return;
      }
      if (filePath && config.vaultToken) {
        const restored = await restoreUploadMediaFromVault(relPath, filePath, config);
        if (restored && serveFileWithRanges(req, res, filePath, { immutable: true })) {
          return;
        }
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('File not found');
      return;
    }

    const publicSubPath = pathOnly === '/' ? 'index.html' : pathOnly.slice(1);
    const publicFile = resolveSafePath(config.publicDir, publicSubPath);
    if (publicFile && serveFileWithRanges(req, res, publicFile)) {
      return;
    }

    if (!path.extname(pathOnly)) {
      const indexFile = path.join(config.publicDir, 'index.html');
      if (serveFileWithRanges(req, res, indexFile)) {
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (err instanceof HttpError) {
        if (req.url && req.url.startsWith('/api/')) {
          sendJson(res, err.status, { error: err.message });
        } else {
          res.writeHead(err.status, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(err.message);
        }
        return;
      }
      console.error('Unhandled request error:', err);
      if (req.url && req.url.startsWith('/api/')) {
        sendJson(res, 500, { error: 'Internal server error' });
      } else {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal server error');
      }
    });
  });

  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  function close() {
    return new Promise((resolve) => {
      server.close(() => {
        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        } catch {
          // ignore checkpoint errors
        }
        try {
          db.close();
        } catch {
          // ignore close errors
        }
        resolve();
      });
    });
  }

  return { server, db, config, close };
}

module.exports = { createApp };
