/**
 * Free Gmail OTP Sender via Google Apps Script (works over HTTPS port 443 on Render Free!)
 *
 * Setup (2 minutes, Rs.0 Free):
 * 1. Go to https://script.google.com and click "New project".
 * 2. Paste this entire file into Code.gs and change SECRET_KEY below.
 * 3. Click Deploy -> New deployment -> Type: Web app
 *    - Execute as: Me (your Gmail account)
 *    - Who has access: Anyone
 * 4. Copy the Web App URL ending in /exec and add it in Render Environment Variables:
 *    - GMAIL_WEBHOOK_URL = <your Web App /exec URL>
 *    - GMAIL_WEBHOOK_SECRET = <same SECRET_KEY below>
 */
const SECRET_KEY = 'change-this-pixgram-secret';

function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents || '{}');
    if (SECRET_KEY && payload.secret !== SECRET_KEY) {
      return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Unauthorized' }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    const to = String(payload.to || '').trim();
    const subject = String(payload.subject || 'PixGram OTP Code');
    const text = String(payload.text || ('Your PixGram OTP code: ' + (payload.code || '')));
    const html = String(payload.html || '');

    MailApp.sendEmail({
      to: to,
      subject: subject,
      body: text,
      htmlBody: html || undefined,
      name: 'PixGram',
    });

    return ContentService.createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: err.message }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
