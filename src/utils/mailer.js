const net = require('node:net');
const tls = require('node:tls');

function hasEmailProvider(config) {
  if (!config) return false;
  if (config.gmailWebhookUrl || config.brevoApiKey || config.resendApiKey) return true;
  return Boolean(config.smtpHost && config.smtpUser && config.smtpPass);
}

async function sendViaGmailWebhook(config, to, username, code, subject, text, html) {
  const headers = { 'Content-Type': 'application/json' };
  if (config.gmailWebhookSecret) {
    headers['X-Webhook-Secret'] = String(config.gmailWebhookSecret);
  }
  const res = await fetch(config.gmailWebhookUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      secret: config.gmailWebhookSecret || '',
      to,
      username,
      code,
      subject,
      text,
      html,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => '');
    throw new Error(`Gmail webhook failed (${res.status}): ${msg.slice(0, 140)}`);
  }
  const data = await res.json().catch(() => ({ ok: true }));
  if (data && data.ok === false) {
    throw new Error(data.error || 'Gmail webhook returned failure');
  }
  return { ok: true, provider: 'gmail_webhook' };
}

async function sendViaResend(config, to, subject, text, html) {
  const from = config.smtpFrom || 'PixGram <onboarding@resend.dev>';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: [to], subject, text, html }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => '');
    throw new Error(`Resend failed (${res.status}): ${msg.slice(0, 140)}`);
  }
  return { ok: true, provider: 'resend' };
}

async function sendViaBrevo(config, to, subject, text, html) {
  const senderEmail = config.smtpFrom || config.smtpUser || 'no-reply@pixgram.app';
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': config.brevoApiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sender: { name: 'PixGram', email: senderEmail },
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => '');
    throw new Error(`Brevo failed (${res.status}): ${msg.slice(0, 140)}`);
  }
  return { ok: true, provider: 'brevo' };
}

function sendViaSmtp(config, to, subject, text) {
  const host = config.smtpHost;
  const port = Number(config.smtpPort || 465);
  const user = config.smtpUser;
  const pass = config.smtpPass;
  const fromEmail = (config.smtpFrom || user).replace(/[<>]/g, '');
  const toEmail = String(to).trim().replace(/[\r\n<>]/g, '');

  return new Promise((resolve, reject) => {
    const useImplicitTls = port === 465;
    let socket = useImplicitTls
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    socket.setTimeout(6000);

    let buffer = '';
    const waitQueue = [];

    function attachListeners(sock) {
      sock.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        while (waitQueue.length > 0) {
          const lines = buffer.split(/\r?\n/);
          let completeCode = null;
          let consumedLen = 0;
          for (let i = 0; i < lines.length - 1; i += 1) {
            const line = lines[i];
            consumedLen += Buffer.byteLength(line, 'utf8') + (buffer.includes(`${line}\r\n`) ? 2 : 1);
            if (/^\d{3} /.test(line)) {
              completeCode = Number(line.slice(0, 3));
              buffer = buffer.slice(consumedLen);
              const { resFn } = waitQueue.shift();
              resFn({ code: completeCode, line });
              break;
            }
          }
          if (completeCode === null) break;
        }
      });
      sock.on('timeout', () => {
        sock.destroy(new Error('SMTP timeout (Render Free blocks ports 465/587; use GMAIL_WEBHOOK_URL or BREVO_API_KEY)'));
      });
      sock.on('error', (err) => {
        while (waitQueue.length) {
          const { rejFn } = waitQueue.shift();
          rejFn(err);
        }
        reject(err);
      });
    }

    function readResp() {
      return new Promise((resFn, rejFn) => {
        waitQueue.push({ resFn, rejFn });
      });
    }

    async function cmd(line, expectedCodes) {
      if (line !== null) {
        socket.write(`${line}\r\n`);
      }
      const r = await readResp();
      if (!expectedCodes.includes(r.code)) {
        throw new Error(`SMTP error ${r.code}: ${r.line}`);
      }
      return r;
    }

    attachListeners(socket);

    (async () => {
      await cmd(null, [220]);
      await cmd('EHLO pixgram.local', [250]);
      if (!useImplicitTls) {
        await cmd('STARTTLS', [220]);
        socket = tls.connect({ socket, servername: host });
        socket.setTimeout(6000);
        buffer = '';
        attachListeners(socket);
        await cmd('EHLO pixgram.local', [250]);
      }
      await cmd('AUTH LOGIN', [334]);
      await cmd(Buffer.from(user, 'utf8').toString('base64'), [334]);
      await cmd(Buffer.from(pass, 'utf8').toString('base64'), [235]);
      await cmd(`MAIL FROM:<${fromEmail}>`, [250]);
      await cmd(`RCPT TO:<${toEmail}>`, [250, 251]);
      await cmd('DATA', [354]);

      const payload = [
        `From: PixGram <${fromEmail}>`,
        `To: <${toEmail}>`,
        `Subject: ${subject.replace(/[\r\n]/g, ' ')}`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        text.replace(/^\./gm, '..'),
        '.',
      ].join('\r\n');

      await cmd(payload, [250]);
      await cmd('QUIT', [221]).catch(() => {});
      socket.end();
      resolve({ ok: true, provider: 'smtp' });
    })().catch((err) => {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      reject(err);
    });
  });
}

async function sendPasswordResetEmail(config, { to, username, code }) {
  if (!hasEmailProvider(config)) {
    throw new Error('Email OTP provider not configured');
  }

  const safeUsername = String(username || 'user').replace(/[^a-z0-9._-]/gi, '');
  const subject = `PixGram Password Reset Code: ${code}`;
  const text = [
    `Hi @${safeUsername},`,
    '',
    `Your PixGram password reset OTP code is: ${code}`,
    '',
    'Valid for 15 minutes. Do not share this code with anyone.',
  ].join('\n');
  const html = `<div style="font-family:sans-serif;padding:16px;"><h2>PixGram Password Reset</h2><p>Hi <strong>@${safeUsername}</strong>,</p><p>Your 6-digit password reset OTP is:</p><div style="font-size:28px;font-weight:800;letter-spacing:6px;padding:12px 18px;background:#f3f4f6;border-radius:10px;display:inline-block;">${code}</div><p style="color:#666;font-size:13px;margin-top:14px;">Expires in 15 minutes. If you did not request this, ignore this email.</p></div>`;

  if (config.gmailWebhookUrl) {
    return sendViaGmailWebhook(config, to, safeUsername, code, subject, text, html);
  }
  if (config.brevoApiKey) {
    return sendViaBrevo(config, to, subject, text, html);
  }
  if (config.resendApiKey) {
    return sendViaResend(config, to, subject, text, html);
  }
  return sendViaSmtp(config, to, subject, text);
}

module.exports = {
  hasEmailProvider,
  sendPasswordResetEmail,
};
