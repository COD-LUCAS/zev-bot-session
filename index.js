// ╔══════════════════════════════════════════════════════╗
// ║         Zev Bot — Single Server                   ║
// ║  One port, all pages, all APIs                       ║
// ╚══════════════════════════════════════════════════════╝
// The express app itself is built in app.js (so tests can import it without listening).

import 'dotenv/config';
import { EventEmitter } from 'events';

import { createApp } from './app.js';

EventEmitter.defaultMaxListeners = 500;

const PORT = process.env.PORT || 3000;

// ── Optional Telegram bot ─────────────────────────────────────────
if (process.env.BOT_TOKEN) {
  import('./bot.js')
    .then(({ bot, notifySessionSuccess }) => {
      global.telegramBot          = bot;
      global.notifySessionSuccess = notifySessionSuccess;
      console.log('✅ Telegram bot running');
    })
    .catch(e => console.error('❌ Bot error:', e.message));
} else {
  console.log('ℹ️  No BOT_TOKEN — Telegram bot disabled');
}

// Baileys sockets throw these on normal disconnects; keep the server alive.
process.on('uncaughtException', (err) => {
  const e = String(err);
  const ignored = [
    'conflict', 'not-authorized', 'Socket connection timeout',
    'rate-overlimit', 'Connection Closed', 'Timed Out',
    'Value not found', 'Stream Errored', 'statusCode: 515', 'statusCode: 503'
  ];
  if (ignored.some(s => e.includes(s))) return;
  console.log('Caught exception:', err);
});
process.on('unhandledRejection', (err) => console.log('Unhandled rejection:', String(err)));

const app = createApp();

// ── START ─────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log('\n╔══════════════════════════════════════╗');
  console.log('║       Zev Bot SERVER ONLINE       ║');
  console.log('╚══════════════════════════════════════╝');
  console.log(`\n  🌐  http://localhost:${PORT}`);
  console.log(`  🔑  http://localhost:${PORT}/session`);
  console.log(`  🧩  http://localhost:${PORT}/plugins`);
  console.log(`  ⚙️   http://localhost:${PORT}/admin`);
  console.log(`  📊  http://localhost:${PORT}/api/stats`);
  console.log(process.env.ADMIN_SECRET
    ? '\n  Admin: enabled'
    : '\n  Admin: DISABLED (set ADMIN_SECRET to enable)');
  console.log(process.env.MONGODB_URI
    ? '  Storage: MongoDB\n'
    : '  Storage: JSON files in ./data (set MONGODB_URI to persist on Render)\n');
});
