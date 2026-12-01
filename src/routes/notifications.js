const { toPlainAll } = require('../db');
const { sendJson } = require('../utils/http');
const { requireAuth } = require('./helpers');

async function handleNotificationRoutes(ctx) {
  const { res, db, pathOnly, method } = ctx;

  if (method === 'GET' && pathOnly === '/api/notifications') {
    const me = requireAuth(ctx);

    const followRequests = toPlainAll(
      db
        .prepare(
          `SELECT fr.created_at,
                  u.id AS actor_id, u.username AS actor_username, u.full_name AS actor_full_name,
                  u.avatar_url AS actor_avatar_url, u.is_verified AS actor_is_verified
           FROM follow_requests fr
           JOIN users u ON u.id = fr.requester_id
           WHERE fr.target_id = ?
           ORDER BY fr.created_at DESC`
        )
        .all(me.id)
    ).map((fr) => ({
      id: fr.actor_id,
      created_at: fr.created_at,
      actor: {
        id: fr.actor_id,
        username: fr.actor_username,
        full_name: fr.actor_full_name,
        avatar_url: fr.actor_avatar_url,
        is_verified: Boolean(fr.actor_is_verified),
      },
    }));

    const rows = toPlainAll(
      db
        .prepare(
          `SELECT n.id, n.type, n.post_id, n.comment_text, n.is_read, n.created_at,
                  u.id AS actor_id, u.username AS actor_username, u.full_name AS actor_full_name,
                  u.avatar_url AS actor_avatar_url, u.is_verified AS actor_is_verified,
                  p.media_url AS post_media_url, p.media_type AS post_media_type,
                  EXISTS (
                    SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = u.id
                  ) AS is_following_actor
           FROM notifications n
           JOIN users u ON u.id = n.actor_id
           LEFT JOIN posts p ON p.id = n.post_id
           WHERE n.recipient_id = ?
           ORDER BY n.created_at DESC
           LIMIT 50`
        )
        .all(me.id, me.id)
    ).map((n) => ({
      id: n.id,
      type: n.type,
      post_id: n.post_id,
      comment_text: n.comment_text,
      is_read: Boolean(n.is_read),
      created_at: n.created_at,
      post_media_url: n.post_media_url,
      post_media_type: n.post_media_type,
      actor: {
        id: n.actor_id,
        username: n.actor_username,
        full_name: n.actor_full_name,
        avatar_url: n.actor_avatar_url,
        is_verified: Boolean(n.actor_is_verified),
        is_following: Boolean(n.is_following_actor),
      },
    }));

    sendJson(res, 200, { follow_requests: followRequests, notifications: rows });
    return true;
  }

  if (method === 'POST' && pathOnly === '/api/notifications/read') {
    const me = requireAuth(ctx);
    db.prepare('UPDATE notifications SET is_read = 1 WHERE recipient_id = ? AND is_read = 0').run(
      me.id
    );
    sendJson(res, 200, { ok: true, unread_notifications: 0 });
    return true;
  }

  return false;
}

module.exports = { handleNotificationRoutes };
