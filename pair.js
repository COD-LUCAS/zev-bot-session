import express from 'express';
import fs from 'fs';
import { delay, jidNormalizedUser } from '@whiskeysockets/baileys';
import pn from 'awesome-phonenumber';
import {
  uploadToPastebin, newToken, markReady, acquireSlot, runPairing, isLoopback
} from './common.js';

// Factory so the app (and the tests) can inject the session log, stats and limiter.
export default function createPairRouter({ sessionLog, stats, limiter }) {
  const router = express.Router();

  // ── /pair?number=XXXX ────────────────────────────────────────────
  router.get('/', async (req, res) => {
    if (!isLoopback(req) && !limiter.hit(req.ip)) {
      return res.status(429).send({ code: 'Too many requests. Try again in a few minutes.' });
    }

    // Validate the number (400, never a crash)
    const digits = String(req.query.number ?? '').replace(/[^0-9]/g, '');
    let num = null;
    if (digits.length >= 7 && digits.length <= 15) {
      const phone = pn('+' + digits);
      if (phone.isValid()) num = phone.getNumber('e164').replace('+', '');
    }
    if (!num) {
      return res.status(400).send({
        code: 'Invalid phone number. Enter full international format without + or spaces.'
      });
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
    const dirs = `./temp_sessions/${sessionToken}`;      // unique per request
    const logId = await sessionLog.create({ number: num, method: 'pair' });
    let codeRequested = false;

    runPairing({
      dir: dirs,
      release,

      async onUpdate(update, ctl) {
        const { connection, qr } = update;
        const sock = ctl.sock;

        // Ask for the code once the socket is up (qr event), not after a fixed delay
        if (!ctl.state.creds.registered && !codeRequested && qr) {
          codeRequested = true;
          try {
            let code = await sock.requestPairingCode(num, 'MEG4TRON');
            code = code?.match(/.{1,4}/g)?.join('-') || code;
            console.log({ num, code });
            await sessionLog.update(logId, { code });
            respond(200, { code, token: sessionToken });
          } catch (err) {
            console.error('Error requesting pairing code:', err.message);
            respond(503, { code: 'Failed to get pairing code. Check your phone number and try again.' });
            ctl.end('failed', 'pairing code');
          }
          return;
        }

        if (connection === 'open') {
          console.log('✅ Connected successfully!');
          const sessionContent = fs.readFileSync(dirs + '/creds.json', 'utf8');
          const pastebinResult = await uploadToPastebin(sessionContent, `MEG4TRON Session - ${num}`);
          const userJid = jidNormalizedUser(num + '@s.whatsapp.net');

          if (!pastebinResult.success) {
            console.error('❌ Pastebin upload failed:', pastebinResult.error);
            await sock.sendMessage(userJid, { text: '_Failed to generate session. Please try again._' }).catch(() => {});
            await delay(2000);
            return ctl.end('failed', 'pastebin');
          }

          const customCode = `zev~${pastebinResult.id}`;
          await sock.sendMessage(userJid, { text: customCode });
          await sock.sendMessage(userJid, {
            text: `_Note ⚠️_\n\n_This bot is under developing stage — kindly report bugs via Telegram._\n\n_TELEGRAM: https://t.me/xmegatronwha_\n\n_THANKS FOR CHOOSING *Zev Bot*_`
          });

          stats.incrementPair(num);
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
        if (status !== 'linked') console.log(`ℹ️  pair attempt ${status}${why ? ` (${why})` : ''}`);
        await sessionLog.update(logId, {
          status,
          ...(status === 'linked' ? { linked_at: new Date().toISOString() } : {})
        });
        // Socket died before a code was shown
        if (status === 'expired') respond(408, { code: 'Request timed out. Try again.' });
        else if (status === 'failed') respond(503, { code: 'Service Unavailable' });
      }
    });
  });

  // ── /pair/session-status?token=XXX ───────────────────────────────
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
