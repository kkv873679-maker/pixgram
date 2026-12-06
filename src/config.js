const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');

function getConfig(overrides = {}) {
  const dataDir = overrides.dataDir || process.env.PIXGRAM_DATA_DIR || path.join(ROOT_DIR, 'data');
  const uploadDir = overrides.uploadDir || process.env.PIXGRAM_UPLOAD_DIR || path.join(ROOT_DIR, 'uploads');

  let defaultDbPath = path.join(dataDir, 'pixgram.db');
  const legacyDbPath = path.join(dataDir, 'vibegram.db');
  if (!overrides.dbPath && !process.env.PIXGRAM_DB_PATH) {
    if (!fs.existsSync(defaultDbPath) && fs.existsSync(legacyDbPath)) {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.renameSync(legacyDbPath, defaultDbPath);
    }
  }

  const dbPath = overrides.dbPath || process.env.PIXGRAM_DB_PATH || defaultDbPath;
  const port = Number(overrides.port ?? process.env.PORT ?? 3000);
  const host = overrides.host || process.env.HOST || '0.0.0.0';

  return {
    appName: 'PixGram',
    rootDir: ROOT_DIR,
    publicDir: path.join(ROOT_DIR, 'public'),
    dataDir,
    uploadDir,
    dbPath,
    port,
    host,
    corsOrigin: overrides.corsOrigin || process.env.CORS_ORIGIN || '',
    cookieSecure: overrides.cookieSecure || process.env.COOKIE_SECURE || 'auto',
    maxUploadBytes: overrides.maxUploadBytes || 40 * 1024 * 1024, // 40 MB (supports carousels & reels)
    sessionTtlMs: 30 * 24 * 60 * 60 * 1000, // 30 days
    cookieName: 'pg_session',
    ownerCookieName: 'pg_owner_session',
    ownerPin: overrides.ownerPin !== undefined ? overrides.ownerPin : (process.env.OWNER_PIN || ''),
    ownerDownloadCode: overrides.ownerDownloadCode !== undefined ? overrides.ownerDownloadCode : (process.env.OWNER_DOWNLOAD_CODE || ''),
    ownerSessionSecret: overrides.ownerSessionSecret || process.env.OWNER_SESSION_SECRET || '',
    vaultToken: overrides.vaultToken !== undefined ? overrides.vaultToken : (process.env.PIXGRAM_VAULT_TOKEN || process.env.GITHUB_TOKEN || ''),
    vaultRepo: overrides.vaultRepo || process.env.PIXGRAM_VAULT_REPO || 'kkv873679-maker/pixgram-vault',
    githubRepo: overrides.githubRepo || process.env.PIXGRAM_GITHUB_REPO || 'kkv873679-maker/pixgram',
    resendApiKey: overrides.resendApiKey !== undefined ? overrides.resendApiKey : (process.env.RESEND_API_KEY || ''),
    brevoApiKey: overrides.brevoApiKey !== undefined ? overrides.brevoApiKey : (process.env.BREVO_API_KEY || ''),
    gmailWebhookUrl: overrides.gmailWebhookUrl !== undefined ? overrides.gmailWebhookUrl : (process.env.GMAIL_WEBHOOK_URL || ''),
    gmailWebhookSecret: overrides.gmailWebhookSecret !== undefined ? overrides.gmailWebhookSecret : (process.env.GMAIL_WEBHOOK_SECRET || ''),
    smtpHost: overrides.smtpHost !== undefined ? overrides.smtpHost : (process.env.SMTP_HOST || ''),
    smtpPort: Number(overrides.smtpPort || process.env.SMTP_PORT || 465),
    smtpUser: overrides.smtpUser !== undefined ? overrides.smtpUser : (process.env.SMTP_USER || ''),
    smtpPass: overrides.smtpPass !== undefined ? overrides.smtpPass : (process.env.SMTP_PASS || ''),
    smtpFrom: overrides.smtpFrom !== undefined ? overrides.smtpFrom : (process.env.SMTP_FROM || process.env.MAIL_FROM || ''),
    fast2smsApiKey: overrides.fast2smsApiKey !== undefined ? overrides.fast2smsApiKey : (process.env.FAST2SMS_API_KEY || ''),
    fast2smsRoute: overrides.fast2smsRoute || process.env.FAST2SMS_ROUTE || 'q',
    twilioAccountSid: overrides.twilioAccountSid !== undefined ? overrides.twilioAccountSid : (process.env.TWILIO_ACCOUNT_SID || ''),
    twilioAuthToken: overrides.twilioAuthToken !== undefined ? overrides.twilioAuthToken : (process.env.TWILIO_AUTH_TOKEN || ''),
    twilioFromNumber: overrides.twilioFromNumber !== undefined ? overrides.twilioFromNumber : (process.env.TWILIO_FROM_NUMBER || ''),
    smsWebhookUrl: overrides.smsWebhookUrl !== undefined ? overrides.smsWebhookUrl : (process.env.SMS_WEBHOOK_URL || ''),
    smsWebhookSecret: overrides.smsWebhookSecret !== undefined ? overrides.smsWebhookSecret : (process.env.SMS_WEBHOOK_SECRET || ''),
    youtubeApiKey: overrides.youtubeApiKey !== undefined ? overrides.youtubeApiKey : (process.env.YOUTUBE_API_KEY || ''),
    pexelsApiKey: overrides.pexelsApiKey !== undefined ? overrides.pexelsApiKey : (process.env.PEXELS_API_KEY || ''),
    pixabayApiKey: overrides.pixabayApiKey !== undefined ? overrides.pixabayApiKey : (process.env.PIXABAY_API_KEY || ''),
    disableExternalReels: Boolean(overrides.disableExternalReels),
  };
}

module.exports = { getConfig, ROOT_DIR };
