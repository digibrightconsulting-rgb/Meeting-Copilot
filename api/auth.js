 import { verifyUser } from "./_verify.js";

const TOUCH_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "gclid", "fbclid", "rdt_cid", "referrer", "landing_page", "at"];
// Keeps only the known attribution fields, as short strings
export function cleanFirstTouch(t) {
  if (!t || typeof t !== "object" || Array.isArray(t)) return null;
  const out = {};
  for (const k of TOUCH_KEYS) if (typeof t[k] === "string" && t[k]) out[k] = t[k].slice(0, 150);
  return Object.keys(out).length ? out : null;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") return res.status(200).end();

  // The user ID now comes from the verified sign-in token, never from the request body,
  // so nobody can read or overwrite someone else's profile.
  const user = await verifyUser(req);
  if (!user) return res.status(401).json({ error: "Not signed in" });

  let body;
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
  } catch {
    return res.status(400).json({ error: "Invalid JSON" });
  }
  const { action, ...data } = body;
  const userId = user.id;
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

  try {
    if (action === "upsert_profile") {
      const { profile } = data;
      if (!profile || typeof profile !== "object") return res.status(400).json({ error: "Missing profile" });
      const specialties = (Array.isArray(profile.specialties) ? profile.specialties : []).slice(0, 10).map(s => ({
        id: String(s.id || "").slice(0, 40),
        name: String(s.name || "").slice(0, 80),
        icon: String(s.icon || "").slice(0, 8),
        expertise: (Array.isArray(s.expertise) ? s.expertise : []).slice(0, 30).map(x => String(x).slice(0, 80)),
        platforms: (Array.isArray(s.platforms) ? s.platforms : []).slice(0, 20).map(x => String(x).slice(0, 60)),
        context: String(s.context || "").slice(0, 1500),
        audience: String(s.audience || "").slice(0, 300),
      })).filter(s => s.id && s.name);
      // The "brain" is the AI-built understanding of the user (company, role,
      // per-profile focus). Store it as-is but cap its size.
      let brain = profile.brain && typeof profile.brain === "object" ? profile.brain : null;
      if (brain && JSON.stringify(brain).length > 80000) return res.status(413).json({ error: "Profile is too large to save." });
      const response = await fetch(`${SUPABASE_URL}/rest/v1/profiles?on_conflict=id`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SUPABASE_SERVICE_KEY,
          "Authorization": `Bearer ${SUPABASE_SERVICE_KEY}`,
          "Prefer": "resolution=merge-duplicates,return=minimal",
        },
        body: JSON.stringify({
          id: userId,
          name: profile.name,
          role: profile.role,
          role_id: profile.roleId,
          company: profile.company,
          platforms: profile.platforms,
          expertise: profile.expertise,
          job_context: profile.jobContext,
          meeting_objective: profile.meetingObjective,
          typical_audience: profile.typicalAudience,
          communication_style: profile.communicationStyle,
          meeting_type: profile.meetingType,
          language: profile.language,
          specialties,
          company_website: String(profile.companyWebsite || "").slice(0, 300),
          role_description: String(profile.roleDescription || "").slice(0, 2000),
          linkedin_text: String(profile.linkedinText || "").slice(0, 6000),
          brain,
          updated_at: new Date().toISOString(),
        }),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        console.error("Profile save failed:", response.status, detail);
        return res.status(502).json({ error: "Couldn't save your profile." });
      }
      // First touch is written once (only while still empty) and never overwritten
      const touch = cleanFirstTouch(profile.firstTouch);
      if (touch) {
        await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&first_touch=is.null`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, Prefer: "return=minimal" },
          body: JSON.stringify({ first_touch: touch }),
        }).catch(e => console.error("First touch save failed:", e.message));
      }
      return res.status(200).json({ success: true });
    }

    if (action === "get_profile") {
      const response = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=*`, {
        headers: {
          "apikey": SUPABASE_SERVICE_KEY,
          "Authorization": `Bearer ${SUPABASE_SERVICE_KEY}`,
        },
      });
      if (!response.ok) {
        console.error("Profile load failed:", response.status, await response.text().catch(() => ""));
        return res.status(502).json({ error: "Couldn't load your profile." });
      }
      const result = await response.json();
      // The paid plan lives in its own table that users can't write to
      let plan = "free";
      try {
        const subRes = await fetch(`${SUPABASE_URL}/rest/v1/subscriptions?user_id=eq.${encodeURIComponent(userId)}&select=plan,status,current_period_end`, {
          headers: { "apikey": SUPABASE_SERVICE_KEY, "Authorization": `Bearer ${SUPABASE_SERVICE_KEY}` },
        });
        const sub = subRes.ok ? (await subRes.json())[0] : null;
        const live = sub && ["active", "trialing"].includes(sub.status) && (!sub.current_period_end || new Date(sub.current_period_end) > new Date());
        if (live && sub.plan !== "free") plan = sub.plan;
      } catch (e) { console.error("Plan lookup failed:", e.message); }
      return res.status(200).json({ success: true, data: result[0] || null, plan });
    }

    return res.status(400).json({ error: "Unknown action" });
  } catch (error) {
    console.error("Auth API error:", error);
    return res.status(500).json({ error: error.message });
  }
}

