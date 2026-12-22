// plugins.js — Plugin marketplace API (persisted via store.js)
//
// PUBLIC:
//   GET  /api/plugins              → list approved plugins (sort, filter)
//   POST /api/plugins/submit       → submit plugin for review  (origin = "third-party")
//
// ADMIN (require the signed admin cookie, see auth.js):
//   GET  /api/plugins/pending      → list pending submissions
//   POST /api/plugins/add          → add a plugin, live at once (origin = "owner")
//   POST /api/plugins/approve/:id  → approve a plugin
//   POST /api/plugins/reject/:id   → reject + delete a plugin
//   DELETE /api/plugins/:id        → delete any plugin
//
// `origin` is set by the server only; any origin sent by a client is ignored.

import express from 'express';

export function createPluginsRouter({ store, requireAdmin }) {
  const router = express.Router();

  // CORS (public reads/submits only; admin routes need the cookie, which cross-site pages cannot send)
  router.use((_req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    next();
  });
  router.options('*', (_req, res) => res.sendStatus(200));

  const load = () => store.getDoc('plugins', { approved: [], pending: [] });
  const save = (db) => store.setDoc('plugins', db);

  // Serialise read-modify-write so concurrent requests cannot overwrite each other.
  let chain = Promise.resolve();
  const locked = (fn) => {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  };
  const wrap = (fn) => (req, res) => fn(req, res).catch(e => {
    console.error('❌ Plugins error:', e.message);
    res.status(500).json({ success: false, error: 'Server error.' });
  });

  const TYPES = ['utility', 'download', 'media', 'fun', 'group', 'general'];

  // Validate + build a plugin record. `origin` comes from server code, never from the body.
  function build(body, origin) {
    const { name, description, gist_url, type } = body || {};
    if (![name, description, gist_url, type].every(v => typeof v === 'string' && v)) {
      return { error: 'All fields required.' };
    }
    // Only the types the pages offer: `type` is put into page HTML unescaped.
    if (!TYPES.includes(type.toLowerCase())) return { error: 'Invalid plugin type.' };
    if (description.length < 10) return { error: 'Description must be at least 10 characters.' };
    if (!gist_url.startsWith('https://gist.github.com/') && !gist_url.startsWith('https://raw.githubusercontent.com/')) {
      return { error: 'Must be a valid GitHub Gist URL.' };
    }
    return {
      plugin: {
        id:          Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name:        name.trim().slice(0, 60),
        description: description.trim().slice(0, 400),
        gist_url:    gist_url.trim(),
        type:        type.toLowerCase(),
        origin,
        status:      'pending',
        submitted_at: new Date().toISOString()
      }
    };
  }

  // Records saved before `origin` existed are shown as third-party.
  const withOrigin = (p) => ({ ...p, origin: p.origin === 'owner' ? 'owner' : 'third-party' });

  // ─────────────────────────────────────────────────────────────────
  // PUBLIC: GET /api/plugins
  // ?sort=newest|oldest|name   &type=utility|download|media|fun|group|general
  // ─────────────────────────────────────────────────────────────────
  router.get('/', wrap(async (req, res) => {
    const db   = await load();
    let list   = (db.approved || []).map(withOrigin);
    const { sort, type } = req.query;

    if (type && type !== 'all') {
      list = list.filter(p => p.type?.toLowerCase() === String(type).toLowerCase());
    }

    if (sort === 'oldest') {
      list.sort((a, b) => new Date(a.approved_at) - new Date(b.approved_at));
    } else if (sort === 'name') {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      // default: newest first
      list.sort((a, b) => new Date(b.approved_at) - new Date(a.approved_at));
    }

    res.json({ success: true, count: list.length, plugins: list });
  }));

  // ─────────────────────────────────────────────────────────────────
  // PUBLIC: POST /api/plugins/submit
  // Body: { name, description, gist_url, type }
  // ─────────────────────────────────────────────────────────────────
  router.post('/submit', wrap(async (req, res) => {
    const { plugin, error } = build(req.body, 'third-party');
    if (error) return res.status(400).json({ success: false, error });

    await locked(async () => {
      const db = await load();
      db.pending = db.pending || [];
      db.pending.unshift(plugin);
      await save(db);
    });

    console.log(`📦 Plugin submitted: "${plugin.name}" (${plugin.type}) - pending review`);
    res.json({ success: true, message: 'Plugin submitted for review. Admin will approve shortly.' });
  }));

  // ─────────────────────────────────────────────────────────────────
  // ADMIN: POST /api/plugins/add  (owner plugin, live immediately)
  // ─────────────────────────────────────────────────────────────────
  router.post('/add', requireAdmin, wrap(async (req, res) => {
    const { plugin, error } = build(req.body, 'owner');
    if (error) return res.status(400).json({ success: false, error });
    plugin.status      = 'approved';
    plugin.approved_at = new Date().toISOString();

    await locked(async () => {
      const db = await load();
      db.approved = db.approved || [];
      db.approved.unshift(plugin);
      await save(db);
    });

    console.log(`✅ Owner plugin added: "${plugin.name}"`);
    res.json({ success: true, message: `Plugin "${plugin.name}" added.`, plugin });
  }));

  // ─────────────────────────────────────────────────────────────────
  // ADMIN: GET /api/plugins/pending
  // ─────────────────────────────────────────────────────────────────
  router.get('/pending', requireAdmin, wrap(async (_req, res) => {
    const db = await load();
    const list = (db.pending || []).map(withOrigin);
    res.json({ success: true, count: list.length, plugins: list });
  }));

  // ─────────────────────────────────────────────────────────────────
  // ADMIN: POST /api/plugins/approve/:id
  // ─────────────────────────────────────────────────────────────────
  router.post('/approve/:id', requireAdmin, wrap(async (req, res) => {
    const plugin = await locked(async () => {
      const db  = await load();
      const idx = (db.pending || []).findIndex(p => p.id === req.params.id);
      if (idx === -1) return null;
      const p = db.pending.splice(idx, 1)[0];
      p.status      = 'approved';
      p.approved_at = new Date().toISOString();
      db.approved = db.approved || [];
      db.approved.unshift(p);
      await save(db);
      return p;
    });
    if (!plugin) return res.status(404).json({ success: false, error: 'Plugin not found in pending list.' });

    console.log(`✅ Plugin approved: "${plugin.name}"`);
    res.json({ success: true, message: `Plugin "${plugin.name}" approved.`, plugin });
  }));

  // ─────────────────────────────────────────────────────────────────
  // ADMIN: POST /api/plugins/reject/:id
  // ─────────────────────────────────────────────────────────────────
  router.post('/reject/:id', requireAdmin, wrap(async (req, res) => {
    const plugin = await locked(async () => {
      const db  = await load();
      const idx = (db.pending || []).findIndex(p => p.id === req.params.id);
      if (idx === -1) return null;
      const [p] = db.pending.splice(idx, 1);
      await save(db);
      return p;
    });
    if (!plugin) return res.status(404).json({ success: false, error: 'Not found in pending.' });
    res.json({ success: true, message: `Plugin "${plugin.name}" rejected and removed.` });
  }));

  // ─────────────────────────────────────────────────────────────────
  // ADMIN: DELETE /api/plugins/:id  (delete from approved)
  // ─────────────────────────────────────────────────────────────────
  router.delete('/:id', requireAdmin, wrap(async (req, res) => {
    const removed = await locked(async () => {
      const db = await load();
      const before = (db.approved || []).length;
      db.approved = (db.approved || []).filter(p => p.id !== req.params.id);
      if (db.approved.length === before) return false;
      await save(db);
      return true;
    });
    if (!removed) return res.status(404).json({ success: false, error: 'Plugin not found.' });
    res.json({ success: true, message: 'Plugin deleted.' });
  }));

  return router;
}
