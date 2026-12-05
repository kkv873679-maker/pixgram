const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function hasColumn(db, tableName, columnName) {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
  return cols.some((c) => c.name === columnName);
}

function createDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA cache_size = -65536;
    PRAGMA temp_store = MEMORY;
    PRAGMA mmap_size = 134217728;
    PRAGMA wal_autocheckpoint = 1000;
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      avatar_url TEXT NOT NULL DEFAULT '',
      website TEXT NOT NULL DEFAULT '',
      is_verified INTEGER NOT NULL DEFAULT 0,
      is_private INTEGER NOT NULL DEFAULT 0,
      last_active_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      media_url TEXT NOT NULL,
      media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video')),
      caption TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      music_title TEXT NOT NULL DEFAULT '',
      music_artist TEXT NOT NULL DEFAULT '',
      music_url TEXT NOT NULL DEFAULT '',
      music_cover TEXT NOT NULL DEFAULT '',
      music_start INTEGER NOT NULL DEFAULT 0,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      views_count INTEGER NOT NULL DEFAULT 0,
      comments_disabled INTEGER NOT NULL DEFAULT 0,
      hide_likes INTEGER NOT NULL DEFAULT 0,
      tagged_users TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS post_media (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL,
      media_url TEXT NOT NULL,
      media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video')),
      position INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS likes (
      user_id INTEGER NOT NULL,
      post_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, post_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS saved_collections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS saves (
      user_id INTEGER NOT NULL,
      post_id INTEGER NOT NULL,
      collection_id INTEGER,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, post_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
      FOREIGN KEY (collection_id) REFERENCES saved_collections(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      parent_id INTEGER,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (parent_id) REFERENCES comments(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS comment_likes (
      user_id INTEGER NOT NULL,
      comment_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, comment_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (comment_id) REFERENCES comments(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS follows (
      follower_id INTEGER NOT NULL,
      following_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (follower_id, following_id),
      CHECK (follower_id != following_id),
      FOREIGN KEY (follower_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (following_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS follow_requests (
      requester_id INTEGER NOT NULL,
      target_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (requester_id, target_id),
      CHECK (requester_id != target_id),
      FOREIGN KEY (requester_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (target_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      media_url TEXT NOT NULL,
      media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video')),
      caption_text TEXT NOT NULL DEFAULT '',
      music_title TEXT NOT NULL DEFAULT '',
      music_artist TEXT NOT NULL DEFAULT '',
      music_url TEXT NOT NULL DEFAULT '',
      music_cover TEXT NOT NULL DEFAULT '',
      music_start INTEGER NOT NULL DEFAULT 0,
      audience TEXT NOT NULL DEFAULT 'all',
      sticker_json TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS story_views (
      story_id INTEGER NOT NULL,
      viewer_id INTEGER NOT NULL,
      viewed_at INTEGER NOT NULL,
      PRIMARY KEY (story_id, viewer_id),
      FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE,
      FOREIGN KEY (viewer_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS highlights (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      cover_url TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS highlight_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      highlight_id INTEGER NOT NULL,
      media_url TEXT NOT NULL,
      media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video')),
      caption_text TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (highlight_id) REFERENCES highlights(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notes (
      user_id INTEGER PRIMARY KEY,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipient_id INTEGER NOT NULL,
      actor_id INTEGER NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('like', 'comment', 'follow', 'message_like')),
      post_id INTEGER,
      comment_text TEXT NOT NULL DEFAULT '',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id INTEGER NOT NULL,
      receiver_id INTEGER NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      post_id INTEGER,
      story_id INTEGER,
      reply_to_id INTEGER,
      media_url TEXT NOT NULL DEFAULT '',
      media_type TEXT NOT NULL DEFAULT '',
      is_liked INTEGER NOT NULL DEFAULT 0,
      is_vanish INTEGER NOT NULL DEFAULT 0,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE SET NULL,
      FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS call_signals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      call_id TEXT NOT NULL,
      caller_id INTEGER NOT NULL,
      callee_id INTEGER NOT NULL,
      call_type TEXT NOT NULL CHECK (call_type IN ('video', 'audio')),
      signal_type TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '',
      consumed INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (caller_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (callee_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS story_poll_votes (
      story_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      option_index INTEGER NOT NULL CHECK (option_index IN (0, 1)),
      created_at INTEGER NOT NULL,
      PRIMARY KEY (story_id, user_id),
      FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS close_friends (
      user_id INTEGER NOT NULL,
      friend_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, friend_id),
      CHECK (user_id != friend_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (friend_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS blocked_users (
      user_id INTEGER NOT NULL,
      blocked_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, blocked_id),
      CHECK (user_id != blocked_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS chat_themes (
      pair_key TEXT PRIMARY KEY,
      theme TEXT NOT NULL DEFAULT 'default',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_chats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS group_members (
      group_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (group_id, user_id),
      FOREIGN KEY (group_id) REFERENCES group_chats(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS group_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id INTEGER NOT NULL,
      sender_id INTEGER NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      media_url TEXT NOT NULL DEFAULT '',
      media_type TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (group_id) REFERENCES group_chats(id) ON DELETE CASCADE,
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS typing_status (
      user_id INTEGER NOT NULL,
      peer_id INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, peer_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (peer_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ai_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_downloads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'server',
      user_agent TEXT NOT NULL DEFAULT '',
      ip_hash TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS owner_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS account_recovery (
      user_id INTEGER PRIMARY KEY,
      question TEXT NOT NULL DEFAULT '',
      answer_hash TEXT NOT NULL DEFAULT '',
      backup_key_hash TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      code_hash TEXT NOT NULL,
      owner_code_enc TEXT NOT NULL DEFAULT '',
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      used_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_posts_user_created ON posts(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_post_media_post ON post_media(post_id, position ASC);
    CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_follows_following ON follows(following_id);
    CREATE INDEX IF NOT EXISTS idx_stories_expires ON stories(expires_at, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_highlights_user ON highlights(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient_id, is_read, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(sender_id, receiver_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_receiver ON messages(receiver_id, is_read, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_call_signals_callee ON call_signals(callee_id, consumed, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_ai_messages_user ON ai_messages(user_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_posts_type_archived_created ON posts(media_type, is_archived, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_likes_post ON likes(post_id);
    CREATE INDEX IF NOT EXISTS idx_saves_user ON saves(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_app_downloads_created ON app_downloads(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id, used_at, created_at DESC);
  `);

  try {
    const now = Date.now();
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
    db.prepare('DELETE FROM password_resets WHERE used_at = 0 AND expires_at < ?').run(now - 24 * 60 * 60 * 1000);
    db.exec('PRAGMA optimize;');
  } catch {
    // non-fatal startup cleanup
  }

  // Safe migrations for existing DBs
  if (!hasColumn(db, 'users', 'phone')) {
    db.exec("ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone)');
  if (!hasColumn(db, 'password_resets', 'channel')) {
    db.exec("ALTER TABLE password_resets ADD COLUMN channel TEXT NOT NULL DEFAULT 'email'");
  }
  if (!hasColumn(db, 'users', 'is_private')) {
    db.exec('ALTER TABLE users ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'users', 'last_active_at')) {
    db.exec('ALTER TABLE users ADD COLUMN last_active_at INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'saves', 'collection_id')) {
    db.exec('ALTER TABLE saves ADD COLUMN collection_id INTEGER');
  }
  if (!hasColumn(db, 'comments', 'parent_id')) {
    db.exec('ALTER TABLE comments ADD COLUMN parent_id INTEGER');
  }
  if (!hasColumn(db, 'comments', 'is_pinned')) {
    db.exec('ALTER TABLE comments ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'posts', 'is_pinned')) {
    db.exec('ALTER TABLE posts ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'posts', 'is_archived')) {
    db.exec('ALTER TABLE posts ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'posts', 'views_count')) {
    db.exec('ALTER TABLE posts ADD COLUMN views_count INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'posts', 'comments_disabled')) {
    db.exec('ALTER TABLE posts ADD COLUMN comments_disabled INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'posts', 'hide_likes')) {
    db.exec('ALTER TABLE posts ADD COLUMN hide_likes INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'posts', 'tagged_users')) {
    db.exec("ALTER TABLE posts ADD COLUMN tagged_users TEXT NOT NULL DEFAULT '[]'");
  }
  if (!hasColumn(db, 'stories', 'audience')) {
    db.exec("ALTER TABLE stories ADD COLUMN audience TEXT NOT NULL DEFAULT 'all'");
  }
  if (!hasColumn(db, 'stories', 'sticker_json')) {
    db.exec("ALTER TABLE stories ADD COLUMN sticker_json TEXT NOT NULL DEFAULT ''");
  }
  if (!hasColumn(db, 'messages', 'story_id')) {
    db.exec('ALTER TABLE messages ADD COLUMN story_id INTEGER');
  }
  if (!hasColumn(db, 'messages', 'reply_to_id')) {
    db.exec('ALTER TABLE messages ADD COLUMN reply_to_id INTEGER');
  }
  if (!hasColumn(db, 'messages', 'media_url')) {
    db.exec("ALTER TABLE messages ADD COLUMN media_url TEXT NOT NULL DEFAULT ''");
  }
  if (!hasColumn(db, 'messages', 'media_type')) {
    db.exec("ALTER TABLE messages ADD COLUMN media_type TEXT NOT NULL DEFAULT ''");
  }
  if (!hasColumn(db, 'messages', 'is_liked')) {
    db.exec('ALTER TABLE messages ADD COLUMN is_liked INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'messages', 'is_vanish')) {
    db.exec('ALTER TABLE messages ADD COLUMN is_vanish INTEGER NOT NULL DEFAULT 0');
  }
  for (const tbl of ['posts', 'stories']) {
    if (!hasColumn(db, tbl, 'music_title')) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN music_title TEXT NOT NULL DEFAULT ''`);
    }
    if (!hasColumn(db, tbl, 'music_artist')) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN music_artist TEXT NOT NULL DEFAULT ''`);
    }
    if (!hasColumn(db, tbl, 'music_url')) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN music_url TEXT NOT NULL DEFAULT ''`);
    }
    if (!hasColumn(db, tbl, 'music_cover')) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN music_cover TEXT NOT NULL DEFAULT ''`);
    }
    if (!hasColumn(db, tbl, 'music_start')) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN music_start INTEGER NOT NULL DEFAULT 0`);
    }
  }

  db.exec(`
    INSERT INTO post_media (post_id, media_url, media_type, position)
    SELECT p.id, p.media_url, p.media_type, 0
    FROM posts p
    WHERE NOT EXISTS (SELECT 1 FROM post_media pm WHERE pm.post_id = p.id);
  `);

  return db;
}

function toPlain(row) {
  return row ? { ...row } : null;
}

function toPlainAll(rows) {
  return rows.map((row) => ({ ...row }));
}

module.exports = { createDatabase, toPlain, toPlainAll };
