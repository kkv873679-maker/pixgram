const { hashPassword } = require('./utils/auth');

function seedExtrasIfMissing(db) {
  const now = Date.now();
  const min = 60 * 1000;
  const hour = 60 * min;

  const userRows = db.prepare('SELECT id, username FROM users').all();
  if (userRows.length === 0) return;

  const userIds = {};
  for (const r of userRows) {
    userIds[r.username] = r.id;
  }

  // Seed active Stories if none exist
  const storyCount = Number(db.prepare('SELECT COUNT(*) AS count FROM stories').get()?.count || 0);
  if (storyCount === 0) {
    const insertStory = db.prepare(
      `INSERT INTO stories (user_id, media_url, media_type, caption_text, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const addStory = (uname, mediaUrl, mediaType, caption, ageMs) => {
      const uid = userIds[uname];
      if (!uid) return;
      const createdAt = now - ageMs;
      insertStory.run(uid, mediaUrl, mediaType, caption, createdAt, createdAt + 24 * hour);
    };

    addStory('priya_vibes', '/seed/post_2.jpg', 'image', 'Mumbai nights hit different 🌃✨', 2 * hour);
    addStory('priya_vibes', '/seed/reel_1.mp4', 'video', 'Golden hour edit preview 🎬', 45 * min);
    addStory('rohan_travels', '/seed/post_3.jpg', 'image', 'Morning espresso ritual ☕💛', 3 * hour);
    addStory('neha_artstudio', '/seed/post_4.jpg', 'image', 'Fresh geometric canvas drop 🎨', 5 * hour);
    addStory('dev_codes', '/seed/post_5.jpg', 'image', 'Shipping PixGram v2 tonight ⚡', 90 * min);
  }

  // Seed Profile Highlights if none exist
  const hlCount = Number(db.prepare('SELECT COUNT(*) AS count FROM highlights').get()?.count || 0);
  if (hlCount === 0 && userIds.aarav_clicks) {
    const insertHl = db.prepare(
      'INSERT INTO highlights (user_id, title, cover_url, created_at) VALUES (?, ?, ?, ?)'
    );
    const insertHlItem = db.prepare(
      'INSERT INTO highlight_items (highlight_id, media_url, media_type, caption_text, created_at) VALUES (?, ?, ?, ?, ?)'
    );

    const h1 = Number(
      insertHl.run(userIds.aarav_clicks, 'Mountains', '/seed/post_1.jpg', now - 10 * hour).lastInsertRowid
    );
    insertHlItem.run(h1, '/seed/post_1.jpg', 'image', 'Manali ridge at sunset 🏔️', now - 10 * hour);
    insertHlItem.run(h1, '/seed/post_6.jpg', 'image', 'Golden evening vibes 🌅', now - 9 * hour);

    const h2 = Number(
      insertHl.run(userIds.aarav_clicks, 'Coffee', '/seed/post_3.jpg', now - 8 * hour).lastInsertRowid
    );
    insertHlItem.run(h2, '/seed/post_3.jpg', 'image', 'Best latte in town ☕', now - 8 * hour);

    if (userIds.priya_vibes) {
      const h3 = Number(
        insertHl.run(userIds.priya_vibes, 'City Nights', '/seed/post_2.jpg', now - 7 * hour).lastInsertRowid
      );
      insertHlItem.run(h3, '/seed/post_2.jpg', 'image', 'Marine Drive rain ✨', now - 7 * hour);
    }
  }

  // Seed 24h DM Notes if none exist
  const noteCount = Number(db.prepare('SELECT COUNT(*) AS count FROM notes').get()?.count || 0);
  if (noteCount === 0) {
    const insertNote = db.prepare(
      `INSERT OR IGNORE INTO notes (user_id, text, created_at, expires_at) VALUES (?, ?, ?, ?)`
    );
    const addNote = (uname, text, ageMs) => {
      const uid = userIds[uname];
      if (!uid) return;
      const createdAt = now - ageMs;
      insertNote.run(uid, text, createdAt, createdAt + 24 * hour);
    };

    addNote('priya_vibes', 'Editing a new travel reel 🎬✨', 35 * min);
    addNote('rohan_travels', 'Who is up for chai? ☕', 1 * hour);
    addNote('dev_codes', 'Dark mode > everything 💻', 2 * hour);
    addNote('neha_artstudio', 'Open for art collabs 🎨', 3 * hour);
  }
}

function seedIfEmpty(db) {
  const countRow = db.prepare('SELECT COUNT(*) AS count FROM users').get();
  if (Number(countRow?.count || 0) > 0) {
    seedExtrasIfMissing(db);
    return false;
  }

  const now = Date.now();
  const min = 60 * 1000;
  const hour = 60 * min;

  const defaultPassHash = hashPassword('vibegram123');

  const users = [
    {
      username: 'aarav_clicks',
      email: 'aarav@pixgram.app',
      full_name: 'Aarav Sharma',
      bio: 'Chasing golden hours & mountain trails 🏔️📸\nDelhi • Travel • Street',
      avatar_url: '/seed/avatar_aarav.png',
      website: 'pixgram.app/aarav',
      is_verified: 1,
      created_at: now - 30 * hour,
    },
    {
      username: 'priya_vibes',
      email: 'priya@pixgram.app',
      full_name: 'Priya Verma',
      bio: 'Coffee, city nights & creative reels ✨☕\nMumbai',
      avatar_url: '/seed/avatar_priya.png',
      website: '',
      is_verified: 1,
      created_at: now - 28 * hour,
    },
    {
      username: 'rohan_travels',
      email: 'rohan@pixgram.app',
      full_name: 'Rohan Mehta',
      bio: 'Beaches, sunsets & slow mornings 🌊🌴',
      avatar_url: '/seed/avatar_rohan.png',
      website: '',
      is_verified: 0,
      created_at: now - 26 * hour,
    },
    {
      username: 'neha_artstudio',
      email: 'neha@pixgram.app',
      full_name: 'Neha Kapoor',
      bio: 'Colors, shapes & minimalist illustration 🎨✨',
      avatar_url: '/seed/avatar_neha.png',
      website: 'nehaart.studio',
      is_verified: 0,
      created_at: now - 24 * hour,
    },
    {
      username: 'dev_codes',
      email: 'dev@pixgram.app',
      full_name: 'Dev Patel',
      bio: 'Late night code & clean UI setups 💻⚡',
      avatar_url: '/seed/avatar_dev.png',
      website: '',
      is_verified: 1,
      created_at: now - 22 * hour,
    },
  ];

  const insertUser = db.prepare(
    `INSERT INTO users (username, email, password_hash, full_name, bio, avatar_url, website, is_verified, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const userIds = {};
  for (const u of users) {
    const res = insertUser.run(
      u.username,
      u.email,
      defaultPassHash,
      u.full_name,
      u.bio,
      u.avatar_url,
      u.website,
      u.is_verified,
      u.created_at
    );
    userIds[u.username] = Number(res.lastInsertRowid);
  }

  const posts = [
    {
      user: 'aarav_clicks',
      media: [
        { url: '/seed/post_1.jpg', type: 'image' },
        { url: '/seed/post_6.jpg', type: 'image' },
      ],
      caption: 'Caught the calmest sunset over the ridge today. Swipe for the coastal glow! 🌅🏔️ #goldenhour #mountains',
      location: 'Manali, Himachal',
      created_at: now - 16 * hour,
    },
    {
      user: 'priya_vibes',
      media: [{ url: '/seed/reel_1.mp4', type: 'video' }],
      caption: 'Golden hour motion vibes ✨ Double-tap if you love warm edits! #reels #pixgram',
      location: 'Bandra, Mumbai',
      created_at: now - 13 * hour,
    },
    {
      user: 'priya_vibes',
      media: [{ url: '/seed/post_2.jpg', type: 'image' }],
      caption: 'Neon reflections after midnight rain. City lights hit differently 🌃✨',
      location: 'Marine Drive, Mumbai',
      created_at: now - 10 * hour,
    },
    {
      user: 'rohan_travels',
      media: [{ url: '/seed/post_3.jpg', type: 'image' }],
      caption: 'First cup before the day begins. Latte art game getting stronger ☕💛',
      location: 'Jaipur Cafe',
      created_at: now - 7 * hour,
    },
    {
      user: 'neha_artstudio',
      media: [
        { url: '/seed/post_4.jpg', type: 'image' },
        { url: '/seed/post_5.jpg', type: 'image' },
        { url: '/seed/post_1.jpg', type: 'image' },
      ],
      caption: 'Studio moodboard dump 🎨 Swipe through the series!',
      location: 'Indiranagar, Bengaluru',
      created_at: now - 5 * hour,
    },
    {
      user: 'dev_codes',
      media: [{ url: '/seed/reel_2.mp4', type: 'video' }],
      caption: 'Midnight city pulse reel — built right on mobile! 🚀🔥 #nightvibes #creative',
      location: 'Hyderabad',
      created_at: now - 3 * hour,
    },
    {
      user: 'dev_codes',
      media: [{ url: '/seed/post_5.jpg', type: 'image' }],
      caption: 'Clean desk, dark theme, fresh espresso, shipping new features tonight 💻⚡',
      location: 'CyberHub',
      created_at: now - 90 * min,
    },
    {
      user: 'rohan_travels',
      media: [{ url: '/seed/post_6.jpg', type: 'image' }],
      caption: 'Salt air and orange skies at dusk 🌊🌅 Nothing beats coastal evenings.',
      location: 'Goa Coast',
      created_at: now - 35 * min,
    },
  ];

  const insertPost = db.prepare(
    `INSERT INTO posts (user_id, media_url, media_type, caption, location, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const insertPostMedia = db.prepare(
    `INSERT INTO post_media (post_id, media_url, media_type, position) VALUES (?, ?, ?, ?)`
  );

  const postIds = [];
  for (const p of posts) {
    const primary = p.media[0];
    const res = insertPost.run(
      userIds[p.user],
      primary.url,
      primary.type,
      p.caption,
      p.location,
      p.created_at
    );
    const pid = Number(res.lastInsertRowid);
    p.media.forEach((m, idx) => insertPostMedia.run(pid, m.url, m.type, idx));
    postIds.push(pid);
  }

  // Follow graph
  const followPairs = [
    ['aarav_clicks', 'priya_vibes'],
    ['aarav_clicks', 'rohan_travels'],
    ['aarav_clicks', 'neha_artstudio'],
    ['priya_vibes', 'aarav_clicks'],
    ['priya_vibes', 'neha_artstudio'],
    ['priya_vibes', 'dev_codes'],
    ['rohan_travels', 'aarav_clicks'],
    ['rohan_travels', 'priya_vibes'],
    ['neha_artstudio', 'aarav_clicks'],
    ['neha_artstudio', 'priya_vibes'],
    ['dev_codes', 'aarav_clicks'],
  ];
  const insertFollow = db.prepare(
    'INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)'
  );
  for (const [f1, f2] of followPairs) {
    insertFollow.run(userIds[f1], userIds[f2], now - 12 * hour);
  }

  // Likes
  const likePairs = [
    ['priya_vibes', postIds[0]],
    ['rohan_travels', postIds[0]],
    ['neha_artstudio', postIds[0]],
    ['aarav_clicks', postIds[1]],
    ['rohan_travels', postIds[1]],
    ['dev_codes', postIds[1]],
    ['aarav_clicks', postIds[2]],
    ['neha_artstudio', postIds[2]],
    ['priya_vibes', postIds[3]],
    ['aarav_clicks', postIds[4]],
    ['priya_vibes', postIds[5]],
    ['aarav_clicks', postIds[6]],
    ['priya_vibes', postIds[7]],
  ];
  const insertLike = db.prepare(
    'INSERT OR IGNORE INTO likes (user_id, post_id, created_at) VALUES (?, ?, ?)'
  );
  for (const [u, pid] of likePairs) {
    insertLike.run(userIds[u], pid, now - 2 * hour);
  }

  // Saves
  db.prepare('INSERT OR IGNORE INTO saves (user_id, post_id, created_at) VALUES (?, ?, ?)').run(
    userIds.aarav_clicks,
    postIds[2],
    now - hour
  );
  db.prepare('INSERT OR IGNORE INTO saves (user_id, post_id, created_at) VALUES (?, ?, ?)').run(
    userIds.aarav_clicks,
    postIds[4],
    now - 45 * min
  );

  // Comments
  const insertComment = db.prepare(
    'INSERT INTO comments (post_id, user_id, text, created_at) VALUES (?, ?, ?, ?)'
  );
  insertComment.run(postIds[0], userIds.priya_vibes, 'Those sunset colors look unreal! 🔥', now - 14 * hour);
  insertComment.run(postIds[0], userIds.rohan_travels, 'Take me on the next Manali trek!', now - 12 * hour);
  insertComment.run(postIds[1], userIds.aarav_clicks, 'Super smooth reel transition ✨', now - 11 * hour);
  insertComment.run(postIds[2], userIds.neha_artstudio, 'Love the neon blue & magenta contrast!', now - 8 * hour);
  insertComment.run(postIds[6], userIds.priya_vibes, 'Cleanest desk setup on the feed 👌', now - 50 * min);
  insertComment.run(postIds[7], userIds.aarav_clicks, 'Goa sunsets never disappoint 😍', now - 20 * min);

  // Notifications
  const insertNotif = db.prepare(
    `INSERT INTO notifications (recipient_id, actor_id, type, post_id, comment_text, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`
  );
  insertNotif.run(userIds.aarav_clicks, userIds.priya_vibes, 'like', postIds[0], '', now - 3 * hour);
  insertNotif.run(
    userIds.aarav_clicks,
    userIds.priya_vibes,
    'comment',
    postIds[0],
    'Those sunset colors look unreal! 🔥',
    now - 2 * hour
  );
  insertNotif.run(userIds.aarav_clicks, userIds.dev_codes, 'follow', null, '', now - 25 * min);

  // Sample DM conversation
  const insertMsg = db.prepare(
    `INSERT INTO messages (sender_id, receiver_id, text, post_id, is_liked, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  insertMsg.run(
    userIds.priya_vibes,
    userIds.aarav_clicks,
    'Hey Aarav! That Manali sunset carousel is amazing 🙌',
    postIds[0],
    1,
    1,
    now - 90 * min
  );
  insertMsg.run(
    userIds.aarav_clicks,
    userIds.priya_vibes,
    'Thanks Priya! Just posted it before heading down the trail.',
    null,
    0,
    1,
    now - 75 * min
  );
  insertMsg.run(
    userIds.priya_vibes,
    userIds.aarav_clicks,
    'Did you see the new Stories & Reels update on PixGram?',
    null,
    0,
    0,
    now - 15 * min
  );

  seedExtrasIfMissing(db);
  return true;
}

module.exports = { seedIfEmpty, seedExtrasIfMissing };
