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
const { resolveMusicFields } = require('./music');
const {
  requireAuth,
  createNotification,
  parseTaggedUsers,
  POST_SELECT_BASE,
  enrichPosts,
} = require('./helpers');
const { scheduleVaultSync } = require('../utils/vault');

async function handlePostRoutes(ctx) {
  const { req, res, db, config, pathOnly, method, query, user } = ctx;

  if (method === 'GET' && pathOnly === '/api/posts') {
    const mode = query.get('mode') || 'all';
    const q = String(query.get('q') || '').trim().toLowerCase();
    const limit = Math.min(Math.max(Number(query.get('limit') || 30), 1), 60);
    const offset = Math.max(Number(query.get('offset') || 0), 0);
    const viewerId = user?.id || 0;
    const visibility =
      `p.is_archived = 0 AND (u.is_private = 0 OR p.user_id = ? OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = p.user_id))
       AND NOT EXISTS (SELECT 1 FROM blocked_users b WHERE (b.user_id = ? AND b.blocked_id = p.user_id) OR (b.user_id = p.user_id AND b.blocked_id = ?))`;

    let rows;
    if (q) {
      const pattern = `%${q}%`;
      rows = db
        .prepare(
          `${POST_SELECT_BASE}
           WHERE ${visibility}
             AND (LOWER(p.caption) LIKE ? OR LOWER(p.location) LIKE ? OR LOWER(u.username) LIKE ? OR LOWER(p.music_title) LIKE ?)
           ORDER BY p.created_at DESC
           LIMIT ? OFFSET ?`
        )
        .all(viewerId, viewerId, viewerId, viewerId, pattern, pattern, pattern, pattern, limit, offset);
    } else if (mode === 'following' && viewerId) {
      rows = db
        .prepare(
          `${POST_SELECT_BASE}
           WHERE p.is_archived = 0
             AND (p.user_id = ? OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = p.user_id))
             AND NOT EXISTS (SELECT 1 FROM blocked_users b WHERE (b.user_id = ? AND b.blocked_id = p.user_id) OR (b.user_id = p.user_id AND b.blocked_id = ?))
           ORDER BY p.created_at DESC
           LIMIT ? OFFSET ?`
        )
        .all(viewerId, viewerId, viewerId, viewerId, limit, offset);
    } else if (mode === 'reels') {
      rows = db
        .prepare(
          `${POST_SELECT_BASE}
           WHERE p.media_type = 'video' AND ${visibility}
           ORDER BY p.created_at DESC
           LIMIT ? OFFSET ?`
        )
        .all(viewerId, viewerId, viewerId, viewerId, limit, offset);
    } else {
      rows = db
        .prepare(
          `${POST_SELECT_BASE}
           WHERE ${visibility}
           ORDER BY p.created_at DESC
           LIMIT ? OFFSET ?`
        )
        .all(viewerId, viewerId, viewerId, viewerId, limit, offset);
    }

    sendJson(res, 200, { posts: enrichPosts(db, rows, viewerId) });
    return true;
  }

  if (method === 'GET' && pathOnly === '/api/posts/archive') {
    const me = requireAuth(ctx);
    const rows = db
      .prepare(`${POST_SELECT_BASE} WHERE p.user_id = ? AND p.is_archived = 1 ORDER BY p.created_at DESC`)
      .all(me.id);
    sendJson(res, 200, { posts: enrichPosts(db, rows, me.id) });
    return true;
  }

  if (method === 'GET' && pathOnly === '/api/posts/audio') {
    const musicUrl = String(query.get('url') || '').trim();
    const musicTitle = String(query.get('title') || '').trim().toLowerCase();
    const viewerId = user?.id || 0;
    if (!musicUrl && !musicTitle) {
      throw new HttpError(400, 'Audio url or title is required');
    }
    const visibility =
      `p.is_archived = 0 AND (u.is_private = 0 OR p.user_id = ? OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = p.user_id))`;
    const rows = musicUrl
      ? db
          .prepare(`${POST_SELECT_BASE} WHERE p.music_url = ? AND ${visibility} ORDER BY p.created_at DESC LIMIT 60`)
          .all(musicUrl, viewerId, viewerId)
      : db
          .prepare(`${POST_SELECT_BASE} WHERE LOWER(p.music_title) = ? AND ${visibility} ORDER BY p.created_at DESC LIMIT 60`)
          .all(musicTitle, viewerId, viewerId);
    sendJson(res, 200, { posts: enrichPosts(db, rows, viewerId) });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/posts') {
    const me = requireAuth(ctx);
    const { fields, files, fileLists } = await readMultipartForm(req, config.maxUploadBytes);
    const rawFiles =
      (fileLists?.media && fileLists.media.length > 0 && fileLists.media) ||
      (files.media ? [files.media] : []);

    if (rawFiles.length === 0) {
      throw new HttpError(400, 'At least one media file is required');
    }
    if (rawFiles.length > 10) {
      throw new HttpError(400, 'Maximum 10 media items per carousel post');
    }

    const validated = [];
    for (const file of rawFiles) {
      const check = validateMediaFile(file, { allowVideo: true });
      if (check.error) {
        throw new HttpError(400, check.error);
      }
      validated.push({ file, ...check });
    }

    const caption = sanitizeText(fields.caption, 2200);
    const location = sanitizeText(fields.location, 100);
    const taggedUsers = parseTaggedUsers(fields.tagged_users);
    const commentsDisabled = fields.comments_disabled === 'true' || fields.comments_disabled === '1' ? 1 : 0;
    const hideLikes = fields.hide_likes === 'true' || fields.hide_likes === '1' ? 1 : 0;
    const music = resolveMusicFields(fields, files, config);

    fs.mkdirSync(config.uploadDir, { recursive: true });
    const savedItems = [];
    for (const item of validated) {
      const filename = `post_${crypto.randomUUID()}${item.ext}`;
      fs.writeFileSync(path.join(config.uploadDir, filename), item.file.data);
      savedItems.push({
        mediaUrl: `/uploads/${filename}`,
        mediaType: item.mediaType,
      });
    }

    const now = Date.now();
    const info = db
      .prepare(
        `INSERT INTO posts (user_id, media_url, media_type, caption, location, music_title, music_artist, music_url, music_cover, music_start, comments_disabled, hide_likes, tagged_users, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        me.id,
        savedItems[0].mediaUrl,
        savedItems[0].mediaType,
        caption,
        location,
        music.musicTitle,
        music.musicArtist,
        music.musicUrl,
        music.musicCover,
        music.musicStart,
        commentsDisabled,
        hideLikes,
        JSON.stringify(taggedUsers),
        now
      );

    const postId = Number(info.lastInsertRowid);
    const insertMedia = db.prepare(
      'INSERT INTO post_media (post_id, media_url, media_type, position) VALUES (?, ?, ?, ?)'
    );
    savedItems.forEach((item, idx) => {
      insertMedia.run(postId, item.mediaUrl, item.mediaType, idx);
    });

    const createdRow = db.prepare(`${POST_SELECT_BASE} WHERE p.id = ?`).get(postId);
    const [post] = enrichPosts(db, [createdRow], me.id);
    scheduleVaultSync(db, config);

    sendJson(res, 201, { post });
    return true;
  }

  // Comment like/pin: POST/DELETE /api/comments/:commentId/(like|pin)
  const commentActionMatch = pathOnly.match(/^\/api\/comments\/(\d+)\/(like|pin)$/);
  if (commentActionMatch) {
    const me = requireAuth(ctx);
    const commentId = Number(commentActionMatch[1]);
    const action = commentActionMatch[2];
    const commentRow = toPlain(
      db
        .prepare(
          `SELECT c.id, c.user_id, c.post_id, p.user_id AS post_owner_id
           FROM comments c
           JOIN posts p ON p.id = c.post_id
           WHERE c.id = ?`
        )
        .get(commentId)
    );
    if (!commentRow) throw new HttpError(404, 'Comment not found');

    if (action === 'like' && (method === 'POST' || method === 'DELETE')) {
      if (method === 'POST') {
        db.prepare('INSERT OR IGNORE INTO comment_likes (user_id, comment_id, created_at) VALUES (?, ?, ?)').run(
          me.id,
          commentId,
          Date.now()
        );
      } else {
        db.prepare('DELETE FROM comment_likes WHERE user_id = ? AND comment_id = ?').run(me.id, commentId);
      }
      const cnt = db.prepare('SELECT COUNT(*) AS count FROM comment_likes WHERE comment_id = ?').get(commentId);
      sendJson(res, 200, { is_liked: method === 'POST', likes_count: Number(cnt?.count || 0) });
      return true;
    }

    if (action === 'pin' && (method === 'POST' || method === 'DELETE')) {
      if (commentRow.post_owner_id !== me.id) {
        throw new HttpError(403, 'Only post owner can pin comments');
      }
      if (method === 'POST') {
        db.prepare('UPDATE comments SET is_pinned = 0 WHERE post_id = ?').run(commentRow.post_id);
        db.prepare('UPDATE comments SET is_pinned = 1 WHERE id = ?').run(commentId);
      } else {
        db.prepare('UPDATE comments SET is_pinned = 0 WHERE id = ?').run(commentId);
      }
      sendJson(res, 200, { is_pinned: method === 'POST' });
      return true;
    }
  }

  // Delete comment: DELETE /api/comments/:commentId
  const commentDeleteMatch = pathOnly.match(/^\/api\/comments\/(\d+)$/);
  if (commentDeleteMatch && method === 'DELETE') {
    const me = requireAuth(ctx);
    const commentId = Number(commentDeleteMatch[1]);
    const commentRow = toPlain(
      db
        .prepare(
          `SELECT c.id, c.user_id, c.post_id, p.user_id AS post_owner_id
           FROM comments c
           JOIN posts p ON p.id = c.post_id
           WHERE c.id = ?`
        )
        .get(commentId)
    );

    if (!commentRow) {
      throw new HttpError(404, 'Comment not found');
    }
    if (commentRow.user_id !== me.id && commentRow.post_owner_id !== me.id) {
      throw new HttpError(403, 'You cannot delete this comment');
    }

    db.prepare('DELETE FROM comments WHERE id = ?').run(commentId);
    const countRow = db
      .prepare('SELECT COUNT(*) AS count FROM comments WHERE post_id = ?')
      .get(commentRow.post_id);
    sendJson(res, 200, { ok: true, comments_count: Number(countRow?.count || 0) });
    return true;
  }

  // Match /api/posts/:id[/action]
  const match = pathOnly.match(/^\/api\/posts\/(\d+)(?:\/(like|save|comments|view))?$/);
  if (!match) return false;

  const postId = Number(match[1]);
  const subRoute = match[2] || null;

  const postRow = toPlain(db.prepare(`${POST_SELECT_BASE} WHERE p.id = ?`).get(postId));
  if (!postRow) {
    throw new HttpError(404, 'Post not found');
  }

  if (!subRoute && method === 'GET') {
    const [post] = enrichPosts(db, [postRow], user?.id || 0);
    const comments = toPlainAll(
      db
        .prepare(
          `SELECT c.id, c.post_id, c.user_id, c.text, c.created_at, u.username, u.full_name, u.avatar_url, u.is_verified
           FROM comments c
           JOIN users u ON u.id = c.user_id
           WHERE c.post_id = ?
           ORDER BY c.created_at ASC`
        )
        .all(postId)
    ).map((c) => ({ ...c, is_verified: Boolean(c.is_verified) }));

    sendJson(res, 200, { post, comments });
    return true;
  }

  if (!subRoute && method === 'PUT') {
    const me = requireAuth(ctx);
    if (postRow.user_id !== me.id) {
      throw new HttpError(403, 'You can only edit your own posts');
    }
    const body = await readJsonBody(req);
    const caption = body.caption !== undefined ? sanitizeText(body.caption, 2200) : postRow.caption;
    const location = body.location !== undefined ? sanitizeText(body.location, 100) : postRow.location;
    const isPinned = body.is_pinned !== undefined ? (body.is_pinned ? 1 : 0) : Number(postRow.is_pinned || 0);
    const isArchived = body.is_archived !== undefined ? (body.is_archived ? 1 : 0) : Number(postRow.is_archived || 0);
    const commentsDisabled =
      body.comments_disabled !== undefined ? (body.comments_disabled ? 1 : 0) : Number(postRow.comments_disabled || 0);
    const hideLikes = body.hide_likes !== undefined ? (body.hide_likes ? 1 : 0) : Number(postRow.hide_likes || 0);
    const taggedUsersJson =
      body.tagged_users !== undefined ? JSON.stringify(parseTaggedUsers(body.tagged_users)) : postRow.tagged_users || '[]';

    if (isPinned === 1 && !postRow.is_pinned) {
      const pinned = db
        .prepare('SELECT id FROM posts WHERE user_id = ? AND is_pinned = 1 ORDER BY created_at ASC')
        .all(me.id);
      if (pinned.length >= 3) {
        db.prepare('UPDATE posts SET is_pinned = 0 WHERE id = ?').run(pinned[0].id);
      }
    }

    let { music_title: musicTitle, music_artist: musicArtist, music_url: musicUrl, music_cover: musicCover, music_start: musicStart } = postRow;
    if (body.music !== undefined) {
      const prevUrl = postRow.music_url;
      if (body.music === null) {
        musicTitle = '';
        musicArtist = '';
        musicUrl = '';
        musicCover = '';
        musicStart = 0;
      } else if (typeof body.music === 'object') {
        const resolved = resolveMusicFields(
          {
            music_url: body.music.url,
            music_title: body.music.title,
            music_artist: body.music.artist,
            music_cover: body.music.cover,
            music_start: body.music.start,
          },
          null,
          config
        );
        musicTitle = resolved.musicTitle;
        musicArtist = resolved.musicArtist;
        musicUrl = resolved.musicUrl;
        musicCover = resolved.musicCover;
        musicStart = resolved.musicStart;
      }
      if (prevUrl && prevUrl !== musicUrl && prevUrl.startsWith('/uploads/')) {
        fs.rmSync(path.join(config.uploadDir, path.basename(prevUrl)), { force: true });
      }
    }
    db.prepare(
      `UPDATE posts
       SET caption = ?, location = ?, music_title = ?, music_artist = ?, music_url = ?, music_cover = ?, music_start = ?,
           is_pinned = ?, is_archived = ?, comments_disabled = ?, hide_likes = ?, tagged_users = ?
       WHERE id = ?`
    ).run(
      caption,
      location,
      musicTitle,
      musicArtist,
      musicUrl,
      musicCover,
      musicStart,
      isPinned,
      isArchived,
      commentsDisabled,
      hideLikes,
      taggedUsersJson,
      postId
    );
    const updatedRow = db.prepare(`${POST_SELECT_BASE} WHERE p.id = ?`).get(postId);
    const [post] = enrichPosts(db, [updatedRow], me.id);
    sendJson(res, 200, { post });
    return true;
  }

  if (!subRoute && method === 'DELETE') {
    const me = requireAuth(ctx);
    if (postRow.user_id !== me.id) {
      throw new HttpError(403, 'You can only delete your own posts');
    }
    const mediaItems = toPlainAll(
      db.prepare('SELECT media_url FROM post_media WHERE post_id = ?').all(postId)
    );
    const urlsToRemove = new Set([
      postRow.media_url,
      postRow.music_url,
      ...mediaItems.map((m) => m.media_url),
    ]);
    db.prepare('DELETE FROM posts WHERE id = ?').run(postId);
    for (const url of urlsToRemove) {
      if (url && url.startsWith('/uploads/')) {
        const filePath = path.join(config.uploadDir, path.basename(url));
        fs.rmSync(filePath, { force: true });
      }
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (subRoute === 'like' && (method === 'POST' || method === 'DELETE')) {
    const me = requireAuth(ctx);
    if (method === 'POST') {
      db.prepare('INSERT OR IGNORE INTO likes (user_id, post_id, created_at) VALUES (?, ?, ?)').run(
        me.id,
        postId,
        Date.now()
      );
      createNotification(db, {
        recipientId: postRow.user_id,
        actorId: me.id,
        type: 'like',
        postId,
      });
    } else {
      db.prepare('DELETE FROM likes WHERE user_id = ? AND post_id = ?').run(me.id, postId);
    }

    const countRow = db.prepare('SELECT COUNT(*) AS count FROM likes WHERE post_id = ?').get(postId);
    sendJson(res, 200, {
      is_liked: method === 'POST',
      likes_count: Number(countRow?.count || 0),
    });
    return true;
  }

  if (subRoute === 'view' && method === 'POST') {
    db.prepare('UPDATE posts SET views_count = views_count + 1 WHERE id = ?').run(postId);
    const vRow = db.prepare('SELECT views_count FROM posts WHERE id = ?').get(postId);
    sendJson(res, 200, { views_count: Number(vRow?.views_count || 0) });
    return true;
  }

  if (subRoute === 'save' && (method === 'POST' || method === 'DELETE')) {
    const me = requireAuth(ctx);
    if (method === 'POST') {
      let collectionId = null;
      try {
        const body = await readJsonBody(req);
        if (body && body.collection_id) {
          const ownCol = db
            .prepare('SELECT id FROM saved_collections WHERE id = ? AND user_id = ?')
            .get(Number(body.collection_id), me.id);
          if (ownCol) collectionId = ownCol.id;
        }
      } catch {
        // empty JSON body allowed
      }
      db.prepare(
        `INSERT INTO saves (user_id, post_id, collection_id, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, post_id) DO UPDATE SET collection_id = COALESCE(excluded.collection_id, saves.collection_id)`
      ).run(me.id, postId, collectionId, Date.now());
    } else {
      db.prepare('DELETE FROM saves WHERE user_id = ? AND post_id = ?').run(me.id, postId);
    }
    sendJson(res, 200, { is_saved: method === 'POST' });
    return true;
  }

  if (subRoute === 'comments' && method === 'GET') {
    const viewerId = user?.id || 0;
    const rows = toPlainAll(
      db
        .prepare(
          `SELECT c.id, c.post_id, c.user_id, c.parent_id, c.is_pinned, c.text, c.created_at,
                  u.username, u.full_name, u.avatar_url, u.is_verified,
                  (SELECT COUNT(*) FROM comment_likes cl WHERE cl.comment_id = c.id) AS likes_count
           FROM comments c
           JOIN users u ON u.id = c.user_id
           WHERE c.post_id = ?
           ORDER BY c.is_pinned DESC, c.created_at ASC`
        )
        .all(postId)
    );
    const likedSet = new Set();
    if (viewerId && rows.length > 0) {
      const ids = rows.map((r) => r.id);
      const ph = ids.map(() => '?').join(',');
      const clRows = db
        .prepare(`SELECT comment_id FROM comment_likes WHERE user_id = ? AND comment_id IN (${ph})`)
        .all(viewerId, ...ids);
      for (const r of clRows) likedSet.add(r.comment_id);
    }
    const comments = rows.map((c) => ({
      ...c,
      is_verified: Boolean(c.is_verified),
      is_pinned: Boolean(c.is_pinned),
      likes_count: Number(c.likes_count || 0),
      is_liked: likedSet.has(c.id),
    }));

    sendJson(res, 200, { comments });
    return true;
  }

  if (subRoute === 'comments' && method === 'POST') {
    const me = requireAuth(ctx);
    if (postRow.comments_disabled) {
      throw new HttpError(403, 'Comments are turned off for this post');
    }
    const body = await readJsonBody(req);
    const text = sanitizeText(body.text, 500);
    if (!text) {
      throw new HttpError(400, 'Comment cannot be empty');
    }
    let parentId = null;
    if (body.parent_id) {
      const parentRow = db
        .prepare('SELECT id, user_id FROM comments WHERE id = ? AND post_id = ?')
        .get(Number(body.parent_id), postId);
      if (parentRow) parentId = parentRow.id;
    }

    const now = Date.now();
    const info = db
      .prepare('INSERT INTO comments (post_id, user_id, parent_id, is_pinned, text, created_at) VALUES (?, ?, ?, 0, ?, ?)')
      .run(postId, me.id, parentId, text, now);

    createNotification(db, {
      recipientId: postRow.user_id,
      actorId: me.id,
      type: 'comment',
      postId,
      commentText: text.slice(0, 120),
    });

    const created = toPlain(
      db
        .prepare(
          `SELECT c.id, c.post_id, c.user_id, c.parent_id, c.is_pinned, c.text, c.created_at,
                  u.username, u.full_name, u.avatar_url, u.is_verified
           FROM comments c
           JOIN users u ON u.id = c.user_id
           WHERE c.id = ?`
        )
        .get(Number(info.lastInsertRowid))
    );
    const countRow = db
      .prepare('SELECT COUNT(*) AS count FROM comments WHERE post_id = ?')
      .get(postId);

    sendJson(res, 201, {
      comment: {
        ...created,
        is_verified: Boolean(created.is_verified),
        is_pinned: false,
        likes_count: 0,
        is_liked: false,
      },
      comments_count: Number(countRow?.count || 0),
    });
    return true;
  }

  return false;
}

module.exports = { handlePostRoutes };
