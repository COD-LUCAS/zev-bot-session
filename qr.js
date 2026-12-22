import express from 'express';
import fs from 'fs';
import { delay, jidNormalizedUser } from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import {
  uploadToPastebin, newToken, markReady, acquireSlot, runPairing, isLoopback
} from './common.js';

// Factory so the app (and the tests) can inject the session log, stats and limiter.
export default function createQrRouter({ sessionLog, stats, limiter }) {
  const router = express.Router();

  // ── /qr ─────────────────────────────────────────────────────────
  router.get('/', async (req, res) => {
    if (!isLoopback(req) && !limiter.hit(req.ip)) {
      return res.status(429).send({ code: 'Too many requests. Try again in a few minutes.' });
    }

    const release = acquireSlot();
    if (!release) return res.status(503).send({ code: 'Server busy. Try again in a minute.' });

    // Never send two responses
    let responded = false;
    const respond = (status, body) => {
      if (responded || res.headersSent) return;
      responded = true;
      res.status(status).send(body);
    };

    const sessionToken = newToken();
    const dirs = `./temp_qr_sessions/session_${sessionToken}`;   // unique per request
    const logId = await sessionLog.create({ method: 'qr' });
    let qrGenerated = false;

    // No QR within 30 s: answer the request (the attempt itself ends at the hard timeout)
    const qrTimer = setTimeout(() => respond(408, { code: 'QR generation timeout' }), 30000);

    runPairing({
      dir: dirs,
      release,

      async onUpdate(update, ctl) {
        const { connection, qr } = update;
        const sock = ctl.sock;

        if (qr && !qrGenerated) {
          qrGenerated = true;
          try {
            const qrDataURL = await QRCode.toDataURL(qr, {
              errorCorrectionLevel: 'M',
              type:    'image/png',
              quality: 0.92,
              margin:  1,
              color: { dark: '#000000', light: '#FFFFFF' }
            });
            respond(200, {
              qr:    qrDataURL,
              token: sessionToken,
              instructions: [
                '1. Open WhatsApp on your phone',
                '2. Go to Settings > Linked Devices',
                '3. Tap "Link a Device"',
                '4. Scan the QR code'
              ]
            });
          } catch (qrError) {
            console.error('QR generation error:', qrError.message);
            respond(500, { code: 'Failed to generate QR code' });
            ctl.end('failed', 'qr image');
          }
          return;
        }

        if (connection === 'open') {
          console.log('✅ QR session connected!');
          const me = sock.authState.creds?.me?.id;
          const number = me ? me.split('@')[0].split(':')[0].replace(/\D/g, '') : null;
          if (number) await sessionLog.update(logId, { number });

          const sessionContent = fs.readFileSync(dirs + '/creds.json', 'utf8');
          const pastebinResult = await uploadToPastebin(sessionContent, `MEG4TRON QR Session - ${sessionToken}`);
          const userJid = me ? jidNormalizedUser(me) : null;

          if (!pastebinResult.success) {
            console.error('❌ Pastebin upload failed:', pastebinResult.error);
            if (userJid) await sock.sendMessage(userJid, { text: '_Failed to generate session. Please try again._' }).catch(() => {});
            await delay(2000);
            return ctl.end('failed', 'pastebin');
          }

          const customCode = `zev~${pastebinResult.id}`;
          if (userJid) {
            await sock.sendMessage(userJid, { text: customCode });
            await sock.sendMessage(userJid, {
              text: `_Note ⚠️_\n\n_This bot is under developing stage — report bugs via Telegram._\n\n_TELEGRAM: https://t.me/xmegatronwha_\n\n_THANKS FOR CHOOSING *Zev Bot*_`
            });
          }

          stats.incrementQR();
          markReady(sessionToken, customCode);
          await sessionLog.update(logId, { session_id: customCode });
          if (global.notifySessionSuccess) {
            try { await global.notifySessionSuccess(null, customCode); } catch (_) {}
          }

          await delay(2000);                // let the messages flush, then close
          ctl.end('linked');
        }
      },

      async onEnd(status, why) {
        clearTimeout(qrTimer);
        if (status !== 'linked') console.log(`ℹ️  qr attempt ${status}${why ? ` (${why})` : ''}`);
        await sessionLog.update(logId, {
          status,
          ...(status === 'linked' ? { linked_at: new Date().toISOString() } : {})
        });
        // Ended before a QR was shown
        if (status === 'expired') respond(408, { code: 'QR generation timeout' });
        else if (status === 'failed') respond(503, { code: 'Connection failed' });
      }
    });
  });

  // ── /qr/session-status?token=XXX ─────────────────────────────────
  router.get('/session-status', (req, res) => {
    const token = req.query.token;
    if (token && global._sessionReady[token]) {
      const { sessionId } = global._sessionReady[token];
      delete global._sessionReady[token];
      return res.json({ ready: true, sessionId });
    }
    res.json({ ready: false });
  });

  return router;
}
