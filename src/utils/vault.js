const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { resolveSafePath } = require('./http');

const VAULT_VERSION = 1;
const MAX_MEDIA_VAULT_BYTES = 4 * 1024 * 1024;
const mediaMissCache = new Map();
const mediaSyncedCache = new Set();

const SNAPSHOT_TABLES = [
  'owner_settings',
  'users',
  'account_recovery',
  'posts',
  'post_media',
  'follows',
  'follow_requests',
  'likes',
  'saved_collections',
  'saves',
  'comments',
  'comment_likes',
  'highlights',
  'highlight_items',
  'stories',
  'story_views',
  'story_poll_votes',
  'notes',
  'close_friends',
  'blocked_users',
  'chat_themes',
  'app_downloads',
];

const syncTimers = new WeakMap();
const userDigestCache = new Map();

function getTableColumns(db, table) {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((col) => col.name);
}

function getSafeUserFilename(username) {
  const clean = String(username || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '_');
  return clean || 'user';
}

function createVaultSnapshot(db) {
  const tables = {};
  for (const table of SNAPSHOT_TABLES) {
    const cols = getTableColumns(db, table);
    if (!cols.length) {
      tables[table] = [];
      continue;
    }
    const orderClause = cols.includes('id')
      ? ' ORDER BY id ASC'
      : cols.includes('created_at')
        ? ' ORDER BY created_at ASC'
        : '';
    tables[table] = db.prepare(`SELECT * FROM ${table}${orderClause}`).all();
  }

  return {
    version: VAULT_VERSION,
    appVersion: '5.0.05',
    exportedAt: new Date().toISOString(),
    counts: {
      users: (tables.users || []).length,
      posts: (tables.posts || []).length,
      follows: (tables.follows || []).length,
      comments: (tables.comments || []).length,
      appDownloads: (tables.app_downloads || []).length,
    },
    tables,
  };
}

function normalizeSnapshotInput(input) {
  if (!input || typeof input !== 'object') {
    throw new Error('Invalid snapshot JSON payload');
  }
  if (input.tables && typeof input.tables === 'object') {
    return input.tables;
  }
  if (Array.isArray(input.users)) {
    return input;
  }
  // Support single-user JSON exported from users/<username>.json
  if (input.username && input.password_hash) {
    return { users: [input], posts: Array.isArray(input.posts) ? input.posts : [] };
  }
  throw new Error('Snapshot must include a tables object or users array');
}

function buildInsertStmt(db, table, cols, mode = 'OR IGNORE') {
  const quotedCols = cols.map((c) => `"${c}"`).join(', ');
  const placeholders = cols.map(() => '?').join(', ');
  return db.prepare(`INSERT ${mode} INTO ${table} (${quotedCols}) VALUES (${placeholders})`);
}

function remapFk(map, value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return map.has(num) ? map.get(num) : null;
}

function insertEntityWithMap(db, table, validCols, row, idMap, matchExistingFn) {
  const existingId = matchExistingFn(row);
  if (existingId) {
    if (row.id !== undefined && row.id !== null) {
      idMap.set(Number(row.id), Number(existingId));
    }
    return { status: 'skipped', targetId: Number(existingId) };
  }

  const desiredId = Number(row.id);
  const canUseDesiredId =
    Number.isInteger(desiredId) &&
    desiredId > 0 &&
    !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(desiredId);

  const insertCols = validCols.filter((col) => {
    if (col === 'id') return canUseDesiredId;
    return Object.prototype.hasOwnProperty.call(row, col) && row[col] !== undefined;
  });

  if (!insertCols.length) return { status: 'skipped', targetId: null };

  const stmt = buildInsertStmt(db, table, insertCols, 'OR IGNORE');
  const values = insertCols.map((col) => (col === 'id' ? desiredId : row[col]));
  const result = stmt.run(...values);
  const finalId = canUseDesiredId ? desiredId : Number(result.lastInsertRowid || 0);
  if (finalId > 0 && Number.isInteger(desiredId) && desiredId > 0) {
    idMap.set(desiredId, finalId);
  }
  return {
    status: result.changes > 0 ? 'inserted' : 'skipped',
    targetId: finalId || null,
  };
}

