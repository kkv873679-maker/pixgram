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

module.exports = {
  getOwnerSetting,
  setOwnerSetting,
  getOwnerSigningSecret,
  encryptForOwner,
  decryptForOwner,
};
