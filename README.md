# Renewal Radar

Renewal Radar connects Gmail, detects subscription renewals, tracks upcoming charges, and sends reminder emails (D-3 and D-1).

## Quick Start

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy env file and fill values:
   ```bash
   cp .env.example .env
   ```
3. Start app:
   ```bash
   npm start
   ```
4. Open:
   `http://localhost:8000`

## Environment Variables

- `PORT`: server port (default `8000`)
- `DB_PATH`: SQLite file path (default `./data/renewal_radar.db`)
- `GOOGLE_CLIENT_ID`: Google OAuth client id
- `GOOGLE_CLIENT_SECRET`: Google OAuth client secret
- `GOOGLE_REDIRECT_URI`: OAuth callback URL
- `REMINDERS_ENABLED`: `true`/`false`
- `REMINDERS_INTERVAL_MINUTES`: scheduler interval (default `60`)
- `AUTO_SYNC_EVERY_HOURS`: auto-sync interval per connected user (default `24`)
- `AUTO_SYNC_MAX_RESULTS`: Gmail message cap per sync (default `80`)
- `AUTO_SYNC_DAYS_BACK`: Gmail lookback window (default `180`)
- `REMINDER_MAX_ATTEMPTS`: retry cap for reminder delivery (default `3`)
- `EMAIL_PROVIDER`: `console` or `resend`
- `EMAIL_FROM`: sender email (required for `resend`)
- `RESEND_API_KEY`: Resend API key (required for `resend`)

## Data Deletion

User self-serve deletion is available at:
- `/delete-account.html`

It removes:
- subscriptions
- sync runs
- reminder delivery rows
- active session

## Production Notes

- This build uses SQLite and should run on a single instance with persistent disk.
- If you deploy multiple instances, move storage to a shared DB (Postgres).
- Keep `EMAIL_PROVIDER=console` for local development only.
- Update support email in `public/support.html`.

## Docker

```bash
docker build -t renewal-radar .
docker run --env-file .env -p 8000:8000 renewal-radar
```
