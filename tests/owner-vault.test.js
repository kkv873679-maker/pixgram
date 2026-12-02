const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../src/app');
const { createOwnerServerApp } = require('../owner-server');

async function startTestServer(serverOrHandler) {
  const server =
    typeof serverOrHandler === 'function' ? http.createServer(serverOrHandler) : serverOrHandler;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

class HttpClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
    this.bearer = '';
  }

  _cookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  _saveCookies(setCookieHeaders) {
    if (!setCookieHeaders) return;
    const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
    for (const line of list) {
      const [pair] = line.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) {
        const key = pair.slice(0, eq).trim();
        const val = pair.slice(eq + 1).trim();
        if (val) this.cookies.set(key, val);
        else this.cookies.delete(key);
      }
    }
  }

  async req(urlPath, { method = 'GET', json, headers = {}, redirect = 'follow' } = {}) {
    const hdrs = { ...headers };
    const cookieStr = this._cookieHeader();
    if (cookieStr) hdrs.Cookie = cookieStr;
    if (this.bearer && !hdrs.Authorization) {
      hdrs.Authorization = `Bearer ${this.bearer}`;
    }
    let body;
    if (json !== undefined) {
      body = JSON.stringify(json);
      hdrs['Content-Type'] = 'application/json';
    }
    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers: hdrs,
      body,
      redirect,
    });
    const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : res.headers.get('set-cookie');
    this._saveCookies(setCookie);
    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();
    let data = null;
    if (contentType.includes('application/json')) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { status: res.status, headers: res.headers, text, data };
  }
}