function restoreVaultSnapshot(db, rawSnapshot) {
  const tables = normalizeSnapshotInput(rawSnapshot);
  const userIdMap = new Map();
  const postIdMap = new Map();
  const collectionIdMap = new Map();
  const highlightIdMap = new Map();
  const storyIdMap = new Map();
  const commentIdMap = new Map();

  const stats = {
    usersInserted: 0,
    usersSkipped: 0,
    postsInserted: 0,
    followsInserted: 0,
    commentsInserted: 0,
    savesInserted: 0,
    downloadsInserted: 0,
  };

  db.exec('BEGIN');
  try {
    // 1. Owner settings (restore PIN hash etc. only if not already set)
    if (Array.isArray(tables.owner_settings)) {
      const cols = getTableColumns(db, 'owner_settings');
      const stmt = buildInsertStmt(db, 'owner_settings', cols, 'OR IGNORE');
      for (const row of tables.owner_settings) {
        if (!row || !row.key) continue;
        stmt.run(...cols.map((c) => row[c] ?? (c === 'updated_at' ? Date.now() : '')));
      }
    }

    // 2. Users (map existing by username/email/phone so logins and IDs stay intact)
    if (Array.isArray(tables.users)) {
      const userCols = getTableColumns(db, 'users');
      const findByIdentity = db.prepare(
        `SELECT id FROM users
         WHERE LOWER(username) = LOWER(?)
            OR (? != '' AND LOWER(email) = LOWER(?))
            OR (? != '' AND phone = ?)
         LIMIT 1`
      );
      for (const row of tables.users) {
        if (!row || !row.username || !row.password_hash) continue;
        const normalizedRow = {
          ...row,
          email: row.email || `${String(row.username).toLowerCase()}@pixgram.local`,
          phone: row.phone || '',
          created_at: Number(row.created_at || Date.now()),
        };
        const outcome = insertEntityWithMap(db, 'users', userCols, normalizedRow, userIdMap, () => {
          const existing = findByIdentity.get(
            String(normalizedRow.username),
            String(normalizedRow.email),
            String(normalizedRow.email),
            String(normalizedRow.phone),
            String(normalizedRow.phone)
          );
          return existing ? existing.id : null;
        });
        if (outcome.status === 'inserted') stats.usersInserted += 1;
        else stats.usersSkipped += 1;
      }
    }

    // Ensure any pre-existing DB users referenced directly also stay resolvable
    const existingUsers = db.prepare('SELECT id FROM users').all();
    for (const u of existingUsers) {
      if (!userIdMap.has(u.id)) userIdMap.set(u.id, u.id);
    }

    // 3. Posts
    if (Array.isArray(tables.posts)) {
      const cols = getTableColumns(db, 'posts');
      const findExistingPost = db.prepare(
        'SELECT id FROM posts WHERE user_id = ? AND created_at = ? AND caption = ? LIMIT 1'
      );
      for (const row of tables.posts) {
        const mappedUserId = remapFk(userIdMap, row?.user_id);
        if (!mappedUserId || !row.media_url) continue;
        const patched = {
          ...row,
          user_id: mappedUserId,
          media_type: row.media_type || 'image',
          created_at: Number(row.created_at || Date.now()),
        };
        const outcome = insertEntityWithMap(db, 'posts', cols, patched, postIdMap, (r) => {
          const found = findExistingPost.get(
            mappedUserId,
            Number(r.created_at || 0),
            String(r.caption || '')
          );
          return found ? found.id : null;
        });
        if (outcome.status === 'inserted') stats.postsInserted += 1;
      }
    }

    // 4. Post media
    if (Array.isArray(tables.post_media)) {
      const cols = getTableColumns(db, 'post_media').filter((c) => c !== 'id');
      const checkMedia = db.prepare(
        'SELECT 1 FROM post_media WHERE post_id = ? AND position = ? AND media_url = ? LIMIT 1'
      );
      const stmt = buildInsertStmt(db, 'post_media', cols, 'OR IGNORE');
      for (const row of tables.post_media) {
        const mappedPostId = remapFk(postIdMap, row?.post_id);
        const mediaUrl = row?.media_url || row?.url;
        if (!mappedPostId || !mediaUrl) continue;
        const pos = Number(row.position || 0);
        if (checkMedia.get(mappedPostId, pos, String(mediaUrl))) continue;
        const patched = {
          ...row,
          post_id: mappedPostId,
          media_url: String(mediaUrl),
          media_type: row.media_type || 'image',
          position: pos,
        };
        stmt.run(...cols.map((c) => patched[c]));
      }
    }

    // 5. Follows
    if (Array.isArray(tables.follows)) {
      const cols = getTableColumns(db, 'follows');
      const stmt = buildInsertStmt(db, 'follows', cols, 'OR IGNORE');
      for (const row of tables.follows) {
        const followerId = remapFk(userIdMap, row?.follower_id);
        const followingId = remapFk(userIdMap, row?.following_id);
        if (!followerId || !followingId || followerId === followingId) continue;
        const patched = { ...row, follower_id: followerId, following_id: followingId };
        const res = stmt.run(...cols.map((c) => patched[c]));
        if (res.changes > 0) stats.followsInserted += 1;
      }
    }

    // 6. Follow requests
    if (Array.isArray(tables.follow_requests)) {
      const cols = getTableColumns(db, 'follow_requests');
      const stmt = buildInsertStmt(db, 'follow_requests', cols, 'OR IGNORE');
      for (const row of tables.follow_requests) {
        const requesterId = remapFk(userIdMap, row?.requester_id);
        const targetId = remapFk(userIdMap, row?.target_id);
        if (!requesterId || !targetId || requesterId === targetId) continue;
        const patched = { ...row, requester_id: requesterId, target_id: targetId };
        stmt.run(...cols.map((c) => patched[c]));
      }
    }

    // 7. Saved collections
    if (Array.isArray(tables.saved_collections)) {
      const cols = getTableColumns(db, 'saved_collections');
      const findExisting = db.prepare(
        'SELECT id FROM saved_collections WHERE user_id = ? AND name = ? LIMIT 1'
      );
      for (const row of tables.saved_collections) {
        const userId = remapFk(userIdMap, row?.user_id);
        if (!userId || !row.name) continue;
        const patched = { ...row, user_id: userId };
        insertEntityWithMap(db, 'saved_collections', cols, patched, collectionIdMap, (r) => {
          const found = findExisting.get(userId, String(r.name));
          return found ? found.id : null;
        });
      }
    }

    // 8. Saves
    if (Array.isArray(tables.saves)) {
      const cols = getTableColumns(db, 'saves');
      const stmt = buildInsertStmt(db, 'saves', cols, 'OR IGNORE');
      for (const row of tables.saves) {
        const userId = remapFk(userIdMap, row?.user_id);
        const postId = remapFk(postIdMap, row?.post_id);
        if (!userId || !postId) continue;
        const collectionId = row.collection_id ? remapFk(collectionIdMap, row.collection_id) : null;
        const patched = { ...row, user_id: userId, post_id: postId, collection_id: collectionId };
        const res = stmt.run(...cols.map((c) => patched[c] ?? null));
        if (res.changes > 0) stats.savesInserted += 1;
      }
    }

    // 9. Likes
    if (Array.isArray(tables.likes)) {
      const cols = getTableColumns(db, 'likes');
      const stmt = buildInsertStmt(db, 'likes', cols, 'OR IGNORE');
      for (const row of tables.likes) {
        const userId = remapFk(userIdMap, row?.user_id);
        const postId = remapFk(postIdMap, row?.post_id);
        if (!userId || !postId) continue;
        const patched = { ...row, user_id: userId, post_id: postId };
        stmt.run(...cols.map((c) => patched[c]));
      }
    }

    // 10. Comments (ordered by id so parent_id resolves before child replies)
    if (Array.isArray(tables.comments)) {
      const cols = getTableColumns(db, 'comments');
      const sorted = [...tables.comments].sort((a, b) => Number(a?.id || 0) - Number(b?.id || 0));
      const findExisting = db.prepare(
        'SELECT id FROM comments WHERE post_id = ? AND user_id = ? AND created_at = ? AND text = ? LIMIT 1'
      );
      for (const row of sorted) {
        const userId = remapFk(userIdMap, row?.user_id);
        const postId = remapFk(postIdMap, row?.post_id);
        if (!userId || !postId) continue;
        const parentId = row.parent_id ? remapFk(commentIdMap, row.parent_id) : null;
        const patched = { ...row, user_id: userId, post_id: postId, parent_id: parentId };
        const outcome = insertEntityWithMap(db, 'comments', cols, patched, commentIdMap, (r) => {
          const found = findExisting.get(
            postId,
            userId,
            Number(r.created_at || 0),
            String(r.text || '')
          );
          return found ? found.id : null;
        });
        if (outcome.status === 'inserted') stats.commentsInserted += 1;
      }
    }

    // 11. Comment likes
    if (Array.isArray(tables.comment_likes)) {
      const cols = getTableColumns(db, 'comment_likes');
      const stmt = buildInsertStmt(db, 'comment_likes', cols, 'OR IGNORE');
      for (const row of tables.comment_likes) {
        const commentId = remapFk(commentIdMap, row?.comment_id);
        const userId = remapFk(userIdMap, row?.user_id);
        if (!commentId || !userId) continue;
        const patched = { ...row, comment_id: commentId, user_id: userId };
        stmt.run(...cols.map((c) => patched[c]));
      }
    }

    // 12. Highlights & items
    if (Array.isArray(tables.highlights)) {
      const cols = getTableColumns(db, 'highlights');
      const findExisting = db.prepare(
        'SELECT id FROM highlights WHERE user_id = ? AND title = ? LIMIT 1'
      );
      for (const row of tables.highlights) {
        const userId = remapFk(userIdMap, row?.user_id);
        if (!userId || !row.title) continue;
        const patched = { ...row, user_id: userId };
        insertEntityWithMap(db, 'highlights', cols, patched, highlightIdMap, (r) => {
          const found = findExisting.get(userId, String(r.title));
          return found ? found.id : null;
        });
      }
    }

    if (Array.isArray(tables.highlight_items)) {
      const cols = getTableColumns(db, 'highlight_items').filter((c) => c !== 'id');
      const checkExisting = db.prepare(
        'SELECT 1 FROM highlight_items WHERE highlight_id = ? AND media_url = ? LIMIT 1'
      );
      const stmt = buildInsertStmt(db, 'highlight_items', cols, 'OR IGNORE');
      for (const row of tables.highlight_items) {
        const highlightId = remapFk(highlightIdMap, row?.highlight_id);
        if (!highlightId || !row.media_url) continue;
        if (checkExisting.get(highlightId, String(row.media_url))) continue;
        const patched = { ...row, highlight_id: highlightId };
        stmt.run(...cols.map((c) => patched[c]));
      }
    }

    // 13. Stories + views + poll votes
    if (Array.isArray(tables.stories)) {
      const cols = getTableColumns(db, 'stories');
      const findExisting = db.prepare(
        'SELECT id FROM stories WHERE user_id = ? AND created_at = ? AND media_url = ? LIMIT 1'
      );
      for (const row of tables.stories) {
        const userId = remapFk(userIdMap, row?.user_id);
        if (!userId || !row.media_url) continue;
        const patched = { ...row, user_id: userId };
        insertEntityWithMap(db, 'stories', cols, patched, storyIdMap, (r) => {
          const found = findExisting.get(
            userId,
            Number(r.created_at || 0),
            String(r.media_url)
          );
          return found ? found.id : null;
        });
      }
    }

    if (Array.isArray(tables.story_views)) {
      const cols = getTableColumns(db, 'story_views');
      const stmt = buildInsertStmt(db, 'story_views', cols, 'OR IGNORE');
      for (const row of tables.story_views) {
        const storyId = remapFk(storyIdMap, row?.story_id);
        const viewerId = remapFk(userIdMap, row?.viewer_id);
        if (!storyId || !viewerId) continue;
        const patched = { ...row, story_id: storyId, viewer_id: viewerId };
        stmt.run(...cols.map((c) => patched[c]));
      }
    }

    if (Array.isArray(tables.story_poll_votes)) {
      const cols = getTableColumns(db, 'story_poll_votes');
      const stmt = buildInsertStmt(db, 'story_poll_votes', cols, 'OR IGNORE');
      for (const row of tables.story_poll_votes) {
        const storyId = remapFk(storyIdMap, row?.story_id);
        const userId = remapFk(userIdMap, row?.user_id);
        if (!storyId || !userId) continue;
        const patched = { ...row, story_id: storyId, user_id: userId };
        stmt.run(...cols.map((c) => patched[c]));
      }
    }

    // 14. Notes, close friends, blocked users, chat themes
    if (Array.isArray(tables.notes)) {
      const cols = getTableColumns(db, 'notes');
      const stmt = buildInsertStmt(db, 'notes', cols, 'OR IGNORE');
      for (const row of tables.notes) {
        const userId = remapFk(userIdMap, row?.user_id);
        if (!userId) continue;
        const patched = { ...row, user_id: userId };
        stmt.run(...cols.map((c) => patched[c]));
      }
    }

    if (Array.isArray(tables.close_friends)) {
      const cols = getTableColumns(db, 'close_friends');
      const stmt = buildInsertStmt(db, 'close_friends', cols, 'OR IGNORE');
      for (const row of tables.close_friends) {
        const userId = remapFk(userIdMap, row?.user_id);
        const friendId = remapFk(userIdMap, row?.friend_id);
        if (!userId || !friendId || userId === friendId) continue;
        const patched = { ...row, user_id: userId, friend_id: friendId };
        stmt.run(...cols.map((c) => patched[c]));
      }
    }

    if (Array.isArray(tables.blocked_users)) {
      const cols = getTableColumns(db, 'blocked_users');
      const stmt = buildInsertStmt(db, 'blocked_users', cols, 'OR IGNORE');
      for (const row of tables.blocked_users) {
        const userId = remapFk(userIdMap, row?.user_id);
        const blockedId = remapFk(userIdMap, row?.blocked_id);
        if (!userId || !blockedId || userId === blockedId) continue;
        const patched = { ...row, user_id: userId, blocked_id: blockedId };
        stmt.run(...cols.map((c) => patched[c]));
      }
    }

    if (Array.isArray(tables.chat_themes)) {
      const cols = getTableColumns(db, 'chat_themes');
      const stmt = buildInsertStmt(db, 'chat_themes', cols, 'OR IGNORE');
      for (const row of tables.chat_themes) {
        if (!row || !row.pair_key) continue;
        stmt.run(...cols.map((c) => row[c]));
      }
    }

    // 14b. Account recovery (security question & backup key hashes)
    if (Array.isArray(tables.account_recovery)) {
      const cols = getTableColumns(db, 'account_recovery');
      const stmt = buildInsertStmt(db, 'account_recovery', cols, 'OR IGNORE');
      for (const row of tables.account_recovery) {
        const userId = remapFk(userIdMap, row?.user_id);
        if (!userId) continue;
        const patched = {
          ...row,
          user_id: userId,
          updated_at: Number(row.updated_at || Date.now()),
        };
        stmt.run(...cols.map((c) => patched[c] ?? ''));
      }
    }

    // 15. App downloads history (deduped on filename + ip_hash + created_at)
    if (Array.isArray(tables.app_downloads)) {
      const cols = getTableColumns(db, 'app_downloads').filter((c) => c !== 'id');
      const checkDup = db.prepare(
        'SELECT 1 FROM app_downloads WHERE filename = ? AND ip_hash = ? AND created_at = ? LIMIT 1'
      );
      const stmt = buildInsertStmt(db, 'app_downloads', cols, 'OR IGNORE');
      for (const row of tables.app_downloads) {
        if (!row || !row.filename) continue;
        const createdAt = Number(row.created_at || 0);
        const ipHash = String(row.ip_hash || '');
        if (checkDup.get(String(row.filename), ipHash, createdAt)) continue;
        stmt.run(...cols.map((c) => row[c]));
        stats.downloadsInserted += 1;
      }
    }

    db.exec('COMMIT');
    return { ok: true, ...stats };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function githubHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'User-Agent': 'PixGram-Vault/5.0.05',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };
}

