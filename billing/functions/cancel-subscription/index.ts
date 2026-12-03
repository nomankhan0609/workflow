import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: { user }, error: ue } = await sb.auth.getUser(token);
    if (ue || !user) return json({ error: "Please log in again" }, 401);

    const { data: row } = await sb.from("subscriptions").select("*").eq("user_id", user.id).maybeSingle();
    if (!row?.razorpay_subscription_id || !["created", "trialing", "active", "past_due"].includes(row.status)) {
      return json({ error: "No active subscription to cancel" }, 400);
    }

    // In trial: stop right away (no big charge). Paid: stop at end of the paid period.
    const immediate = row.status === "trialing" || row.status === "created";
    const auth = "Basic " + btoa(`${Deno.env.get("RAZORPAY_KEY_ID")}:${Deno.env.get("RAZORPAY_KEY_SECRET")}`);
    const res = await fetch(`https://api.razorpay.com/v1/subscriptions/${row.razorpay_subscription_id}/cancel`, {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify({ cancel_at_cycle_end: immediate ? 0 : 1 }),
    });
    const out = await res.json();
    if (!res.ok) return json({ error: out?.error?.description || "Razorpay error" }, 502);

    await sb.from("subscriptions").update(
      immediate
        ? { status: "cancelled", updated_at: new Date().toISOString() }
        : { cancel_at_period_end: true, updated_at: new Date().toISOString() },
    ).eq("user_id", user.id);

    return json({ ok: true, immediate });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
