const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');

function makeMultipartBody(fields, files) {
  const boundary = '----PixGramTestBoundary987654';
  const chunks = [];

  for (const [name, value] of Object.entries(fields || {})) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        'utf8'
      )
    );
  }

  for (const [name, fileOrList] of Object.entries(files || {})) {
    const list = Array.isArray(fileOrList) ? fileOrList : [fileOrList];
    for (const file of list) {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
          'utf8'
        )
      );
      chunks.push(file.data);
      chunks.push(Buffer.from('\r\n', 'utf8'));
    }
  }

  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    boundary,
    body: Buffer.concat(chunks),
  };
}

class CookieClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
  }

  async request(urlPath, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (this.cookie) headers.Cookie = this.cookie;

    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      ...options,
      headers,
    });

    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0];
      if (pair.endsWith('=')) {
        this.cookie = '';
      } else {
        this.cookie = pair;
      }
    }

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, text, json };
  }
}

const SAMPLE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

const SAMPLE_MP4 = Buffer.from('000000146674797069736f6d0000020069736f6d', 'hex');

describe('PixGram Full-Stack API v2', () => {
  let app;
  let baseUrl;
  let tmpDir;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixgram-test-'));
    app = createApp({
      port: 0,
      host: '127.0.0.1',
      dbPath: path.join(tmpDir, 'test.db'),
      uploadDir: path.join(tmpDir, 'uploads'),
      dataDir: tmpDir,
      seed: true,
    });

    await new Promise((resolve) => {
      app.server.listen(0, '127.0.0.1', resolve);
    });
    const addr = app.server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('starts clean with zero fake demo users and supports Gmail signup & email login', async () => {
    const client = new CookieClient(baseUrl);
    const health = await client.request('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.app, 'PixGram');

    const cfg = await client.request('/api/auth/config');
    assert.equal(cfg.status, 200);
    assert.equal(cfg.json.google_enabled, false);

    // No fake demo users or posts exist on clean startup
    const usersRes = await client.request('/api/users/search?q=');
    assert.equal(usersRes.status, 200);
    assert.equal(usersRes.json.users.length, 0);

    const postsRes = await client.request('/api/posts');
    assert.equal(postsRes.status, 200);
    assert.equal(postsRes.json.posts.length, 0);

    // Sign up with Gmail without manually providing username -> auto-derived
    const regGmail = await client.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'Rahul.Sharma@gmail.com',
        password: 'password123',
        full_name: 'Rahul Sharma',
      }),
    });
    assert.equal(regGmail.status, 201);
    assert.equal(regGmail.json.user.username, 'rahul.sharma');
    assert.equal(regGmail.json.user.email, 'rahul.sharma@gmail.com');

    await client.request('/api/auth/logout', { method: 'POST' });

    // Log back in using Gmail address
    const emailLogin = await client.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'rahul.sharma@gmail.com', password: 'password123' }),
    });
    assert.equal(emailLogin.status, 200);
    assert.equal(emailLogin.json.user.username, 'rahul.sharma');
  });

  it('registers users, edits profile & avatar, and enforces file validation', async () => {
    const client = new CookieClient(baseUrl);
    const reg = await client.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'maya_photo',
        email: 'maya@example.com',
        password: 'password123',
        full_name: 'Maya Rao',
      }),
    });
    assert.equal(reg.status, 201);

    const dup = await client.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'maya_photo',
        email: 'maya2@example.com',
        password: 'password123',
      }),
    });
    assert.equal(dup.status, 409);

    const badForm = makeMultipartBody(
      { full_name: 'Maya Updated' },
      { avatar: { filename: 'evil.png', contentType: 'image/png', data: Buffer.from('<script>alert(1)</script>') } }
    );
    const badAvatarRes = await client.request('/api/users/me', {
      method: 'PUT',
      headers: { 'Content-Type': `multipart/form-data; boundary=${badForm.boundary}` },
      body: badForm.body,
    });
    assert.equal(badAvatarRes.status, 400);

    const okForm = makeMultipartBody(
      { full_name: 'Maya Updated', bio: 'Hello PixGram!', website: 'maya.art' },
      { avatar: { filename: 'avatar.png', contentType: 'image/png', data: SAMPLE_PNG } }
    );
    const okRes = await client.request('/api/users/me', {
      method: 'PUT',
      headers: { 'Content-Type': `multipart/form-data; boundary=${okForm.boundary}` },
      body: okForm.body,
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.user.bio, 'Hello PixGram!');
  });

  it('supports multi-photo Carousels, Edit Post, Reels Range 206, Stories, Highlights, DM Notes, Reactions & Media', async () => {
    const author = new CookieClient(baseUrl);
    await author.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'creator_one',
        email: 'c1@example.com',
        password: 'password123',
      }),
    });

    // Multi-photo Carousel post (2 images)
    const carouselForm = makeMultipartBody(
      { caption: 'Carousel trip', location: 'Manali' },
      {
        media: [
          { filename: 'slide1.png', contentType: 'image/png', data: SAMPLE_PNG },
          { filename: 'slide2.png', contentType: 'image/png', data: SAMPLE_PNG },
        ],
      }
    );
    const postRes = await author.request('/api/posts', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${carouselForm.boundary}` },
      body: carouselForm.body,
    });
    assert.equal(postRes.status, 201);
    const postId = postRes.json.post.id;
    assert.equal(postRes.json.post.media.length, 2);

    // Edit post caption & location
    const editRes = await author.request(`/api/posts/${postId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caption: 'Updated carousel!', location: 'Kasol' }),
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.json.post.caption, 'Updated carousel!');
    assert.equal(editRes.json.post.location, 'Kasol');

    // Reel video upload & Range 206 streaming
    const vidForm = makeMultipartBody(
      { caption: 'My first reel' },
      { media: { filename: 'clip.mp4', contentType: 'video/mp4', data: SAMPLE_MP4 } }
    );
    const reelRes = await author.request('/api/posts', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${vidForm.boundary}` },
      body: vidForm.body,
    });
    assert.equal(reelRes.status, 201);
    const rangeRes = await fetch(`${baseUrl}${reelRes.json.post.media_url}`, {
      headers: { Range: 'bytes=0-3' },
    });
    assert.equal(rangeRes.status, 206);

    // Create Story & Highlight
    const storyForm = makeMultipartBody(
      { caption_text: 'Live from mountains!' },
      { media: { filename: 'story.png', contentType: 'image/png', data: SAMPLE_PNG } }
    );
    const storyRes = await author.request('/api/stories', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${storyForm.boundary}` },
      body: storyForm.body,
    });
    assert.equal(storyRes.status, 201);
    const storyId = storyRes.json.story.id;

    const hlForm = makeMultipartBody(
      { title: 'Trips' },
      { media: { filename: 'hl.png', contentType: 'image/png', data: SAMPLE_PNG } }
    );
    const hlRes = await author.request('/api/highlights', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${hlForm.boundary}` },
      body: hlForm.body,
    });
    assert.equal(hlRes.status, 201);
    assert.equal(hlRes.json.highlight.title, 'Trips');

    // Second user interacts with story, post, notes, and DM
    const fan = new CookieClient(baseUrl);
    await fan.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'fan_two',
        email: 'f2@example.com',
        password: 'password123',
      }),
    });

    // View story & reply to story
    const viewRes = await fan.request(`/api/stories/${storyId}/view`, { method: 'POST' });
    assert.equal(viewRes.status, 200);
    assert.equal(viewRes.json.views_count, 1);

    const viewersList = await author.request(`/api/stories/${storyId}/viewers`);
    assert.equal(viewersList.status, 200);
    assert.equal(viewersList.json.viewers[0].username, 'fan_two');

    const storyReply = await fan.request(`/api/stories/${storyId}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Love this story!' }),
    });
    assert.equal(storyReply.status, 201);

    // Note create & fetch
    const noteRes = await fan.request('/api/messages/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Exploring PixGram!' }),
    });
    assert.equal(noteRes.status, 201);

    // DM media upload + message reaction
    const dmMediaForm = makeMultipartBody(
      { text: 'Look at this photo' },
      { media: { filename: 'dm.png', contentType: 'image/png', data: SAMPLE_PNG } }
    );
    const dmMediaRes = await fan.request('/api/messages/with/creator_one', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${dmMediaForm.boundary}` },
      body: dmMediaForm.body,
    });
    assert.equal(dmMediaRes.status, 201);
    assert.ok(dmMediaRes.json.message.media_url.startsWith('/uploads/'));

    const msgId = dmMediaRes.json.message.id;
    const reactRes = await author.request(`/api/messages/${msgId}/react`, { method: 'POST' });
    assert.equal(reactRes.status, 200);
    assert.equal(reactRes.json.is_liked, true);

    const thread = await author.request('/api/messages/with/fan_two');
    assert.equal(thread.status, 200);
    assert.equal(thread.json.messages.length, 2);
    assert.equal(thread.json.messages[0].shared_story.id, storyId);
    assert.equal(thread.json.messages[1].is_liked, true);

    // Author deletes own post & story
    assert.equal((await author.request(`/api/posts/${postId}`, { method: 'DELETE' })).status, 200);
    assert.equal((await author.request(`/api/stories/${storyId}`, { method: 'DELETE' })).status, 200);
  });

  it('supports Private Accounts & Follow Requests, Vanish Chat, Voice Notes, WebRTC Call Signaling, and PixAI', async () => {
    const alice = new CookieClient(baseUrl);
    await alice.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice_priv', email: 'alice@example.com', password: 'password123' }),
    });

    // Switch Alice to private account & create a post
    const privRes = await alice.request('/api/users/me', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_private: true }),
    });
    assert.equal(privRes.status, 200);
    assert.equal(privRes.json.user.is_private, true);

    const postForm = makeMultipartBody(
      { caption: 'Secret mountain photo' },
      { media: { filename: 'p.png', contentType: 'image/png', data: SAMPLE_PNG } }
    );
    await alice.request('/api/posts', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${postForm.boundary}` },
      body: postForm.body,
    });

    const bob = new CookieClient(baseUrl);
    await bob.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bob_caller', email: 'bob@example.com', password: 'password123' }),
    });

    // Bob cannot see Alice's posts before follow approval
    const lockedProfile = await bob.request('/api/users/alice_priv');
    assert.equal(lockedProfile.status, 200);
    assert.equal(lockedProfile.json.user.can_view_posts, false);
    assert.equal(lockedProfile.json.posts.length, 0);

    // Bob sends follow request -> pending
    const reqFollow = await bob.request('/api/users/alice_priv/follow', { method: 'POST' });
    assert.equal(reqFollow.status, 200);
    assert.equal(reqFollow.json.is_following, false);
    assert.equal(reqFollow.json.has_pending_request, true);

    // Alice sees pending request in notifications and accepts
    const notifs = await alice.request('/api/notifications');
    assert.equal(notifs.status, 200);
    assert.equal(notifs.json.follow_requests.length, 1);
    assert.equal(notifs.json.follow_requests[0].actor.username, 'bob_caller');

    const acceptRes = await alice.request('/api/users/follow-requests/bob_caller/accept', { method: 'POST' });
    assert.equal(acceptRes.status, 200);

    // Bob can now see Alice's post!
    const unlockedProfile = await bob.request('/api/users/alice_priv');
    assert.equal(unlockedProfile.json.user.can_view_posts, true);
    assert.equal(unlockedProfile.json.posts.length, 1);

    // Typing indicator sets true while typing, then clears on message send
    await bob.request('/api/messages/with/alice_priv/typing', { method: 'POST' });
    const typingThread = await alice.request('/api/messages/with/bob_caller');
    assert.equal(typingThread.json.peer_is_typing, true);

    // Vanish mode private chat + voice note (.ogg)
    const vanishMsg = await bob.request('/api/messages/with/alice_priv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Top secret vanish msg', is_vanish: true }),
    });
    assert.equal(vanishMsg.status, 201);
    assert.equal(vanishMsg.json.message.is_vanish, true);

    const SAMPLE_OGG = Buffer.from('4f67675300020000000000000000', 'hex');
    const voiceForm = makeMultipartBody(
      { is_vanish: 'false' },
      { media: { filename: 'voice.ogg', contentType: 'audio/ogg', data: SAMPLE_OGG } }
    );
    const voiceRes = await bob.request('/api/messages/with/alice_priv', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${voiceForm.boundary}` },
      body: voiceForm.body,
    });
    assert.equal(voiceRes.status, 201);
    assert.equal(voiceRes.json.message.media_type, 'audio');

    const aliceThread = await alice.request('/api/messages/with/bob_caller');
    assert.equal(aliceThread.json.messages.length, 2);
    assert.equal(aliceThread.json.peer_is_typing, false);

    const clearVanish = await alice.request('/api/messages/with/bob_caller/vanish', { method: 'DELETE' });
    assert.equal(clearVanish.status, 200);
    assert.equal(clearVanish.json.cleared, 1);

    // WebRTC Call Signaling
    const sigRes = await bob.request('/api/calls/signal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target_username: 'alice_priv',
        call_id: 'call_test_1',
        call_type: 'video',
        signal_type: 'ringing',
      }),
    });
    assert.equal(sigRes.status, 201);

    // Background peek does not consume the signal
    const peekAlice = await alice.request('/api/calls/poll?peek=1');
    assert.equal(peekAlice.status, 200);
    assert.equal(peekAlice.json.signals.length, 1);

    const pollAlice = await alice.request('/api/calls/poll');
    assert.equal(pollAlice.status, 200);
    assert.equal(pollAlice.json.signals.length, 1);
    assert.equal(pollAlice.json.signals[0].signal_type, 'ringing');
    assert.equal(pollAlice.json.signals[0].caller.username, 'bob_caller');

    // Consumed signals should not repeat
    const pollAlice2 = await alice.request('/api/calls/poll');
    assert.equal(pollAlice2.json.signals.length, 0);

    // PixAI Assistant + Caption Mode
    const aiChat = await bob.request('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Trending posts dikhao', mode: 'chat' }),
    });
    assert.equal(aiChat.status, 201);
    assert.ok(aiChat.json.reply.length > 10);

    const aiCaption = await bob.request('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'sunset mountains', mode: 'caption' }),
    });
    assert.equal(aiCaption.status, 200);
    assert.ok(aiCaption.json.reply.includes('#'));

    const aiHistory = await bob.request('/api/ai/messages');
    assert.equal(aiHistory.status, 200);
    assert.equal(aiHistory.json.messages.length, 2);

    // Music Catalog + Attaching Built-in & Custom Songs to Posts and Stories
    const musicList = await bob.request('/api/music');
    assert.equal(musicList.status, 200);
    assert.ok(musicList.json.tracks.length >= 10);

    const desiList = await bob.request('/api/music?q=desi');
    assert.equal(desiList.status, 200);
    assert.ok(desiList.json.tracks.some((t) => t.url === '/music/desi_beat.mp3'));

    // Post with built-in catalog song
    const catalogPostForm = makeMultipartBody(
      {
        caption: 'Vibe check with built-in track',
        music_url: '/music/golden_lofi.mp3',
        music_start: '4',
      },
      { media: { filename: 'lofi.png', contentType: 'image/png', data: SAMPLE_PNG } }
    );
    const catalogPostRes = await bob.request('/api/posts', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${catalogPostForm.boundary}` },
      body: catalogPostForm.body,
    });
    assert.equal(catalogPostRes.status, 201);
    assert.equal(catalogPostRes.json.post.music.url, '/music/golden_lofi.mp3');
    assert.equal(catalogPostRes.json.post.music.title, 'Golden Hour Lo-Fi');
    assert.equal(catalogPostRes.json.post.music.start, 4);

    // Story with built-in song
    const storyMusicForm = makeMultipartBody(
      {
        caption_text: 'Evening drive',
        music_url: '/music/desi_beat.mp3',
        music_start: '2',
      },
      { media: { filename: 'story.png', contentType: 'image/png', data: SAMPLE_PNG } }
    );
    const storyMusicRes = await bob.request('/api/stories', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${storyMusicForm.boundary}` },
      body: storyMusicForm.body,
    });
    assert.equal(storyMusicRes.status, 201);
    assert.equal(storyMusicRes.json.story.music.url, '/music/desi_beat.mp3');

    const storiesFeed = await alice.request('/api/stories');
    assert.equal(storiesFeed.status, 200);
    const bobStories = storiesFeed.json.groups.find((g) => g.user.username === 'bob_caller');
    assert.ok(bobStories);
    assert.equal(bobStories.stories[0].music.title, 'Desi Beat Drop');

    // Post with custom phone MP3 upload + delete cleanup check
    const SAMPLE_MP3 = Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00', 'binary'), Buffer.from('\xff\xfb\x90\x00test', 'binary')]);
    const customMusicForm = makeMultipartBody(
      {
        caption: 'My custom phone song',
        music_title: 'Kesariya Remix',
        music_artist: 'Phone Audio',
        music_start: '3',
      },
      {
        media: { filename: 'cover.png', contentType: 'image/png', data: SAMPLE_PNG },
        music: { filename: 'kesariya.mp3', contentType: 'audio/mpeg', data: SAMPLE_MP3 },
      }
    );
    const customPostRes = await bob.request('/api/posts', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${customMusicForm.boundary}` },
      body: customMusicForm.body,
    });
    assert.equal(customPostRes.status, 201);
    const customMusicUrl = customPostRes.json.post.music.url;
    assert.ok(customMusicUrl.startsWith('/uploads/music_'));
    assert.equal(customPostRes.json.post.music.title, 'Kesariya Remix');
    assert.equal(customPostRes.json.post.music.start, 3);

    const mp3Filename = path.basename(customMusicUrl);
    const mp3DiskPath = path.join(tmpDir, 'uploads', mp3Filename);
    assert.equal(fs.existsSync(mp3DiskPath), true);

    const fetchedSong = await bob.request(customMusicUrl);
    assert.equal(fetchedSong.status, 200);

    const delCustomPost = await bob.request(`/api/posts/${customPostRes.json.post.id}`, {
      method: 'DELETE',
    });
    assert.equal(delCustomPost.status, 200);
    assert.equal(fs.existsSync(mp3DiskPath), false);

    // Reject untrusted remote stream URLs (SSRF protection)
    const badStream = await bob.request('/api/music/stream?url=' + encodeURIComponent('https://evil.example.com/a.mp3'));
    assert.equal(badStream.status, 400);

    // Trusted Audius full-track stream URL stored cleanly
    const audiusTrackForm = makeMultipartBody(
      {
        caption: 'Audius full-length track test',
        music_url: 'https://discoveryprovider.audius.co/v1/tracks/mRqz49r/stream?app_name=pixgram',
        music_cover: 'https://v.monophonic.digital/content/demo/150x150.jpg',
        music_title: 'Audius Full Mix',
        music_artist: 'Independent Artist',
        music_start: '12',
      },
      { media: { filename: 'aud.png', contentType: 'image/png', data: SAMPLE_PNG } }
    );
    const audiusPostRes = await bob.request('/api/posts', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${audiusTrackForm.boundary}` },
      body: audiusTrackForm.body,
    });
    assert.equal(audiusPostRes.status, 201);
    assert.equal(audiusPostRes.json.post.music.title, 'Audius Full Mix');
    assert.equal(audiusPostRes.json.post.music.start, 12);

    // Trusted Apple iTunes song URL + cover art stored cleanly + editable via PUT
    const trustedTrackForm = makeMultipartBody(
      {
        caption: 'Insta style trending track post',
        music_url: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview221/v4/demo.m4a',
        music_cover: 'https://is1-ssl.mzstatic.com/image/thumb/demo/300x300bb.jpg',
        music_title: 'Kesariya',
        music_artist: 'Arijit Singh',
        music_start: '7',
      },
      { media: { filename: 'insta.png', contentType: 'image/png', data: SAMPLE_PNG } }
    );
    const trustedPostRes = await bob.request('/api/posts', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${trustedTrackForm.boundary}` },
      body: trustedTrackForm.body,
    });
    assert.equal(trustedPostRes.status, 201);
    assert.equal(trustedPostRes.json.post.music.title, 'Kesariya');
    assert.equal(
      trustedPostRes.json.post.music.cover,
      'https://is1-ssl.mzstatic.com/image/thumb/demo/300x300bb.jpg'
    );

    const clearMusicRes = await bob.request(`/api/posts/${trustedPostRes.json.post.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ music: null }),
    });
    assert.equal(clearMusicRes.status, 200);
    assert.equal(clearMusicRes.json.post.music, null);

    // Instagram Pack: Pin/Archive/Tagged/Views, Comment Reply/Like/Pin, Close Friends + Story Poll, Collections, Insights, DM Reply/Unsend/Theme/Group
    const igPostForm = makeMultipartBody(
      {
        caption: 'Tagged photo with @alice_priv',
        tagged_users: '@alice_priv',
        music_url: '/music/golden_lofi.mp3',
        comments_disabled: 'false',
        hide_likes: 'true',
      },
      { media: { filename: 'tag.png', contentType: 'image/png', data: SAMPLE_PNG } }
    );
    const igPostRes = await bob.request('/api/posts', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${igPostForm.boundary}` },
      body: igPostForm.body,
    });
    assert.equal(igPostRes.status, 201);
    const igPostId = igPostRes.json.post.id;
    assert.deepEqual(igPostRes.json.post.tagged_users, ['alice_priv']);
    assert.equal(igPostRes.json.post.hide_likes, true);

    const viewRes = await alice.request(`/api/posts/${igPostId}/view`, { method: 'POST' });
    assert.equal(viewRes.status, 200);
    assert.equal(viewRes.json.views_count, 1);

    const audioPosts = await alice.request('/api/posts/audio?url=' + encodeURIComponent('/music/golden_lofi.mp3'));
    assert.equal(audioPosts.status, 200);
    assert.ok(audioPosts.json.posts.length >= 2);

    const taggedTab = await alice.request('/api/users/alice_priv/tagged');
    assert.equal(taggedTab.status, 200);
    assert.ok(taggedTab.json.posts.some((p) => p.id === igPostId));

    // Threaded comment reply, like & pin
    const cParent = await alice.request(`/api/posts/${igPostId}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'First parent comment' }),
    });
    assert.equal(cParent.status, 201);
    const cReply = await bob.request(`/api/posts/${igPostId}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Reply under parent', parent_id: cParent.json.comment.id }),
    });
    assert.equal(cReply.status, 201);
    assert.equal(cReply.json.comment.parent_id, cParent.json.comment.id);

    const cLike = await bob.request(`/api/comments/${cParent.json.comment.id}/like`, { method: 'POST' });
    assert.equal(cLike.status, 200);
    assert.equal(cLike.json.likes_count, 1);

    const cPin = await bob.request(`/api/comments/${cParent.json.comment.id}/pin`, { method: 'POST' });
    assert.equal(cPin.status, 200);
    assert.equal(cPin.json.is_pinned, true);

    // Pin & Archive post + Insights + Collections
    const pinPost = await bob.request(`/api/posts/${igPostId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_pinned: true }),
    });
    assert.equal(pinPost.status, 200);
    assert.equal(pinPost.json.post.is_pinned, true);

    const colRes = await alice.request('/api/users/collections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Favorites' }),
    });
    assert.equal(colRes.status, 201);
    await alice.request(`/api/posts/${igPostId}/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ collection_id: colRes.json.collection.id }),
    });
    const colSaved = await alice.request(`/api/users/alice_priv/saved?collection_id=${colRes.json.collection.id}`);
    assert.equal(colSaved.status, 200);
    assert.equal(colSaved.json.posts.length, 1);

    const insRes = await bob.request('/api/users/insights');
    assert.equal(insRes.status, 200);
    assert.ok(insRes.json.insights.total_views >= 1);

    // Close Friends story + Poll vote + Stories Archive
    await bob.request('/api/users/close-friends/alice_priv', { method: 'POST' });
    const cfPollForm = makeMultipartBody(
      {
        audience: 'close_friends',
        sticker_json: JSON.stringify({ type: 'poll', question: 'Best song?', options: ['A', 'B'] }),
      },
      { media: { filename: 'cf.png', contentType: 'image/png', data: SAMPLE_PNG } }
    );
    const cfStory = await bob.request('/api/stories', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${cfPollForm.boundary}` },
      body: cfPollForm.body,
    });
    assert.equal(cfStory.status, 201);
    assert.equal(cfStory.json.story.audience, 'close_friends');

    const voteRes = await alice.request(`/api/stories/${cfStory.json.story.id}/vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ option_index: 0 }),
    });
    assert.equal(voteRes.status, 200);
    assert.deepEqual(voteRes.json.votes, [1, 0]);

    const storyArc = await bob.request('/api/stories/archive');
    assert.equal(storyArc.status, 200);
    assert.ok(storyArc.json.stories.length >= 2);

    // DM Quote Reply, Unsend, Theme & Group Chat
    const msg1 = await bob.request('/api/messages/with/alice_priv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'First msg' }),
    });
    const msg2 = await alice.request('/api/messages/with/bob_caller', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Quoted reply', reply_to_id: msg1.json.message.id }),
    });
    assert.equal(msg2.status, 201);
    assert.equal(msg2.json.message.replied_message.id, msg1.json.message.id);

    const themeRes = await bob.request('/api/messages/with/alice_priv/theme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: 'ocean' }),
    });
    assert.equal(themeRes.status, 200);
    assert.equal(themeRes.json.theme, 'ocean');

    const unsendRes = await alice.request(`/api/messages/${msg2.json.message.id}`, { method: 'DELETE' });
    assert.equal(unsendRes.status, 200);

    const grpCreate = await bob.request('/api/messages/groups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Friends Squad', usernames: ['alice_priv'] }),
    });
    assert.equal(grpCreate.status, 201);
    const grpPost = await alice.request(`/api/messages/groups/${grpCreate.json.group.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello squad!' }),
    });
    assert.equal(grpPost.status, 201);
    const grpList = await alice.request('/api/messages/groups');
    assert.equal(grpList.json.groups.length, 1);

    // App version & auto-update metadata endpoint
    const appVer = await alice.request('/api/app-version');
    assert.equal(appVer.status, 200);
    assert.equal(appVer.json.version, '5.0.03');
    assert.equal(appVer.json.apk_version_code, 10);
    assert.ok(Array.isArray(appVer.json.changelog) && appVer.json.changelog.length > 0);
  });
});