function encodeGithubPath(filePath) {
  return filePath
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
}

async function githubGetFile(repo, filePath, token) {
  const url = `https://api.github.com/repos/${repo}/contents/${encodeGithubPath(filePath)}`;
  const res = await fetch(url, {
    headers: githubHeaders(token),
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 404) {
    return { exists: false, sha: null, contentText: '' };
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`GitHub GET ${filePath} failed (${res.status}): ${text.slice(0, 160)}`);
  }
  const data = await res.json();
  const contentText = data.content
    ? Buffer.from(String(data.content).replace(/\n/g, ''), 'base64').toString('utf8')
    : '';
  return { exists: true, sha: data.sha || null, contentText };
}

async function githubPutBase64(repo, filePath, base64Content, message, token) {
  const url = `https://api.github.com/repos/${repo}/contents/${encodeGithubPath(filePath)}`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const existing = await githubGetFile(repo, filePath, token);
    const body = {
      message,
      content: base64Content,
    };
    if (existing.sha) {
      body.sha = existing.sha;
    }
    const res = await fetch(url, {
      method: 'PUT',
      headers: githubHeaders(token),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 409 && attempt === 0) {
      continue;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`GitHub PUT ${filePath} failed (${res.status}): ${text.slice(0, 160)}`);
    }
    return res.json();
  }
  throw new Error(`GitHub PUT ${filePath} failed after SHA retry`);
}