describe('PixGram Owner Server & Private Vault Persistence', () => {
  it('supports /owner UI, one-time PIN setup, lockout on brute-force, and auth tokens', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-owner-test1-'));
    const app = createApp({ dataDir: tmpDir, seed: false, autoRestore: false });
    const srv = await startTestServer(app.server);

    try {
      const client = new HttpClient(srv.baseUrl);
      const htmlRes = await client.req('/owner');
      assert.equal(htmlRes.status, 200);
      assert.match(htmlRes.text, /PixGram Owner/);

      const status0 = await client.req('/api/owner/status');
      assert.equal(status0.status, 200);
      assert.equal(status0.data.needsSetup, true);
      assert.equal(status0.data.authenticated, false);
      assert.equal(status0.data.pinSource, 'none');

      const unauthStats = await client.req('/api/owner/stats');
      assert.equal(unauthStats.status, 401);

      const weakPin = await client.req('/api/owner/setup-pin', {
        method: 'POST',
        json: { pin: '12' },
      });
      assert.equal(weakPin.status, 400);

      const setupRes = await client.req('/api/owner/setup-pin', {
        method: 'POST',
        json: { pin: '987654' },
      });
      assert.equal(setupRes.status, 201);
      assert.ok(setupRes.data.token);

      const secondSetup = await client.req('/api/owner/setup-pin', {
        method: 'POST',
        json: { pin: '111111' },
      });
      assert.equal(secondSetup.status, 409);

      const status1 = await client.req('/api/owner/status');
      assert.equal(status1.data.authenticated, true);
      assert.equal(status1.data.needsSetup, false);
      assert.equal(status1.data.pinSource, 'db');

      await client.req('/api/owner/logout', { method: 'POST' });
      const status2 = await client.req('/api/owner/status');
      assert.equal(status2.data.authenticated, false);

      // 5 failed attempts trigger 60s lockout on the 6th attempt
      for (let i = 0; i < 5; i += 1) {
        const fail = await client.req('/api/owner/login', {
          method: 'POST',
          json: { pin: '000000' },
        });
        assert.equal(fail.status, 401);
      }
      const locked = await client.req('/api/owner/login', {
        method: 'POST',
        json: { pin: '987654' },
      });
      assert.equal(locked.status, 429);
    } finally {
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('tracks joined users & APK downloads and restores old user IDs onto a fresh wiped DB', async () => {
    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-owner-src-'));
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-owner-dst-'));

    const appA = createApp({
      dataDir: tmpA,
      seed: false,
      autoRestore: false,
      ownerPin: '778899',
      ownerSessionSecret: 'secret-test-vault',
    });
    const srvA = await startTestServer(appA.server);

    let exportedSnapshot = null;
    try {
      const userClient = new HttpClient(srvA.baseUrl);
      const r1 = await userClient.req('/api/auth/register', {
        method: 'POST',
        json: { username: 'raju_99', email: 'raju@gmail.com', password: 'password123', full_name: 'Raju Bhai' },
      });
      assert.equal(r1.status, 201);

      const user2Client = new HttpClient(srvA.baseUrl);
      const r2 = await user2Client.req('/api/auth/register', {
        method: 'POST',
        json: { username: 'priya_01', email: 'priya@gmail.com', password: 'password123', full_name: 'Priya' },
      });
      assert.equal(r2.status, 201);

      // Simulate APK download clicks (without following external GitHub redirect)
      const dl1 = await fetch(`${srvA.baseUrl}/PixGram-v5.0.01.apk`, { redirect: 'manual' });
      assert.ok([200, 302].includes(dl1.status));
      await dl1.body?.cancel();

      const dl2 = await fetch(`${srvA.baseUrl}/download-apk`, { redirect: 'manual' });
      assert.ok([200, 302].includes(dl2.status));
      await dl2.body?.cancel();

      // Secondary Range chunk should NOT double-count downloads
      const dlPartial = await fetch(`${srvA.baseUrl}/PixGram-v5.0.01.apk`, {
        redirect: 'manual',
        headers: { Range: 'bytes=1024-2048' },
      });
      await dlPartial.body?.cancel();

      const ownerClient = new HttpClient(srvA.baseUrl);
      const loginRes = await ownerClient.req('/api/owner/login', {
        method: 'POST',
        json: { pin: '778899' },
      });
      assert.equal(loginRes.status, 200);
      ownerClient.bearer = loginRes.data.token;

      const statsRes = await ownerClient.req('/api/owner/stats');
      assert.equal(statsRes.status, 200);
      assert.equal(statsRes.data.counts.totalUsers, 2);
      assert.equal(statsRes.data.counts.serverDownloadsTotal, 2);
      assert.equal(statsRes.data.users.length, 2);
      assert.equal(statsRes.data.users[0].password_hash, undefined);

      const exportRes = await ownerClient.req('/api/owner/export');
      assert.equal(exportRes.status, 200);
      exportedSnapshot = exportRes.data;
      assert.equal(exportedSnapshot.tables.users.length, 2);
      assert.equal(exportedSnapshot.tables.app_downloads.length, 2);
    } finally {
      if (typeof appA.server.closeAllConnections === 'function') appA.server.closeAllConnections();
      await appA.close();
      fs.rmSync(tmpA, { recursive: true, force: true });
    }

    // Boot wiped fresh DB simulating Render restart
    const appB = createApp({
      dataDir: tmpB,
      seed: false,
      autoRestore: false,
      ownerPin: '778899',
      ownerSessionSecret: 'secret-test-vault',
    });
    const srvB = await startTestServer(appB.server);

    try {
      const oldUserClient = new HttpClient(srvB.baseUrl);
      const beforeRestoreLogin = await oldUserClient.req('/api/auth/login', {
        method: 'POST',
        json: { identifier: 'raju@gmail.com', password: 'password123' },
      });
      assert.equal(beforeRestoreLogin.status, 401);

      const ownerB = new HttpClient(srvB.baseUrl);
      await ownerB.req('/api/owner/login', { method: 'POST', json: { pin: '778899' } });

      const restore1 = await ownerB.req('/api/owner/restore', {
        method: 'POST',
        json: exportedSnapshot,
      });
      assert.equal(restore1.status, 200);
      assert.equal(restore1.data.usersInserted, 2);
      assert.equal(restore1.data.downloadsInserted, 2);

      // Idempotent second restore skips duplicates
      const restore2 = await ownerB.req('/api/owner/restore', {
        method: 'POST',
        json: exportedSnapshot,
      });
      assert.equal(restore2.status, 200);
      assert.equal(restore2.data.usersInserted, 0);
      assert.equal(restore2.data.usersSkipped, 2);
      assert.equal(restore2.data.downloadsInserted, 0);

      // Old user can now log in seamlessly with original password!
      const afterRestoreLogin = await oldUserClient.req('/api/auth/login', {
        method: 'POST',
        json: { identifier: 'raju@gmail.com', password: 'password123' },
      });
      assert.equal(afterRestoreLogin.status, 200);
      assert.equal(afterRestoreLogin.data.user.username, 'raju_99');

      const statsB = await ownerB.req('/api/owner/stats');
      assert.equal(statsB.data.counts.totalUsers, 2);
      assert.equal(statsB.data.counts.serverDownloadsTotal, 2);
    } finally {
      if (typeof appB.server.closeAllConnections === 'function') appB.server.closeAllConnections();
      await appB.close();
      fs.rmSync(tmpB, { recursive: true, force: true });
    }
  });

  it('runs standalone Phone Owner Server with PIN lock and overview', async () => {
    const tmpOwnerState = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-phone-owner-'));
    const localApp = createOwnerServerApp({ stateDir: tmpOwnerState, githubToken: '' });
    const srv = await startTestServer(localApp.handleRequest);

    try {
      const client = new HttpClient(srv.baseUrl);
      const html = await client.req('/');
      assert.equal(html.status, 200);
      assert.match(html.text, /PixGram Phone Owner Server/);

      const s0 = await client.req('/local/status');
      assert.equal(s0.data.needsSetup, true);
      assert.equal(s0.data.authenticated, false);

      const lockedOverview = await client.req('/local/overview', { method: 'POST', json: {} });
      assert.equal(lockedOverview.status, 401);

      const setup = await client.req('/local/setup-pin', {
        method: 'POST',
        json: { pin: '554433' },
      });
      assert.equal(setup.status, 201);
      assert.ok(setup.data.token);

      await client.req('/local/logout', { method: 'POST' });
      const badLogin = await client.req('/local/login', {
        method: 'POST',
        json: { pin: '0000' },
      });
      assert.equal(badLogin.status, 401);

      const goodLogin = await client.req('/local/login', {
        method: 'POST',
        json: { pin: '554433' },
      });
      assert.equal(goodLogin.status, 200);

      const overview = await client.req('/local/overview', { method: 'POST', json: {} });
      assert.equal(overview.status, 200);
      assert.equal(overview.data.ok, true);
    } finally {
      await srv.close();
      fs.rmSync(tmpOwnerState, { recursive: true, force: true });
    }
  });
});
