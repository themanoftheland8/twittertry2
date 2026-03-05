# Caption Picker — Firebase Setup Guide

## Architecture

```
Google Photos Album
       ↓  (Firebase Scheduled Function — your custom interval)
   Grok AI (vision) → 3 captions
       ↓
   Firestore (stores pending + subscriptions)
       ↓  (Web Push via VAPID)
   Your Phone (PWA installed from Firebase Hosting)
       ↓  (you pick 1 of 3)
   Google Sheets (logged)
```

**Everything deploys with one command: `firebase deploy`**

---

## Prerequisites

- Node.js 18+ installed
- A Google account with Photos and Sheets APIs already enabled
- Your Grok API key from [console.x.ai](https://console.x.ai)

---

## Step 1: Create Firebase Project

1. Go to [console.firebase.google.com](https://console.firebase.google.com)
2. Click **Add project** → name it (e.g. "caption-picker")
3. Disable Google Analytics (not needed) → **Create project**
4. In the left sidebar, go to **Firestore Database** → **Create database**
   - Choose **Start in production mode**
   - Pick a region close to you
5. Go to **Firestore → Rules** and set:
   ```
   rules_version = '2';
   service cloud.firestore.beta1 {
     match /databases/{database}/documents {
       match /{document=**} {
         allow read, write: if false; // only server-side access
       }
     }
   }
   ```

---

## Step 2: Install Firebase CLI & Initialize

```bash
npm install -g firebase-tools
firebase login

cd caption-app
firebase init
```

When prompted:
- Select **Functions** and **Hosting**
- Choose your existing project
- Functions: **JavaScript**, no ESLint, install dependencies = **Yes**
- Hosting public directory: **public**
- Single-page app: **Yes**
- Don't overwrite `public/index.html`

---

## Step 3: Get Google Credentials (if not already done)

### Get a Refresh Token
1. Go to [OAuth 2.0 Playground](https://developers.google.com/oauthplayground)
2. Click ⚙️ → check "Use your own OAuth credentials" → enter Client ID + Secret
3. Paste these scopes:
   ```
   https://www.googleapis.com/auth/photoslibrary.readonly
   https://www.googleapis.com/auth/spreadsheets
   ```
4. Authorize → Exchange for tokens → copy **Refresh Token**

### Get Album ID
Open your Google Photos album → copy the ID from the URL:
`photos.google.com/album/`**`THIS_PART`**

### Set Up Google Sheet
1. Create a new sheet
2. Row 1 headers:
   ```
   Timestamp | Photo URL | Chosen Caption | Choice # | Caption 1 | Caption 2 | Caption 3 | Status
   ```
3. Copy Sheet ID from URL: `docs.google.com/spreadsheets/d/`**`THIS_PART`**`/edit`

---

## Step 4: Generate VAPID Keys

```bash
npx web-push generate-vapid-keys
```

Save both keys somewhere safe.

---

## Step 5: Set Firebase Secrets & Config

```bash
# Sensitive values (encrypted)
firebase functions:secrets:set GROK_API_KEY
firebase functions:secrets:set VAPID_PUBLIC_KEY
firebase functions:secrets:set VAPID_PRIVATE_KEY
firebase functions:secrets:set GOOGLE_CLIENT_ID
firebase functions:secrets:set GOOGLE_CLIENT_SECRET
firebase functions:secrets:set GOOGLE_REFRESH_TOKEN

# Config values
firebase functions:config:set \
  app.admin_email="your@email.com" \
  app.google_photos_album_id="YOUR_ALBUM_ID" \
  app.google_sheets_id="YOUR_SHEET_ID" \
  app.cron_schedule="every 60 minutes"
```

> **Tip:** The cron schedule can be anything like `"every 30 minutes"`, `"every 6 hours"`, or a cron expression like `"0 9 * * *"` for 9am daily.

---

## Step 6: Deploy

```bash
cd caption-app
firebase deploy
```

This deploys:
- ✅ **Firebase Hosting** — your PWA at `https://your-app.web.app`
- ✅ **Cloud Functions** — the scheduled pipeline + HTTP API

Your Functions URL will be shown as:
`https://us-central1-YOUR-PROJECT.cloudfunctions.net`

---

## Step 7: Install PWA on Your Phone

### iPhone (Safari)
1. Open `https://your-app.web.app` in **Safari**
2. Tap the Share icon → **Add to Home Screen**
3. Name it "Captions" → **Add**

### Android (Chrome)
1. Open the URL in Chrome
2. Tap the three-dot menu → **Install App** or **Add to Home Screen**

---

## Step 8: Connect the App

1. Open Caption Picker from your home screen
2. Enter your Functions URL: `https://us-central1-YOUR-PROJECT.cloudfunctions.net`
3. Tap **Connect & Enable Notifications**
4. Allow notifications when prompted
5. Tap **Check now** to test

---

## Testing Without Waiting

Trigger the pipeline manually:
```bash
curl -X POST https://us-central1-YOUR-PROJECT.cloudfunctions.net/api/trigger
```

Or check health:
```bash
curl https://us-central1-YOUR-PROJECT.cloudfunctions.net/api/health
```

---

## Firestore Collections

| Collection | Purpose |
|---|---|
| `pending/current` | The active photo + captions waiting for a pick |
| `subscriptions/` | Push subscription objects (auto-cleaned when expired) |
| `history/` | All past choices + photo URLs + timestamps |

---

## Troubleshooting

**"No photos in album"** → Double-check `GOOGLE_PHOTOS_ALBUM_ID` and that the OAuth scopes include `photoslibrary.readonly`

**Grok returns bad JSON** → Happens rarely; the next scheduled run will retry

**Notifications not arriving on iPhone** → Must be installed as PWA (Add to Home Screen), not just open in Safari

**Google Sheets not updating** → Verify `GOOGLE_SHEETS_ID` and that your Google account has editor access on the sheet

**Functions fail to deploy** → Run `firebase functions:log` to see errors

---

## Adding Twitter/X Posting Later

When you're ready, install `twitter-api-v2` in the functions folder and add to the `/choose` handler in `index.js`:

```javascript
const { TwitterApi } = require('twitter-api-v2');
const twitterClient = new TwitterApi({
  appKey: cfg('TWITTER_API_KEY'),
  appSecret: cfg('TWITTER_API_SECRET'),
  accessToken: cfg('TWITTER_ACCESS_TOKEN'),
  accessSecret: cfg('TWITTER_ACCESS_SECRET'),
});

// After logToSheets():
const photoBuffer = await axios.get(photoUrl, { responseType: 'arraybuffer' });
const mediaId = await twitterClient.v1.uploadMedia(
  Buffer.from(photoBuffer.data), { mimeType: 'image/jpeg' }
);
await twitterClient.v2.tweet({
  text: chosen,
  media: { media_ids: [mediaId] }
});
// Update Firestore history doc status to 'posted'
```

Then change the Google Sheets status column from `pending_post` to `posted` after tweeting.