async function githubPutFile(repo, filePath, contentText, message, token) {
  return githubPutBase64(repo, filePath, Buffer.from(contentText, 'utf8').toString('base64'), message, token);
}

async function githubGetRawBuffer(repo, filePath, token) {
  const url = `https://api.github.com/repos/${repo}/contents/${encodeGithubPath(filePath)}`;
  const res = await fetch(url, {
    headers: {
      ...githubHeaders(token),
      Accept: 'application/vnd.github.raw',
    },
    signal: AbortSignal.timeout(12000),
  });
  if (res.status === 404) return null;
  if (!res.ok) return null;
  return Buffer.from(await res.arrayBuffer());
}

function collectReferencedUploads(tables) {
  const refs = new Set();
  const addUrl = (val) => {
    const s = String(val || '').trim();
    if (!s.startsWith('/uploads/')) return;
    const rel = s.slice('/uploads/'.length).replace(/^\/+/, '');
    if (rel && !rel.includes('..')) refs.add(rel);
  };
  for (const row of tables.users || []) addUrl(row?.avatar_url);
  for (const row of tables.posts || []) addUrl(row?.media_url);
  for (const row of tables.post_media || []) addUrl(row?.media_url);
  for (const row of tables.stories || []) addUrl(row?.media_url);
  return Array.from(refs);
}

