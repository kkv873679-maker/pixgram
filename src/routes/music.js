const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { HttpError, resolveSafePath, sendJson } = require('../utils/http');
const { sanitizeText, validateMediaFile } = require('../utils/validate');

const CATEGORY_TERMS = {
  for_you: 'hindi punjabi trending hits',
  hindi: 'arijit singh hindi romantic',
  punjabi: 'sidhu moose wala shubh diljit',
  lofi: 'hindi lofi slowed reverb',
  phonk: 'phonk gym workout',
  english: 'pop hits weeknd dua lipa',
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
    if (u.hostname === 'audio-ssl.itunes.apple.com' || u.hostname.endsWith('.mzstatic.com')) {
      return true;
    }
    if (u.hostname === 'discoveryprovider.audius.co' && u.pathname.startsWith('/v1/tracks/')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isTrustedCoverUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('https://') || rawUrl.length > 400) {
    return false;
  }
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' && !u.username && !u.password;
  } catch {
    return false;
  }
}

function cachePut(key, tracks) {
  if (!tracks.length) return;
  remoteCache.set(key, { ts: Date.now(), tracks });
  if (remoteCache.size > 160) {
    const oldestKey = remoteCache.keys().next().value;
    remoteCache.delete(oldestKey);
  }
}

async function fetchItunesTracks(term, limit = 25) {
  const cleanTerm = String(term || '').trim();
  if (!cleanTerm) return [];
  const cacheKey = `it::${cleanTerm.toLowerCase()}::${limit}`;
  const hit = remoteCache.get(cacheKey);
  if (hit && Date.now() - hit.ts < REMOTE_CACHE_TTL_MS) return hit.tracks;

  try {
    const apiUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(
      cleanTerm
    )}&media=music&entity=song&limit=${limit}&country=IN`;
    const res = await fetch(apiUrl, {
      signal: AbortSignal.timeout(3500),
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

    cachePut(cacheKey, tracks);
    return tracks;
  } catch {
    return [];
  }
}

async function fetchAudiusTracks(term, isTrending = false, limit = 15) {
  const cleanTerm = String(term || '').trim();
  const cacheKey = isTrending ? `au::trending::${limit}` : `au::${cleanTerm.toLowerCase()}::${limit}`;
  const hit = remoteCache.get(cacheKey);
  if (hit && Date.now() - hit.ts < REMOTE_CACHE_TTL_MS) return hit.tracks;

  try {
    const apiUrl = isTrending
      ? `https://discoveryprovider.audius.co/v1/tracks/trending?limit=${limit}&app_name=pixgram`
      : `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(
          cleanTerm
        )}&limit=${limit}&app_name=pixgram`;
    const res = await fetch(apiUrl, {
      signal: AbortSignal.timeout(3500),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data?.data) ? data.data : [];
    const tracks = [];

    for (const item of list) {
      if (!item?.id || !item.title || !item.is_streamable) continue;
      const streamUrl = `https://discoveryprovider.audius.co/v1/tracks/${encodeURIComponent(
        item.id
      )}/stream?app_name=pixgram`;
      if (!isTrustedRemoteAudioUrl(streamUrl)) continue;
      const cover = item.artwork?.['480x480'] || item.artwork?.['150x150'] || '';

      tracks.push({
        id: `audius_${item.id}`,
        title: String(item.title).slice(0, 80),
        artist: String(item.user?.name || item.user?.handle || 'Artist').slice(0, 60),
        genre: String(item.genre || 'Full Track').slice(0, 32),
        cover: isTrustedCoverUrl(cover) ? cover : '',
        duration: Math.max(15, Number(item.duration || 180)),
        url: streamUrl,
      });
    }

    cachePut(cacheKey, tracks);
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
      musicTitle: sanitizeText(fields.music_title, 80) || 'Music Track',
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
    const isTrending = !q && cat === 'for_you';
    const [itunesTracks, audiusTracks] = await Promise.all([
      fetchItunesTracks(searchTerm, q ? 25 : 20),
      fetchAudiusTracks(searchTerm, isTrending, 12),
    ]);

    const seen = new Set();
    const merged = [];
    for (const t of [...itunesTracks, ...audiusTracks, ...localMatches]) {
      const k = `${t.title}::${t.artist}`.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push(t);
    }

    sendJson(res, 200, { tracks: merged });
    return true;
  }

  if ((method === 'GET' || method === 'HEAD') && pathOnly === '/api/music/stream') {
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
        method,
        headers: upstreamHeaders,
        signal: ac.signal,
        redirect: 'follow',
      });

      if (!upstream.ok && upstream.status !== 206) {
        throw new HttpError(502, 'Could not stream audio preview');
      }

      const isAudius = targetUrl.includes('discoveryprovider.audius.co');
      const headers = {
        'Content-Type': isAudius ? 'audio/mpeg' : 'audio/mp4',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=86400',
      };
      const len = upstream.headers.get('content-length');
      const range = upstream.headers.get('content-range');
      if (len) headers['Content-Length'] = len;
      if (range) headers['Content-Range'] = range;

      res.writeHead(upstream.status, headers);
      if (method === 'HEAD') {
        res.end();
        return true;
      }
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
