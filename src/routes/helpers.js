const { toPlain, toPlainAll } = require('../db');
const { HttpError } = require('../utils/http');

function requireAuth(ctx) {
  if (!ctx.user) {
    throw new HttpError(401, 'Please log in to continue');
  }
  return ctx.user;
}

function getBadgeCounts(db, userId) {
  if (!userId) return { unread_notifications: 0, unread_messages: 0, pending_follow_requests: 0 };
  const notifRow = db
    .prepare('SELECT COUNT(*) AS count FROM notifications WHERE recipient_id = ? AND is_read = 0')
    .get(userId);
  const reqRow = db
    .prepare('SELECT COUNT(*) AS count FROM follow_requests WHERE target_id = ?')
    .get(userId);
  const msgRow = db
    .prepare('SELECT COUNT(*) AS count FROM messages WHERE receiver_id = ? AND is_read = 0')
    .get(userId);
  const pendingReq = Number(reqRow?.count || 0);
  return {
    unread_notifications: Number(notifRow?.count || 0) + pendingReq,
    unread_messages: Number(msgRow?.count || 0),
    pending_follow_requests: pendingReq,
  };
}

function createNotification(db, { recipientId, actorId, type, postId = null, commentText = '' }) {
  if (!recipientId || !actorId || recipientId === actorId) return;
  const now = Date.now();
  if (type === 'like' || type === 'follow') {
    const existing = db
      .prepare(
        `SELECT id FROM notifications
         WHERE recipient_id = ? AND actor_id = ? AND type = ? AND (post_id IS ? OR post_id = ?)`
      )
      .get(recipientId, actorId, type, postId, postId);
    if (existing) {
      db.prepare('UPDATE notifications SET created_at = ?, is_read = 0 WHERE id = ?').run(now, existing.id);
      return;
    }
  }
  db.prepare(
    `INSERT INTO notifications (recipient_id, actor_id, type, post_id, comment_text, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`
  ).run(recipientId, actorId, type, postId, commentText, now);
}

function parseTaggedUsers(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((s) => String(s || '').replace(/^@/, '').trim().toLowerCase()).filter(Boolean))].slice(0, 20);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parseTaggedUsers(parsed);
      } catch {
        // fallback to comma-split
      }
    }
    return [...new Set(trimmed.split(/[,\s]+/).map((s) => s.replace(/^@/, '').trim().toLowerCase()).filter(Boolean))].slice(0, 20);
  }
  return [];
}

const POST_SELECT_BASE = `
  SELECT
    p.id, p.user_id, p.media_url, p.media_type, p.caption, p.location,
    p.music_title, p.music_artist, p.music_url, p.music_cover, p.music_start,
    p.is_pinned, p.is_archived, p.views_count, p.comments_disabled, p.hide_likes, p.tagged_users,
    p.created_at,
    u.username, u.full_name, u.avatar_url, u.is_verified,
    (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id) AS likes_count,
    (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comments_count
  FROM posts p
  JOIN users u ON u.id = p.user_id
`;

