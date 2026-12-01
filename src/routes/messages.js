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

function formatMessageRow(m) {
  const obj = {
    id: m.id,
    sender_id: m.sender_id,
    receiver_id: m.receiver_id,
    text: m.text,
    post_id: m.post_id,
    story_id: m.story_id || null,
    media_url: m.media_url || '',
    media_type: m.media_type || '',
    is_liked: Boolean(m.is_liked),
    is_vanish: Boolean(m.is_vanish),
    is_read: Boolean(m.is_read),
    created_at: m.created_at,
  };

  if (m.post_id && m.post_media_url) {
    obj.shared_post = {
      id: m.post_id,
      media_url: m.post_media_url,
      media_type: m.post_media_type,
      caption: m.post_caption || '',
      author_username: m.post_author_username || '',
      author_avatar_url: m.post_author_avatar_url || '',
    };
  }

  if (m.story_id && m.story_media_url) {
    obj.shared_story = {
      id: m.story_id,
      media_url: m.story_media_url,
      media_type: m.story_media_type,
      author_username: m.story_author_username || '',
    };
  }

  return obj;
}

const MESSAGE_SELECT = `
  SELECT m.id, m.sender_id, m.receiver_id, m.text, m.post_id, m.story_id, m.media_url, m.media_type, m.is_liked, m.is_vanish, m.is_read, m.created_at,
         p.media_url AS post_media_url, p.media_type AS post_media_type, p.caption AS post_caption,
         pu.username AS post_author_username, pu.avatar_url AS post_author_avatar_url,
         s.media_url AS story_media_url, s.media_type AS story_media_type,
         su.username AS story_author_username
  FROM messages m
  LEFT JOIN posts p ON p.id = m.post_id
  LEFT JOIN users pu ON pu.id = p.user_id
  LEFT JOIN stories s ON s.id = m.story_id
  LEFT JOIN users su ON su.id = s.user_id
`;

