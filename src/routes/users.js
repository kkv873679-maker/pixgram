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
const {
  normalizeUsername,
  isValidUsername,
  sanitizeText,
  validateMediaFile,
} = require('../utils/validate');
const {
  requireAuth,
  createNotification,
  POST_SELECT_BASE,
  enrichPosts,
  getProfileSummary,
} = require('./helpers');

function mapFollowUserList(db, rows, viewerId) {
  const users = toPlainAll(rows);
  if (users.length === 0) return [];

  const followingSet = new Set();
  if (viewerId) {
    const ids = users.map((u) => u.id);
    const placeholders = ids.map(() => '?').join(',');
    const fRows = db
      .prepare(`SELECT following_id FROM follows WHERE follower_id = ? AND following_id IN (${placeholders})`)
      .all(viewerId, ...ids);
    for (const r of fRows) followingSet.add(r.following_id);
  }

  return users.map((u) => ({
    id: u.id,
    username: u.username,
    full_name: u.full_name,
    avatar_url: u.avatar_url,
    is_verified: Boolean(u.is_verified),
    is_following: followingSet.has(u.id),
    is_self: viewerId === u.id,
  }));
}

async function handleUserRoutes(ctx) {
  const { req, res, db, config, pathOnly, method, query, user } = ctx;

  if (method === 'GET' && pathOnly === '/api/users/suggested') {
    const limit = Math.min(Math.max(Number(query.get('limit') || 6), 1), 20);
    const viewerId = user?.id || 0;
    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.avatar_url, u.is_verified,
                (SELECT COUNT(*) FROM follows f2 WHERE f2.following_id = u.id) AS followers_count
         FROM users u
         WHERE u.id != ?
           AND NOT EXISTS (
             SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = u.id
           )
         ORDER BY followers_count DESC, u.created_at DESC
         LIMIT ?`
      )
      .all(viewerId, viewerId, limit);

    sendJson(res, 200, { users: mapFollowUserList(db, rows, viewerId) });
    return true;
  }

  if (method === 'GET' && pathOnly === '/api/users/search') {
    const q = String(query.get('q') || '').trim().toLowerCase();
    const limit = Math.min(Math.max(Number(query.get('limit') || 20), 1), 50);
    const viewerId = user?.id || 0;

    let rows;
    if (!q) {
      rows = db
        .prepare(
          `SELECT id, username, full_name, avatar_url, is_verified
           FROM users
           ORDER BY created_at DESC
           LIMIT ?`
        )
        .all(limit);
    } else {
      const pattern = `%${q}%`;
      rows = db
        .prepare(
          `SELECT id, username, full_name, avatar_url, is_verified
           FROM users
           WHERE LOWER(username) LIKE ? OR LOWER(full_name) LIKE ?
           ORDER BY (LOWER(username) = ?) DESC, (LOWER(username) LIKE ?) DESC, created_at DESC
           LIMIT ?`
        )
        .all(pattern, pattern, q, `${q}%`, limit);
    }

    sendJson(res, 200, { users: mapFollowUserList(db, rows, viewerId) });
    return true;
  }

  if (method === 'PUT' && pathOnly === '/api/users/me') {
    const me = requireAuth(ctx);
    const contentType = String(req.headers['content-type'] || '');

    let fields = {};
    let avatarFile = null;

    if (contentType.includes('multipart/form-data')) {
      const parsed = await readMultipartForm(req, config.maxUploadBytes);
      fields = parsed.fields;
      avatarFile = parsed.files.avatar || null;
    } else {
      fields = await readJsonBody(req);
    }

    const nextUsername =
      fields.username !== undefined ? normalizeUsername(fields.username) : me.username;
    const nextFullName =
      fields.full_name !== undefined ? sanitizeText(fields.full_name, 60) : me.full_name;
    const nextBio = fields.bio !== undefined ? sanitizeText(fields.bio, 180) : me.bio;
    const nextWebsite =
      fields.website !== undefined ? sanitizeText(fields.website, 120) : me.website;
    const nextIsPrivate =
      fields.is_private !== undefined
        ? fields.is_private === true || fields.is_private === 'true' || fields.is_private === 1 || fields.is_private === '1'
          ? 1
          : 0
        : Number(me.is_private || 0);

    if (!isValidUsername(nextUsername)) {
      throw new HttpError(400, 'Username must be 3-30 characters (letters, numbers, underscores, or single dots).');
    }

    if (nextUsername.toLowerCase() !== me.username.toLowerCase()) {
      const taken = db
        .prepare('SELECT id FROM users WHERE username = ? AND id != ?')
        .get(nextUsername, me.id);
      if (taken) {
        throw new HttpError(409, 'That username is already taken.');
      }
    }

    let nextAvatarUrl = me.avatar_url;
    if (avatarFile && avatarFile.data && avatarFile.data.length > 0) {
      const check = validateMediaFile(avatarFile, { allowVideo: false });
      if (check.error) {
        throw new HttpError(400, check.error);
      }
      fs.mkdirSync(config.uploadDir, { recursive: true });
      const filename = `avatar_${crypto.randomUUID()}${check.ext}`;
      fs.writeFileSync(path.join(config.uploadDir, filename), avatarFile.data);

      // Remove old custom uploaded avatar if present
      if (me.avatar_url && me.avatar_url.startsWith('/uploads/')) {
        const oldFile = path.join(config.uploadDir, path.basename(me.avatar_url));
        fs.rmSync(oldFile, { force: true });
      }
      nextAvatarUrl = `/uploads/${filename}`;
    }

    db.prepare(
      `UPDATE users
       SET username = ?, full_name = ?, bio = ?, website = ?, avatar_url = ?, is_private = ?
       WHERE id = ?`
    ).run(nextUsername, nextFullName, nextBio, nextWebsite, nextAvatarUrl, nextIsPrivate, me.id);

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(me.id);
    sendJson(res, 200, { user: getProfileSummary(db, updated, me.id) });
    return true;
  }

  // Follow requests: POST /api/users/follow-requests/:username/accept or DELETE /api/users/follow-requests/:username
  const reqMatch = pathOnly.match(/^\/api\/users\/follow-requests\/([^/]+)(?:\/(accept))?$/);
  if (reqMatch) {
    const me = requireAuth(ctx);
    const requesterUsername = decodeURIComponent(reqMatch[1]);
    const isAccept = reqMatch[2] === 'accept';
    const requester = toPlain(
      db.prepare('SELECT id FROM users WHERE username = ?').get(requesterUsername)
    );
    if (!requester) throw new HttpError(404, 'User not found');

    if (isAccept && method === 'POST') {
      const existing = db
        .prepare('SELECT 1 FROM follow_requests WHERE requester_id = ? AND target_id = ?')
        .get(requester.id, me.id);
      if (existing) {
        db.prepare('DELETE FROM follow_requests WHERE requester_id = ? AND target_id = ?').run(
          requester.id,
          me.id
        );
        db.prepare(
          'INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)'
        ).run(requester.id, me.id, Date.now());
        createNotification(db, { recipientId: me.id, actorId: requester.id, type: 'follow' });
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (!isAccept && method === 'DELETE') {
      db.prepare('DELETE FROM follow_requests WHERE requester_id = ? AND target_id = ?').run(
        requester.id,
        me.id
      );
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  // Match /api/users/:username[/action]
  const match = pathOnly.match(/^\/api\/users\/([^/]+)(?:\/(posts|saved|followers|following|follow))?$/);
  if (!match) return false;

  const targetUsername = decodeURIComponent(match[1]);
  const subRoute = match[2] || null;
  const targetUser = toPlain(
    db.prepare('SELECT * FROM users WHERE username = ?').get(targetUsername)
  );
  if (!targetUser) {
    throw new HttpError(404, 'User not found');
  }

  if (!subRoute && method === 'GET') {
    const profile = getProfileSummary(db, targetUser, user?.id || 0);
    if (!profile.can_view_posts) {
      sendJson(res, 200, { user: profile, posts: [] });
      return true;
    }
    const postRows = db
      .prepare(`${POST_SELECT_BASE} WHERE p.user_id = ? ORDER BY p.created_at DESC`)
      .all(targetUser.id);
    const posts = enrichPosts(db, postRows, user?.id || 0);
    sendJson(res, 200, { user: profile, posts });
    return true;
  }

  if (subRoute === 'posts' && method === 'GET') {
    const profile = getProfileSummary(db, targetUser, user?.id || 0);
    if (!profile.can_view_posts) {
      sendJson(res, 200, { posts: [] });
      return true;
    }
    const mediaType = query.get('type');
    let postRows;
    if (mediaType === 'video') {
      postRows = db
        .prepare(`${POST_SELECT_BASE} WHERE p.user_id = ? AND p.media_type = 'video' ORDER BY p.created_at DESC`)
        .all(targetUser.id);
    } else {
      postRows = db
        .prepare(`${POST_SELECT_BASE} WHERE p.user_id = ? ORDER BY p.created_at DESC`)
        .all(targetUser.id);
    }
    sendJson(res, 200, { posts: enrichPosts(db, postRows, user?.id || 0) });
    return true;
  }

  if (subRoute === 'saved' && method === 'GET') {
    const me = requireAuth(ctx);
    if (me.id !== targetUser.id) {
      throw new HttpError(403, 'You can only view your own saved posts');
    }
    const postRows = db
      .prepare(
        `${POST_SELECT_BASE}
         JOIN saves s ON s.post_id = p.id
         WHERE s.user_id = ?
         ORDER BY s.created_at DESC`
      )
      .all(me.id);
    sendJson(res, 200, { posts: enrichPosts(db, postRows, me.id) });
    return true;
  }

  if (subRoute === 'followers' && method === 'GET') {
    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.avatar_url, u.is_verified
         FROM follows f
         JOIN users u ON u.id = f.follower_id
         WHERE f.following_id = ?
         ORDER BY f.created_at DESC`
      )
      .all(targetUser.id);
    sendJson(res, 200, { users: mapFollowUserList(db, rows, user?.id || 0) });
    return true;
  }

  if (subRoute === 'following' && method === 'GET') {
    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.avatar_url, u.is_verified
         FROM follows f
         JOIN users u ON u.id = f.following_id
         WHERE f.follower_id = ?
         ORDER BY f.created_at DESC`
      )
      .all(targetUser.id);
    sendJson(res, 200, { users: mapFollowUserList(db, rows, user?.id || 0) });
    return true;
  }

  if (subRoute === 'follow' && (method === 'POST' || method === 'DELETE')) {
    const me = requireAuth(ctx);
    if (me.id === targetUser.id) {
      throw new HttpError(400, 'You cannot follow yourself');
    }

    if (method === 'POST') {
      const alreadyFollowing = db
        .prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?')
        .get(me.id, targetUser.id);
      if (!alreadyFollowing) {
        if (targetUser.is_private) {
          db.prepare(
            'INSERT OR IGNORE INTO follow_requests (requester_id, target_id, created_at) VALUES (?, ?, ?)'
          ).run(me.id, targetUser.id, Date.now());
        } else {
          db.prepare(
            'INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)'
          ).run(me.id, targetUser.id, Date.now());
          createNotification(db, {
            recipientId: targetUser.id,
            actorId: me.id,
            type: 'follow',
          });
        }
      }
    } else {
      db.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?').run(
        me.id,
        targetUser.id
      );
      db.prepare('DELETE FROM follow_requests WHERE requester_id = ? AND target_id = ?').run(
        me.id,
        targetUser.id
      );
    }

    const updatedProfile = getProfileSummary(db, targetUser, me.id);
    sendJson(res, 200, {
      is_following: updatedProfile.is_following,
      has_pending_request: updatedProfile.has_pending_request,
      followers_count: updatedProfile.followers_count,
    });
    return true;
  }

  return false;
}

module.exports = { handleUserRoutes };
