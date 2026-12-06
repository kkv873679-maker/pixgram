const crypto = require('node:crypto');

function getOwnerSetting(db, key) {
  const row = db.prepare('SELECT value FROM owner_settings WHERE key = ?').get(key);
  return row ? String(row.value || '') : '';
}

function setOwnerSetting(db, key, value) {
  db.prepare(
    `INSERT INTO owner_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, String(value), Date.now());
}

function getOwnerSigningSecret(db, config) {
  if (config?.ownerSessionSecret) {
    return String(config.ownerSessionSecret);
  }
  let secret = getOwnerSetting(db, 'owner_secret');
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    setOwnerSetting(db, 'owner_secret', secret);
  }
  return secret;
}

function deriveAesKey(db, config) {
  return crypto.createHash('sha256').update(getOwnerSigningSecret(db, config)).digest();
}

function encryptForOwner(db, config, plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveAesKey(db, config), iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

function decryptForOwner(db, config, encoded) {
  if (!encoded || typeof encoded !== 'string') return '';
  const parts = encoded.split('.');
  if (parts.length !== 3) return '';
  try {
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const data = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveAesKey(db, config), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function getEffectiveOtpConfig(db, config) {
  const pick = (dbKey, cfgVal) => {
    const fromDb = getOwnerSetting(db, dbKey);
    return fromDb || (cfgVal ? String(cfgVal) : '');
  };
  return {
    ...config,
    gmailWebhookUrl: pick('otp_gmail_webhook_url', config?.gmailWebhookUrl),
    gmailWebhookSecret: pick('otp_gmail_webhook_secret', config?.gmailWebhookSecret),
    brevoApiKey: pick('otp_brevo_api_key', config?.brevoApiKey),
    resendApiKey: pick('otp_resend_api_key', config?.resendApiKey),
    smtpFrom: pick('otp_mail_from', config?.smtpFrom),
    fast2smsApiKey: pick('otp_fast2sms_api_key', config?.fast2smsApiKey),
    fast2smsRoute: pick('otp_fast2sms_route', config?.fast2smsRoute || 'q'),
    twilioAccountSid: pick('otp_twilio_sid', config?.twilioAccountSid),
    twilioAuthToken: pick('otp_twilio_token', config?.twilioAuthToken),
    twilioFromNumber: pick('otp_twilio_from', config?.twilioFromNumber),
    smsWebhookUrl: pick('otp_sms_webhook_url', config?.smsWebhookUrl),
    smsWebhookSecret: pick('otp_sms_webhook_secret', config?.smsWebhookSecret),
  };
}

function getOtpSettingsSummary(db, config) {
  const eff = getEffectiveOtpConfig(db, config);
  return {
    gmailWebhookConfigured: Boolean(eff.gmailWebhookUrl),
    gmailWebhookUrl: eff.gmailWebhookUrl || '',
    gmailWebhookSecretSet: Boolean(eff.gmailWebhookSecret),
    brevoConfigured: Boolean(eff.brevoApiKey),
    resendConfigured: Boolean(eff.resendApiKey),
    mailFrom: eff.smtpFrom || '',
    fast2smsConfigured: Boolean(eff.fast2smsApiKey),
    fast2smsRoute: eff.fast2smsRoute || 'q',
    twilioConfigured: Boolean(eff.twilioAccountSid && eff.twilioAuthToken && eff.twilioFromNumber),
    twilioFromNumber: eff.twilioFromNumber || '',
    smsWebhookConfigured: Boolean(eff.smsWebhookUrl),
  };
}

function getEffectiveReelsConfig(db, config) {
  const pick = (dbKey, cfgVal) => {
    const fromDb = getOwnerSetting(db, dbKey);
    return fromDb || (cfgVal ? String(cfgVal) : '');
  };
  return {
    youtubeApiKey: pick('reels_youtube_key', config?.youtubeApiKey),
    pexelsApiKey: pick('reels_pexels_key', config?.pexelsApiKey),
    pixabayApiKey: pick('reels_pixabay_key', config?.pixabayApiKey),
  };
}

function getReelsSettingsSummary(db, config) {
  const eff = getEffectiveReelsConfig(db, config);
  return {
    youtubeConfigured: Boolean(eff.youtubeApiKey),
    pexelsConfigured: Boolean(eff.pexelsApiKey),
    pixabayConfigured: Boolean(eff.pixabayApiKey),
    youtubeRssZeroKey: true,
  };
}

module.exports = {
  getOwnerSetting,
  setOwnerSetting,
  getOwnerSigningSecret,
  encryptForOwner,
  decryptForOwner,
  getEffectiveOtpConfig,
  getOtpSettingsSummary,
  getEffectiveReelsConfig,
  getReelsSettingsSummary,
};