async function handleMessageRoutes(ctx) {
  const { req, res, db, config, pathOnly, method } = ctx;

  // Notes endpoints
  if (pathOnly === '/api/messages/notes') {
    const me = requireAuth(ctx);

    if (method === 'GET') {
      const now = Date.now();
      const rows = toPlainAll(
        db
          .prepare(
            `SELECT n.user_id, n.text, n.created_at, n.expires_at,
                    u.username, u.full_name, u.avatar_url, u.is_verified
             FROM notes n
             JOIN users u ON u.id = n.user_id
             WHERE n.expires_at > ?
               AND (
                 n.user_id = ?
                 OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = n.user_id)
                 OR u.id IN (SELECT id FROM users ORDER BY created_at ASC LIMIT 5)
               )
             ORDER BY (n.user_id = ?) DESC, n.created_at DESC`
          )
          .all(now, me.id, me.id, me.id)
      ).map((r) => ({
        ...r,
        is_verified: Boolean(r.is_verified),
        is_self: r.user_id === me.id,
      }));
      sendJson(res, 200, { notes: rows });
      return true;
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const text = sanitizeText(body.text, 60);
      if (!text) {
        throw new HttpError(400, 'Note cannot be empty');
      }
      const now = Date.now();
      const expiresAt = now + 24 * 60 * 60 * 1000;
      db.prepare(
        `INSERT INTO notes (user_id, text, created_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET text = excluded.text, created_at = excluded.created_at, expires_at = excluded.expires_at`
      ).run(me.id, text, now, expiresAt);
      sendJson(res, 201, { ok: true, text });
      return true;
    }

    if (method === 'DELETE') {
      db.prepare('DELETE FROM notes WHERE user_id = ?').run(me.id);
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  // React to a DM message: POST/DELETE /api/messages/:id/react
  const reactMatch = pathOnly.match(/^\/api\/messages\/(\d+)\/react$/);
  if (reactMatch && (method === 'POST' || method === 'DELETE')) {
    const me = requireAuth(ctx);
    const msgId = Number(reactMatch[1]);
    const msg = toPlain(db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId));
    if (!msg) throw new HttpError(404, 'Message not found');
    if (msg.sender_id !== me.id && msg.receiver_id !== me.id) {
      throw new HttpError(403, 'Not authorized to react to this message');
    }
    const likedVal = method === 'POST' ? 1 : 0;
    db.prepare('UPDATE messages SET is_liked = ? WHERE id = ?').run(likedVal, msgId);
    sendJson(res, 200, { is_liked: Boolean(likedVal) });
    return true;
  }

  if (method === 'GET' && pathOnly === '/api/messages/threads') {
    const me = requireAuth(ctx);

    const allRows = toPlainAll(
      db
        .prepare(
          `SELECT m.*,
                  CASE WHEN m.sender_id = ? THEN m.receiver_id ELSE m.sender_id END AS peer_id
           FROM messages m
           WHERE m.sender_id = ? OR m.receiver_id = ?
           ORDER BY m.created_at DESC, m.id DESC`
        )
        .all(me.id, me.id, me.id)
    );

    const latestByPeer = new Map();
    const unreadByPeer = new Map();

    for (const row of allRows) {
      if (!latestByPeer.has(row.peer_id)) {
        latestByPeer.set(row.peer_id, row);
      }
      if (row.receiver_id === me.id && row.is_read === 0) {
        unreadByPeer.set(row.peer_id, (unreadByPeer.get(row.peer_id) || 0) + 1);
      }
    }

    const peerIds = [...latestByPeer.keys()];
    if (peerIds.length === 0) {
      sendJson(res, 200, { threads: [] });
      return true;
    }

    const placeholders = peerIds.map(() => '?').join(',');
    const peerRows = toPlainAll(
      db
        .prepare(
          `SELECT id, username, full_name, avatar_url, is_verified
           FROM users
           WHERE id IN (${placeholders})`
        )
        .all(...peerIds)
    );
    const peerMap = new Map(peerRows.map((u) => [u.id, u]));

    const threads = [];
    for (const peerId of peerIds) {
      const peer = peerMap.get(peerId);
      const last = latestByPeer.get(peerId);
      if (!peer || !last) continue;
      threads.push({
        peer: {
          id: peer.id,
          username: peer.username,
          full_name: peer.full_name,
          avatar_url: peer.avatar_url,
          is_verified: Boolean(peer.is_verified),
        },
        last_message: {
          id: last.id,
          sender_id: last.sender_id,
          text: last.text,
          post_id: last.post_id,
          story_id: last.story_id,
          media_type: last.media_type,
          created_at: last.created_at,
          is_read: Boolean(last.is_read),
        },
        unread_count: unreadByPeer.get(peerId) || 0,
      });
    }

    sendJson(res, 200, { threads });
    return true;
  }

  const match = pathOnly.match(/^\/api\/messages\/with\/([^/]+)(?:\/(typing|vanish))?$/);
  if (!match) return false;

  const me = requireAuth(ctx);
  const targetUsername = decodeURIComponent(match[1]);
  const subAction = match[2] || null;
  const peer = toPlain(
    db
      .prepare('SELECT id, username, full_name, avatar_url, is_verified FROM users WHERE username = ?')
      .get(targetUsername)
  );
  if (!peer) {
    throw new HttpError(404, 'User not found');
  }
  if (peer.id === me.id) {
    throw new HttpError(400, 'Cannot open a direct message thread with yourself');
  }

  if (subAction === 'typing' && method === 'POST') {
    db.prepare(
      `INSERT INTO typing_status (user_id, peer_id, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, peer_id) DO UPDATE SET updated_at = excluded.updated_at`
    ).run(me.id, peer.id, Date.now());
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (subAction === 'vanish' && method === 'DELETE') {
    const vanishRows = toPlainAll(
      db
        .prepare(
          `SELECT id, media_url FROM messages
           WHERE is_vanish = 1
             AND ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))`
        )
        .all(me.id, peer.id, peer.id, me.id)
    );
    db.prepare(
      `DELETE FROM messages
       WHERE is_vanish = 1
         AND ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))`
    ).run(me.id, peer.id, peer.id, me.id);

    for (const r of vanishRows) {
      if (r.media_url && r.media_url.startsWith('/uploads/')) {
        fs.rmSync(path.join(config.uploadDir, path.basename(r.media_url)), { force: true });
      }
    }
    sendJson(res, 200, { ok: true, cleared: vanishRows.length });
    return true;
  }

  if (subAction) return false;

  if (method === 'GET') {
    db.prepare(
      'UPDATE messages SET is_read = 1 WHERE sender_id = ? AND receiver_id = ? AND is_read = 0'
    ).run(peer.id, me.id);

    const rows = toPlainAll(
      db
        .prepare(
          `${MESSAGE_SELECT}
           WHERE (m.sender_id = ? AND m.receiver_id = ?)
              OR (m.sender_id = ? AND m.receiver_id = ?)
           ORDER BY m.created_at ASC, m.id ASC
           LIMIT 200`
        )
        .all(me.id, peer.id, peer.id, me.id)
    );

    const typingRow = db
      .prepare('SELECT updated_at FROM typing_status WHERE user_id = ? AND peer_id = ?')
      .get(peer.id, me.id);
    const peerIsTyping = Boolean(typingRow && Date.now() - Number(typingRow.updated_at) < 5000);

    sendJson(res, 200, {
      peer: { ...peer, is_verified: Boolean(peer.is_verified) },
      peer_is_typing: peerIsTyping,
      messages: rows.map(formatMessageRow),
    });
    return true;
  }

  if (method === 'POST') {
    const contentType = String(req.headers['content-type'] || '');
    let text = '';
    let postId = null;
    let isVanish = 0;
    let mediaUrl = '';
    let mediaType = '';

    if (contentType.includes('multipart/form-data')) {
      const { fields, files } = await readMultipartForm(req, config.maxUploadBytes);
      text = sanitizeText(fields.text, 1000);
      isVanish = fields.is_vanish === 'true' || fields.is_vanish === '1' ? 1 : 0;
      if (files.media) {
        const check = validateMediaFile(files.media, { allowVideo: true, allowAudio: true });
        if (check.error) throw new HttpError(400, check.error);
        fs.mkdirSync(config.uploadDir, { recursive: true });
        const filename = `dm_${crypto.randomUUID()}${check.ext}`;
        fs.writeFileSync(path.join(config.uploadDir, filename), files.media.data);
        mediaUrl = `/uploads/${filename}`;
        mediaType = check.mediaType;
      }
    } else {
      const body = await readJsonBody(req);
      text = sanitizeText(body.text, 1000);
      postId = body.post_id ? Number(body.post_id) : null;
      isVanish = body.is_vanish ? 1 : 0;
    }

    if (!text && !postId && !mediaUrl) {
      throw new HttpError(400, 'Message text, media, or shared post is required');
    }

    if (postId) {
      const exists = db.prepare('SELECT id FROM posts WHERE id = ?').get(postId);
      if (!exists) {
        throw new HttpError(404, 'Shared post not found');
      }
    }

    const now = Date.now();
    const info = db
      .prepare(
        `INSERT INTO messages (sender_id, receiver_id, text, post_id, media_url, media_type, is_liked, is_vanish, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?)`
      )
      .run(me.id, peer.id, text, postId, mediaUrl, mediaType, isVanish, now);

    db.prepare('DELETE FROM typing_status WHERE user_id = ? AND peer_id = ?').run(me.id, peer.id);

    const created = toPlain(
      db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).get(Number(info.lastInsertRowid))
    );

    sendJson(res, 201, { message: formatMessageRow(created) });
    return true;
  }

  return false;
}

module.exports = { handleMessageRoutes };
