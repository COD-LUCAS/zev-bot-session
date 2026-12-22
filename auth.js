// auth.js — admin login: env ADMIN_SECRET (no default), signed HttpOnly cookie, login rate limit.
// If ADMIN_SECRET is unset the admin is disabled.

import crypto from 'crypto';

export const COOKIE = 'xmg_admin';
const TTL_MS = 12 * 60 * 60 * 1000;

const b64 = (s) => Buffer.from(s).toString('base64url');
const mac = (data, key) => crypto.createHmac('sha256', key).update(data).digest('base64url');

// Constant-time string compare (hash first so lengths always match).
export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function sign(payload, key) {
  const body = b64(JSON.stringify(payload));
  return `${body}.${mac(body, key)}`;
}

// Returns the payload, or null if the token is malformed, tampered or expired.
export function verify(token, key) {
  if (typeof token !== 'string') return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  if (!safeEqual(sig, mac(body, key))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return p && p.exp > Date.now() ? p : null;
  } catch (_) { return null; }
}

// Fixed-window in-memory limiter: hit(key) -> true while under the limit.
export function createLimiter({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  }, windowMs).unref();
  return {
    hit(key) {
      const now = Date.now();
      let v = hits.get(key);
      if (!v || v.reset <= now) { v = { n: 0, reset: now + windowMs }; hits.set(key, v); }
      return ++v.n <= max;
    }
  };
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; } // malformed cookie = logged out
    }
  }
  return null;
}

export function createAuth(secret) {
  const enabled = !!secret;
  // Signing key is derived from the secret, never the secret itself.
  const key = enabled ? crypto.createHmac('sha256', secret).update('xmg-admin-cookie').digest() : null;
  const loginLimiter = createLimiter({ windowMs: 15 * 60 * 1000, max: 10 });

  const isAdmin = (req) => enabled && !!verify(readCookie(req, COOKIE), key);

  const cookieAttrs = (req) =>
    `Path=/; HttpOnly; SameSite=Strict${req.secure ? '; Secure' : ''}`;

  return {
    enabled,
    isAdmin,
    requireAdmin(req, res, next) {
      if (isAdmin(req)) return next();
      res.status(401).json({ success: false, error: 'Unauthorized' });
    },
    login(req, res) {
      if (!enabled) return res.status(503).json({ success: false, error: 'Admin is disabled: ADMIN_SECRET is not set on the server.' });
      if (!loginLimiter.hit(req.ip)) return res.status(429).json({ success: false, error: 'Too many attempts. Try again later.' });
      const given = req.body && req.body.secret;
      if (typeof given !== 'string' || !safeEqual(given, secret)) {
        return res.status(401).json({ success: false, error: 'Wrong secret.' });
      }
      const token = sign({ exp: Date.now() + TTL_MS }, key);
      res.set('Set-Cookie', `${COOKIE}=${token}; Max-Age=${TTL_MS / 1000}; ${cookieAttrs(req)}`);
      res.json({ success: true });
    },
    logout(req, res) {
      res.set('Set-Cookie', `${COOKIE}=; Max-Age=0; ${cookieAttrs(req)}`);
      res.json({ success: true });
    }
  };
}
