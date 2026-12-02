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
    reply_to_id: m.reply_to_id || null,
    media_url: m.media_url || '',
    media_type: m.media_type || '',
    is_liked: Boolean(m.is_liked),
    is_vanish: Boolean(m.is_vanish),
    is_read: Boolean(m.is_read),
    created_at: m.created_at,
  };

  if (m.reply_to_id && (m.reply_text !== null || m.reply_media_type)) {
    obj.replied_message = {
      id: m.reply_to_id,
      sender_id: m.reply_sender_id,
      text: m.reply_text || '',
      media_type: m.reply_media_type || '',
    };
  }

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

function getPairKey(a, b) {
  const lo = Math.min(Number(a), Number(b));
  const hi = Math.max(Number(a), Number(b));
  return `${lo}:${hi}`;
}

const MESSAGE_SELECT = `
  SELECT m.id, m.sender_id, m.receiver_id, m.text, m.post_id, m.story_id, m.reply_to_id, m.media_url, m.media_type, m.is_liked, m.is_vanish, m.is_read, m.created_at,
         rm.sender_id AS reply_sender_id, rm.text AS reply_text, rm.media_type AS reply_media_type,
         p.media_url AS post_media_url, p.media_type AS post_media_type, p.caption AS post_caption,
         pu.username AS post_author_username, pu.avatar_url AS post_author_avatar_url,
         s.media_url AS story_media_url, s.media_type AS story_media_type,
         su.username AS story_author_username
  FROM messages m
  LEFT JOIN messages rm ON rm.id = m.reply_to_id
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

  // Unsend message: DELETE /api/messages/:id
  const msgDeleteMatch = pathOnly.match(/^\/api\/messages\/(\d+)$/);
  if (msgDeleteMatch && method === 'DELETE') {
    const me = requireAuth(ctx);
    const msgId = Number(msgDeleteMatch[1]);
    const msg = toPlain(db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId));
    if (!msg) throw new HttpError(404, 'Message not found');
    if (msg.sender_id !== me.id) {
      throw new HttpError(403, 'You can only unsend your own messages');
    }
    db.prepare('DELETE FROM messages WHERE id = ?').run(msgId);
    if (msg.media_url && msg.media_url.startsWith('/uploads/')) {
      fs.rmSync(path.join(config.uploadDir, path.basename(msg.media_url)), { force: true });
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  // Group chats: GET/POST /api/messages/groups
  if (pathOnly === '/api/messages/groups') {
    const me = requireAuth(ctx);
    if (method === 'GET') {
      const groups = toPlainAll(
        db
          .prepare(
            `SELECT gc.id, gc.name, gc.created_by, gc.created_at,
                    (SELECT COUNT(*) FROM group_members gm2 WHERE gm2.group_id = gc.id) AS members_count,
                    (SELECT gm3.text FROM group_messages gm3 WHERE gm3.group_id = gc.id ORDER BY gm3.created_at DESC, gm3.id DESC LIMIT 1) AS last_text,
                    (SELECT gm4.created_at FROM group_messages gm4 WHERE gm4.group_id = gc.id ORDER BY gm4.created_at DESC, gm4.id DESC LIMIT 1) AS last_at
             FROM group_chats gc
             JOIN group_members gm ON gm.group_id = gc.id
             WHERE gm.user_id = ?
             ORDER BY COALESCE(last_at, gc.created_at) DESC`
          )
          .all(me.id)
      );
      sendJson(res, 200, { groups });
      return true;
    }
    if (method === 'POST') {
      const body = await readJsonBody(req);
      const name = sanitizeText(body.name, 50);
      if (!name) throw new HttpError(400, 'Group name is required');
      const usernames = Array.isArray(body.usernames) ? body.usernames.slice(0, 20) : [];
      const now = Date.now();
      const info = db
        .prepare('INSERT INTO group_chats (name, created_by, created_at) VALUES (?, ?, ?)')
        .run(name, me.id, now);
      const groupId = Number(info.lastInsertRowid);
      const addMem = db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)');
      addMem.run(groupId, me.id, now);
      for (const uname of usernames) {
        const u = db.prepare('SELECT id FROM users WHERE username = ?').get(String(uname || '').trim());
        if (u) addMem.run(groupId, u.id, now);
      }
      sendJson(res, 201, { group: { id: groupId, name, created_by: me.id, created_at: now } });
      return true;
    }
  }

  const groupMatch = pathOnly.match(/^\/api\/messages\/groups\/(\d+)$/);
  if (groupMatch) {
    const me = requireAuth(ctx);
    const groupId = Number(groupMatch[1]);
    const isMember = db
      .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
      .get(groupId, me.id);
    if (!isMember) throw new HttpError(403, 'Not a member of this group');
    const group = toPlain(db.prepare('SELECT * FROM group_chats WHERE id = ?').get(groupId));
    if (!group) throw new HttpError(404, 'Group not found');

    if (method === 'GET') {
      const members = toPlainAll(
        db
          .prepare(
            `SELECT u.id, u.username, u.full_name, u.avatar_url, u.is_verified
             FROM group_members gm
             JOIN users u ON u.id = gm.user_id
             WHERE gm.group_id = ?`
          )
          .all(groupId)
      );
      const messages = toPlainAll(
        db
          .prepare(
            `SELECT m.*, u.username AS sender_username, u.avatar_url AS sender_avatar_url
             FROM group_messages m
             JOIN users u ON u.id = m.sender_id
             WHERE m.group_id = ?
             ORDER BY m.created_at ASC, m.id ASC
             LIMIT 200`
          )
          .all(groupId)
      );
      sendJson(res, 200, { group, members, messages });
      return true;
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const text = sanitizeText(body.text, 1000);
      if (!text) throw new HttpError(400, 'Message cannot be empty');
      const now = Date.now();
      const info = db
        .prepare('INSERT INTO group_messages (group_id, sender_id, text, created_at) VALUES (?, ?, ?, ?)')
        .run(groupId, me.id, text, now);
      const msg = toPlain(
        db
          .prepare(
            `SELECT m.*, u.username AS sender_username, u.avatar_url AS sender_avatar_url
             FROM group_messages m
             JOIN users u ON u.id = m.sender_id
             WHERE m.id = ?`
          )
          .get(Number(info.lastInsertRowid))
      );
      sendJson(res, 201, { message: msg });
      return true;
    }
  }

  if (method === 'GET' && pathOnly === '/api/messages/threads') {
    const me = requireAuth(ctx);
    const now = Date.now();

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
          `SELECT id, username, full_name, avatar_url, is_verified, last_active_at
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
          last_active_at: Number(peer.last_active_at || 0),
          is_online: Number(peer.last_active_at || 0) > 0 && now - Number(peer.last_active_at) < 120000,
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

  const match = pathOnly.match(/^\/api\/messages\/with\/([^/]+)(?:\/(typing|vanish|theme))?$/);
  if (!match) return false;

  const me = requireAuth(ctx);
  const targetUsername = decodeURIComponent(match[1]);
  const subAction = match[2] || null;
  const peer = toPlain(
    db
      .prepare('SELECT id, username, full_name, avatar_url, is_verified, last_active_at FROM users WHERE username = ?')
      .get(targetUsername)
  );
  if (!peer) {
    throw new HttpError(404, 'User not found');
  }
  if (peer.id === me.id) {
    throw new HttpError(400, 'Cannot open a direct message thread with yourself');
  }

  if (subAction === 'theme' && method === 'POST') {
    const body = await readJsonBody(req);
    const allowed = new Set(['default', 'love', 'midnight', 'ocean', 'sunset']);
    const theme = allowed.has(body.theme) ? body.theme : 'default';
    db.prepare(
      `INSERT INTO chat_themes (pair_key, theme, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(pair_key) DO UPDATE SET theme = excluded.theme, updated_at = excluded.updated_at`
    ).run(getPairKey(me.id, peer.id), theme, Date.now());
    sendJson(res, 200, { theme });
    return true;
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
    const themeRow = db
      .prepare('SELECT theme FROM chat_themes WHERE pair_key = ?')
      .get(getPairKey(me.id, peer.id));
    const now = Date.now();

    sendJson(res, 200, {
      peer: {
        ...peer,
        is_verified: Boolean(peer.is_verified),
        last_active_at: Number(peer.last_active_at || 0),
        is_online: Number(peer.last_active_at || 0) > 0 && now - Number(peer.last_active_at) < 120000,
      },
      chat_theme: themeRow?.theme || 'default',
      peer_is_typing: peerIsTyping,
      messages: rows.map(formatMessageRow),
    });
    return true;
  }

  if (method === 'POST') {
    const blocked = db
      .prepare('SELECT 1 FROM blocked_users WHERE (user_id = ? AND blocked_id = ?) OR (user_id = ? AND blocked_id = ?)')
      .get(me.id, peer.id, peer.id, me.id);
    if (blocked) {
      throw new HttpError(403, 'Cannot message blocked user');
    }

    const contentType = String(req.headers['content-type'] || '');
    let text = '';
    let postId = null;
    let replyToId = null;
    let isVanish = 0;
    let mediaUrl = '';
    let mediaType = '';

    if (contentType.includes('multipart/form-data')) {
      const { fields, files } = await readMultipartForm(req, config.maxUploadBytes);
      text = sanitizeText(fields.text, 1000);
      replyToId = fields.reply_to_id ? Number(fields.reply_to_id) : null;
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
      replyToId = body.reply_to_id ? Number(body.reply_to_id) : null;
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

    if (replyToId) {
      const ref = db.prepare('SELECT id FROM messages WHERE id = ?').get(replyToId);
      if (!ref) replyToId = null;
    }

    const now = Date.now();
    const info = db
      .prepare(
        `INSERT INTO messages (sender_id, receiver_id, text, post_id, reply_to_id, media_url, media_type, is_liked, is_vanish, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?)`
      )
      .run(me.id, peer.id, text, postId, replyToId, mediaUrl, mediaType, isVanish, now);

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
