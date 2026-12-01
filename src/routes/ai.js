const { toPlainAll } = require('../db');
const { HttpError, sendJson, readJsonBody } = require('../utils/http');
const { sanitizeText } = require('../utils/validate');
const { requireAuth } = require('./helpers');

async function callExternalGemini(prompt, userContext) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const systemInstruction = `You are PixAI, the built-in AI assistant inside PixGram (an Instagram-style social app). Be concise, friendly, and helpful. Support English, Hindi, and Hinglish naturally. User: @${userContext.username} (${userContext.full_name}).`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 450, temperature: 0.7 },
    }),
  });

  if (!res.ok) return null;
  const data = await res.json();
  const replyText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  return replyText ? replyText.trim() : null;
}

function generateLocalPixAiReply(db, me, prompt, mode) {
  const lower = prompt.toLowerCase();

  if (mode === 'caption' || lower.includes('caption') || lower.includes('hashtag') || lower.includes('कैप्शन')) {
    const topic = prompt
      .replace(/caption|hashtag|write|for|suggest|generate|कैप्शन|लिखो/gi, '')
      .trim() || 'your moment';

    if (/sunset|mountain|travel|trip|beach|goa|manali|पहाड़|सफ़र/i.test(prompt)) {
      return `✨ Caption Ideas for "${topic}":\n\n1. Chasing horizons and golden skies 🌅✨\n2. Collect moments, not things. 🏔️📸\n3. सफ़र खूबसूरत हो तो मंज़िल की जल्दी किसे है? ✨🌿\n\nHashtags:\n#pixgram #goldenhour #traveldiaries #wanderlust #explorepage`;
    }
    if (/coffee|chai|cafe|food|tea|चाय|कॉफ़ी/i.test(prompt)) {
      return `☕ Caption Ideas for "${topic}":\n\n1. Powered by caffeine and good vibes ✨☕\n2. First sip, best mood. 💛\n3. एक कप चाय और ढेर सारी बातें ☕✨\n\nHashtags:\n#coffeetime #chaivibes #dailyritual #pixgram #aesthetic`;
    }
    if (/reel|video|dance|music|edit|रील/i.test(prompt)) {
      return `🎬 Reel Caption Ideas:\n\n1. Wait for the transition ✨🔥\n2. Good energy only — hit save! 🚀\n3. छोटा सा रील, बड़ा सा वाइब! 🎬⚡\n\nHashtags:\n#reels #pixgramreels #trending #viral #creative`;
    }
    return `✨ Caption Ideas for "${topic}":\n\n1. Keeping it real, one frame at a time 📸✨\n2. Creating my own sunshine today 🌟\n3. हर तस्वीर एक नई कहानी कहती है 💫\n\nHashtags:\n#pixgram #instavibes #dailyframe #explore #trending`;
  }

  if (/bio|बायो/i.test(lower)) {
    return `Here are 3 clean Bio ideas for @${me.username}:\n\n• 📸 Creating visual stories | ✨ Coffee & Travel\n• 🎬 Reels • Moments • Daily Inspiration 👇\n• 🌟 Dream big, capture everything | DM for collabs`;
  }

  if (/trend|popular|top|best|reel|वायरल|ट्रेंड/i.test(lower)) {
    const topPosts = toPlainAll(
      db
        .prepare(
          `SELECT p.id, p.caption, p.media_type, u.username,
                  (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id) AS likes_count
           FROM posts p
           JOIN users u ON u.id = p.user_id
           WHERE u.is_private = 0
           ORDER BY likes_count DESC, p.created_at DESC
           LIMIT 3`
        )
        .all()
    );

    if (topPosts.length === 0) {
      return 'No public posts yet — upload the first trending photo or reel on PixGram!';
    }
    const lines = topPosts.map(
      (p, i) =>
        `${i + 1}. @${p.username} (${p.media_type === 'video' ? 'Reel' : 'Post'}, ${p.likes_count} likes): "${(p.caption || 'No caption').slice(0, 55)}"`
    );
    return `🔥 Trending right now on PixGram:\n\n${lines.join('\n')}`;
  }

  if (/find|search|creator|user|कौन|खोज/i.test(lower)) {
    const terms = lower
      .replace(/find|search|creator|creators|user|users|who|on|pixgram|कौन|खोज/g, '')
      .trim();
    const pattern = `%${terms}%`;
    const users = toPlainAll(
      db
        .prepare(
          `SELECT username, full_name, bio
           FROM users
           WHERE id != ? AND (LOWER(username) LIKE ? OR LOWER(full_name) LIKE ? OR LOWER(bio) LIKE ?)
           LIMIT 5`
        )
        .all(me.id, pattern, pattern, pattern)
    );
    if (users.length > 0) {
      return `Here are creators matching "${terms || 'all'}":\n\n${users
        .map((u) => `• @${u.username} (${u.full_name}) — ${u.bio.split('\n')[0] || 'PixGram Creator'}`)
        .join('\n')}`;
    }
  }

  if (/stat|profile|follower|मेरा|प्रोफाइल/i.test(lower)) {
    const counts = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM posts WHERE user_id = ?) AS posts,
           (SELECT COUNT(*) FROM follows WHERE following_id = ?) AS followers,
           (SELECT COUNT(*) FROM follows WHERE follower_id = ?) AS following`
      )
      .get(me.id, me.id, me.id);
    return `📊 Your PixGram Snapshot (@${me.username}):\n• Posts: ${counts.posts}\n• Followers: ${counts.followers}\n• Following: ${counts.following}\n\nTip: Posting Reels and Carousel photos increases reach!`;
  }

  if (/call|video|private|vanish|story|highlight|कॉल|प्राइवेट|स्टोरी/i.test(lower)) {
    return `Here is how PixGram's futuristic features work:\n• 📹 Video & Voice Calls: Open any DM chat and tap the Video or Phone icon at the top right.\n• 🛡️ Private / Vanish Chat: Tap the Shield icon inside any DM chat — Vanish messages disappear when you clear/exit Private Mode.\n• 🔒 Private Account: Open Main Menu (☰) → Privacy to lock your profile & approve follow requests.\n• ⭕ Stories & Highlights: Tap "Your story +" on Home, and save Highlights on your Profile!`;
  }

  if (/hi|hello|hey|namaste|नमस्ते|हाय|कैसे हो/i.test(lower)) {
    return `Namaste @${me.username}! 👋 Main **PixAI** hoon — aapka built-in PixGram AI assistant.\n\nMujhse pooch sakte hain:\n• "Travel photo ke liye caption aur hashtags likho"\n• "Trending posts dikhao"\n• "Mere profile stats batao"\n• "Mera creative bio likho"\n• Ya koi bhi Reel idea! ✨`;
  }

  return `✨ **PixAI** (@${me.username} ke liye):\n\nMaine aapka prompt padha: "${prompt.slice(0, 90)}"\n\nMain abhi PixGram ke built-in smart engine par chal raha hoon. Aap mujhse:\n1. **Captions & Hashtags** banwa sakte hain ("Sunset ke liye caption likho")\n2. **Bio & Reel Ideas** pooch sakte hain\n3. **Trending Creators/Posts** dhoondh sakte hain ("Trending dikhao")\n\n*(Tip: Cloud deploy par `.env` mein \`GEMINI_API_KEY\` daalne par main full Gemini AI ke saath bhi connect ho jaata hoon!)*`;
}