function enrichPosts(db, rawPosts, viewerId) {
  const posts = toPlainAll(rawPosts);
  if (posts.length === 0) return [];

  const postIds = posts.map((p) => p.id);
  const placeholders = postIds.map(() => '?').join(',');

  const likedSet = new Set();
  const savedSet = new Set();
  const followingSet = new Set();
  const activeStoryUsers = new Set();
  const unseenStoryUsers = new Set();

  const authorIds = [...new Set(posts.map((p) => p.user_id))];
  const authorPlaceholders = authorIds.map(() => '?').join(',');
  const now = Date.now();

  if (viewerId) {
    const likedRows = db
      .prepare(`SELECT post_id FROM likes WHERE user_id = ? AND post_id IN (${placeholders})`)
      .all(viewerId, ...postIds);
    for (const r of likedRows) likedSet.add(r.post_id);

    const savedRows = db
      .prepare(`SELECT post_id FROM saves WHERE user_id = ? AND post_id IN (${placeholders})`)
      .all(viewerId, ...postIds);
    for (const r of savedRows) savedSet.add(r.post_id);

    const followRows = db
      .prepare(`SELECT following_id FROM follows WHERE follower_id = ? AND following_id IN (${authorPlaceholders})`)
      .all(viewerId, ...authorIds);
    for (const r of followRows) followingSet.add(r.following_id);
  }

  const storyRows = db
    .prepare(
      `SELECT s.id, s.user_id,
              EXISTS(SELECT 1 FROM story_views sv WHERE sv.story_id = s.id AND sv.viewer_id = ?) AS viewed
       FROM stories s
       WHERE s.user_id IN (${authorPlaceholders}) AND s.expires_at > ?`
    )
    .all(viewerId || 0, ...authorIds, now);
  for (const s of storyRows) {
    activeStoryUsers.add(s.user_id);
    if (!s.viewed) unseenStoryUsers.add(s.user_id);
  }

  const mediaRows = toPlainAll(
    db
      .prepare(
        `SELECT id, post_id, media_url, media_type, position
         FROM post_media
         WHERE post_id IN (${placeholders})
         ORDER BY position ASC, id ASC`
      )
      .all(...postIds)
  );
  const mediaByPost = new Map();
  for (const m of mediaRows) {
    const arr = mediaByPost.get(m.post_id) || [];
    arr.push(m);
    mediaByPost.set(m.post_id, arr);
  }

  const commentRows = toPlainAll(
    db
      .prepare(
        `SELECT c.id, c.post_id, c.user_id, c.parent_id, c.is_pinned, c.text, c.created_at,
                u.username, u.avatar_url, u.is_verified,
                (SELECT COUNT(*) FROM comment_likes cl WHERE cl.comment_id = c.id) AS likes_count
         FROM comments c
         JOIN users u ON u.id = c.user_id
         WHERE c.post_id IN (${placeholders})
         ORDER BY c.is_pinned DESC, c.created_at ASC`
      )
      .all(...postIds)
  );

  const likedCommentsSet = new Set();
  if (viewerId && commentRows.length > 0) {
    const cIds = commentRows.map((c) => c.id);
    const cPlaceholders = cIds.map(() => '?').join(',');
    const clRows = db
      .prepare(`SELECT comment_id FROM comment_likes WHERE user_id = ? AND comment_id IN (${cPlaceholders})`)
      .all(viewerId, ...cIds);
    for (const r of clRows) likedCommentsSet.add(r.comment_id);
  }

  const commentsByPost = new Map();
  for (const c of commentRows) {
    const arr = commentsByPost.get(c.post_id) || [];
    arr.push({
      ...c,
      is_verified: Boolean(c.is_verified),
      is_pinned: Boolean(c.is_pinned),
      likes_count: Number(c.likes_count || 0),
      is_liked: likedCommentsSet.has(c.id),
    });
    commentsByPost.set(c.post_id, arr);
  }

  return posts.map((p) => {
    const allComments = commentsByPost.get(p.id) || [];
    const mediaList = mediaByPost.get(p.id);
    const media =
      mediaList && mediaList.length > 0
        ? mediaList
        : [{ id: 0, post_id: p.id, media_url: p.media_url, media_type: p.media_type, position: 0 }];
    return {
      id: p.id,
      user_id: p.user_id,
      media_url: media[0].media_url,
      media_type: media[0].media_type,
      media,
      caption: p.caption,
      location: p.location,
      is_pinned: Boolean(p.is_pinned),
      is_archived: Boolean(p.is_archived),
      views_count: Number(p.views_count || 0),
      comments_disabled: Boolean(p.comments_disabled),
      hide_likes: Boolean(p.hide_likes),
      tagged_users: parseTaggedUsers(p.tagged_users),
      music: p.music_url
        ? {
            title: p.music_title,
            artist: p.music_artist,
            url: p.music_url,
            cover: p.music_cover || '',
            start: Number(p.music_start || 0),
          }
        : null,
      created_at: p.created_at,
      author: {
        id: p.user_id,
        username: p.username,
        full_name: p.full_name,
        avatar_url: p.avatar_url,
        is_verified: Boolean(p.is_verified),
        is_following: followingSet.has(p.user_id),
        has_active_story: activeStoryUsers.has(p.user_id),
        has_unseen_story: unseenStoryUsers.has(p.user_id),
      },
      likes_count: Number(p.likes_count || 0),
      comments_count: Number(p.comments_count || 0),
      is_liked: likedSet.has(p.id),
      is_saved: savedSet.has(p.id),
      preview_comments: allComments.slice(-2),
    };
  });
}

