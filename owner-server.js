const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const {
  hashPassword,
  verifyPassword,
  parseCookies,
  buildSessionCookie,
  buildClearCookie,
} = require('./src/utils/auth');
const { HttpError, sendJson, readJsonBody } = require('./src/utils/http');
const {
  githubGetFile,
  githubPutFile,
  getSafeUserFilename,
  VAULT_VERSION,
} = require('./src/utils/vault');

const DEFAULT_PORT = Number(process.env.OWNER_PORT || 4545);
const DEFAULT_HOST = process.env.OWNER_HOST || '127.0.0.1';
const DEFAULT_RENDER_URL = process.env.PIXGRAM_RENDER_URL || 'https://pixgram-f4oj.onrender.com';
const DEFAULT_VAULT_REPO = process.env.PIXGRAM_VAULT_REPO || 'kkv873679-maker/pixgram-vault';
const DEFAULT_GITHUB_REPO = process.env.PIXGRAM_GITHUB_REPO || 'kkv873679-maker/pixgram';
const LOCAL_COOKIE_NAME = 'pg_local_owner';
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function readJsonFileSafe(filePath, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonFileSafe(filePath, data) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
}

function resolveGithubToken(explicitToken) {
  if (explicitToken) return String(explicitToken).trim();
  const envTok = process.env.PIXGRAM_VAULT_TOKEN || process.env.GITHUB_TOKEN || '';
  if (envTok.trim()) return envTok.trim();
  try {
    return execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function sanitizeRenderUrl(rawUrl) {
  const s = String(rawUrl || DEFAULT_RENDER_URL).trim().replace(/\/+$/, '');
  const u = new URL(s);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new HttpError(400, 'Render URL must use http:// or https://');
  }
  return u.origin;
}

async function fetchJsonRemote(url, options = {}) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(options.timeoutMs || 12000),
    ...options,
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new HttpError(res.status, data.error || `Remote returned ${res.status}`);
  }
  return data;
}

async function loginRenderOwner(renderUrl, renderPin) {
  const status = await fetchJsonRemote(`${renderUrl}/api/owner/status`);
  if (status.needsSetup) {
    if (!renderPin || String(renderPin).trim().length < 4) {
      throw new HttpError(400, 'Render needs initial Owner PIN (4+ chars) to unlock/restore.');
    }
    const setup = await fetchJsonRemote(`${renderUrl}/api/owner/setup-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: String(renderPin).trim() }),
    });
    return { token: setup.token, status };
  }
  if (!renderPin) {
    throw new HttpError(400, 'Render Owner PIN is required.');
  }
  const login = await fetchJsonRemote(`${renderUrl}/api/owner/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: String(renderPin).trim() }),
  });
  return { token: login.token, status };
}

async function fetchGithubReleasesSummary(githubRepo, token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'PixGram-Local-Owner/5.0.04',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const releases = await fetchJsonRemote(
    `https://api.github.com/repos/${githubRepo}/releases?per_page=10`,
    { headers, timeoutMs: 8000 }
  );
  let totalApkDownloads = 0;
  const list = (Array.isArray(releases) ? releases : []).map((rel) => {
    const assets = (Array.isArray(rel.assets) ? rel.assets : []).map((a) => {
      const count = Number(a.download_count || 0);
      if (String(a.name || '').toLowerCase().endsWith('.apk')) {
        totalApkDownloads += count;
      }
      return { name: a.name, size: Number(a.size || 0), downloadCount: count };
    });
    return {
      tag: rel.tag_name,
      name: rel.name || rel.tag_name,
      publishedAt: rel.published_at,
      assets,
    };
  });
  return { ok: true, totalApkDownloads, releases: list };
}

