# Launch Checklist (Before Payments)

## 1. Google OAuth (must)

- Create OAuth consent screen in Google Cloud.
- Add production domain to authorized origins.
- Add production callback URL to redirect URIs.
- Add required scopes:
  - `gmail.readonly`
  - `userinfo.email`
- If app is in testing mode, add all test users.
- Submit for verification when ready for public users.

## 2. Email Reminders (must)

- Set `EMAIL_PROVIDER=resend`
- Set `EMAIL_FROM` to a verified sending identity.
- Set `RESEND_API_KEY`
- Run one manual test:
  - connect Gmail
  - sync
  - confirm reminder row and delivery.

## 3. Legal/Trust Pages (done, verify content)

- `/privacy.html`
- `/terms.html`
- `/support.html`
- `/delete-account.html`

Update company/contact details before launch.

## 4. Deploy (must)

- Deploy one always-on instance.
- Mount persistent disk for SQLite `DB_PATH`.
- Set all env vars.
- Confirm `/health` endpoint works.
- Confirm graceful shutdown works on restart.

## 5. Security Basics (must)

- Use HTTPS in production.
- Keep `.env` out of source control.
- Rotate API keys if leaked.
- Restrict access to server logs.

## 6. Product QA (must)

- Connect Gmail with user A and user B; verify no cross-account mixing.
- Verify sync and dashboard numbers.
- Verify reminder email content and links.
- Verify delete-account flow clears data and disconnects session.

## 7. Next

Payments integration (Razorpay or Dodo) and paid-plan gating.
