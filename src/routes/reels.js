const { sendJson } = require('../utils/http');
const { getEffectiveReelsConfig } = require('../utils/ownerCrypto');
const { POST_SELECT_BASE, enrichPosts } = require('./helpers');

// Verified official public YouTube channels used for zero-key RSS discovery when YOUTUBE_API_KEY is optional
const YOUTUBE_CATEGORY_CHANNELS = {
  for_you: ['UCX6OQ3DkcsbYNE6H8uQQuVA', 'UCq-Fj5jknLsUf-MWSy4_brA', 'UC-lHJZR3Gqxm24_Vd_AJ5Yw'],
  trending: ['UCX6OQ3DkcsbYNE6H8uQQuVA', 'UCq-Fj5jknLsUf-MWSy4_brA', 'UCOhHO2ICt0ti9KAh-QHvttQ'],
  comedy: ['UC-lHJZR3Gqxm24_Vd_AJ5Yw', 'UCj22tfcQrWG7EMEKS0qLeEg', 'UC7eHZXheF8nVOfwB2PEslMw'],
  music: ['UCq-Fj5jknLsUf-MWSy4_brA', 'UC-9-kyTW8ZkZNDHQJ6FgpwQ', 'UC3MLnUsiF5s5F3cL0yM_N0Q'],
  travel: ['UC4R8DWoMoI7CAwX8_LjQHig', 'UCblfuW_4aGG236f6r5_aXog', 'UCyEd6QBSgat5kkC6svy4ppo'],
  cars: ['UCOhHO2ICt0ti9KAh-QHvttQ', 'UCsTcErHg8oDvUnTzoqsYeNw', 'UC_x5XG1OV2P6uZZ5FSM9Ttw'],
  fitness: ['UCe0TLA0EsQbE-MjuHXevj2A', 'UCblfuW_4aGG236f6r5_aXog'],
  tech: ['UCOhHO2ICt0ti9KAh-QHvttQ', 'UCsTcErHg8oDvUnTzoqsYeNw', 'UCBJycsmduvYEL83R_U4JriQ'],
};

