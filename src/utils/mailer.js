const net = require('node:net');
const tls = require('node:tls');

function hasEmailProvider(config) {
  if (!config) return false;
  if (config.resendApiKey || config.brevoApiKey) return true;
  return Boolean(config.smtpHost && config.smtpUser && config.smtpPass);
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
    socket.setTimeout(9000);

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
        sock.destroy(new Error('SMTP timeout'));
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
      await cmd(`EHLO pixgram.local`, [250]);
      if (!useImplicitTls) {
        await cmd('STARTTLS', [220]);
        socket = tls.connect({ socket, servername: host });
        socket.setTimeout(9000);
        buffer = '';
        attachListeners(socket);
        await cmd(`EHLO pixgram.local`, [250]);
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
    return { sent: false, reason: 'No email provider configured' };
  }

  const safeUsername = String(username || 'user').replace(/[^a-z0-9._-]/gi, '');
  const subject = `PixGram Password Reset Code: ${code}`;
  const text = [
    `Hi @${safeUsername},`,
    '',
    `Your PixGram password reset code is: ${code}`,
    '',
    'This code expires in 15 minutes. If you did not request a password reset, ignore this email.',
  ].join('\n');
  const html = `<p>Hi <strong>@${safeUsername}</strong>,</p><p>Your PixGram password reset code is:</p><h2 style="letter-spacing:4px;">${code}</h2><p>This code expires in 15 minutes.</p>`;

  if (config.resendApiKey) {
    return sendViaResend(config, to, subject, text, html);
  }
  if (config.brevoApiKey) {
    return sendViaBrevo(config, to, subject, text, html);
  }
  return sendViaSmtp(config, to, subject, text);
}

module.exports = {
  hasEmailProvider,
  sendPasswordResetEmail,
};