async function readVaultOverview(vaultRepo, token) {
  if (!token) {
    return { ok: false, error: 'GitHub CLI (`gh auth login`) or PIXGRAM_VAULT_TOKEN not available' };
  }
  const backup = await githubGetFile(vaultRepo, 'backups/pixgram_db.json', token);
  if (backup.exists && backup.contentText.trim()) {
    const parsed = JSON.parse(backup.contentText);
    const rawUsers = parsed?.tables?.users || parsed?.users || [];
    const postCountMap = new Map();
    for (const p of parsed?.tables?.posts || []) {
      postCountMap.set(p.user_id, (postCountMap.get(p.user_id) || 0) + 1);
    }
    const safeUsers = rawUsers.map((u) => ({
      id: u.id,
      username: u.username,
      email: u.email,
      full_name: u.full_name,
      is_verified: u.is_verified,
      is_private: u.is_private,
      created_at: u.created_at,
      postsCount: postCountMap.get(u.id) || 0,
    }));
    return {
      ok: true,
      hasBackup: true,
      exportedAt: parsed.exportedAt || null,
      counts: parsed.counts || { users: safeUsers.length },
      users: safeUsers,
      snapshot: parsed,
    };
  }
  return { ok: true, hasBackup: false, exportedAt: null, counts: { users: 0 }, users: [], snapshot: null };
}

async function pushSnapshotToVault(snapshot, vaultRepo, token, localBackupPath) {
  if (!token) {
    throw new HttpError(400, 'GitHub token missing (`gh auth token` failed).');
  }
  writeJsonFileSafe(localBackupPath, snapshot);

  const jsonText = JSON.stringify(snapshot, null, 2);
  const users = snapshot?.tables?.users || snapshot?.users || [];
  const posts = snapshot?.tables?.posts || [];
  await githubPutFile(
    vaultRepo,
    'backups/pixgram_db.json',
    jsonText,
    `owner backup: ${users.length} users, ${posts.length} posts (${snapshot.exportedAt || new Date().toISOString()})`,
    token
  );

  const postCountMap = new Map();
  for (const p of posts) {
    postCountMap.set(p.user_id, (postCountMap.get(p.user_id) || 0) + 1);
  }

  let usersSynced = 0;
  for (const u of users) {
    if (!u || !u.username) continue;
    const filename = getSafeUserFilename(u.username);
    const payload = {
      version: VAULT_VERSION,
      syncedAt: new Date().toISOString(),
      ...u,
      postCount: postCountMap.get(u.id) || 0,
    };
    await githubPutFile(
      vaultRepo,
      `users/${filename}.json`,
      JSON.stringify(payload, null, 2),
      `vault user @${u.username}`,
      token
    );
    usersSynced += 1;
  }

  return { ok: true, usersCount: users.length, postsCount: posts.length, usersSynced, repo: vaultRepo };
}

function renderLocalOwnerHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PixGram Phone Owner Server · Local Control</title>
  <style>
    :root { --bg:#080a0f; --card:#12151e; --card2:#181c27; --border:rgba(255,255,255,0.1); --text:#f4f7ff; --muted:#97a1b5; --accent:#f04885; --accent2:#7c3aed; --green:#22c55e; --red:#ef4444; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); }
    .wrap { max-width:1040px; margin:0 auto; padding:16px 14px 42px; }
    .bar { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; background:var(--card); border:1px solid var(--border); padding:12px 15px; border-radius:14px; margin-bottom:16px; }
    .badge { background:linear-gradient(135deg,var(--accent),var(--accent2)); color:#fff; padding:3px 9px; border-radius:999px; font-size:0.72rem; font-weight:700; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:15px; padding:16px; margin-bottom:14px; }
    .gate { max-width:410px; margin:48px auto; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:12px; margin-bottom:16px; }
    .kpi-v { font-size:1.95rem; font-weight:800; margin:6px 0 3px; }
    .muted { color:var(--muted); font-size:0.84rem; }
    input, button { border-radius:10px; border:1px solid var(--border); background:var(--bg); color:var(--text); padding:10px 12px; font-size:0.9rem; }
    button { background:var(--card2); cursor:pointer; font-weight:600; }
    .btn-primary { background:linear-gradient(135deg,var(--accent),var(--accent2)); border:none; color:#fff; }
    .btn-green { background:rgba(34,197,94,0.16); border-color:rgba(34,197,94,0.45); color:#86efac; }
    .btn-red { background:rgba(239,68,68,0.16); border-color:rgba(239,68,68,0.45); color:#fca5a5; }
    .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
    .alert { padding:10px 12px; border-radius:10px; margin-bottom:12px; font-size:0.86rem; }
    .ok { background:rgba(34,197,94,0.14); color:#86efac; border:1px solid rgba(34,197,94,0.35); }
    .err { background:rgba(239,68,68,0.14); color:#fca5a5; border:1px solid rgba(239,68,68,0.35); }
    table { width:100%; border-collapse:collapse; font-size:0.85rem; }
    th, td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--border); }
    th { color:var(--muted); font-size:0.76rem; text-transform:uppercase; }
    .hidden { display:none !important; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="bar">
      <div class="row"><strong>PixGram Phone Owner Server</strong><span class="badge">LOCAL VAULT MASTER</span></div>
      <div class="row">
        <button id="btnRefresh" class="hidden" type="button">↻ Refresh</button>
        <button id="btnLock" class="btn-red hidden" type="button">Lock</button>
      </div>
    </div>
    <div id="msgBox" class="alert hidden"></div>

    <div id="gate" class="card gate">
      <h2 id="gateTitle" style="margin-top:0;">Phone Owner PIN</h2>
      <p id="gateSub" class="muted">Sirf aapke phone par chalne wala private owner server.</p>
      <form id="pinForm" class="row" style="flex-direction:column; align-items:stretch;">
        <input id="pinInput" type="password" placeholder="Enter PIN (4+ chars)" required minlength="4" maxlength="32" />
        <button id="pinBtn" class="btn-primary" type="submit">Unlock</button>
      </form>
    </div>

    <div id="dash" class="hidden">
      <div class="grid">
        <div class="card"><div class="muted">Vault Saved IDs</div><div id="kVaultUsers" class="kpi-v">0</div><div id="kVaultSub" class="muted">-</div></div>
        <div class="card"><div class="muted">Render Live Joined Users</div><div id="kRenderUsers" class="kpi-v">-</div><div id="kRenderSub" class="muted">Connect Render PIN below</div></div>
        <div class="card"><div class="muted">GitHub APK Downloads</div><div id="kGhDl" class="kpi-v">0</div><div id="kGhSub" class="muted">-</div></div>
        <div class="card"><div class="muted">Combined Total Downloads</div><div id="kTotalDl" class="kpi-v">0</div><div id="kTotalSub" class="muted">Server + GitHub Releases</div></div>
      </div>

      <div class="card">
        <h3 style="margin-top:0;">Render ↔ Private GitHub Vault Bridge (Purani IDs Sambhalo)</h3>
        <p class="muted" style="margin-top:0;">Render URL aur Render Owner PIN daalkar aap 1 click me live Render IDs ko Private Repo <code>kkv873679-maker/pixgram-vault</code> me save kar sakte ho, ya Render reset hone par saari purani IDs wapas Render par restore kar sakte ho.</p>
        <div class="row" style="margin-bottom:10px;">
          <input id="renderUrl" type="text" style="flex:1; min-width:220px;" />
          <input id="renderPin" type="password" placeholder="Render Owner PIN" style="width:180px;" />
          <button id="btnConnectRender" type="button">Fetch Live Stats</button>
        </div>
        <div class="row">
          <button id="btnBackupToVault" class="btn-primary" type="button">☁ Backup Render IDs → GitHub Vault</button>
          <button id="btnRestoreToRender" class="btn-green" type="button">↺ Restore GitHub Vault IDs → Render</button>
        </div>
      </div>

      <div class="card">
        <h3 style="margin-top:0;">Users in Private Vault (<span id="vaultCountBadge">0</span>)</h3>
        <div style="overflow-x:auto; max-height:360px;">
          <table>
            <thead><tr><th>ID</th><th>Username</th><th>Email</th><th>Name</th><th>Posts</th></tr></thead>
            <tbody id="vaultUsersBody"><tr><td colspan="5" class="muted">Loading...</td></tr></tbody>
          </table>
        </div>
      </div>

      <div id="renderUsersCard" class="card hidden">
        <h3 style="margin-top:0;">Live Joined Users on Render (<span id="renderCountBadge">0</span>)</h3>
        <div style="overflow-x:auto; max-height:360px;">
          <table>
            <thead><tr><th>ID</th><th>Username</th><th>Email</th><th>Posts / Followers</th></tr></thead>
            <tbody id="renderUsersBody"></tbody>
          </table>
        </div>
      </div>
    </div>
  </div>
  <script>
    const $ = (id) => document.getElementById(id);
    const st = { needsSetup: false, token: sessionStorage.getItem('pg_local_token') || '' };
    function esc(s) { return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
    function msg(text, err = false) {
      const b = $('msgBox');
      if (!text) { b.className = 'alert hidden'; return; }
      b.className = 'alert ' + (err ? 'err' : 'ok');
      b.textContent = text;
    }
    async function api(url, opts = {}) {
      const headers = { ...(opts.headers || {}) };
      if (st.token) headers.Authorization = 'Bearer ' + st.token;
      if (opts.body && typeof opts.body === 'string') headers['Content-Type'] = 'application/json';
      const r = await fetch(url, { credentials: 'include', ...opts, headers });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Error ' + r.status);
      return d;
    }
    function renderRenderStats(rs) {
      if (!rs) return;
      const c = rs.counts || {};
      $('kRenderUsers').textContent = String(c.totalUsers ?? '-');
      $('kRenderSub').textContent = (c.totalPosts || 0) + ' posts · Server APK DLs: ' + (c.serverDownloadsTotal || 0);
      $('kTotalDl').textContent = String(c.combinedApkDownloads ?? $('kGhDl').textContent);
      $('kTotalSub').textContent = 'Server: ' + (c.serverDownloadsTotal || 0) + ' + GitHub: ' + (c.githubApkDownloads || 0);
      const users = rs.users || [];
      $('renderCountBadge').textContent = String(users.length);
      $('renderUsersCard').classList.remove('hidden');
      $('renderUsersBody').innerHTML = users.map(u => '<tr><td>#'+esc(u.id)+'</td><td>@'+esc(u.username)+'</td><td>'+esc(u.email)+'</td><td>'+esc(u.postsCount)+' / '+esc(u.followersCount)+'</td></tr>').join('');
    }
    async function loadOverview() {
      const body = {};
      if ($('renderPin').value.trim()) {
        body.renderUrl = $('renderUrl').value.trim();
        body.renderPin = $('renderPin').value.trim();
      }
      const d = await api('/local/overview', { method: 'POST', body: JSON.stringify(body) });
      $('gate').classList.add('hidden');
      $('dash').classList.remove('hidden');
      $('btnRefresh').classList.remove('hidden');
      $('btnLock').classList.remove('hidden');
      if (!$('renderUrl').value) $('renderUrl').value = d.renderUrl || '';

      const v = d.vault || {};
      const vu = v.users || [];
      $('kVaultUsers').textContent = String(vu.length);
      $('kVaultSub').textContent = v.exportedAt ? 'Last backup: ' + new Date(v.exportedAt).toLocaleString() : 'No backup yet';
      $('vaultCountBadge').textContent = String(vu.length);
      $('vaultUsersBody').innerHTML = vu.length
        ? vu.map(u => '<tr><td>#'+esc(u.id)+'</td><td>@'+esc(u.username)+'</td><td>'+esc(u.email)+'</td><td>'+esc(u.full_name)+'</td><td>'+esc(u.postsCount)+'</td></tr>').join('')
        : '<tr><td colspan="5" class="muted">Vault khali hai — Backup Render IDs dabao!</td></tr>';

      const gh = d.githubReleases || {};
      $('kGhDl').textContent = String(gh.totalApkDownloads || 0);
      $('kGhSub').textContent = (gh.releases || []).length + ' release(s) on GitHub';
      if (d.renderStats) {
        renderRenderStats(d.renderStats);
      } else {
        $('kTotalDl').textContent = String(gh.totalApkDownloads || 0);
      }
    }
    async function init() {
      msg('');
      const s = await api('/local/status');
      st.needsSetup = s.needsSetup;
      $('renderUrl').value = s.renderUrl || '';
      if (s.authenticated) {
        await loadOverview();
        return;
      }
      $('dash').classList.add('hidden');
      $('btnRefresh').classList.add('hidden');
      $('btnLock').classList.add('hidden');
      $('gate').classList.remove('hidden');
      $('gateTitle').textContent = s.needsSetup ? 'Set Phone Owner PIN' : 'Unlock Phone Owner Server';
      $('pinBtn').textContent = s.needsSetup ? 'Create PIN & Start' : 'Unlock';
    }
    $('pinForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      msg('');
      try {
        const res = await api(st.needsSetup ? '/local/setup-pin' : '/local/login', {
          method: 'POST',
          body: JSON.stringify({ pin: $('pinInput').value.trim() }),
        });
        st.token = res.token || '';
        sessionStorage.setItem('pg_local_token', st.token);
        $('pinInput').value = '';
        await init();
      } catch (err) { msg(err.message, true); }
    });
    $('btnRefresh').addEventListener('click', () => loadOverview().then(() => msg('Refreshed!')).catch(e => msg(e.message, true)));
    $('btnConnectRender').addEventListener('click', () => loadOverview().then(() => msg('Live Render stats loaded!')).catch(e => msg(e.message, true)));
    $('btnLock').addEventListener('click', async () => {
      await api('/local/logout', { method: 'POST' }).catch(() => {});
      st.token = '';
      sessionStorage.removeItem('pg_local_token');
      await init();
    });
    $('btnBackupToVault').addEventListener('click', async () => {
      msg('');
      try {
        const r = await api('/local/sync-render-to-vault', {
          method: 'POST',
          body: JSON.stringify({ renderUrl: $('renderUrl').value.trim(), renderPin: $('renderPin').value.trim() }),
        });
        await loadOverview();
        msg('Saved ' + r.usersCount + ' user IDs & ' + r.postsCount + ' posts into Private Vault (' + r.repo + ')!');
      } catch (err) { msg(err.message, true); }
    });
    $('btnRestoreToRender').addEventListener('click', async () => {
      msg('');
      try {
        const r = await api('/local/restore-vault-to-render', {
          method: 'POST',
          body: JSON.stringify({ renderUrl: $('renderUrl').value.trim(), renderPin: $('renderPin').value.trim() }),
        });
        await loadOverview();
        msg('Restored onto Render: +' + (r.usersInserted || 0) + ' old user ID(s), +' + (r.postsInserted || 0) + ' post(s)!');
      } catch (err) { msg(err.message, true); }
    });
    init().catch(e => msg(e.message, true));
  </script>
</body>
</html>`;
}

function createOwnerServerApp(options = {}) {
  const stateDir = options.stateDir || path.join(os.homedir(), '.pixgram-owner');
  const configPath = path.join(stateDir, 'config.json');
  const localBackupPath = path.join(stateDir, 'latest-vault-backup.json');
  const vaultRepo = options.vaultRepo || DEFAULT_VAULT_REPO;
  const githubRepo = options.githubRepo || DEFAULT_GITHUB_REPO;
  const fixedToken = options.githubToken !== undefined ? options.githubToken : null;
  const failedMap = new Map();

  function loadCfg() {
    const cfg = readJsonFileSafe(configPath, {});
    if (!cfg.renderUrl) cfg.renderUrl = DEFAULT_RENDER_URL;
    return cfg;
  }

  function saveCfg(cfg) {
    writeJsonFileSafe(configPath, cfg);
  }

  function getSecret(cfg) {
    if (!cfg.sessionSecret) {
      cfg.sessionSecret = crypto.randomBytes(32).toString('hex');
      saveCfg(cfg);
    }
    return cfg.sessionSecret;
  }

  function signToken(cfg) {
    const now = Date.now();
    const payload = Buffer.from(
      JSON.stringify({ role: 'local-owner', iat: now, exp: now + TOKEN_TTL_MS }),
      'utf8'
    ).toString('base64url');
    const sig = crypto.createHmac('sha256', getSecret(cfg)).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  function verifyToken(cfg, token) {
    if (!token || !token.includes('.') || !cfg.sessionSecret) return false;
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return false;
    const expected = crypto.createHmac('sha256', cfg.sessionSecret).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    try {
      const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return p?.role === 'local-owner' && Number(p.exp) > Date.now();
    } catch {
      return false;
    }
  }

  function isAuthed(req, cfg) {
    const auth = String(req.headers.authorization || '').trim();
    let tok = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
    if (!tok) {
      const cookies = parseCookies(req.headers.cookie || '');
      tok = cookies[LOCAL_COOKIE_NAME] || '';
    }
    return verifyToken(cfg, tok);
  }

  function requireLocalAuth(req, cfg) {
    if (!isAuthed(req, cfg)) {
      throw new HttpError(401, 'Phone Owner Server is locked. Enter PIN first.');
    }
  }

  async function handleRequest(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathOnly = url.pathname;
      const method = (req.method || 'GET').toUpperCase();
      const cfg = loadCfg();

      if (method === 'GET' && pathOnly === '/') {
        const html = renderLocalOwnerHtml();
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
          'Cache-Control': 'no-cache',
        });
        res.end(html);
        return;
      }

      if (method === 'GET' && pathOnly === '/local/status') {
        sendJson(res, 200, {
          ok: true,
          needsSetup: !cfg.pinHash,
          authenticated: isAuthed(req, cfg),
          renderUrl: cfg.renderUrl || DEFAULT_RENDER_URL,
          vaultRepo,
          githubRepo,
        });
        return;
      }

      if (method === 'POST' && pathOnly === '/local/setup-pin') {
        if (cfg.pinHash) {
          throw new HttpError(409, 'PIN already configured.');
        }
        const body = await readJsonBody(req);
        const pin = String(body.pin || '').trim();
        if (pin.length < 4 || pin.length > 32) {
          throw new HttpError(400, 'PIN must be between 4 and 32 characters.');
        }
        cfg.pinHash = hashPassword(pin);
        getSecret(cfg);
        saveCfg(cfg);
        const token = signToken(cfg);
        sendJson(
          res,
          201,
          { ok: true, token },
          { 'Set-Cookie': buildSessionCookie(LOCAL_COOKIE_NAME, token, Math.floor(TOKEN_TTL_MS / 1000), false) }
        );
        return;
      }

      if (method === 'POST' && pathOnly === '/local/login') {
        if (!cfg.pinHash) throw new HttpError(409, 'Set up PIN first.');
        const ip = req.socket?.remoteAddress || 'local';
        const rec = failedMap.get(ip);
        const now = Date.now();
        if (rec && rec.lockedUntil > now) {
          throw new HttpError(429, 'Too many attempts. Wait 60s.');
        }
        const body = await readJsonBody(req);
        if (!verifyPassword(String(body.pin || '').trim(), cfg.pinHash)) {
          const cnt = (rec && rec.lockedUntil <= now ? rec.count : 0) + 1;
          failedMap.set(ip, { count: cnt, lockedUntil: cnt >= 5 ? now + 60000 : 0 });
          throw new HttpError(401, 'Wrong PIN.');
        }
        failedMap.delete(ip);
        const token = signToken(cfg);
        sendJson(
          res,
          200,
          { ok: true, token },
          { 'Set-Cookie': buildSessionCookie(LOCAL_COOKIE_NAME, token, Math.floor(TOKEN_TTL_MS / 1000), false) }
        );
        return;
      }

      if (method === 'POST' && pathOnly === '/local/logout') {
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildClearCookie(LOCAL_COOKIE_NAME, false) });
        return;
      }

      if (method === 'POST' && pathOnly === '/local/overview') {
        requireLocalAuth(req, cfg);
        const body = await readJsonBody(req);
        const renderUrl = sanitizeRenderUrl(body.renderUrl || cfg.renderUrl);
        if (body.renderUrl && body.renderUrl !== cfg.renderUrl) {
          cfg.renderUrl = renderUrl;
          saveCfg(cfg);
        }
        const ghToken = resolveGithubToken(fixedToken);
        const [vault, githubReleases] = await Promise.all([
          readVaultOverview(vaultRepo, ghToken).catch((err) => ({ ok: false, error: err.message, users: [] })),
          fetchGithubReleasesSummary(githubRepo, ghToken).catch((err) => ({ ok: false, error: err.message, totalApkDownloads: 0, releases: [] })),
        ]);

        let renderStats = null;
        let renderError = '';
        if (body.renderPin) {
          try {
            const { token: renderToken } = await loginRenderOwner(renderUrl, body.renderPin);
            renderStats = await fetchJsonRemote(`${renderUrl}/api/owner/stats`, {
              headers: { Authorization: `Bearer ${renderToken}` },
            });
          } catch (err) {
            renderError = err.message;
          }
        }
        sendJson(res, 200, {
          ok: true,
          renderUrl,
          vault: vault ? { ...vault, snapshot: undefined } : vault,
          githubReleases,
          renderStats,
          renderError,
        });
        return;
      }

      if (method === 'POST' && pathOnly === '/local/sync-render-to-vault') {
        requireLocalAuth(req, cfg);
        const body = await readJsonBody(req);
        const renderUrl = sanitizeRenderUrl(body.renderUrl || cfg.renderUrl);
        const { token: renderToken } = await loginRenderOwner(renderUrl, body.renderPin);
        const snapshot = await fetchJsonRemote(`${renderUrl}/api/owner/export`, {
          headers: { Authorization: `Bearer ${renderToken}` },
          timeoutMs: 25000,
        });
        const ghToken = resolveGithubToken(fixedToken);
        const result = await pushSnapshotToVault(snapshot, vaultRepo, ghToken, localBackupPath);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathOnly === '/local/restore-vault-to-render') {
        requireLocalAuth(req, cfg);
        const body = await readJsonBody(req);
        const renderUrl = sanitizeRenderUrl(body.renderUrl || cfg.renderUrl);
        const ghToken = resolveGithubToken(fixedToken);

        let snapshot = null;
        const vault = await readVaultOverview(vaultRepo, ghToken);
        if (vault?.snapshot) {
          snapshot = vault.snapshot;
        } else if (fs.existsSync(localBackupPath)) {
          snapshot = readJsonFileSafe(localBackupPath, null);
        }
        if (!snapshot) {
          throw new HttpError(404, 'No backup snapshot found in Private Vault or local cache.');
        }

        const { token: renderToken } = await loginRenderOwner(renderUrl, body.renderPin);
        const restoreRes = await fetchJsonRemote(`${renderUrl}/api/owner/restore`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${renderToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(snapshot),
          timeoutMs: 30000,
        });
        sendJson(res, 200, restoreRes);
        return;
      }

      sendJson(res, 404, { error: 'Route not found' });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      sendJson(res, status, { error: err.message || 'Owner server error' });
    }
  }

  return { handleRequest, stateDir, configPath };
}

if (require.main === module) {
  const { handleRequest } = createOwnerServerApp();
  const server = http.createServer(handleRequest);
  server.listen(DEFAULT_PORT, DEFAULT_HOST, () => {
    console.log(`[PixGram Phone Owner Server] Running at http://${DEFAULT_HOST}:${DEFAULT_PORT}`);
    console.log(`[PixGram Phone Owner Server] Vault Repo: ${DEFAULT_VAULT_REPO}`);
  });
}

module.exports = { createOwnerServerApp };
