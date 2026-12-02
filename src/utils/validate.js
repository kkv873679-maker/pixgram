const path = require('node:path');

const USERNAME_RE = /^(?!.*\.\.)(?!\.)[a-z0-9._]{3,30}(?<!\.)$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_E164_RE = /^\+[1-9]\d{7,14}$/;

function normalizePhone(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const hasPlus = s.startsWith('+');
  const digits = s.replace(/\D/g, '');
  if (!digits) return '';
  if (hasPlus) return `+${digits}`;
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  return `+${digits}`;
}

function isValidPhone(phone) {
  return typeof phone === 'string' && PHONE_E164_RE.test(phone);
}

const IMAGE_MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const VIDEO_MIME_EXT = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
};

const AUDIO_MIME_EXT = {
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/aac': '.aac',
};

function normalizeUsername(raw) {
  return String(raw || '').trim().toLowerCase();
}

function isValidUsername(username) {
  return USERNAME_RE.test(username);
}

function normalizeEmail(raw) {
  return String(raw || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return email.length <= 254 && EMAIL_RE.test(email);
}

function isValidPassword(password) {
  return typeof password === 'string' && password.length >= 6 && password.length <= 128;
}

function sanitizeText(raw, maxLen) {
  return String(raw ?? '').trim().slice(0, maxLen);
}

function hasValidMagicBytes(buf, ext) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return false;
  if (ext === '.png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (ext === '.jpg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === '.gif') {
    return buf.subarray(0, 4).toString('ascii') === 'GIF8';
  }
  if (ext === '.webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (ext === '.mp4' || ext === '.mov' || ext === '.m4a') {
    return buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  if (ext === '.webm') {
    return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  }
  if (ext === '.ogg') {
    return buf.subarray(0, 4).toString('ascii') === 'OggS';
  }
  if (ext === '.mp3') {
    return (
      buf.subarray(0, 3).toString('ascii') === 'ID3' ||
      (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
    );
  }
  if (ext === '.wav') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WAVE'
    );
  }
  if (ext === '.aac') {
    return buf[0] === 0xff && (buf[1] & 0xf0) === 0xf0;
  }
  return false;
}

function validateMediaFile(file, { allowImage = true, allowVideo = true, allowAudio = false } = {}) {
  if (!file || !Buffer.isBuffer(file.data) || file.data.length === 0) {
    return { error: 'Media file is required' };
  }

  const mime = String(file.contentType || '').split(';')[0].trim().toLowerCase();
  const origExt = path.extname(String(file.filename || '')).toLowerCase();

  if (allowImage && (IMAGE_MIME_EXT[mime] || ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(origExt))) {
    const ext = IMAGE_MIME_EXT[mime] || (origExt === '.jpeg' ? '.jpg' : origExt);
    if (!hasValidMagicBytes(file.data, ext)) {
      return { error: 'Invalid or corrupted image file' };
    }
    return { mediaType: 'image', ext };
  }

  if (allowVideo && (VIDEO_MIME_EXT[mime] || ['.mp4', '.webm', '.mov'].includes(origExt))) {
    const ext = VIDEO_MIME_EXT[mime] || origExt;
    if (!hasValidMagicBytes(file.data, ext)) {
      return { error: 'Invalid or corrupted video file' };
    }
    return { mediaType: 'video', ext };
  }

  if (allowAudio && (AUDIO_MIME_EXT[mime] || ['.ogg', '.m4a', '.mp3', '.wav', '.aac'].includes(origExt))) {
    const ext = AUDIO_MIME_EXT[mime] || origExt;
    if (!hasValidMagicBytes(file.data, ext)) {
      return { error: 'Invalid or corrupted audio file' };
    }
    return { mediaType: 'audio', ext };
  }

  return {
    error: allowAudio && !allowImage && !allowVideo
      ? 'Unsupported audio format. Use MP3, M4A, OGG, WAV, or AAC.'
      : allowVideo
      ? 'Unsupported file format. Use JPG, PNG, WebP, GIF, MP4, or WebM.'
      : 'Unsupported image format. Use JPG, PNG, WebP, or GIF.',
  };
}

module.exports = {
  normalizeUsername,
  isValidUsername,
  normalizeEmail,
  isValidEmail,
  normalizePhone,
  isValidPhone,
  isValidPassword,
  sanitizeText,
  validateMediaFile,
};
