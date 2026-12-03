import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const PLANS = ["starter", "pro", "business", "agency"];
const TRIAL_HOURS = 48;   // 2-day trial: first real debit happens at start_at
const TRIAL_PAISE = 100;  // Rs 1

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const KEY_ID = Deno.env.get("RAZORPAY_KEY_ID")!;
    const KEY_SECRET = Deno.env.get("RAZORPAY_KEY_SECRET")!;
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: { user }, error: ue } = await sb.auth.getUser(token);
    if (ue || !user) return json({ error: "Please log in again" }, 401);

    const { plan, cycle } = await req.json();
    if (!PLANS.includes(plan) || !["monthly", "yearly"].includes(cycle)) return json({ error: "Invalid plan" }, 400);

    const { data: row } = await sb.from("razorpay_plans").select("*").eq("plan_key", plan).eq("cycle", cycle).maybeSingle();
    if (!row) return json({ error: "This plan is not set up yet" }, 400);

    const { data: existing } = await sb.from("subscriptions").select("*").eq("user_id", user.id).maybeSingle();
    if (existing && ["trialing", "active", "past_due"].includes(existing.status)) {
      return json({ error: "You already have a subscription. Cancel it first to switch plans." }, 409);
    }

    // Trial only the first time this user picks this plan
    const trial = !(existing?.trials_used || []).includes(plan);
    const body: Record<string, unknown> = {
      plan_id: row.razorpay_plan_id,
      total_count: cycle === "yearly" ? 10 : 120,
      customer_notify: 1,
      notes: { user_id: user.id, plan_key: plan, cycle },
    };
    let trialEnds: string | null = null;
    if (trial) {
      const startAt = Math.floor(Date.now() / 1000) + TRIAL_HOURS * 3600;
      body.start_at = startAt;
      body.addons = [{ item: { name: "2-day trial access", amount: TRIAL_PAISE, currency: "INR" } }];
      trialEnds = new Date(startAt * 1000).toISOString();
    }

    const res = await fetch("https://api.razorpay.com/v1/subscriptions", {
      method: "POST",
      headers: { Authorization: "Basic " + btoa(`${KEY_ID}:${KEY_SECRET}`), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const sub = await res.json();
    if (!res.ok) return json({ error: sub?.error?.description || "Razorpay error" }, 502);

    await sb.from("subscriptions").upsert({
      user_id: user.id, plan_key: plan, cycle, status: "created",
      razorpay_subscription_id: sub.id, trial_ends_at: trialEnds,
      cancel_at_period_end: false, updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" });

    return json({ subscription_id: sub.id, key_id: KEY_ID, trial });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