async function restoreUploadMediaFromVault(relPath, filePath, config) {
  const token = config?.vaultToken;
  const repo = config?.vaultRepo || 'kkv873679-maker/pixgram-vault';
  if (!token || !filePath || !relPath) return false;
  const cleanRel = String(relPath).replace(/^\/+/, '');
  const missKey = `${repo}:${cleanRel}`;
  const missAt = mediaMissCache.get(missKey) || 0;
  if (missAt && Date.now() - missAt < 60_000) return false;

  try {
    const buf = await githubGetRawBuffer(repo, `media/${cleanRel}`, token);
    if (!buf || !buf.length) {
      mediaMissCache.set(missKey, Date.now());
      if (mediaMissCache.size > 500) mediaMissCache.clear();
      return false;
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, buf);
    mediaSyncedCache.add(missKey);
    return true;
  } catch {
    return false;
  }
}

async function syncVaultToGitHub(db, config, options = {}) {
  const token = config?.vaultToken;
  const repo = config?.vaultRepo || 'kkv873679-maker/pixgram-vault';
  if (!token) {
    return { ok: false, skipped: true, reason: 'PIXGRAM_VAULT_TOKEN not configured' };
  }

  const snapshot = createVaultSnapshot(db);
  const jsonText = JSON.stringify(snapshot, null, 2);
  await githubPutFile(
    repo,
    'backups/pixgram_db.json',
    jsonText,
    `vault backup: ${snapshot.counts.users} users, ${snapshot.counts.posts} posts (${snapshot.exportedAt})`,
    token
  );

  // Sync per-user files inside users/<username>.json (skip unchanged unless forceAll)
  let usersSynced = 0;
  const postCountByUser = new Map();
  for (const post of snapshot.tables.posts || []) {
    postCountByUser.set(post.user_id, (postCountByUser.get(post.user_id) || 0) + 1);
  }

  for (const user of snapshot.tables.users || []) {
    const filename = getSafeUserFilename(user.username);
    const userPayload = {
      version: VAULT_VERSION,
      syncedAt: snapshot.exportedAt,
      ...user,
      postCount: postCountByUser.get(user.id) || 0,
    };
    const serialized = JSON.stringify(userPayload, null, 2);
    const digest = crypto.createHash('sha1').update(serialized).digest('hex');
    const cacheKey = `${repo}:${filename}`;
    if (!options.forceAll && userDigestCache.get(cacheKey) === digest) {
      continue;
    }
    await githubPutFile(
      repo,
      `users/${filename}.json`,
      serialized,
      `sync user @${user.username}`,
      token
    );
    userDigestCache.set(cacheKey, digest);
    usersSynced += 1;
  }

  // Backup referenced uploaded media files (<= 4MB) into vault media/ so avatars/photos survive restarts
  let mediaSynced = 0;
  if (config.uploadDir) {
    for (const rel of collectReferencedUploads(snapshot.tables)) {
      const mKey = `${repo}:${rel}`;
      if (!options.forceAll && mediaSyncedCache.has(mKey)) continue;
      if (mediaSynced >= 12) break;
      const abs = resolveSafePath(config.uploadDir, rel);
      if (!abs) continue;
      try {
        const st = fs.statSync(abs);
        if (!st.isFile() || st.size === 0 || st.size > MAX_MEDIA_VAULT_BYTES) continue;
        const b64 = fs.readFileSync(abs).toString('base64');
        await githubPutBase64(repo, `media/${rel}`, b64, `backup media ${rel}`, token);
        mediaSyncedCache.add(mKey);
        if (mediaSyncedCache.size > 1000) mediaSyncedCache.clear();
        mediaSynced += 1;
      } catch {
        // non-fatal single media skip
      }
    }
  }

  return {
    ok: true,
    repo,
    usersCount: snapshot.counts.users,
    postsCount: snapshot.counts.posts,
    usersSynced,
    mediaSynced,
    exportedAt: snapshot.exportedAt,
  };
}