const CATEGORY_TERMS = {
  for_you: 'trending viral shorts india',
  trending: 'trending viral shorts',
  comedy: 'hindi comedy funny shorts',
  music: 'trending hindi music song shorts',
  travel: 'travel nature mountains shorts',
  cars: 'supercar bike racing shorts',
  fitness: 'gym workout motivation shorts',
  tech: 'iphone tech gadgets unboxing shorts',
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

function decodeXmlEntities(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function buildYouTubeReelItem({ videoId, title, channelTitle, provider = 'youtube' }) {
  const cleanAuthor = String(channelTitle || 'YouTube Creator').trim();
  const handle =
    cleanAuthor
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || 'youtube_creator';
  return {
    id: `global:yt:${videoId}`,
    is_global: true,
    source_provider: provider,
    user_id: 0,
    media_type: 'youtube',
    youtube_id: videoId,
    media_url: `https://www.youtube.com/embed/${videoId}?autoplay=1&playsinline=1&rel=0&loop=1&playlist=${videoId}&enablejsapi=1`,
    poster_url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    caption: title || 'YouTube Video',
    location: provider === 'youtube_api' ? 'YouTube Shorts API' : 'YouTube Official Feed',
    music: null,
    likes_count: 1500 + (videoId.charCodeAt(0) * 37),
    comments_count: 85 + (videoId.charCodeAt(1) % 240),
    views_count: 25000,
    is_liked: false,
    is_saved: false,
    external_url: `https://www.youtube.com/watch?v=${videoId}`,
    author: {
      id: 0,
      username: handle,
      full_name: cleanAuthor,
      avatar_url: `https://i.ytimg.com/vi/${videoId}/default.jpg`,
      is_verified: true,
      is_following: false,
    },
  };
}

async function fetchYouTubeApiReels({ apiKey, query, category }) {
  if (!apiKey) return [];
  const q = String(query || '').trim() || CATEGORY_TERMS[category] || 'trending shorts';
  const url =
    `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video` +
    `&videoDuration=short&videoEmbeddable=true&maxResults=15&q=${encodeURIComponent(q)}` +
    `&key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, { signal: AbortSignal.timeout(6500) });
  if (!res.ok) return [];
  const data = await res.json();
  const out = [];
  for (const item of data?.items || []) {
    const vid = item?.id?.videoId;
    if (!vid) continue;
    out.push(
      buildYouTubeReelItem({
        videoId: vid,
        title: item.snippet?.title,
        channelTitle: item.snippet?.channelTitle,
        provider: 'youtube_api',
      })
    );
  }
  return out;
}

async function fetchYouTubeRssChannel(channelId) {
  const url = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'PixGram/5.0.05 (https://pixgram-f4oj.onrender.com)' },
    signal: AbortSignal.timeout(5500),
  });
  if (!res.ok) return [];
  const xml = await res.text();
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
  const authorMatch = xml.match(/<author>\s*<name>([^<]+)<\/name>/);
  const feedAuthor = authorMatch ? decodeXmlEntities(authorMatch[1]) : 'YouTube Creator';
  const out = [];
  for (const entry of entries.slice(0, 8)) {
    const idM = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/);
    const titleM = entry.match(/<title>([^<]+)<\/title>/);
    if (!idM) continue;
    out.push(
      buildYouTubeReelItem({
        videoId: idM[1].trim(),
        title: titleM ? decodeXmlEntities(titleM[1]) : 'YouTube Video',
        channelTitle: feedAuthor,
        provider: 'youtube_rss',
      })
    );
  }
  return out;
}

async function fetchYouTubeRssReels({ category, query, page }) {
  const channels = YOUTUBE_CATEGORY_CHANNELS[category] || YOUTUBE_CATEGORY_CHANNELS.for_you;
  const lists = await Promise.all(channels.map((cid) => fetchYouTubeRssChannel(cid).catch(() => [])));
  const merged = [];
  const maxLen = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < maxLen; i += 1) {
    for (const lst of lists) {
      if (lst[i]) merged.push(lst[i]);
    }
  }
  const q = String(query || '').trim().toLowerCase();
  const filtered = q
    ? merged.filter(
        (v) =>
          v.caption.toLowerCase().includes(q) ||
          v.author.full_name.toLowerCase().includes(q)
      )
    : merged;

  const perPage = 10;
  const start = (page - 1) * perPage;
  return filtered.slice(start, start + perPage);
}

function pickPexelsFile(videoFiles = []) {
  const mp4s = videoFiles.filter(
    (f) => f && f.file_type === 'video/mp4' && typeof f.link === 'string' && f.link.startsWith('https://')
  );
  if (!mp4s.length) return '';
  const ideal = mp4s.find((f) => Number(f.width || 0) >= 480 && Number(f.width || 0) <= 1080);
  return (ideal || mp4s[0]).link;
}

async function fetchPexelsReels({ apiKey, query, page, category }) {
  if (!apiKey) return [];
  const q = String(query || '').trim() || CATEGORY_TERMS[category] || 'trending lifestyle';
  const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(q)}&orientation=portrait&per_page=8&page=${page}`;
  const res = await fetch(url, {
    headers: { Authorization: apiKey },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return [];
  const data = await res.json();
  const out = [];
  for (const v of data?.videos || []) {
    const stream = pickPexelsFile(v.video_files);
    if (!stream) continue;
    const creator = String(v.user?.name || 'Pexels Creator').trim();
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
      caption: `World Reel • ${creator}`,
      location: 'Global • Pexels HD',
      music: null,
      likes_count: 240 + (Number(v.id || 0) % 4800),
      comments_count: 12 + (Number(v.id || 0) % 190),
      views_count: 2500,
      is_liked: false,
      is_saved: false,
      external_url: v.url || 'https://www.pexels.com/videos/',
      author: {
        id: 0,
        username: creator.toLowerCase().replace(/[^a-z0-9_]+/g, '_').slice(0, 22) || 'creator',
        full_name: creator,
        avatar_url: v.image || '/seed/avatar_default.png',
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
  const cacheKey = `${category}:${q}:${page}:${Boolean(eff.youtubeApiKey)}:${Boolean(eff.pexelsApiKey)}`;
  const cached = cacheGet(cacheKey);
  if (cached) return { items: cached, providers: ['cache'] };

  const providers = [];
  const tasks = [];
  if (eff.youtubeApiKey) {
    providers.push('youtube_api');
    tasks.push(fetchYouTubeApiReels({ apiKey: eff.youtubeApiKey, query: q, category }).catch(() => []));
  }
  if (eff.pexelsApiKey) {
    providers.push('pexels');
    tasks.push(fetchPexelsReels({ apiKey: eff.pexelsApiKey, query: q, page, category }).catch(() => []));
  }
  if (!eff.youtubeApiKey) {
    providers.push('youtube_rss');
    tasks.push(fetchYouTubeRssReels({ category, query: q, page }).catch(() => []));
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

module.exports = { handleReelsRoutes };
