const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { HttpError, resolveSafePath, sendJson } = require('../utils/http');
const { sanitizeText, validateMediaFile } = require('../utils/validate');

let cachedCatalog = null;

function loadCatalog(publicDir) {
  if (cachedCatalog) return cachedCatalog;
  const catalogPath = path.join(publicDir, 'music', 'catalog.json');
  try {
    const raw = fs.readFileSync(catalogPath, 'utf8');
    cachedCatalog = JSON.parse(raw);
    return Array.isArray(cachedCatalog) ? cachedCatalog : [];
  } catch {
    return [];
  }
}

function resolveMusicFields(fields, files, config) {
  const startSec = Math.max(0, Math.min(Number(fields.music_start || 0) || 0, 600));

  if (files?.music && Buffer.isBuffer(files.music.data) && files.music.data.length > 0) {
    const check = validateMediaFile(files.music, {
      allowImage: false,
      allowVideo: false,
      allowAudio: true,
    });
    if (check.error) {
      throw new HttpError(400, check.error);
    }
    fs.mkdirSync(config.uploadDir, { recursive: true });
    const filename = `music_${crypto.randomUUID()}${check.ext}`;
    fs.writeFileSync(path.join(config.uploadDir, filename), files.music.data);

    const fallbackName = path.basename(
      String(files.music.filename || 'Custom Track'),
      path.extname(String(files.music.filename || ''))
    );

    return {
      musicTitle: sanitizeText(fields.music_title, 80) || sanitizeText(fallbackName, 80) || 'Custom Track',
      musicArtist: sanitizeText(fields.music_artist, 60) || 'Original Sound',
      musicUrl: `/uploads/${filename}`,
      musicStart: startSec,
    };
  }

  const rawUrl = String(fields.music_url || '').trim();
  if (rawUrl && rawUrl.startsWith('/music/')) {
    const rel = rawUrl.slice('/music/'.length);
    const resolved = resolveSafePath(path.join(config.publicDir, 'music'), rel);
    if (resolved && fs.existsSync(resolved)) {
      const catalog = loadCatalog(config.publicDir);
      const match = catalog.find((t) => t.url === rawUrl);
      return {
        musicTitle: sanitizeText(fields.music_title, 80) || match?.title || 'PixGram Music',
        musicArtist: sanitizeText(fields.music_artist, 60) || match?.artist || 'PixGram Audio',
        musicUrl: rawUrl,
        musicStart: startSec,
      };
    }
  }

  return {
    musicTitle: '',
    musicArtist: '',
    musicUrl: '',
    musicStart: 0,
  };
}

async function handleMusicRoutes(ctx) {
  const { res, config, pathOnly, method, query } = ctx;

  if (method === 'GET' && pathOnly === '/api/music') {
    const q = String(query.get('q') || '').trim().toLowerCase();
    const catalog = loadCatalog(config.publicDir);
    const tracks = q
      ? catalog.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.artist.toLowerCase().includes(q) ||
            t.genre.toLowerCase().includes(q)
        )
      : catalog;
    sendJson(res, 200, { tracks });
    return true;
  }

  return false;
}

module.exports = { handleMusicRoutes, resolveMusicFields };
