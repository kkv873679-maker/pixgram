const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../src/app');
const { createOwnerServerApp } = require('../owner-server');
const { generateTotpCode } = require('../src/utils/security');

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
        json: { pin: '748291' },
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
        json: { pin: '748291' },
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
      const dl1 = await fetch(`${srvA.baseUrl}/PixGram-v5.0.05.apk`, { redirect: 'manual' });
      assert.ok([200, 302].includes(dl1.status));
      await dl1.body?.cancel();

      const dl2 = await fetch(`${srvA.baseUrl}/download-apk`, { redirect: 'manual' });
      assert.ok([200, 302].includes(dl2.status));
      await dl2.body?.cancel();

      // Secondary Range chunk should NOT double-count downloads
      const dlPartial = await fetch(`${srvA.baseUrl}/PixGram-v5.0.05.apk`, {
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

  it('sends Forgot Password OTP strictly to user Email ID & Mobile Number (never Owner panel) and supports phone login + Vault restore', async () => {
    const tmp1 = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-forgot-1-'));
    const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-forgot-2-'));

    const capturedEmails = [];
    const capturedSms = [];

    const mockMailSrv = await startTestServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        capturedEmails.push({
          secret: req.headers['x-webhook-secret'] || '',
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    const mockSmsSrv = await startTestServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        capturedSms.push({
          secret: req.headers['x-webhook-secret'] || '',
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    const appNoGateway = createApp({
      dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pg-nogw-')),
      seed: false,
      autoRestore: false,
      ownerPin: '123456',
      ownerSessionSecret: 'forgot-secret-key',
    });
    const srvNoGw = await startTestServer(appNoGateway.server);

    const app1 = createApp({
      dataDir: tmp1,
      seed: false,
      autoRestore: false,
      ownerPin: '123456',
      ownerSessionSecret: 'forgot-secret-key',
      gmailWebhookUrl: mockMailSrv.baseUrl,
      gmailWebhookSecret: 'mail-sec-1',
      smsWebhookUrl: mockSmsSrv.baseUrl,
      smsWebhookSecret: 'sms-sec-1',
    });
    const srv1 = await startTestServer(app1.server);

    let snapshot = null;
    let backupKey = '';
    try {
      // Unconfigured server refuses fake/owner OTP with 503 instead of exposing OTP to Owner
      const ngClient = new HttpClient(srvNoGw.baseUrl);
      await ngClient.req('/api/auth/register', {
        method: 'POST',
        json: { email: 'test@gmail.com', phone: '9876543211', password: 'password12' },
      });
      const noGwEmail = await ngClient.req('/api/auth/forgot-password', {
        method: 'POST',
        json: { identifier: 'test@gmail.com', channel: 'email' },
      });
      assert.equal(noGwEmail.status, 503);
      const noGwSms = await ngClient.req('/api/auth/forgot-password', {
        method: 'POST',
        json: { identifier: '9876543211', channel: 'sms' },
      });
      assert.equal(noGwSms.status, 503);

      // Configured server: signup with Mobile Number + Email
      const user = new HttpClient(srv1.baseUrl);
      const signup = await user.req('/api/auth/register', {
        method: 'POST',
        json: {
          email: 'pappu@gmail.com',
          phone: '9876543210',
          username: 'pappu_comedy',
          full_name: 'Pappu',
          password: 'oldpassword1',
          recovery_question: 'Favourite shop in Gabhana?',
          recovery_answer: 'KK Stationery',
        },
      });
      assert.equal(signup.status, 201);
      assert.equal(signup.data.user.phone, '+919876543210');
      assert.match(signup.data.backup_recovery_key, /^PG-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      backupKey = signup.data.backup_recovery_key;

      // Owner panel shows user's phone, and NEVER shows any OTPs or reset queue
      const owner = new HttpClient(srv1.baseUrl);
      const oLogin = await owner.req('/api/owner/login', {
        method: 'POST',
        json: { pin: '123456' },
      });
      owner.bearer = oLogin.data.token;
      const oStats = await owner.req('/api/owner/stats');
      assert.equal(oStats.status, 200);
      assert.equal(oStats.data.passwordResets, undefined);
      assert.equal(oStats.data.emailConfigured, true);
      assert.equal(oStats.data.smsConfigured, true);
      assert.equal(oStats.data.users[0].phone, '+919876543210');

      const removedIssue = await owner.req('/api/owner/issue-reset', {
        method: 'POST',
        json: { userId: signup.data.user.id },
      });
      assert.equal(removedIssue.status, 404);

      // Login using Mobile Number (both 10-digit and +91 format)
      await user.req('/api/auth/logout', { method: 'POST' });
      const phoneLogin = await user.req('/api/auth/login', {
        method: 'POST',
        json: { identifier: '9876543210', password: 'oldpassword1' },
      });
      assert.equal(phoneLogin.status, 200);
      assert.equal(phoneLogin.data.user.username, 'pappu_comedy');
      await user.req('/api/auth/logout', { method: 'POST' });

      // Lookup reveals Email + Masked Phone + Recovery options
      const guest = new HttpClient(srv1.baseUrl);
      const lookup = await guest.req('/api/auth/forgot-password/lookup', {
        method: 'POST',
        json: { identifier: '9876543210' },
      });
      assert.equal(lookup.status, 200);
      assert.equal(lookup.data.hasEmail, true);
      assert.equal(lookup.data.hasPhone, true);
      assert.match(lookup.data.maskedPhone, /\+91\*+3210/);
      assert.equal(lookup.data.hasQuestion, true);

      // 1) OTP directly to Email ID
      const emailOtpReq = await guest.req('/api/auth/forgot-password', {
        method: 'POST',
        json: { identifier: 'pappu@gmail.com', channel: 'email' },
      });
      assert.equal(emailOtpReq.status, 200);
      assert.equal(emailOtpReq.data.code, undefined);
      assert.deepEqual(emailOtpReq.data.sentChannels, ['email']);
      assert.equal(capturedEmails.length, 1);
      assert.equal(capturedEmails[0].secret, 'mail-sec-1');
      assert.equal(capturedEmails[0].body.to, 'pappu@gmail.com');
      assert.match(capturedEmails[0].body.code, /^\d{6}$/);

      const resetViaEmailOtp = await guest.req('/api/auth/reset-password', {
        method: 'POST',
        json: {
          identifier: 'pappu@gmail.com',
          method: 'otp',
          secret: capturedEmails[0].body.code,
          newPassword: 'emailOtpPass2',
        },
      });
      assert.equal(resetViaEmailOtp.status, 200);

      // 2) OTP directly to Mobile Number (SMS)
      const smsOtpReq = await guest.req('/api/auth/forgot-password', {
        method: 'POST',
        json: { identifier: '9876543210', channel: 'sms' },
      });
      assert.equal(smsOtpReq.status, 200);
      assert.deepEqual(smsOtpReq.data.sentChannels, ['sms']);
      assert.equal(capturedSms.length, 1);
      assert.equal(capturedSms[0].secret, 'sms-sec-1');
      assert.equal(capturedSms[0].body.to, '+919876543210');
      assert.match(capturedSms[0].body.code, /^\d{6}$/);

      const wrongSmsOtp = await guest.req('/api/auth/reset-password', {
        method: 'POST',
        json: {
          identifier: '9876543210',
          method: 'otp',
          secret: '000000',
          newPassword: 'smsOtpPass3',
        },
      });
      assert.equal(wrongSmsOtp.status, 401);

      const resetViaSmsOtp = await guest.req('/api/auth/reset-password', {
        method: 'POST',
        json: {
          identifier: '9876543210',
          method: 'otp',
          secret: capturedSms[0].body.code,
          newPassword: 'smsOtpPass3',
        },
      });
      assert.equal(resetViaSmsOtp.status, 200);

      // 3) Send OTP to BOTH Email & Mobile together
      const bothReq = await guest.req('/api/auth/forgot-password', {
        method: 'POST',
        json: { identifier: 'pappu_comedy', channel: 'both' },
      });
      assert.equal(bothReq.status, 200);
      assert.deepEqual(bothReq.data.sentChannels, ['email', 'sms']);
      assert.equal(capturedEmails.length, 2);
      assert.equal(capturedSms.length, 2);
      assert.equal(capturedEmails[1].body.code, capturedSms[1].body.code);

      // 4) Reset via Security Question & Export Vault
      const okQ = await guest.req('/api/auth/reset-password', {
        method: 'POST',
        json: {
          identifier: 'pappu_comedy',
          method: 'question',
          secret: 'kk stationery',
          newPassword: 'questionPass4',
        },
      });
      assert.equal(okQ.status, 200);

      const exp = await owner.req('/api/owner/export');
      snapshot = exp.data;
      assert.equal(snapshot.tables.account_recovery.length, 1);
      assert.equal(snapshot.tables.users[0].phone, '+919876543210');
    } finally {
      await mockMailSrv.close();
      await mockSmsSrv.close();
      if (typeof appNoGateway.server.closeAllConnections === 'function') appNoGateway.server.closeAllConnections();
      await appNoGateway.close();
      fs.rmSync(appNoGateway.config.dataDir, { recursive: true, force: true });
      if (typeof app1.server.closeAllConnections === 'function') app1.server.closeAllConnections();
      await app1.close();
      fs.rmSync(tmp1, { recursive: true, force: true });
    }

    // Restored DB retains Phone Number + Backup Recovery Key!
    const app2 = createApp({
      dataDir: tmp2,
      seed: false,
      autoRestore: false,
      ownerPin: '123456',
      ownerSessionSecret: 'forgot-secret-key',
    });
    const srv2 = await startTestServer(app2.server);
    try {
      const owner2 = new HttpClient(srv2.baseUrl);
      await owner2.req('/api/owner/login', { method: 'POST', json: { pin: '123456' } });
      const resRestore = await owner2.req('/api/owner/restore', { method: 'POST', json: snapshot });
      assert.equal(resRestore.data.usersInserted, 1);

      const guest2 = new HttpClient(srv2.baseUrl);
      const resetViaKey = await guest2.req('/api/auth/reset-password', {
        method: 'POST',
        json: {
          identifier: '9876543210',
          method: 'backup_key',
          secret: backupKey.toLowerCase().replace(/-/g, ''),
          newPassword: 'recoveredPassword6',
        },
      });
      assert.equal(resetViaKey.status, 200);
      assert.equal(resetViaKey.data.user.phone, '+919876543210');
    } finally {
      if (typeof app2.server.closeAllConnections === 'function') app2.server.closeAllConnections();
      await app2.close();
      fs.rmSync(tmp2, { recursive: true, force: true });
    }
  });

  it('allows configuring & testing Email/SMS OTP gateways directly inside /owner without Render env vars', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-owner-otp-cfg-'));
    const inbox = [];
    const smsBox = [];

    const mailSrv = await startTestServer((req, res) => {
      const c = [];
      req.on('data', (d) => c.push(d));
      req.on('end', () => {
        inbox.push(JSON.parse(Buffer.concat(c).toString('utf8')));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
    });

    const smsSrv = await startTestServer((req, res) => {
      const c = [];
      req.on('data', (d) => c.push(d));
      req.on('end', () => {
        smsBox.push(JSON.parse(Buffer.concat(c).toString('utf8')));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
    });

    const app = createApp({ dataDir: tmpDir, seed: false, autoRestore: false });
    const srv = await startTestServer(app.server);

    try {
      const owner = new HttpClient(srv.baseUrl);
      await owner.req('/api/auth/register', {
        method: 'POST',
        json: { email: 'kk@gmail.com', phone: '9876501234', password: 'password12' },
      });
      await owner.req('/api/owner/setup-pin', { method: 'POST', json: { pin: '873679' } });

      const unauthSave = await new HttpClient(srv.baseUrl).req('/api/owner/otp-settings', {
        method: 'POST',
        json: { gmailWebhookUrl: mailSrv.baseUrl },
      });
      assert.equal(unauthSave.status, 401);

      const badUrl = await owner.req('/api/owner/otp-settings', {
        method: 'POST',
        json: { gmailWebhookUrl: 'javascript:alert(1)' },
      });
      assert.equal(badUrl.status, 400);

      const saved = await owner.req('/api/owner/otp-settings', {
        method: 'POST',
        json: {
          gmailWebhookUrl: mailSrv.baseUrl,
          gmailWebhookSecret: 'mysecret99',
          smsWebhookUrl: smsSrv.baseUrl,
          smsWebhookSecret: 'sms99',
        },
      });
      assert.equal(saved.status, 200);
      assert.equal(saved.data.emailConfigured, true);
      assert.equal(saved.data.smsConfigured, true);
      assert.equal(saved.data.otpSettings.gmailWebhookSecretSet, true);
      assert.equal(saved.data.otpSettings.gmailWebhookSecret, undefined);

      const testMail = await owner.req('/api/owner/test-otp', {
        method: 'POST',
        json: { channel: 'email', to: 'kk@gmail.com' },
      });
      assert.equal(testMail.status, 200);
      assert.equal(inbox.length, 1);
      assert.equal(inbox[0].code, '123456');

      // Upstream error returns clear 502 error message (never opaque 500)
      const failSms = await owner.req('/api/owner/otp-settings', {
        method: 'POST',
        json: { gmailWebhookUrl: 'http://127.0.0.1:1/unreachable' },
      });
      assert.equal(failSms.status, 200);
      const testFail = await owner.req('/api/owner/test-otp', {
        method: 'POST',
        json: { channel: 'email', to: 'kk@gmail.com' },
      });
      assert.equal(testFail.status, 502);
      assert.ok(testFail.data.error && !testFail.data.error.includes('Internal server error'));

      // Restore working webhook
      await owner.req('/api/owner/otp-settings', {
        method: 'POST',
        json: { gmailWebhookUrl: mailSrv.baseUrl },
      });

      const testSms = await owner.req('/api/owner/test-otp', {
        method: 'POST',
        json: { channel: 'sms', to: '9876501234' },
      });
      assert.equal(testSms.status, 200);
      assert.equal(smsBox.length, 1);
      assert.equal(smsBox[0].to, '+919876501234');

      // Forgot Password works immediately using /owner saved settings!
      const guest = new HttpClient(srv.baseUrl);
      const reqOtp = await guest.req('/api/auth/forgot-password', {
        method: 'POST',
        json: { identifier: 'kk@gmail.com', channel: 'email' },
      });
      assert.equal(reqOtp.status, 200);
      assert.equal(inbox.length, 2);
      assert.match(inbox[1].code, /^\d{6}$/);
    } finally {
      await mailSrv.close();
      await smsSrv.close();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('requires secret Download Code before downloading PixGram Owner APK (/owner-download & /api/owner/download-app)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-owner-dl-'));
    const app = createApp({ dataDir: tmpDir, seed: false, autoRestore: false });
    const srv = await startTestServer(app.server);

    try {
      const guest = new HttpClient(srv.baseUrl);
      const gateHtml = await guest.req('/owner-download');
      assert.equal(gateHtml.status, 200);
      assert.match(gateHtml.text, /Enter Secret Code to Download/);

      // Cannot download directly without verifying code
      const blockedDl = await guest.req('/api/owner/download-app');
      assert.equal(blockedDl.status, 401);

      // Unconfigured server refuses verify until Owner sets PIN or Download Code
      const beforePin = await guest.req('/api/owner/verify-download-code', {
        method: 'POST',
        json: { code: '798365' },
      });
      assert.equal(beforePin.status, 403);

      // Owner sets PIN -> Owner PIN unlocks download gate by default
      const owner = new HttpClient(srv.baseUrl);
      const setup = await owner.req('/api/owner/setup-pin', {
        method: 'POST',
        json: { pin: '798365' },
      });
      assert.equal(setup.status, 201);

      // Wrong download code fails 401
      const wrongCode = await guest.req('/api/owner/verify-download-code', {
        method: 'POST',
        json: { code: '000000' },
      });
      assert.equal(wrongCode.status, 401);

      const viaOwnerPin = await guest.req('/api/owner/verify-download-code', {
        method: 'POST',
        json: { code: '798365' },
      });
      assert.equal(viaOwnerPin.status, 200);
      assert.ok(viaOwnerPin.data.downloadUrl.includes('/api/owner/download-app?dlToken='));

      // Download built Owner APK using valid token
      const apkRes = await fetch(`${srv.baseUrl}${viaOwnerPin.data.downloadUrl}`);
      assert.equal(apkRes.status, 200);
      const apkBuf = Buffer.from(await apkRes.arrayBuffer());
      assert.ok(apkBuf.length > 5000);
      assert.equal(apkBuf.subarray(0, 2).toString('ascii'), 'PK');

      // Owner sets a SEPARATE custom Download Gate Code -> old Owner PIN no longer unlocks download
      const setCustom = await owner.req('/api/owner/download-code', {
        method: 'POST',
        json: { code: 'kkgabhana99' },
      });
      assert.equal(setCustom.status, 200);

      const pinRejectedNow = await guest.req('/api/owner/verify-download-code', {
        method: 'POST',
        json: { code: '798365' },
      });
      assert.equal(pinRejectedNow.status, 401);

      const viaCustom = await guest.req('/api/owner/verify-download-code', {
        method: 'POST',
        json: { code: 'kkgabhana99' },
      });
      assert.equal(viaCustom.status, 200);
      assert.ok(viaCustom.data.downloadUrl.includes('dlToken='));
    } finally {
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces security headers, scanner blocking, weak-PIN rejection, token kill-switch, brute-force locks, and TOTP 2FA lifecycle', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-sec-harden-'));
    const app = createApp({ dataDir: tmpDir, seed: false, autoRestore: false });
    const srv = await startTestServer(app.server);

    try {
      const guest = new HttpClient(srv.baseUrl);

      // 1. Security headers + robots.txt + scanner probe blocking
      const homeRes = await guest.req('/');
      assert.equal(homeRes.status, 200);
      assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(homeRes.headers.get('x-frame-options'), 'DENY');
      assert.equal(homeRes.headers.get('referrer-policy'), 'no-referrer');
      const homeCsp = homeRes.headers.get('content-security-policy') || '';
      assert.match(homeCsp, /frame-ancestors 'none'/);
      assert.doesNotMatch(homeCsp, /script-src[^;]*'unsafe-inline'/);

      const ownerHtmlRes = await guest.req('/owner');
      assert.equal(ownerHtmlRes.status, 200);
      assert.match(ownerHtmlRes.headers.get('x-robots-tag') || '', /noindex/);
      assert.match(ownerHtmlRes.headers.get('cache-control') || '', /no-store/);

      const robotsRes = await guest.req('/robots.txt');
      assert.equal(robotsRes.status, 200);
      assert.match(robotsRes.text, /Disallow: \/owner/);

      for (const probe of ['/.env', '/.git/config', '/wp-login.php', '/phpMyAdmin']) {
        const pRes = await guest.req(probe);
        assert.equal(pRes.status, 404, `Scanner probe ${probe} must return 404`);
      }

      // 2. Weak PIN rejection
      for (const badPin of ['123456', '000000', '987654', 'admin']) {
        const wRes = await guest.req('/api/owner/setup-pin', {
          method: 'POST',
          json: { pin: badPin },
        });
        assert.equal(wRes.status, 400, `Weak PIN ${badPin} must be rejected`);
      }

      // Strong PIN setup + stolen Bearer token kill-switch
      const setup = await guest.req('/api/owner/setup-pin', {
        method: 'POST',
        json: { pin: '749182' },
      });
      assert.equal(setup.status, 201);
      const stolenClient = new HttpClient(srv.baseUrl);
      stolenClient.bearer = setup.data.token;

      assert.equal((await stolenClient.req('/api/owner/stats')).status, 200);

      // Logout kills ALL stolen Bearer tokens server-side
      const owner = new HttpClient(srv.baseUrl);
      owner.bearer = setup.data.token;
      await owner.req('/api/owner/logout', { method: 'POST' });
      assert.equal((await stolenClient.req('/api/owner/stats')).status, 401);

      // Login again, then verify change-pin also kills prior tokens and issues new token
      const login1 = await owner.req('/api/owner/login', {
        method: 'POST',
        json: { pin: '749182' },
      });
      assert.equal(login1.status, 200);
      const prePinToken = login1.data.token;
      stolenClient.bearer = prePinToken;

      owner.bearer = prePinToken;
      const chgPin = await owner.req('/api/owner/change-pin', {
        method: 'POST',
        json: { currentPin: '749182', newPin: '864209' },
      });
      assert.equal(chgPin.status, 200);
      assert.ok(chgPin.data.token && chgPin.data.token !== prePinToken);
      assert.equal((await stolenClient.req('/api/owner/stats')).status, 401);
      owner.bearer = chgPin.data.token;
      assert.equal((await owner.req('/api/owner/stats')).status, 200);

      // 3. TOTP 2FA full lifecycle
      const totpSetup = await owner.req('/api/owner/totp/setup', { method: 'POST', json: {} });
      assert.equal(totpSetup.status, 200);
      assert.ok(totpSetup.data.secret.length >= 16);
      assert.match(totpSetup.data.otpauthUri, /^otpauth:\/\/totp\//);

      const badEnable = await owner.req('/api/owner/totp/enable', {
        method: 'POST',
        json: { code: '000000' },
      });
      assert.equal(badEnable.status, 401);

      const validCode = generateTotpCode(totpSetup.data.secret);
      const okEnable = await owner.req('/api/owner/totp/enable', {
        method: 'POST',
        json: { code: validCode },
      });
      assert.equal(okEnable.status, 200);
      assert.equal(okEnable.data.totpEnabled, true);
      // Old pre-2FA token killed immediately
      assert.equal((await owner.req('/api/owner/stats')).status, 401);
      owner.bearer = okEnable.data.token;

      const status2fa = await guest.req('/api/owner/status');
      assert.equal(status2fa.data.totpEnabled, true);

      // Login & download gate now require valid TOTP + PIN
      const freshOwner = new HttpClient(srv.baseUrl);
      assert.equal(
        (await freshOwner.req('/api/owner/login', { method: 'POST', json: { pin: '864209' } })).status,
        401
      );
      assert.equal(
        (await freshOwner.req('/api/owner/login', { method: 'POST', json: { pin: '864209', totpCode: '000000' } })).status,
        401
      );
      const login2fa = await freshOwner.req('/api/owner/login', {
        method: 'POST',
        json: { pin: '864209', totpCode: generateTotpCode(totpSetup.data.secret) },
      });
      assert.equal(login2fa.status, 200);

      assert.equal(
        (await guest.req('/api/owner/verify-download-code', { method: 'POST', json: { code: '864209' } })).status,
        401
      );
      const dlOk = await guest.req('/api/owner/verify-download-code', {
        method: 'POST',
        json: { code: '864209', totpCode: generateTotpCode(totpSetup.data.secret) },
      });
      assert.equal(dlOk.status, 200);

      const disOk = await owner.req('/api/owner/totp/disable', {
        method: 'POST',
        json: { pin: '864209', code: generateTotpCode(totpSetup.data.secret) },
      });
      assert.equal(disOk.status, 200);
      assert.equal(disOk.data.totpEnabled, false);

      // 4. Auth brute-force lockouts (recovery question & user login & lookup)
      const userClient = new HttpClient(srv.baseUrl);
      const regRes = await userClient.req('/api/auth/register', {
        method: 'POST',
        json: {
          username: 'sec_user',
          email: 'sec_user@gmail.com',
          password: 'StrongPassword99',
          recovery_question: 'Fav color?',
          recovery_answer: 'Cobalt',
        },
      });
      assert.equal(regRes.status, 201);

      for (let i = 0; i < 5; i += 1) {
        const badRec = await guest.req('/api/auth/reset-password', {
          method: 'POST',
          json: {
            identifier: 'sec_user',
            method: 'question',
            secret: 'WrongAnswer' + i,
            newPassword: 'NewPassword99',
          },
        });
        assert.equal(badRec.status, 401);
      }
      const lockedRec = await guest.req('/api/auth/reset-password', {
        method: 'POST',
        json: {
          identifier: 'sec_user',
          method: 'question',
          secret: 'Cobalt',
          newPassword: 'NewPassword99',
        },
      });
      assert.equal(lockedRec.status, 429);

      for (let i = 0; i < 8; i += 1) {
        const badLogin = await guest.req('/api/auth/login', {
          method: 'POST',
          json: { identifier: 'sec_user', password: 'WrongPass' + i },
        });
        assert.equal(badLogin.status, 401);
      }
      const lockedLogin = await guest.req('/api/auth/login', {
        method: 'POST',
        json: { identifier: 'sec_user', password: 'StrongPassword99' },
      });
      assert.equal(lockedLogin.status, 429);
    } finally {
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves /api/reels/feed with startId ordering, owner Pexels/Pixabay key config, and no-zoom mobile viewport', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-reels-test-'));
    const app = createApp({
      dataDir: tmpDir,
      seed: false,
      autoRestore: false,
      ownerPin: '749182',
      disableExternalReels: true,
    });
    const srv = await startTestServer(app.server);

    try {
      const guest = new HttpClient(srv.baseUrl);
      const htmlRes = await guest.req('/');
      assert.equal(htmlRes.status, 200);
      assert.match(htmlRes.text, /maximum-scale=1\.0,\s*minimum-scale=1\.0,\s*user-scalable=no/);

      const owner = new HttpClient(srv.baseUrl);
      const login = await owner.req('/api/owner/login', { method: 'POST', json: { pin: '749182' } });
      owner.bearer = login.data.token;

      const saveKeys = await owner.req('/api/owner/reels-settings', {
        method: 'POST',
        json: { youtubeApiKey: 'demo_yt_001', pexelsApiKey: 'demo_pexels_123', pixabayApiKey: 'demo_pix_456' },
      });
      assert.equal(saveKeys.status, 200);
      assert.equal(saveKeys.data.reelsSettings.youtubeConfigured, true);
      assert.equal(saveKeys.data.reelsSettings.pexelsConfigured, true);
      assert.equal(saveKeys.data.reelsSettings.pixabayConfigured, true);

      // Register creator and insert 2 video reels + 1 photo post
      const creator = new HttpClient(srv.baseUrl);
      const reg = await creator.req('/api/auth/register', {
        method: 'POST',
        json: { username: 'reel_creator', email: 'reelcreator@gmail.com', password: 'Password123' },
      });
      assert.equal(reg.status, 201);
      const now = Date.now();
      const ins = app.db.prepare(
        `INSERT INTO posts (user_id, caption, media_url, media_type, location, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      const photo = ins.run(reg.data.user.id, 'Photo post', '/seed/a.jpg', 'image', 'Aligarh', now - 3000);
      const reel1 = ins.run(reg.data.user.id, 'First Reel', '/seed/r1.mp4', 'video', 'Aligarh', now - 2000);
      const reel2 = ins.run(reg.data.user.id, 'Second Reel', '/seed/r2.mp4', 'video', 'Delhi', now - 1000);

      // Default reels feed excludes image posts and puts startId first cleanly
      const feedRes = await creator.req(`/api/reels/feed?category=following&startId=${Number(reel1.lastInsertRowid)}`);
      assert.equal(feedRes.status, 200);
      const ids = feedRes.data.reels.map((r) => Number(r.id));
      assert.equal(ids.includes(Number(photo.lastInsertRowid)), false);
      assert.equal(ids[0], Number(reel1.lastInsertRowid));
      assert.ok(ids.includes(Number(reel2.lastInsertRowid)));
    } finally {
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
