// Google Calendar connection (Pro feature).
//
//   GET  /api/calendar?code=…&state=…   Google sends the user back here after consent
//   POST /api/calendar { action }        status | auth_url | events | disconnect
//
// The refresh token is encrypted (AES-256-GCM) before it is stored, and never
// leaves the server. Needs these environment variables:
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   from the Google Cloud OAuth client
//   CALENDAR_TOKEN_KEY                       32 random bytes, base64 (openssl rand -base64 32)
//   APP_URL (optional)                       e.g. https://app.meetunmute.com

import crypto from "node:crypto";
import { verifyUser } from "./_verify.js";
import { getPlan, isPaid } from "./_plan.js";

const CAL_SCOPE = "https://www.googleapis.com/auth/calendar.events.readonly";
const SCOPES = ["openid", "email", CAL_SCOPE];
const STATE_TTL_MS = 10 * 60 * 1000;

// ── helpers ────────────────────────────────────────────────────────────────
const appUrl = (req) => (process.env.APP_URL || `https://${req.headers["x-forwarded-host"] || req.headers.host}`).replace(/\/$/, "");
const redirectUri = (req) => `${appUrl(req)}/api/calendar`;
const b64url = (buf) => Buffer.from(buf).toString("base64url");

function secretKey() {
  const key = Buffer.from(process.env.CALENDAR_TOKEN_KEY || "", "base64");
  if (key.length !== 32) throw new Error("CALENDAR_TOKEN_KEY must be 32 bytes, base64-encoded");
  return key;
}

export function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secretKey(), iv);
  const ct = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64");
}

export function decrypt(blob) {
  const raw = Buffer.from(blob, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", secretKey(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

// The OAuth "state" ties Google's redirect back to the signed-in user, and expires.
const mac = (payload) => crypto.createHmac("sha256", secretKey()).update(`calendar-state:${payload}`).digest("base64url");
export function signState(userId) {
  const payload = `${userId}.${Date.now() + STATE_TTL_MS}.${b64url(crypto.randomBytes(9))}`;
  return `${b64url(payload)}.${mac(payload)}`;
}
export function readState(state) {
  const [p, sig] = String(state || "").split(".");
  if (!p || !sig) return null;
  const payload = Buffer.from(p, "base64url").toString("utf8");
  const expected = mac(payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const [userId, exp] = payload.split(".");
  if (!userId || Number(exp) < Date.now()) return null;
  return userId;
}

async function db(path, options = {}) {
  return fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      apikey: process.env.SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
      ...options.headers,
    },
  });
}

async function getConnection(userId) {
  const r = await db(`calendar_connections?user_id=eq.${encodeURIComponent(userId)}&provider=eq.google&select=account_email,refresh_token_enc,connected_at`);
  if (!r.ok) throw new Error(`Couldn't read calendar connection (${r.status})`);
  return (await r.json())[0] || null;
}
const deleteConnection = (userId) => db(`calendar_connections?user_id=eq.${encodeURIComponent(userId)}&provider=eq.google`, { method: "DELETE" });

async function googleToken(params) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, ...params }),
  });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, data };
}

const stripHtml = (s) => String(s || "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").trim();

// Keeps only real meetings: timed, not cancelled, not declined, not focus/OOO blocks
export function toMeetings(items) {
  return (items || [])
    .filter(e => e.status !== "cancelled" && e.start?.dateTime && (!e.eventType || e.eventType === "default"))
    .filter(e => (e.attendees || []).find(a => a.self)?.responseStatus !== "declined")
    .map(e => ({
      id: e.id,
      title: e.summary || "(No title)",
      start: e.start.dateTime,
      end: e.end?.dateTime || null,
      attendees: (e.attendees || []).filter(a => !a.self && !a.resource).slice(0, 30).map(a => ({ name: a.displayName || "", email: a.email || "" })),
      organizer: e.organizer?.self ? "" : (e.organizer?.displayName || e.organizer?.email || ""),
      description: stripHtml(e.description).slice(0, 1200),
      location: e.location || "",
      link: e.hangoutLink || "",
    }));
}