async function restoreVaultFromGitHub(db, config) {
  const token = config?.vaultToken;
  const repo = config?.vaultRepo || 'kkv873679-maker/pixgram-vault';
  if (!token) {
    return { ok: false, skipped: true, reason: 'PIXGRAM_VAULT_TOKEN not configured' };
  }

  const backupFile = await githubGetFile(repo, 'backups/pixgram_db.json', token);
  if (backupFile.exists && backupFile.contentText.trim()) {
    const parsed = JSON.parse(backupFile.contentText);
    const stats = restoreVaultSnapshot(db, parsed);
    return { ok: true, source: 'backups/pixgram_db.json', repo, ...stats };
  }

  // Fallback: scan individual users/*.json files
  const dirUrl = `https://api.github.com/repos/${repo}/contents/users`;
  const dirRes = await fetch(dirUrl, {
    headers: githubHeaders(token),
    signal: AbortSignal.timeout(8000),
  });
  if (!dirRes.ok) {
    return { ok: true, source: 'empty', repo, usersInserted: 0 };
  }
  const items = await dirRes.json();
  if (!Array.isArray(items)) {
    return { ok: true, source: 'empty', repo, usersInserted: 0 };
  }

  const users = [];
  for (const item of items) {
    if (item && item.type === 'file' && item.name.endsWith('.json')) {
      const f = await githubGetFile(repo, `users/${item.name}`, token);
      if (f.exists && f.contentText.trim()) {
        try {
          const parsedUser = JSON.parse(f.contentText);
          if (parsedUser && parsedUser.username && parsedUser.password_hash) {
            users.push(parsedUser);
          }
        } catch {
          // Ignore malformed individual file
        }
      }
    }
  }
  if (!users.length) {
    return { ok: true, source: 'empty', repo, usersInserted: 0 };
  }
  const stats = restoreVaultSnapshot(db, { tables: { users } });
  return { ok: true, source: 'users/*.json', repo, ...stats };
}

function scheduleVaultSync(db, config) {
  if (!config || !config.vaultToken || !db) return;
  const prev = syncTimers.get(db);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    syncTimers.delete(db);
    try {
      // Quick guard in case DB already closed during short-lived tests
      db.prepare('SELECT 1').get();
    } catch {
      return;
    }
    syncVaultToGitHub(db, config).catch((err) => {
      console.error('[PixGram Vault] Auto-sync failed:', err.message);
    });
  }, 1500);
  if (typeof timer.unref === 'function') timer.unref();
  syncTimers.set(db, timer);
}

module.exports = {
  VAULT_VERSION,
  SNAPSHOT_TABLES,
  getSafeUserFilename,
  createVaultSnapshot,
  restoreVaultSnapshot,
  syncVaultToGitHub,
  restoreVaultFromGitHub,
  restoreUploadMediaFromVault,
  scheduleVaultSync,
  githubGetFile,
  githubPutFile,
};
