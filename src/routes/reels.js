const { sendJson } = require('../utils/http');
const { getEffectiveReelsConfig } = require('../utils/ownerCrypto');
const { POST_SELECT_BASE, enrichPosts } = require('./helpers');

const CATEGORY_QUERIES = {
  for_you: { pexels: 'vertical lifestyle city aesthetic', wikimedia: 'festival' },
  trending: { pexels: 'viral dance concert fireworks', wikimedia: 'dance' },
  comedy: { pexels: 'funny pets cat reaction', wikimedia: 'carnival' },
  music: { pexels: 'concert dj singing live music', wikimedia: 'music' },
  travel: { pexels: 'nature waterfall mountains aerial', wikimedia: 'waterfall' },
  cars: { pexels: 'supercar motorcycle drift racing', wikimedia: 'racing' },
  fitness: { pexels: 'gym workout running boxing', wikimedia: 'sport' },
  tech: { pexels: 'neon cyberpunk robotics drone', wikimedia: 'drone' },
};

const CACHE_TTL_MS = 15 * 60 * 1000;
const globalReelsCache = new Map();

function cacheSet(key, items) {
  if (!Array.isArray(items) || !items.length) return;
  globalReelsCache.set(key, { ts: Date.now(), items });
  if (globalReelsCache.size > 160) {
    const oldest = globalReelsCache.keys().next().value;
    globalReelsCache.delete(oldest);
  }
}

function cacheGet(key) {
  const entry = globalReelsCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) {
    globalReelsCache.delete(key);
    return null;
  }
  return entry.items;
}

function pickPexelsFile(videoFiles = []) {
  const mp4s = videoFiles.filter((f) => f && f.file_type === 'video/mp4' && typeof f.link === 'string' && f.link.startsWith('https://'));
  if (!mp4s.length) return '';
  const ideal = mp4s.find((f) => Number(f.width || 0) >= 480 && Number(f.width || 0) <= 1080);
  return (ideal || mp4s[0]).link;
}

async function fetchPexelsReels({ apiKey, query, page, category }) {
  if (!apiKey) return [];
  const q = String(query || '').trim();
  const url =
    !q && category === 'trending'
      ? `https://api.pexels.com/videos/popular?per_page=10&page=${page}`
      : `https://api.pexels.com/videos/search?query=${encodeURIComponent(q || CATEGORY_QUERIES[category]?.pexels || 'trending lifestyle')}&orientation=portrait&per_page=10&page=${page}`;

  const res = await fetch(url, {
    headers: { Authorization: apiKey },
    signal: AbortSignal.timeout(6500),
  });
  if (!res.ok) return [];
  const data = await res.json();
  const out = [];
  for (const v of data?.videos || []) {
    const stream = pickPexelsFile(v.video_files);
    if (!stream) continue;
    const creator = String(v.user?.name || 'Pexels Creator').trim();
    const handle = creator.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 22) || 'creator';
    const bestFile = (v.video_files || []).find((f) => f?.link === stream) || v.video_files?.[0] || {};
    out.push({
      id: `global:pexels:${v.id}`,
      is_global: true,
      source_provider: 'pexels',
      user_id: 0,
      media_type: 'video',
      media_url: stream,
      poster_url: v.image || '',
      width: Number(bestFile.width || v.width || 0),
      height: Number(bestFile.height || v.height || 0),
      caption: v.url ? `World Reel • ${creator} (${Math.round(v.duration || 0)}s)` : creator,
      location: 'Global • Pexels HD',
      music: null,
      likes_count: 240 + (Number(v.id || 0) % 4800),
      comments_count: 12 + (Number(v.id || 0) % 190),
      views_count: 1800 + (Number(v.id || 0) % 35000),
      is_liked: false,
      is_saved: false,
      external_url: v.url || 'https://www.pexels.com/videos/',
      author: {
        id: 0,
        username: handle,
        full_name: creator,
        avatar_url: v.image || '/seed/avatar_default.png',
        is_verified: true,
        is_following: false,
      },
    });
  }
  return out;
}

