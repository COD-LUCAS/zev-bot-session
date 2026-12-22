# xmegatron

WhatsApp session generator (pair code + QR), plugin list and admin panel in one Node server.

## Run

    npm install
    npm start        # http://localhost:3000
    npm test         # node:test, no network needed

## Environment variables

| Name | Required | What it does |
|---|---|---|
| `ADMIN_SECRET` | for /admin | Admin password. No default: if unset, the admin panel is disabled. |
| `MONGODB_URI` | for Render | MongoDB connection string. Stores plugins, stats and the session log. If unset, JSON files in `./data` are used (they are wiped on Render free restarts). |
| `MONGODB_DB` | no | Database name (default `xmegatron`). |
| `BOT_TOKEN` | no | Telegram bot token. Telegram bot is off if unset. |
| `PORT` | no | Set by Render. Default 3000. |
| `PASTEBIN_API_KEY` | no | Overrides the built-in Pastebin dev key. |

## Admin

Open `/admin`, log in with `ADMIN_SECRET`. Tabs: dashboard, pending/approved plugins, add plugin (marked Owner),
Sessions (number, method, pairing code, time, status pending/linked/failed/expired), live stats.
The session log never stores the session ID.
