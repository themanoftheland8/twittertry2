const functions = require("firebase-functions/v2/https");
const scheduler = require("firebase-functions/v2/scheduler");
const { defineSecret, defineString } = require("firebase-functions/params");
const admin = require("firebase-admin");
const webpush = require("web-push");
const axios = require("axios");
const { google } = require("googleapis");
const corsPermissive = require("cors")({ origin: true });
function getCors() {
  const origin = FRONTEND_URL.value();
  return require("cors")({
    origin: [origin, origin.replace('https://', 'https://www.')],
    methods: ["GET", "POST"],
  });
}

admin.initializeApp();
const db = admin.firestore();

// Secrets (set via: firebase functions:secrets:set SECRET_NAME)
const GROK_API_KEY         = defineSecret("GROK_API_KEY");
const VAPID_PUBLIC_KEY     = defineSecret("VAPID_PUBLIC_KEY");
const VAPID_PRIVATE_KEY    = defineSecret("VAPID_PRIVATE_KEY");
const GOOGLE_CLIENT_ID     = defineSecret("GOOGLE_CLIENT_ID");
const GOOGLE_CLIENT_SECRET = defineSecret("GOOGLE_CLIENT_SECRET");
const GOOGLE_REFRESH_TOKEN = defineSecret("GOOGLE_REFRESH_TOKEN");

// Non-sensitive config (set in functions/.env file)
const ADMIN_EMAIL            = defineString("ADMIN_EMAIL");
const GOOGLE_DRIVE_FOLDER_ID = defineString("GOOGLE_DRIVE_FOLDER_ID");
const GOOGLE_SHEETS_ID       = defineString("GOOGLE_SHEETS_ID");
const CRON_SCHEDULE          = defineString("CRON_SCHEDULE", { default: "0 * * * *" });
const FRONTEND_URL           = defineString("FRONTEND_URL");
const API_URL                = defineString("API_URL");

const allSecrets = [
  GROK_API_KEY, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY,
  GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN,
];

// ─────────────────────────────────────────────
// WEB PUSH
// ─────────────────────────────────────────────
function initWebPush() {
  webpush.setVapidDetails(
    "mailto:" + ADMIN_EMAIL.value(),
    VAPID_PUBLIC_KEY.value(),
    VAPID_PRIVATE_KEY.value()
  );
}

// ─────────────────────────────────────────────
// GOOGLE AUTH
// ─────────────────────────────────────────────
function getGoogleAuth() {
  const auth = new google.auth.OAuth2(
    GOOGLE_CLIENT_ID.value(),
    GOOGLE_CLIENT_SECRET.value(),
    "http://localhost"
  );
  auth.setCredentials({ refresh_token: GOOGLE_REFRESH_TOKEN.value() });
  return auth;
}

// ─────────────────────────────────────────────
// GOOGLE DRIVE — random photo from folder
// ─────────────────────────────────────────────
async function getRandomPhoto() {
  const auth = getGoogleAuth();
  const drive = google.drive({ version: "v3", auth });

  const res = await drive.files.list({
    q: `'${GOOGLE_DRIVE_FOLDER_ID.value()}' in parents and mimeType contains 'image/' and trashed = false`,
    fields: "files(id, name, mimeType)",
    pageSize: 1000,
  });

  const files = res.data.files || [];
  console.log("Files found:", files.length);

  if (!files.length) throw new Error("No photos found in Drive folder");

  // Avoid recently used photos
  const recentSnap = await db.collection("history").orderBy("timestamp", "desc").limit(20).get();
  const recentIds = recentSnap.docs.map((d) => d.data().photoId);
  const pool = files.filter((f) => !recentIds.includes(f.id));
  const candidates = pool.length > 0 ? pool : files;

  const file = candidates[Math.floor(Math.random() * candidates.length)];

  // Get a fresh access token for downloading
  const { token } = await auth.getAccessToken();

  return {
    id: file.id,
    url: `https://www.googleapis.com/drive/v3/files/${file.id}?alt=media`,
    filename: file.name,
    token,
  };
}

