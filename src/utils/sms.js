function hasSmsProvider(config) {
  if (!config) return false;
  if (config.smsWebhookUrl || config.fast2smsApiKey) return true;
  return Boolean(config.twilioAccountSid && config.twilioAuthToken && config.twilioFromNumber);
}

async function sendViaSmsWebhook(config, to, username, code, message) {
  const headers = { 'Content-Type': 'application/json' };
  if (config.smsWebhookSecret) {
    headers['X-Webhook-Secret'] = String(config.smsWebhookSecret);
  }
  const res = await fetch(config.smsWebhookUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      secret: config.smsWebhookSecret || '',
      to,
      username,
      code,
      message,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`SMS webhook failed (${res.status}): ${text.slice(0, 140)}`);
  }
  const data = await res.json().catch(() => ({ ok: true }));
  if (data && data.ok === false) {
    throw new Error(data.error || 'SMS webhook rejected request');
  }
  return { ok: true, provider: 'sms_webhook' };
}

async function sendViaFast2Sms(config, to, code, message) {
  const cleanDigits = String(to).replace(/^\+91/, '').replace(/\D/g, '').slice(-10);
  if (cleanDigits.length !== 10) {
    throw new Error('Fast2SMS requires a 10-digit Indian mobile number');
  }
  const route = config.fast2smsRoute || 'q';
  const payload =
    route === 'otp'
      ? { route: 'otp', variables_values: String(code), numbers: cleanDigits }
      : { route, message, language: 'english', numbers: cleanDigits };

  const res = await fetch('https://www.fast2sms.com/dev/bulkV2', {
    method: 'POST',
    headers: {
      authorization: config.fast2smsApiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.return === false) {
    const errText = Array.isArray(data?.message) ? data.message.join(', ') : data?.message || `HTTP ${res.status}`;
    throw new Error(`Fast2SMS failed: ${errText}`);
  }
  return { ok: true, provider: 'fast2sms' };
}

async function sendViaTwilio(config, to, message) {
  const sid = config.twilioAccountSid;
  const token = config.twilioAuthToken;
  const from = config.twilioFromNumber;
  const auth = Buffer.from(`${sid}:${token}`).toString('base64');
  const form = new URLSearchParams({ To: to, From: from, Body: message });

  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Twilio failed (${res.status}): ${text.slice(0, 140)}`);
  }
  return { ok: true, provider: 'twilio' };
}

async function sendPasswordResetSms(config, { to, username, code }) {
  if (!hasSmsProvider(config)) {
    throw new Error('Mobile SMS OTP provider not configured');
  }
  const message = `PixGram: Your password reset OTP is ${code}. Valid for 15 minutes. Do not share.`;
  if (config.smsWebhookUrl) {
    return sendViaSmsWebhook(config, to, username, code, message);
  }
  if (config.fast2smsApiKey) {
    return sendViaFast2Sms(config, to, code, message);
  }
  return sendViaTwilio(config, to, message);
}

module.exports = {
  hasSmsProvider,
  sendPasswordResetSms,
};