async function fetchPixabayReels({ apiKey, query, page, category }) {
  if (!apiKey) return [];
  const q = String(query || '').trim() || CATEGORY_QUERIES[category]?.pexels || 'viral lifestyle';
  const url = `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(q)}&per_page=10&page=${page}&safesearch=true`;
  const res = await fetch(url, { signal: AbortSignal.timeout(6500) });
  if (!res.ok) return [];
  const data = await res.json();
  const out = [];
  for (const hit of data?.hits || []) {
    const stream = hit.videos?.medium?.url || hit.videos?.small?.url || hit.videos?.large?.url || '';
    if (!stream || !stream.startsWith('https://')) continue;
    const creator = String(hit.user || 'Pixabay Creator').trim();
    const handle = creator.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 22) || 'creator';
    out.push({
      id: `global:pixabay:${hit.id}`,
      is_global: true,
      source_provider: 'pixabay',
      user_id: 0,
      media_type: 'video',
      media_url: stream,
      poster_url: hit.videos?.medium?.thumbnail || '',
      width: Number(hit.videos?.medium?.width || 0),
      height: Number(hit.videos?.medium?.height || 0),
      caption: hit.tags ? `#${String(hit.tags).split(',').map((t) => t.trim().replace(/\s+/g, '')).filter(Boolean).slice(0, 4).join(' #')}` : creator,
      location: 'Global • Pixabay HD',
      music: null,
      likes_count: Number(hit.likes || 120),
      comments_count: Number(hit.comments || 15),
      views_count: Number(hit.views || 1200),
      is_liked: false,
      is_saved: false,
      external_url: hit.pageURL || 'https://pixabay.com/videos/',
      author: {
        id: 0,
        username: handle,
        full_name: creator,
        avatar_url: hit.userImageURL || '/seed/avatar_default.png',
        is_verified: true,
        is_following: false,
      },
    });
  }
  return out;
}

