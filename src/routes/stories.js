const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { toPlain, toPlainAll } = require('../db');
const {
  HttpError,
  sendJson,
  readJsonBody,
  readMultipartForm,
} = require('../utils/http');
const { sanitizeText, validateMediaFile } = require('../utils/validate');
const { requireAuth } = require('./helpers');
const { resolveMusicFields } = require('./music');

function parseStorySticker(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;
    if (obj.type === 'poll' && obj.question) {
      const q = sanitizeText(obj.question, 100);
      const opts = Array.isArray(obj.options)
        ? obj.options.slice(0, 2).map((o) => sanitizeText(o, 40)).filter(Boolean)
        : [];
      if (q && opts.length === 2) {
        return { type: 'poll', question: q, options: opts };
      }
    }
    if (obj.type === 'tag' && obj.label) {
      return { type: 'tag', label: sanitizeText(obj.label, 60) };
    }
    return null;
  } catch {
    return null;
  }
}

function mapStoryRow(r, pollStats = null) {
  const sticker = parseStorySticker(r.sticker_json);
  if (sticker && sticker.type === 'poll') {
    sticker.votes = pollStats?.votes || [0, 0];
    sticker.my_vote = pollStats?.myVote ?? null;
  }
  return {
    id: r.id,
    user_id: r.user_id,
    media_url: r.media_url,
    media_type: r.media_type,
    caption_text: r.caption_text,
    audience: r.audience === 'close_friends' ? 'close_friends' : 'all',
    sticker,
    music: r.music_url
      ? {
          title: r.music_title,
          artist: r.music_artist,
          url: r.music_url,
          cover: r.music_cover || '',
          start: Number(r.music_start || 0),
        }
      : null,
    created_at: r.created_at,
    expires_at: r.expires_at,
    is_viewed: Boolean(r.is_viewed),
    views_count: Number(r.views_count || 0),
  };
}

