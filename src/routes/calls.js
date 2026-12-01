const { toPlain, toPlainAll } = require('../db');
const { HttpError, sendJson, readJsonBody } = require('../utils/http');
const { sanitizeText } = require('../utils/validate');
const { requireAuth } = require('./helpers');

const VALID_SIGNALS = new Set(['ringing', 'offer', 'answer', 'ice', 'accept', 'reject', 'hangup']);

async function handleCallRoutes(ctx) {
  const { req, res, db, pathOnly, method, query } = ctx;

  if (method === 'POST' && pathOnly === '/api/calls/signal') {
    const me = requireAuth(ctx);
    const body = await readJsonBody(req, 512 * 1024);

    const targetUsername = sanitizeText(body.target_username, 40).toLowerCase();
    const callId = sanitizeText(body.call_id, 80);
    const callType = body.call_type === 'audio' ? 'audio' : 'video';
    const signalType = String(body.signal_type || '').trim();
    const payloadStr =
      body.payload !== undefined && body.payload !== null ? JSON.stringify(body.payload) : '';

    if (!targetUsername || !callId || !VALID_SIGNALS.has(signalType)) {
      throw new HttpError(400, 'Invalid call signal parameters');
    }

    const peer = toPlain(
      db.prepare('SELECT id, username FROM users WHERE username = ?').get(targetUsername)
    );
    if (!peer) {
      throw new HttpError(404, 'Recipient user not found');
    }
    if (peer.id === me.id) {
      throw new HttpError(400, 'Cannot call yourself');
    }

    const now = Date.now();
    db.prepare(
      `INSERT INTO call_signals (call_id, caller_id, callee_id, call_type, signal_type, payload, consumed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(callId, me.id, peer.id, callType, signalType, payloadStr, now);

    sendJson(res, 201, { ok: true });
    return true;
  }

  if (method === 'GET' && pathOnly === '/api/calls/poll') {
    const me = requireAuth(ctx);
    const now = Date.now();
    const peek = query.get('peek') === '1';

    // Clean signals older than 2 minutes
    db.prepare('DELETE FROM call_signals WHERE created_at < ?').run(now - 2 * 60 * 1000);

    const rows = toPlainAll(
      db
        .prepare(
          `SELECT cs.id, cs.call_id, cs.caller_id, cs.call_type, cs.signal_type, cs.payload, cs.created_at,
                  u.username AS caller_username, u.full_name AS caller_full_name, u.avatar_url AS caller_avatar_url
           FROM call_signals cs
           JOIN users u ON u.id = cs.caller_id
           WHERE cs.callee_id = ? AND cs.consumed = 0
           ORDER BY cs.id ASC
           LIMIT 50`
        )
        .all(me.id)
    );

    if (!peek && rows.length > 0) {
      const ids = rows.map((r) => r.id);
      const placeholders = ids.map(() => '?').join(',');
      db.prepare(`UPDATE call_signals SET consumed = 1 WHERE id IN (${placeholders})`).run(...ids);
    }

    const signals = rows.map((r) => {
      let parsedPayload = null;
      if (r.payload) {
        try {
          parsedPayload = JSON.parse(r.payload);
        } catch {
          parsedPayload = null;
        }
      }
      return {
        id: r.id,
        call_id: r.call_id,
        call_type: r.call_type,
        signal_type: r.signal_type,
        payload: parsedPayload,
        created_at: r.created_at,
        caller: {
          id: r.caller_id,
          username: r.caller_username,
          full_name: r.caller_full_name,
          avatar_url: r.caller_avatar_url,
        },
      };
    });

    sendJson(res, 200, { signals });
    return true;
  }

  return false;
}

module.exports = { handleCallRoutes };