// ─────────────────────────────────────────────
// GROK — download image and generate 3 captions
// ─────────────────────────────────────────────
async function generateCaptions(fileId, token) {
  // Download image using authenticated Drive API
  console.log("Downloading image, fileId:", fileId);
  const imageRes = await axios.get(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    {
      headers: { Authorization: `Bearer ${token}` },
      responseType: "arraybuffer",
      maxRedirects: 5,
    }
  );
  console.log("Image downloaded, size:", imageRes.data.byteLength);

  const base64Image = Buffer.from(imageRes.data).toString("base64");
  const mimeType = imageRes.headers["content-type"] || "image/jpeg";

  const response = await axios.post(
    "https://api.x.ai/v1/chat/completions",
    {
      model: "grok-4-1-fast-reasoning",
      max_tokens: 500,
      messages: [{
        role: "user",
        content: [
          { type: "image_url", image_url: { url: `data:${mimeType};base64,${base64Image}` } },
          { type: "text", text: `You are a witty social media expert. Look at this photo and generate exactly 3 distinct Twitter/X caption options. Each must be under 280 characters and have a different tone:\n1. Horny and gay\n2. Funny, yet erotic\n3. Casual/cute/geeky\n\nDo not use hashtags unless absolutely necessary. If used, maximum 1 hashtag and only if it's genuinely funny or clever — never generic ones like #photography or #nofilter.\n\nRespond ONLY with a valid JSON array of exactly 3 strings. No markdown, no explanation. Example: ["caption 1","caption 2","caption 3"]. Try to make it engaging, and not too long` },
        ],
      }],
    },
    {
      headers: {
        Authorization: `Bearer ${GROK_API_KEY.value()}`,
        "Content-Type": "application/json",
      },
    }
  );

  const raw = response.data.choices[0].message.content.trim();
  const captions = JSON.parse(raw.replace(/```json|```/g, "").trim());
  if (!Array.isArray(captions) || captions.length !== 3) throw new Error("Grok returned unexpected format");
  return captions;
}

// ─────────────────────────────────────────────
// GOOGLE SHEETS — append row
// ─────────────────────────────────────────────
async function logToSheets(photoId, chosenCaption, allCaptions, choiceIndex) {
  const sheets = google.sheets({ version: "v4", auth: getGoogleAuth() });
  const driveUrl = `https://drive.google.com/file/d/${photoId}/view`;
  await sheets.spreadsheets.values.append({
    spreadsheetId: GOOGLE_SHEETS_ID.value(),
    range: "Sheet1!A:H",
    valueInputOption: "RAW",
    requestBody: {
      values: [[
        new Date().toISOString(),
        driveUrl,
        chosenCaption,
        choiceIndex + 1,
        allCaptions[0],
        allCaptions[1],
        allCaptions[2],
        "pending_post",
      ]],
    },
  });
}

// ─────────────────────────────────────────────
// MOVE FILE TO 'posted' SUBFOLDER IN DRIVE
// ─────────────────────────────────────────────
async function moveToPostedFolder(fileId) {
  const auth = getGoogleAuth();
  const drive = google.drive({ version: "v3", auth });
  const parentFolderId = GOOGLE_DRIVE_FOLDER_ID.value();

  // Find or create 'posted' subfolder
  const searchRes = await drive.files.list({
    q: `'${parentFolderId}' in parents and name = 'posted' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: "files(id, name)",
  });

  let postedFolderId;
  if (searchRes.data.files.length > 0) {
    postedFolderId = searchRes.data.files[0].id;
  } else {
    // Create the 'posted' folder
    const createRes = await drive.files.create({
      requestBody: {
        name: "posted",
        mimeType: "application/vnd.google-apps.folder",
        parents: [parentFolderId],
      },
      fields: "id",
    });
    postedFolderId = createRes.data.id;
    console.log("Created 'posted' folder:", postedFolderId);
  }

  // Move file: add new parent, remove old parent
  await drive.files.update({
    fileId,
    addParents: postedFolderId,
    removeParents: parentFolderId,
    fields: "id, parents",
  });

  console.log(`Moved file ${fileId} to 'posted' folder`);
}

// ─────────────────────────────────────────────
// MOVE FILE TO 'skipped' SUBFOLDER IN DRIVE
// ─────────────────────────────────────────────
async function moveToSkippedFolder(fileId) {
  const auth = getGoogleAuth();
  const drive = google.drive({ version: "v3", auth });
  const parentFolderId = GOOGLE_DRIVE_FOLDER_ID.value();

  // Find or create 'skipped' subfolder
  const searchRes = await drive.files.list({
    q: `'${parentFolderId}' in parents and name = 'skipped' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: "files(id, name)",
  });

  let skippedFolderId;
  if (searchRes.data.files.length > 0) {
    skippedFolderId = searchRes.data.files[0].id;
  } else {
    const createRes = await drive.files.create({
      requestBody: {
        name: "skipped",
        mimeType: "application/vnd.google-apps.folder",
        parents: [parentFolderId],
      },
      fields: "id",
    });
    skippedFolderId = createRes.data.id;
    console.log("Created 'skipped' folder:", skippedFolderId);
  }

  await drive.files.update({
    fileId,
    addParents: skippedFolderId,
    removeParents: parentFolderId,
    fields: "id, parents",
  });

  console.log(`Moved file ${fileId} to 'skipped' folder`);
}

