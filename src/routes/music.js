const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { HttpError, resolveSafePath, sendJson } = require('../utils/http');
const { sanitizeText, validateMediaFile } = require('../utils/validate');

const CATEGORY_TERMS = {
  for_you: 'bollywood punjabi trending hits',
  hindi: 'arijit singh hindi romantic hits',
  punjabi: 'punjabi hits shubh diljit dosanjh',
  lofi: 'hindi lofi chill beats',
  phonk: 'phonk gym workout',
  english: 'pop hits weekend dua lipa',
  devotional: 'hanuman chalisa bhajan',
};

const REMOTE_CACHE_TTL_MS = 20 * 60 * 1000;
const remoteCache = new Map();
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

function isTrustedRemoteAudioUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('https://')) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    return u.hostname === 'audio-ssl.itunes.apple.com' || u.hostname.endsWith('.mzstatic.com');
  } catch {
    return false;
  }
}

function isTrustedCoverUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('https://')) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    return u.hostname.endsWith('.mzstatic.com');
  } catch {
    return false;
  }
}

async function fetchItunesTracks(term, limit = 25) {
  const cleanTerm = String(term || '').trim();
  if (!cleanTerm) return [];
  const cacheKey = `${cleanTerm.toLowerCase()}::${limit}`;
  const hit = remoteCache.get(cacheKey);
  if (hit && Date.now() - hit.ts < REMOTE_CACHE_TTL_MS) {
    return hit.tracks;
  }

  try {
    const apiUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(
      cleanTerm
    )}&media=music&entity=song&limit=${limit}&country=IN`;
    const res = await fetch(apiUrl, {
      signal: AbortSignal.timeout(4000),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data?.results) ? data.results : [];
    const seen = new Set();
    const tracks = [];

    for (const item of list) {
      if (!item.previewUrl || !isTrustedRemoteAudioUrl(item.previewUrl)) continue;
      const key = `${item.trackName}::${item.artistName}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      const cover = isTrustedCoverUrl(item.artworkUrl100)
        ? item.artworkUrl100.replace('/100x100bb.', '/300x300bb.')
        : '';

      tracks.push({
        id: `itunes_${item.trackId}`,
        title: String(item.trackName || 'Unknown Track').slice(0, 80),
        artist: String(item.artistName || 'Artist').slice(0, 60),
        genre: String(item.primaryGenreName || 'Music').slice(0, 32),
        cover,
        duration: 30,
        url: item.previewUrl,
      });
    }

    if (tracks.length > 0) {
      remoteCache.set(cacheKey, { ts: Date.now(), tracks });
      if (remoteCache.size > 120) {
        const oldestKey = remoteCache.keys().next().value;
        remoteCache.delete(oldestKey);
      }
    }
    return tracks;
  } catch {
    return [];
  }
}

function resolveMusicFields(fields, files, config) {
  const startSec = Math.max(0, Math.min(Number(fields.music_start || 0) || 0, 600));
  const rawCover = String(fields.music_cover || '').trim();
  const safeCover = isTrustedCoverUrl(rawCover) ? rawCover : '';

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
      musicCover: '',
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
        musicCover: '',
        musicStart: startSec,
      };
    }
  }

  if (isTrustedRemoteAudioUrl(rawUrl)) {
    return {
      musicTitle: sanitizeText(fields.music_title, 80) || 'Instagram Audio',
      musicArtist: sanitizeText(fields.music_artist, 60) || 'Featured Artist',
      musicUrl: rawUrl,
      musicCover: safeCover,
      musicStart: startSec,
    };
  }

  return {
    musicTitle: '',
    musicArtist: '',
    musicUrl: '',
    musicCover: '',
    musicStart: 0,
  };
}

async function handleMusicRoutes(ctx) {
  const { req, res, config, pathOnly, method, query } = ctx;

  if (method === 'GET' && pathOnly === '/api/music') {
    const q = String(query.get('q') || '').trim();
    const cat = String(query.get('cat') || 'for_you').trim().toLowerCase();
    const catalog = loadCatalog(config.publicDir);

    const qLower = q.toLowerCase();
    const localMatches = qLower
      ? catalog.filter(
          (t) =>
            t.title.toLowerCase().includes(qLower) ||
            t.artist.toLowerCase().includes(qLower) ||
            t.genre.toLowerCase().includes(qLower)
        )
      : catalog;

    if (cat === 'local') {
      sendJson(res, 200, { tracks: localMatches });
      return true;
    }

    const searchTerm = q || CATEGORY_TERMS[cat] || CATEGORY_TERMS.for_you;
    const remoteTracks = await fetchItunesTracks(searchTerm, q ? 25 : 20);

    // Combine real songs first, and keep matching local PixGram Beats available too
    const combined =
      remoteTracks.length > 0
        ? q
          ? [...remoteTracks, ...localMatches]
          : [...remoteTracks, ...catalog]
        : localMatches;

    sendJson(res, 200, { tracks: combined });
    return true;
  }

  if (method === 'GET' && pathOnly === '/api/music/stream') {
    const targetUrl = String(query.get('url') || '').trim();
    if (!isTrustedRemoteAudioUrl(targetUrl)) {
      throw new HttpError(400, 'Invalid or unsupported audio stream URL');
    }

    const ac = new AbortController();
    const abortUpstream = () => {
      if (!res.writableEnded) ac.abort();
    };
    res.on('close', abortUpstream);

    try {
      const upstreamHeaders = {};
      if (req.headers.range) {
        upstreamHeaders.Range = String(req.headers.range);
      }

      const upstream = await fetch(targetUrl, {
        headers: upstreamHeaders,
        signal: ac.signal,
      });

      if (!upstream.ok && upstream.status !== 206) {
        throw new HttpError(502, 'Could not stream audio preview');
      }

      const headers = {
        'Content-Type': 'audio/mp4',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=86400',
      };
      const len = upstream.headers.get('content-length');
      const range = upstream.headers.get('content-range');
      if (len) headers['Content-Length'] = len;
      if (range) headers['Content-Range'] = range;

      res.writeHead(upstream.status, headers);
      if (upstream.body) {
        const nodeStream = Readable.fromWeb(upstream.body);
        nodeStream.on('error', () => {
          if (!res.destroyed) res.destroy();
        });
        nodeStream.pipe(res);
      } else {
        res.end();
      }
      return true;
    } catch (err) {
      res.off('close', abortUpstream);
      if (err instanceof HttpError) throw err;
      if (ac.signal.aborted) return true;
      throw new HttpError(502, 'Audio stream unavailable');
    }
  }

  return false;
}

module.exports = { handleMusicRoutes, resolveMusicFields, isTrustedRemoteAudioUrl, isTrustedCoverUrl };
