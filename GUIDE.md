# X MEGATRON Session Site – Setup Guide

One site that does everything: pair code + QR to get the session ID, the plugins page, and a private admin panel.

1. **What you need**
   - A free Render account (render.com)
   - A free MongoDB Atlas database (mongodb.com/atlas)
   - This folder uploaded to a GitHub repo (private is fine)

2. **Make the database**
   - In Atlas create a free (M0) cluster and a database user.
   - Network Access: allow `0.0.0.0/0` (Render free has no fixed IP).
   - Copy the connection string (`mongodb+srv://...`). Keep it secret.

3. **Deploy on Render**
   - New > Web Service > pick the GitHub repo.
   - Build command: `npm install` · Start command: `npm start` · Node 20.
   - (Or use New > Blueprint: `render.yaml` fills this in.)

4. **Add these environment variables on Render**
   - `ADMIN_SECRET` – your admin password. Required, or the admin panel stays off.
   - `MONGODB_URI` – the Atlas connection string. Required, or plugins, stats and the session log are lost on every restart.
   - `BOT_TOKEN` – optional, only for the Telegram bot.
   - `PASTEBIN_API_KEY` – optional, your own Pastebin key.

5. **Use it**
   - `/` – get the session ID (pair code or QR).
   - `/plugins` – public plugin list (Owner / Third-party badges).
   - `/admin` – log in with `ADMIN_SECRET`: approve plugins, add owner plugins, see every pairing (number, method, code, time, status).

6. **Test once after deploy**
   - Pair a spare WhatsApp number, copy the `xmegatron~...` session ID.
   - Put it in the bot as `SESSION_ID` and start the bot.
   - Open `/admin` and check the pairing shows as **linked**.

7. **Good to know**
   - Render free sleeps: the first visit can take about 50 seconds.
   - Pairing code is fixed: `MEG4TRON`.
   - Limits: 10 tries per 10 minutes per visitor, 8 pairings at the same time.
   - Never share the session ID: it is the full WhatsApp login.