async function handleStoryRoutes(ctx) {
  const { req, res, db, config, pathOnly, method, user } = ctx;

  if (method === 'GET' && pathOnly === '/api/stories/archive') {
    const me = requireAuth(ctx);
    const rows = toPlainAll(
      db
        .prepare(
          `SELECT s.*, 1 AS is_viewed,
                  (SELECT COUNT(*) FROM story_views sv WHERE sv.story_id = s.id) AS views_count
           FROM stories s
           WHERE s.user_id = ?
           ORDER BY s.created_at DESC
           LIMIT 100`
        )
        .all(me.id)
    );
    sendJson(res, 200, { stories: rows.map((r) => mapStoryRow(r)) });
    return true;
  }

  if (method === 'GET' && pathOnly === '/api/stories') {
    const viewerId = user?.id || 0;
    const now = Date.now();

    const rows = toPlainAll(
      db
        .prepare(
          `SELECT s.id, s.user_id, s.media_url, s.media_type, s.caption_text,
                  s.music_title, s.music_artist, s.music_url, s.music_cover, s.music_start,
                  s.audience, s.sticker_json, s.created_at, s.expires_at,
                  u.username, u.full_name, u.avatar_url, u.is_verified,
                  EXISTS (SELECT 1 FROM story_views sv WHERE sv.story_id = s.id AND sv.viewer_id = ?) AS is_viewed,
                  (SELECT COUNT(*) FROM story_views sv2 WHERE sv2.story_id = s.id) AS views_count,
                  EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = u.id) AS is_following
           FROM stories s
           JOIN users u ON u.id = s.user_id
           WHERE s.expires_at > ?
             AND (s.audience != 'close_friends' OR s.user_id = ? OR EXISTS (SELECT 1 FROM close_friends cf WHERE cf.user_id = s.user_id AND cf.friend_id = ?))
             AND NOT EXISTS (SELECT 1 FROM blocked_users b WHERE (b.user_id = ? AND b.blocked_id = s.user_id) OR (b.user_id = s.user_id AND b.blocked_id = ?))
           ORDER BY s.created_at ASC`
        )
        .all(viewerId, viewerId, now, viewerId, viewerId, viewerId, viewerId)
    );

    const pollMap = new Map();
    if (rows.length > 0) {
      const sIds = rows.map((r) => r.id);
      const ph = sIds.map(() => '?').join(',');
      const votes = toPlainAll(
        db.prepare(`SELECT story_id, user_id, option_index FROM story_poll_votes WHERE story_id IN (${ph})`).all(...sIds)
      );
      for (const v of votes) {
        let entry = pollMap.get(v.story_id);
        if (!entry) {
          entry = { votes: [0, 0], myVote: null };
          pollMap.set(v.story_id, entry);
        }
        if (v.option_index === 0 || v.option_index === 1) entry.votes[v.option_index] += 1;
        if (viewerId && v.user_id === viewerId) entry.myVote = v.option_index;
      }
    }

    const groupsMap = new Map();
    for (const r of rows) {
      let group = groupsMap.get(r.user_id);
      if (!group) {
        group = {
          user: {
            id: r.user_id,
            username: r.username,
            full_name: r.full_name,
            avatar_url: r.avatar_url,
            is_verified: Boolean(r.is_verified),
            is_self: r.user_id === viewerId,
            is_following: Boolean(r.is_following),
          },
          has_unseen: false,
          has_close_friends: false,
          stories: [],
          _sortRank: r.user_id === viewerId ? 0 : r.is_following ? 1 : 2,
          _latestAt: r.created_at,
        };
        groupsMap.set(r.user_id, group);
      }
      const mapped = mapStoryRow(r, pollMap.get(r.id) || null);
      if (!mapped.is_viewed) group.has_unseen = true;
      if (mapped.audience === 'close_friends') group.has_close_friends = true;
      if (r.created_at > group._latestAt) group._latestAt = r.created_at;
      group.stories.push(mapped);
    }

    const groups = [...groupsMap.values()]
      .sort((a, b) => {
        if (a._sortRank !== b._sortRank) return a._sortRank - b._sortRank;
        if (a.has_unseen !== b.has_unseen) return a.has_unseen ? -1 : 1;
        return b._latestAt - a._latestAt;
      })
      .map(({ _sortRank, _latestAt, ...clean }) => clean);

    sendJson(res, 200, { groups });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/stories') {
    const me = requireAuth(ctx);
    const { fields, files } = await readMultipartForm(req, config.maxUploadBytes);
    const mediaFile = files.media;
    const check = validateMediaFile(mediaFile, { allowVideo: true });
    if (check.error) {
      throw new HttpError(400, check.error);
    }

    const captionText = sanitizeText(fields.caption_text, 200);
    const audience = fields.audience === 'close_friends' ? 'close_friends' : 'all';
    const parsedSticker = parseStorySticker(fields.sticker_json);
    const stickerJson = parsedSticker ? JSON.stringify(parsedSticker) : '';
    const music = resolveMusicFields(fields, files, config);
    fs.mkdirSync(config.uploadDir, { recursive: true });
    const filename = `story_${crypto.randomUUID()}${check.ext}`;
    fs.writeFileSync(path.join(config.uploadDir, filename), mediaFile.data);

    const mediaUrl = `/uploads/${filename}`;
    const now = Date.now();
    const expiresAt = now + 24 * 60 * 60 * 1000;
    const info = db
      .prepare(
        `INSERT INTO stories (user_id, media_url, media_type, caption_text, music_title, music_artist, music_url, music_cover, music_start, audience, sticker_json, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        me.id,
        mediaUrl,
        check.mediaType,
        captionText,
        music.musicTitle,
        music.musicArtist,
        music.musicUrl,
        music.musicCover,
        music.musicStart,
        audience,
        stickerJson,
        now,
        expiresAt
      );

    const row = toPlain(
      db.prepare('SELECT * FROM stories WHERE id = ?').get(Number(info.lastInsertRowid))
    );
    const story = row ? mapStoryRow(row) : null;
    sendJson(res, 201, { story });
    return true;
  }

  // Highlights for a user: GET /api/users/:username/highlights
  const userHighlightsMatch = pathOnly.match(/^\/api\/users\/([^/]+)\/highlights$/);
  if (userHighlightsMatch && method === 'GET') {
    const username = decodeURIComponent(userHighlightsMatch[1]);
    const target = toPlain(db.prepare('SELECT id FROM users WHERE username = ?').get(username));
    if (!target) {
      throw new HttpError(404, 'User not found');
    }

    const hRows = toPlainAll(
      db
        .prepare('SELECT * FROM highlights WHERE user_id = ? ORDER BY created_at DESC')
        .all(target.id)
    );

    if (hRows.length === 0) {
      sendJson(res, 200, { highlights: [] });
      return true;
    }

    const ids = hRows.map((h) => h.id);
    const placeholders = ids.map(() => '?').join(',');
    const itemRows = toPlainAll(
      db
        .prepare(
          `SELECT * FROM highlight_items WHERE highlight_id IN (${placeholders}) ORDER BY created_at ASC, id ASC`
        )
        .all(...ids)
    );
    const itemsByH = new Map();
    for (const item of itemRows) {
      const arr = itemsByH.get(item.highlight_id) || [];
      arr.push(item);
      itemsByH.set(item.highlight_id, arr);
    }

    const highlights = hRows.map((h) => ({
      ...h,
      items: itemsByH.get(h.id) || [],
    }));
    sendJson(res, 200, { highlights });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/highlights') {
    const me = requireAuth(ctx);
    const contentType = String(req.headers['content-type'] || '');
    let title = '';
    let itemsToSave = [];

    if (contentType.includes('multipart/form-data')) {
      const { fields, files, fileLists } = await readMultipartForm(req, config.maxUploadBytes);
      title = sanitizeText(fields.title, 30) || 'Highlights';
      const rawFiles =
        (fileLists?.media && fileLists.media.length > 0 && fileLists.media) ||
        (files.media ? [files.media] : []);

      if (rawFiles.length === 0) {
        throw new HttpError(400, 'Please select at least one photo or video for your highlight');
      }

      fs.mkdirSync(config.uploadDir, { recursive: true });
      for (const file of rawFiles.slice(0, 10)) {
        const check = validateMediaFile(file, { allowVideo: true });
        if (check.error) throw new HttpError(400, check.error);
        const filename = `hl_${crypto.randomUUID()}${check.ext}`;
        fs.writeFileSync(path.join(config.uploadDir, filename), file.data);
        itemsToSave.push({
          media_url: `/uploads/${filename}`,
          media_type: check.mediaType,
          caption_text: sanitizeText(fields.caption_text, 200),
        });
      }
    } else {
      const body = await readJsonBody(req);
      title = sanitizeText(body.title, 30) || 'Highlights';
      const storyIds = Array.isArray(body.story_ids) ? body.story_ids.map(Number).filter(Boolean) : [];
      if (storyIds.length === 0) {
        throw new HttpError(400, 'Select stories or upload media for the highlight');
      }
      const placeholders = storyIds.map(() => '?').join(',');
      const stories = toPlainAll(
        db
          .prepare(
            `SELECT media_url, media_type, caption_text FROM stories WHERE user_id = ? AND id IN (${placeholders})`
          )
          .all(me.id, ...storyIds)
      );
      if (stories.length === 0) {
        throw new HttpError(404, 'No matching stories found');
      }
      itemsToSave = stories;
    }

    const now = Date.now();
    const coverUrl = itemsToSave[0].media_url;
    const hInfo = db
      .prepare('INSERT INTO highlights (user_id, title, cover_url, created_at) VALUES (?, ?, ?, ?)')
      .run(me.id, title, coverUrl, now);
    const highlightId = Number(hInfo.lastInsertRowid);

    const insertItem = db.prepare(
      'INSERT INTO highlight_items (highlight_id, media_url, media_type, caption_text, created_at) VALUES (?, ?, ?, ?, ?)'
    );
    for (const item of itemsToSave) {
      insertItem.run(highlightId, item.media_url, item.media_type, item.caption_text || '', now);
    }

    const created = toPlain(db.prepare('SELECT * FROM highlights WHERE id = ?').get(highlightId));
    const items = toPlainAll(
      db.prepare('SELECT * FROM highlight_items WHERE highlight_id = ?').all(highlightId)
    );
    sendJson(res, 201, { highlight: { ...created, items } });
    return true;
  }

  const hlDeleteMatch = pathOnly.match(/^\/api\/highlights\/(\d+)$/);
  if (hlDeleteMatch && method === 'DELETE') {
    const me = requireAuth(ctx);
    const hlId = Number(hlDeleteMatch[1]);
    const row = toPlain(db.prepare('SELECT * FROM highlights WHERE id = ?').get(hlId));
    if (!row) throw new HttpError(404, 'Highlight not found');
    if (row.user_id !== me.id) throw new HttpError(403, 'You can only delete your own highlights');
    db.prepare('DELETE FROM highlights WHERE id = ?').run(hlId);
    sendJson(res, 200, { ok: true });
    return true;
  }

  // Story actions: /api/stories/:id[/view|viewers|reply|vote]
  const storyMatch = pathOnly.match(/^\/api\/stories\/(\d+)(?:\/(view|viewers|reply|vote))?$/);
  if (!storyMatch) return false;

  const storyId = Number(storyMatch[1]);
  const subRoute = storyMatch[2] || null;

  const story = toPlain(db.prepare('SELECT * FROM stories WHERE id = ?').get(storyId));
  if (!story) {
    throw new HttpError(404, 'Story not found');
  }

  if (!subRoute && method === 'DELETE') {
    const me = requireAuth(ctx);
    if (story.user_id !== me.id) {
      throw new HttpError(403, 'You can only delete your own story');
    }
    db.prepare('DELETE FROM stories WHERE id = ?').run(storyId);
    if (story.media_url && story.media_url.startsWith('/uploads/')) {
      fs.rmSync(path.join(config.uploadDir, path.basename(story.media_url)), { force: true });
    }
    if (story.music_url && story.music_url.startsWith('/uploads/')) {
      fs.rmSync(path.join(config.uploadDir, path.basename(story.music_url)), { force: true });
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (subRoute === 'view' && method === 'POST') {
    const me = requireAuth(ctx);
    if (me.id !== story.user_id) {
      db.prepare(
        'INSERT OR IGNORE INTO story_views (story_id, viewer_id, viewed_at) VALUES (?, ?, ?)'
      ).run(storyId, me.id, Date.now());
    }
    const countRow = db
      .prepare('SELECT COUNT(*) AS count FROM story_views WHERE story_id = ?')
      .get(storyId);
    sendJson(res, 200, { ok: true, views_count: Number(countRow?.count || 0) });
    return true;
  }

  if (subRoute === 'viewers' && method === 'GET') {
    const me = requireAuth(ctx);
    if (me.id !== story.user_id) {
      throw new HttpError(403, 'Only the story author can view the viewer list');
    }
    const viewers = toPlainAll(
      db
        .prepare(
          `SELECT u.id, u.username, u.full_name, u.avatar_url, u.is_verified, sv.viewed_at
           FROM story_views sv
           JOIN users u ON u.id = sv.viewer_id
           WHERE sv.story_id = ?
           ORDER BY sv.viewed_at DESC`
        )
        .all(storyId)
    ).map((v) => ({ ...v, is_verified: Boolean(v.is_verified) }));
    sendJson(res, 200, { viewers });
    return true;
  }

  if (subRoute === 'vote' && method === 'POST') {
    const me = requireAuth(ctx);
    const body = await readJsonBody(req);
    const optionIndex = Number(body.option_index);
    if (optionIndex !== 0 && optionIndex !== 1) {
      throw new HttpError(400, 'option_index must be 0 or 1');
    }
    db.prepare(
      `INSERT INTO story_poll_votes (story_id, user_id, option_index, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(story_id, user_id) DO UPDATE SET option_index = excluded.option_index`
    ).run(storyId, me.id, optionIndex, Date.now());
    const rows = toPlainAll(
      db.prepare('SELECT option_index FROM story_poll_votes WHERE story_id = ?').all(storyId)
    );
    const votes = [0, 0];
    for (const r of rows) {
      if (r.option_index === 0 || r.option_index === 1) votes[r.option_index] += 1;
    }
    sendJson(res, 200, { votes, my_vote: optionIndex });
    return true;
  }

  if (subRoute === 'reply' && method === 'POST') {
    const me = requireAuth(ctx);
    if (me.id === story.user_id) {
      throw new HttpError(400, 'Cannot reply to your own story');
    }
    const body = await readJsonBody(req);
    const text = sanitizeText(body.text, 500);
    if (!text) {
      throw new HttpError(400, 'Reply message cannot be empty');
    }

    const now = Date.now();
    const info = db
      .prepare(
        `INSERT INTO messages (sender_id, receiver_id, text, story_id, is_read, created_at)
         VALUES (?, ?, ?, ?, 0, ?)`
      )
      .run(me.id, story.user_id, text, storyId, now);

    sendJson(res, 201, { ok: true, message_id: Number(info.lastInsertRowid) });
    return true;
  }

  return false;
}

module.exports = { handleStoryRoutes };