function getProfileSummary(db, userRow, viewerId) {
  const u = toPlain(userRow);
  if (!u) return null;

  const stats = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM posts WHERE user_id = ? AND is_archived = 0) AS posts_count,
         (SELECT COUNT(*) FROM follows WHERE following_id = ?) AS followers_count,
         (SELECT COUNT(*) FROM follows WHERE follower_id = ?) AS following_count`
    )
    .get(u.id, u.id, u.id);

  let isFollowing = false;
  let hasPendingRequest = false;
  let isBlocked = false;
  let isCloseFriend = false;
  if (viewerId && viewerId !== u.id) {
    const f = db
      .prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?')
      .get(viewerId, u.id);
    isFollowing = Boolean(f);
    if (!isFollowing) {
      const r = db
        .prepare('SELECT 1 FROM follow_requests WHERE requester_id = ? AND target_id = ?')
        .get(viewerId, u.id);
      hasPendingRequest = Boolean(r);
    }
    const b = db
      .prepare('SELECT 1 FROM blocked_users WHERE user_id = ? AND blocked_id = ?')
      .get(viewerId, u.id);
    isBlocked = Boolean(b);
    const cf = db
      .prepare('SELECT 1 FROM close_friends WHERE user_id = ? AND friend_id = ?')
      .get(viewerId, u.id);
    isCloseFriend = Boolean(cf);
  }

  const isPrivate = Boolean(u.is_private);
  const canViewPosts = !isPrivate || viewerId === u.id || isFollowing;

  const now = Date.now();
  const storyRow = db
    .prepare(
      `SELECT COUNT(*) AS active_count,
              SUM(CASE WHEN NOT EXISTS(SELECT 1 FROM story_views sv WHERE sv.story_id = s.id AND sv.viewer_id = ?) THEN 1 ELSE 0 END) AS unseen_count
       FROM stories s
       WHERE s.user_id = ? AND s.expires_at > ?`
    )
    .get(viewerId || 0, u.id, now);

  const profile = {
    id: u.id,
    username: u.username,
    full_name: u.full_name,
    bio: u.bio,
    avatar_url: u.avatar_url,
    website: u.website,
    is_verified: Boolean(u.is_verified),
    is_private: isPrivate,
    last_active_at: Number(u.last_active_at || 0),
    is_online: Number(u.last_active_at || 0) > 0 && now - Number(u.last_active_at) < 120000,
    created_at: u.created_at,
    posts_count: Number(stats?.posts_count || 0),
    followers_count: Number(stats?.followers_count || 0),
    following_count: Number(stats?.following_count || 0),
    is_following: isFollowing,
    has_pending_request: hasPendingRequest,
    is_blocked: isBlocked,
    is_close_friend: isCloseFriend,
    can_view_posts: canViewPosts,
    is_self: viewerId === u.id,
    has_active_story: canViewPosts && Number(storyRow?.active_count || 0) > 0,
    has_unseen_story: canViewPosts && Number(storyRow?.unseen_count || 0) > 0,
  };

  if (viewerId === u.id) {
    profile.email = u.email;
    profile.phone = u.phone || '';
  }

  return profile;
}

module.exports = {
  requireAuth,
  getBadgeCounts,
  createNotification,
  parseTaggedUsers,
  POST_SELECT_BASE,
  enrichPosts,
  getProfileSummary,
};