// ─────────────────────────────────────────────
// PUSH NOTIFICATIONS
// ─────────────────────────────────────────────
async function sendPush(payload) {
  initWebPush();
  const snap = await db.collection("subscriptions").get();
  if (snap.empty) { console.log("No subscribers yet"); return; }
  const dead = [];
  await Promise.allSettled(snap.docs.map(async (doc) => {
    try { await webpush.sendNotification(doc.data(), JSON.stringify(payload)); }
    catch (err) { if (err.statusCode === 410 || err.statusCode === 404) dead.push(doc.ref); }
  }));
  await Promise.all(dead.map((ref) => ref.delete()));
  console.log(`Push sent to ${snap.size - dead.length} subscribers`);
}

// ─────────────────────────────────────────────
// PIPELINE
// ─────────────────────────────────────────────
async function runPipeline() {
  console.log("Running pipeline...");

  const photo = await getRandomPhoto();
  console.log("Got photo from Drive:", photo.filename);

  const captions = await generateCaptions(photo.id, photo.token);
  console.log("Captions:", captions);

  await db.collection("pending").doc("current").set({
    photoId: photo.id,
    photoUrl: photo.url,
    photoToken: photo.token,
    captions,
    timestamp: admin.firestore.FieldValue.serverTimestamp(),
    status: "pending",
  });

  await sendPush({
    type: "new_caption",
    title: "Caption needed!",
    body: "Tap to pick the best caption",
    captions,
  });

  console.log("Pipeline done");
}

// ─────────────────────────────────────────────
// SCHEDULED FUNCTION
// ─────────────────────────────────────────────
exports.scheduledPipeline = scheduler.onSchedule(
  { schedule: "every 15 minutes", timeZone: "America/Denver", secrets: allSecrets, memory: "512MiB" },
  async () => { await runPipeline(); }
);