function cleanWikimediaTitle(title = '') {
  return String(title)
    .replace(/^File:/i, '')
    .replace(/\.(webm|mp4)$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchWikimediaReels({ query, page, category }) {
  const term = String(query || '').trim() || CATEGORY_QUERIES[category]?.wikimedia || 'festival';
  const offset = Math.max(0, (page - 1) * 16);
  const search = `filetype:video filemime:webm ${term}`;
  const url =
    `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6` +
    `&gsrsearch=${encodeURIComponent(search)}&gsrlimit=18&gsroffset=${offset}` +
    `&prop=videoinfo&viprop=url|size|mime|dimensions|thumburl|descriptionurl&iiurlwidth=540&format=json`;

  const res = await fetch(url, {
    headers: { 'User-Agent': 'PixGram/5.0.04 (https://pixgram-f4oj.onrender.com)' },
    signal: AbortSignal.timeout(6500),
  });
  if (!res.ok) return [];
  const data = await res.json();
  const pages = Object.values(data?.query?.pages || {});
  const out = [];
  for (const p of pages) {
    const vi = p.videoinfo?.[0];
    if (!vi || !vi.url || !vi.url.startsWith('https://')) continue;
    if (vi.mime !== 'video/webm' && vi.mime !== 'video/mp4') continue;
    if (Number(vi.size || 0) > 22 * 1024 * 1024) continue;
    if (vi.duration && (Number(vi.duration) < 2 || Number(vi.duration) > 90)) continue;

    const cleanTitle = cleanWikimediaTitle(p.title);
    const shortCreator = cleanTitle.split(' ')[0]?.toLowerCase().replace(/[^a-z0-9]/g, '') || 'world';
    out.push({
      id: `global:wm:${p.pageid}`,
      is_global: true,
      source_provider: 'wikimedia',
      user_id: 0,
      media_type: 'video',
      media_url: vi.url,
      poster_url: vi.thumburl || '',
      width: Number(vi.width || 0),
      height: Number(vi.height || 0),
      caption: `${cleanTitle} 🌍`,
      location: 'Global Discovery',
      music: null,
      likes_count: 180 + (Number(p.pageid || 0) % 3400),
      comments_count: 8 + (Number(p.pageid || 0) % 95),
      views_count: 1200 + (Number(p.pageid || 0) % 24000),
      is_liked: false,
      is_saved: false,
      external_url: vi.descriptionurl || 'https://commons.wikimedia.org/',
      author: {
        id: 0,
        username: `${shortCreator}_world`,
        full_name: 'Global Commons',
        avatar_url: vi.thumburl || '/seed/avatar_default.png',
        is_verified: true,
        is_following: false,
      },
    });
  }
  return out;
}

async function fetchGlobalReels(db, config, { category, q, page }) {
  if (category === 'following') return { items: [], providers: [] };

  const eff = getEffectiveReelsConfig(db, config);
  const cacheKey = `${category}:${q}:${page}:${Boolean(eff.pexelsApiKey)}:${Boolean(eff.pixabayApiKey)}`;
  const cached = cacheGet(cacheKey);
  if (cached) return { items: cached, providers: ['cache'] };

  const tasks = [];
  const providers = [];
  if (eff.pexelsApiKey) {
    providers.push('pexels');
    tasks.push(fetchPexelsReels({ apiKey: eff.pexelsApiKey, query: q, page, category }).catch(() => []));
  }
  if (eff.pixabayApiKey) {
    providers.push('pixabay');
    tasks.push(fetchPixabayReels({ apiKey: eff.pixabayApiKey, query: q, page, category }).catch(() => []));
  }
  if (!eff.pexelsApiKey || !eff.pixabayApiKey || q) {
    providers.push('wikimedia');
    tasks.push(fetchWikimediaReels({ query: q, page, category }).catch(() => []));
  }

  const results = await Promise.all(tasks);
  const merged = [];
  const maxLen = Math.max(0, ...results.map((r) => r.length));
  for (let i = 0; i < maxLen; i += 1) {
    for (const list of results) {
      if (list[i]) merged.push(list[i]);
    }
  }

  cacheSet(cacheKey, merged);
  return { items: merged, providers };
}

async function handleReelsRoutes(ctx) {
  const { res, db, config, pathOnly, method, query, user } = ctx;

  if (method === 'GET' && pathOnly === '/api/reels/feed') {
    const category = String(query.get('category') || 'for_you').trim().toLowerCase();
    const q = String(query.get('q') || '').trim().slice(0, 80);
    const page = Math.min(Math.max(Number(query.get('page') || 1), 1), 30);
    const startId = Number(query.get('startId') || 0);
    const viewerId = user?.id || 0;

    const visibility =
      `p.media_type = 'video' AND p.is_archived = 0
       AND (u.is_private = 0 OR p.user_id = ? OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = p.user_id))
       AND NOT EXISTS (SELECT 1 FROM blocked_users b WHERE (b.user_id = ? AND b.blocked_id = p.user_id) OR (b.user_id = p.user_id AND b.blocked_id = ?))`;

    let localReels = [];
    if (page === 1) {
      if (q) {
        const pattern = `%${q.toLowerCase()}%`;
        const rows = db
          .prepare(
            `${POST_SELECT_BASE}
             WHERE ${visibility}
               AND (LOWER(p.caption) LIKE ? OR LOWER(p.location) LIKE ? OR LOWER(u.username) LIKE ?)
             ORDER BY p.created_at DESC
             LIMIT 20`
          )
          .all(viewerId, viewerId, viewerId, viewerId, pattern, pattern, pattern);
        localReels = enrichPosts(db, rows, viewerId);
      } else if (category === 'following' && viewerId) {
        const rows = db
          .prepare(
            `${POST_SELECT_BASE}
             WHERE p.media_type = 'video' AND p.is_archived = 0
               AND (p.user_id = ? OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = p.user_id))
             ORDER BY p.created_at DESC
             LIMIT 30`
          )
          .all(viewerId, viewerId);
        localReels = enrichPosts(db, rows, viewerId);
      } else {
        const rows = db
          .prepare(`${POST_SELECT_BASE} WHERE ${visibility} ORDER BY p.created_at DESC LIMIT 20`)
          .all(viewerId, viewerId, viewerId, viewerId);
        localReels = enrichPosts(db, rows, viewerId);
      }

      if (startId > 0) {
        const idx = localReels.findIndex((p) => Number(p.id) === startId);
        if (idx > 0) {
          const [target] = localReels.splice(idx, 1);
          localReels.unshift(target);
        } else if (idx === -1) {
          const singleRow = db
            .prepare(`${POST_SELECT_BASE} WHERE p.id = ? AND p.media_type = 'video' AND ${visibility}`)
            .get(startId, viewerId, viewerId, viewerId, viewerId);
          if (singleRow) {
            localReels.unshift(...enrichPosts(db, [singleRow], viewerId));
          }
        }
      }
    }

    const disableExternal = config.disableExternalReels === true;
    const globalResult = disableExternal
      ? { items: [], providers: [] }
      : await fetchGlobalReels(db, config, { category, q, page });

    const seenIds = new Set();
    const combined = [];
    for (const r of [...localReels, ...globalResult.items]) {
      const key = String(r.id);
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      combined.push(r);
    }

    sendJson(res, 200, {
      ok: true,
      page,
      category,
      reels: combined,
      hasMore: category !== 'following' && globalResult.items.length > 0,
      providers: globalResult.providers,
    });
    return true;
  }

  return false;
}

module.exports = { handleReelsRoutes, cleanWikimediaTitle };
