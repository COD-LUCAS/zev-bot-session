// app.js — builds the express app (no listen here, so tests can import it).

import express from 'express';
import bodyParser from 'body-parser';
import { fileURLToPath } from 'url';
import path from 'path';

import { createStore }       from './store.js';
import { createStats }       from './stats.js';
import { createSessionLog }  from './sessions.js';
import { createAuth, createLimiter } from './auth.js';
import createPairRouter      from './pair.js';
import createQrRouter        from './qr.js';
import { createPluginsRouter } from './plugins.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC    = path.join(__dirname, 'public');
const PRIVATE   = path.join(__dirname, 'private');   // never served statically

export function createApp({
  store       = createStore(),
  adminSecret = process.env.ADMIN_SECRET,
} = {}) {
  const app   = express();
  const stats = createStats(store);
  const sessionLog = createSessionLog(store);
  const auth  = createAuth(adminSecret);

  // 10 attempts / 10 min / IP, per flow
  const pairLimiter = createLimiter({ windowMs: 10 * 60 * 1000, max: 10 });
  const qrLimiter   = createLimiter({ windowMs: 10 * 60 * 1000, max: 10 });

  app.set('trust proxy', 1);          // Render sits behind one proxy: real client IP, req.secure
  app.disable('x-powered-by');

  // ── Middleware ────────────────────────────────────────────────────
  app.use(bodyParser.json());
  app.use(bodyParser.urlencoded({ extended: true }));

  // Serve static files from /public (admin.html is NOT in here)
  app.use(express.static(PUBLIC));

  // ── PAGE ROUTES ───────────────────────────────────────────────────
  // GET /          → main landing page
  // GET /session   → WhatsApp session linker
  // GET /plugins   → plugin marketplace
  // GET /admin     → admin panel for a logged-in admin, otherwise the login page
  app.get('/',        (_req, res) => res.sendFile(path.join(PUBLIC, 'index.html')));
  app.get('/session', (_req, res) => res.sendFile(path.join(PUBLIC, 'session.html')));
  app.get('/plugins', (_req, res) => res.sendFile(path.join(PUBLIC, 'plugins.html')));
  app.get('/admin', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(PRIVATE, auth.isAdmin(req) ? 'admin.html' : 'login.html'));
  });

  // ── ADMIN AUTH ────────────────────────────────────────────────────
  app.post('/api/admin/login',  auth.login);
  app.post('/api/admin/logout', auth.logout);
  app.get('/api/admin/sessions', auth.requireAdmin, async (req, res) => {
    try {
      const sessions = await sessionLog.list({ q: req.query.q });
      res.json({ success: true, count: sessions.length, sessions });
    } catch (e) {
      console.error('❌ Sessions list error:', e.message);
      res.status(500).json({ success: false, error: 'Server error.' });
    }
  });

  // ── WHATSAPP SESSION API ──────────────────────────────────────────
  app.use('/pair', createPairRouter({ sessionLog, stats, limiter: pairLimiter }));
  app.use('/qr',   createQrRouter({ sessionLog, stats, limiter: qrLimiter }));

  // Session ready store
  app.get('/session-status', (req, res) => {
    const { token } = req.query;
    if (token && global._sessionReady[token]) {
      const { sessionId } = global._sessionReady[token];
      delete global._sessionReady[token];
      return res.json({ ready: true, sessionId });
    }
    res.json({ ready: false });
  });

  // ── STATS API ─────────────────────────────────────────────────────
  // GET /api/stats
  // Returns: { display_pair, display_qr, display_total, history (masked numbers), last_updated }
  app.get('/api/stats', async (_req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    try { res.json(await stats.getStats()); }
    catch (e) {
      console.error('❌ Stats error:', e.message);
      res.status(500).json({ error: 'Server error.' });
    }
  });

  // ── PLUGINS API ───────────────────────────────────────────────────
  // Public:  GET  /api/plugins              → approved list
  //          POST /api/plugins/submit        → submit for review
  // Admin (cookie): GET /api/plugins/pending, POST /api/plugins/add,
  //          POST /api/plugins/approve/:id, POST /api/plugins/reject/:id, DELETE /api/plugins/:id
  app.use('/api/plugins', createPluginsRouter({ store, requireAdmin: auth.requireAdmin }));

  return app;
}

export default createApp;