// ─────────────────────────────────────────────
// HTTP API
// ─────────────────────────────────────────────
exports.api = functions.onRequest({ secrets: allSecrets, memory: "512MiB" }, (req, res) => {
  getCors()(req, res, async () => {
    const path = req.path.replace(/^\/api/, "");
    try {

      // GET /config — open CORS so PWA can bootstrap itself
      if (req.method === "GET" && path === "/config") {
        res.set("Access-Control-Allow-Origin", "*");
        return res.json({ apiUrl: API_URL.value() });
      }

      // GET /health
      if (req.method === "GET" && path === "/health") {
        const subsSnap = await db.collection("subscriptions").get();
        const pendingDoc = await db.collection("pending").doc("current").get();
        return res.json({
          status: "ok",
          subscribers: subsSnap.size,
          hasPending: pendingDoc.exists && pendingDoc.data()?.status === "pending",
        });
      }

      // GET /vapid-public-key
      if (req.method === "GET" && path === "/vapid-public-key") {
        return res.json({ key: VAPID_PUBLIC_KEY.value() });
      }

      // POST /subscribe
      if (req.method === "POST" && path === "/subscribe") {
        const id = Buffer.from(req.body.endpoint).toString("base64").slice(0, 40);
        await db.collection("subscriptions").doc(id).set(req.body);
        const snap = await db.collection("subscriptions").get();
        return res.json({ success: true, subscribers: snap.size });
      }

      // POST /unsubscribe
      if (req.method === "POST" && path === "/unsubscribe") {
        const id = Buffer.from(req.body.endpoint).toString("base64").slice(0, 40);
        await db.collection("subscriptions").doc(id).delete();
        return res.json({ success: true });
      }

      // GET /pending — returns pending caption, proxies photo URL
      if (req.method === "GET" && path === "/pending") {
        const doc = await db.collection("pending").doc("current").get();
        if (!doc.exists || doc.data()?.status !== "pending") return res.json({ none: true });
        const data = doc.data();
        return res.json({
          photoId: data.photoId,
          photoUrl: `/api/photo/${data.photoId}`,
          captions: data.captions,
          timestamp: data.timestamp?.toDate?.()?.toISOString() || new Date().toISOString(),
        });
      }

      // GET /photo/:id — proxy Drive image to PWA (handles auth)
      if (req.method === "GET" && path.startsWith("/photo/")) {
        const fileId = path.replace("/photo/", "");
        const auth = getGoogleAuth();
        const { token } = await auth.getAccessToken();
        const imageRes = await axios.get(
          `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
          {
            headers: { Authorization: `Bearer ${token}` },
            responseType: "arraybuffer",
            maxRedirects: 5,
          }
        );
        res.set("Content-Type", imageRes.headers["content-type"] || "image/jpeg");
        res.set("Cache-Control", "private, max-age=3600");
        return res.send(Buffer.from(imageRes.data));
      }

      // POST /choose
      if (req.method === "POST" && path === "/choose") {
        const { choiceIndex } = req.body;
        const doc = await db.collection("pending").doc("current").get();
        if (!doc.exists || doc.data()?.status !== "pending") {
          return res.status(400).json({ error: "No pending caption" });
        }
        const data = doc.data();
        // Use edited caption if provided, otherwise use original
        const { editedCaption } = req.body;
        const chosen = (editedCaption && editedCaption.trim()) ? editedCaption.trim() : data.captions[choiceIndex];
        await logToSheets(data.photoId, chosen, data.captions, choiceIndex);
        await db.collection("history").add({
          photoId: data.photoId,
          chosenCaption: chosen,
          choiceIndex,
          allCaptions: data.captions,
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
          status: "pending_post",
        });
        await db.collection("pending").doc("current").update({ status: "chosen" });

        // Move photo to 'posted' subfolder in Drive
        try {
          await moveToPostedFolder(data.photoId);
        } catch (err) {
          console.warn("Could not move file to posted folder:", err.message);
          // Non-fatal — don't fail the whole request
        }

        return res.json({ success: true, chosenCaption: chosen });
      }

      // POST /regenerate — generate fresh captions for the current pending photo
      if (req.method === "POST" && path === "/regenerate") {
        const doc = await db.collection("pending").doc("current").get();
        if (!doc.exists) return res.status(400).json({ error: "No pending photo" });
        const data = doc.data();
        const auth = getGoogleAuth();
        const { token } = await auth.getAccessToken();
        const captions = await generateCaptions(data.photoId, token);
        await db.collection("pending").doc("current").update({ captions });
        console.log("Regenerated captions:", captions);
        return res.json({ success: true, captions });
      }

      // POST /skip — skip this photo and move to skipped folder
      if (req.method === "POST" && path === "/skip") {
        const doc = await db.collection("pending").doc("current").get();
        if (!doc.exists || doc.data()?.status !== "pending") {
          return res.status(400).json({ error: "No pending photo" });
        }
        const data = doc.data();
        await db.collection("pending").doc("current").update({ status: "skipped" });
        try {
          await moveToSkippedFolder(data.photoId);
        } catch (err) {
          console.warn("Could not move file to skipped folder:", err.message);
        }
        return res.json({ success: true });
      }

      // POST /trigger
      if (req.method === "POST" && path === "/trigger") {
        runPipeline()
          .then(() => scheduleNextRun())
          .catch(err => console.error("Pipeline error:", err.message));
        return res.json({ message: "Pipeline triggered" });
      }

      // GET /schedule — get current schedule settings
      if (req.method === "GET" && path === "/schedule") {
        const doc = await db.collection("settings").doc("schedule").get();
        const data = doc.exists ? doc.data() : { minHours: 1, maxHours: 6, nextRunAt: null };
        return res.json(data);
      }

      // POST /schedule — update schedule settings
      if (req.method === "POST" && path === "/schedule") {
        const { minHours, maxHours } = req.body;
        if (!minHours || !maxHours || minHours < 0.25 || maxHours > 168 || minHours >= maxHours) {
          return res.status(400).json({ error: "Invalid schedule. Min must be less than max, min >= 0.25h, max <= 168h" });
        }
        await db.collection("settings").doc("schedule").set(
          { minHours: parseFloat(minHours), maxHours: parseFloat(maxHours) },
          { merge: true }
        );
        // Reschedule next run with new settings
        await scheduleNextRun();
        const updated = await db.collection("settings").doc("schedule").get();
        return res.json({ success: true, ...updated.data() });
      }

      // GET /history
      if (req.method === "GET" && path === "/history") {
        const snap = await db.collection("history").orderBy("timestamp", "desc").limit(20).get();
        return res.json(snap.docs.map((d) => ({
          id: d.id,
          ...d.data(),
          photoUrl: `/api/photo/${d.data().photoId}`,
          timestamp: d.data().timestamp?.toDate?.()?.toISOString() || "",
        })));
      }

      return res.status(404).json({ error: "Not found" });

    } catch (err) {
      console.error("API error:", err.message);
      return res.status(500).json({ error: err.message });
    }
  });
});