// ── handler ────────────────────────────────────────────────────────────────
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") return res.status(200).end();

  // Google's redirect back after the consent screen
  if (req.method === "GET") {
    const back = (result) => { res.setHeader("Location", `${appUrl(req)}/?calendar=${result}`); return res.status(302).end(); };
    const { code, state, error } = req.query || {};
    if (error) return back(error === "access_denied" ? "cancelled" : "error");
    let userId;
    try { userId = readState(state); } catch (e) { console.error("Calendar state check failed:", e.message); return back("error"); }
    if (!code || !userId) return back("error");
    try {
      const { ok, data } = await googleToken({ code, redirect_uri: redirectUri(req), grant_type: "authorization_code" });
      if (!ok || !data.refresh_token) { console.error("Calendar token exchange failed:", data.error || "no refresh token"); return back("error"); }
      if (!String(data.scope || "").split(" ").includes(CAL_SCOPE)) return back("scope");
      let email = "";
      try { email = JSON.parse(Buffer.from(String(data.id_token).split(".")[1], "base64url").toString()).email || ""; } catch { /* no email claim */ }
      const r = await db("calendar_connections?on_conflict=user_id,provider", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ user_id: userId, provider: "google", account_email: email, refresh_token_enc: encrypt(data.refresh_token), scope: data.scope, connected_at: new Date().toISOString() }),
      });
      if (!r.ok) { console.error("Calendar save failed:", r.status, await r.text().catch(() => "")); return back("error"); }
      return back("connected");
    } catch (e) {
      console.error("Calendar callback error:", e);
      return back("error");
    }
  }

  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const user = await verifyUser(req);
  if (!user) return res.status(401).json({ error: "Not signed in" });
  let body;
  try { body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {}; } catch { return res.status(400).json({ error: "Invalid JSON" }); }
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET || !process.env.CALENDAR_TOKEN_KEY) {
    return res.status(503).json({ error: "Calendar connection isn't set up yet." });
  }

  try {
    const plan = await getPlan(user.id);
    const pro = isPaid(plan);

    if (body.action === "status") {
      const conn = await getConnection(user.id);
      return res.status(200).json({ connected: !!conn, email: conn?.account_email || "", pro });
    }

    if (body.action === "disconnect") {
      const conn = await getConnection(user.id);
      if (conn) {
        try { await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(decrypt(conn.refresh_token_enc))}`, { method: "POST" }); } catch { /* already revoked */ }
        await deleteConnection(user.id);
      }
      return res.status(200).json({ connected: false });
    }

    if (!pro) return res.status(402).json({ error: "Calendar connection is a Pro feature.", code: "pro_required" });

    if (body.action === "auth_url") {
      const params = new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID,
        redirect_uri: redirectUri(req),
        response_type: "code",
        scope: SCOPES.join(" "),
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "true",
        state: signState(user.id),
      });
      if (user.email) params.set("login_hint", user.email);
      return res.status(200).json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` });
    }

    if (body.action === "events") {
      const conn = await getConnection(user.id);
      if (!conn) return res.status(200).json({ connected: false, events: [] });
      const { ok, data } = await googleToken({ refresh_token: decrypt(conn.refresh_token_enc), grant_type: "refresh_token" });
      if (!ok) {
        if (data.error === "invalid_grant") { await deleteConnection(user.id); return res.status(200).json({ connected: false, expired: true, events: [] }); }
        console.error("Calendar refresh failed:", data.error);
        return res.status(502).json({ error: "Couldn't reach Google Calendar." });
      }
      const days = Math.min(Math.max(Number(body.days) || 7, 1), 14);
      const now = new Date();
      const q = new URLSearchParams({
        timeMin: now.toISOString(),
        timeMax: new Date(now.getTime() + days * 86400000).toISOString(),
        singleEvents: "true", orderBy: "startTime", maxResults: "100",
        fields: "items(id,summary,status,eventType,start,end,attendees(email,displayName,self,resource,responseStatus),organizer(email,displayName,self),description,location,hangoutLink)",
      });
      const r = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${q}`, { headers: { Authorization: `Bearer ${data.access_token}` } });
      if (!r.ok) { console.error("Calendar events failed:", r.status, await r.text().catch(() => "")); return res.status(502).json({ error: "Couldn't load your calendar." }); }
      const { items } = await r.json();
      return res.status(200).json({ connected: true, email: conn.account_email || "", events: toMeetings(items) });
    }

    return res.status(400).json({ error: "Unknown action" });
  } catch (e) {
    console.error("Calendar API error:", e);
    return res.status(500).json({ error: "Calendar error. Try again." });
  }
}
