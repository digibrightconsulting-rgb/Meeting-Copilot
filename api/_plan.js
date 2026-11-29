// Shared helper: the user's paid plan ("free", "pro" or "teams").
// Plans live in the subscriptions table, which only the server can write.

export async function getPlan(userId) {
  try {
    const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/subscriptions?user_id=eq.${encodeURIComponent(userId)}&select=plan,status,current_period_end`, {
      headers: { apikey: process.env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}` },
    });
    const sub = r.ok ? (await r.json())[0] : null;
    const live = sub && ["active", "trialing"].includes(sub.status) && (!sub.current_period_end || new Date(sub.current_period_end) > new Date());
    return live && sub.plan !== "free" ? sub.plan : "free";
  } catch (e) {
    console.error("Plan lookup failed:", e.message);
    return "free";
  }
}

export const isPaid = (plan) => plan === "pro" || plan === "teams";
