// common.js — helpers shared by pair.js and qr.js

import fs from 'fs';
import crypto from 'crypto';
import fetch from 'node-fetch';
import pino from 'pino';
import {
  makeWASocket, useMultiFileAuthState, makeCacheableSignalKeyStore,
  Browsers, fetchLatestBaileysVersion
} from '@whiskeysockets/baileys';

const PASTEBIN_API_KEY = process.env.PASTEBIN_API_KEY || '';
const PASTEBIN_API_URL = 'https://pastebin.com/api/api_post.php';

export const PAIR_TIMEOUT_MS = 3 * 60 * 1000;   // hard limit for one pairing attempt
export const MAX_SOCKETS     = 8;               // concurrent pairing sockets (Render free = 512 MB)

export async function uploadToPastebin(content, title = 'MEG4TRON Session') {
  try {
    const params = new URLSearchParams({
      api_dev_key:           PASTEBIN_API_KEY,
      api_option:            'paste',
      api_paste_code:        content,
      api_paste_name:        title,
      api_paste_private:     '1',
      api_paste_expire_date: 'N'
    });
    const response = await fetch(PASTEBIN_API_URL, {
      method: 'POST', body: params,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    const result = await response.text();
    if (result.startsWith('https://pastebin.com/')) {
      const pasteId = result.split('/').pop().trim();
      return { success: true, url: result.trim(), id: pasteId };
    }
    return { success: false, error: result };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export function removeFile(FilePath) {
  try {
    if (!fs.existsSync(FilePath)) return false;
    fs.rmSync(FilePath, { recursive: true, force: true });
    return true;
  } catch (e) {
    console.error('Error removing file:', e);
    return false;
  }
}

// The built-in Telegram bot calls these routes over loopback; don't let all its users share one IP bucket.
// A tunnel or proxy on the same host also connects over loopback but adds X-Forwarded-For.
export const isLoopback = req => !req.headers['x-forwarded-for'] &&
  ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

export const newToken = () => crypto.randomUUID().replace(/-/g, '');

// Finished sessions waiting to be polled by the page. Entries expire after 10 min.
if (!global._sessionReady) global._sessionReady = {};
export function markReady(token, sessionId) {
  const now = Date.now();
  for (const [t, v] of Object.entries(global._sessionReady)) if (now - v.ts > 600000) delete global._sessionReady[t];
  global._sessionReady[token] = { sessionId, ts: now };
}

// Cap on concurrent pairing sockets. acquire() -> release fn, or null when full.
let active = 0;
export function acquireSlot() {
  if (active >= MAX_SOCKETS) return null;
  active++;
  let freed = false;
  return () => { if (!freed) { freed = true; active--; } };
}

// ── Socket lifecycle shared by pair and QR ─────────────────────────
// One socket per attempt. Restarted ONCE on 515 (WhatsApp's "restart required" after the
// link is accepted); any other close ends the attempt. ctl.end() is idempotent: it closes
// the socket (no logout, the linked device stays), deletes the temp auth folder, frees the
// slot and calls onEnd(status, why) once. A hard timeout ends an unfinished attempt as 'expired'.
export function runPairing({ dir, release, onUpdate, onEnd }) {
  let sock = null, restarted = false, ended = false, timer = null;
  const ctl = {
    state: null,
    get sock() { return sock; },
    end(status, why = '') {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      try { sock?.end(undefined); } catch (_) {}
      removeFile(dir);
      release();
      Promise.resolve(onEnd(status, why)).catch(e => console.error('onEnd error:', e.message));
    }
  };
  timer = setTimeout(() => ctl.end('expired', 'timeout'), PAIR_TIMEOUT_MS);

  (async () => {
    const { state, saveCreds } = await useMultiFileAuthState(dir);
    ctl.state = state;
    const { version } = await fetchLatestBaileysVersion();
    if (ended) return;
    const logger = pino({ level: 'fatal' });

    const make = () => {
      const s = makeWASocket({
        version,
        auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
        printQRInTerminal:              false,
        logger,
        browser:                        Browsers.windows('Chrome'),
        markOnlineOnConnect:            false,
        generateHighQualityLinkPreview: false,
        defaultQueryTimeoutMs:          60000,
        connectTimeoutMs:               60000,
        keepAliveIntervalMs:            30000,
        retryRequestDelayMs:            250,
        maxRetries:                     5,
      });
      s.ev.on('creds.update', () => { if (!ended) saveCreds().catch(() => {}); });
      s.ev.on('connection.update', async (update) => {
        if (ended || s !== sock) return;
        try {
          if (update.connection === 'close') {
            const status = update.lastDisconnect?.error?.output?.statusCode;
            if (status === 515 && !restarted) {
              restarted = true;
              try { s.end(undefined); } catch (_) {}
              sock = make();                    // same in-memory creds (now registered)
              return;
            }
            return ctl.end('failed', `closed ${status ?? ''}`.trim());
          }
          await onUpdate(update, ctl);
        } catch (e) {
          console.error('Pairing error:', e.message);
          ctl.end('failed', e.message);
        }
      });
      return s;
    };
    sock = make();
  })().catch(e => { console.error('Error initializing session:', e.message); ctl.end('failed', e.message); });

  return ctl;
}
