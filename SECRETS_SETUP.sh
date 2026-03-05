# Caption Picker — Firebase Secrets & Config
# ─────────────────────────────────────────────
# These are set via Firebase CLI, NOT a .env file.
# Run each command below once to configure your project.
# ─────────────────────────────────────────────

# 1. SET SECRETS (sensitive — encrypted at rest)
firebase functions:secrets:set GROK_API_KEY
firebase functions:secrets:set VAPID_PUBLIC_KEY
firebase functions:secrets:set VAPID_PRIVATE_KEY
firebase functions:secrets:set GOOGLE_CLIENT_ID
firebase functions:secrets:set GOOGLE_CLIENT_SECRET
firebase functions:secrets:set GOOGLE_REFRESH_TOKEN

# 2. SET CONFIG (non-sensitive runtime config)
firebase functions:config:set \
  app.admin_email="themanoftheland8@gmail.com" \
  app.google_photos_album_id="AF1QipO_Jn8N2hYfw1tpF5VQ7OxLbzsJQIybUe8B4be-" \
  app.google_sheets_id="1G88eSmoLiGNIgRkpT26sXPBBsvEgvfn2pmEnnguYYfI" \
  app.cron_schedule="every 36 hours"

# ─────────────────────────────────────────────
# CRON SCHEDULE OPTIONS (Firebase Cloud Scheduler syntax)
# ─────────────────────────────────────────────
# "every 30 minutes"
# "every 1 hours"
# "every 6 hours"
# "every 24 hours"
# "0 9 * * *"           → daily at 9am
# "0 9,18 * * *"        → 9am and 6pm daily
# "0 9 * * 1"           → every Monday at 9am

# ─────────────────────────────────────────────
# GENERATE VAPID KEYS (run once locally)
# ─────────────────────────────────────────────
# npx web-push generate-vapid-keys
# Then paste each key when prompted by the secrets:set commands above.

# ─────────────────────────────────────────────
# FOR LOCAL EMULATOR — create functions/.env.local
# (this file is gitignored automatically)
# ─────────────────────────────────────────────
# GROK_API_KEY=xai-...
# VAPID_PUBLIC_KEY=...
# VAPID_PRIVATE_KEY=...
# GOOGLE_CLIENT_ID=...
# GOOGLE_CLIENT_SECRET=...
# GOOGLE_REFRESH_TOKEN=...
# ADMIN_EMAIL=your@email.com
# GOOGLE_PHOTOS_ALBUM_ID=...
# GOOGLE_SHEETS_ID=...
# CRON_SCHEDULE=every 60 minutes