async function handleAiRoutes(ctx) {
  const { req, res, db, pathOnly, method } = ctx;

  if (pathOnly === '/api/ai/messages') {
    const me = requireAuth(ctx);

    if (method === 'GET') {
      const messages = toPlainAll(
        db
          .prepare('SELECT id, role, text, created_at FROM ai_messages WHERE user_id = ? ORDER BY id ASC LIMIT 100')
          .all(me.id)
      );
      sendJson(res, 200, { messages });
      return true;
    }

    if (method === 'DELETE') {
      db.prepare('DELETE FROM ai_messages WHERE user_id = ?').run(me.id);
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  if (method === 'POST' && pathOnly === '/api/ai/chat') {
    const me = requireAuth(ctx);
    const body = await readJsonBody(req);
    const prompt = sanitizeText(body.prompt, 1000);
    const mode = body.mode === 'caption' ? 'caption' : 'chat';
    if (!prompt) {
      throw new HttpError(400, 'Please enter a prompt for PixAI');
    }

    let reply = null;
    try {
      reply = await callExternalGemini(prompt, me);
    } catch {
      reply = null;
    }
    if (!reply) {
      reply = generateLocalPixAiReply(db, me, prompt, mode);
    }

    if (mode === 'chat') {
      const now = Date.now();
      const insert = db.prepare(
        'INSERT INTO ai_messages (user_id, role, text, created_at) VALUES (?, ?, ?, ?)'
      );
      insert.run(me.id, 'user', prompt, now);
      const info = insert.run(me.id, 'assistant', reply, now + 1);
      sendJson(res, 201, {
        reply,
        message: { id: Number(info.lastInsertRowid), role: 'assistant', text: reply, created_at: now + 1 },
      });
    } else {
      sendJson(res, 200, { reply });
    }
    return true;
  }

  return false;
}

module.exports = { handleAiRoutes };
