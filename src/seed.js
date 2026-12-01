const DEMO_EMAILS = [
  'aarav@pixgram.app',
  'priya@pixgram.app',
  'rohan@pixgram.app',
  'neha@pixgram.app',
  'dev@pixgram.app',
  'aarav@vibegram.local',
  'priya@vibegram.local',
  'rohan@vibegram.local',
  'neha@vibegram.local',
  'dev@vibegram.local',
];

function cleanupDemoAccounts(db) {
  const placeholders = DEMO_EMAILS.map(() => '?').join(',');
  const info = db
    .prepare(`DELETE FROM users WHERE LOWER(email) IN (${placeholders})`)
    .run(...DEMO_EMAILS);
  return Number(info.changes || 0);
}

function seedIfEmpty(db) {
  // Keep PixGram clean: only real registered users exist. Remove legacy seeded demo accounts if present.
  cleanupDemoAccounts(db);
  return false;
}

module.exports = { seedIfEmpty, cleanupDemoAccounts, DEMO_EMAILS };
