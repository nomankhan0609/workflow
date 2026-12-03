// Run ONCE to create the 8 Razorpay plans (4 plans x monthly/yearly). Safe to re-run: skips existing ones.
// Call it with header  x-setup-key: <your SETUP_SECRET>
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const PLANS = [
  { key: "starter", name: "Starter", monthly: 9900 },
  { key: "pro", name: "Pro", monthly: 24900 },
  { key: "business", name: "Business", monthly: 49900 },
  { key: "agency", name: "Agency", monthly: 99900 },
]; // paise. Yearly = 10 x monthly (2 months free)

Deno.serve(async (req) => {
  if (req.headers.get("x-setup-key") !== Deno.env.get("SETUP_SECRET")) return new Response("forbidden", { status: 403 });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const auth = "Basic " + btoa(`${Deno.env.get("RAZORPAY_KEY_ID")}:${Deno.env.get("RAZORPAY_KEY_SECRET")}`);
  const results: unknown[] = [];

  for (const p of PLANS) {
    for (const cycle of ["monthly", "yearly"] as const) {
      const { data: have } = await sb.from("razorpay_plans").select("razorpay_plan_id").eq("plan_key", p.key).eq("cycle", cycle).maybeSingle();
      if (have) { results.push({ plan: p.key, cycle, status: "exists", id: have.razorpay_plan_id }); continue; }
      const amount = cycle === "monthly" ? p.monthly : p.monthly * 10;
      const res = await fetch("https://api.razorpay.com/v1/plans", {
        method: "POST",
        headers: { Authorization: auth, "Content-Type": "application/json" },
        body: JSON.stringify({
          period: cycle, interval: 1,
          item: { name: `Workflow ${p.name} (${cycle})`, amount, currency: "INR" },
        }),
      });
      const out = await res.json();
      if (!res.ok) { results.push({ plan: p.key, cycle, status: "error", error: out?.error?.description }); continue; }
      await sb.from("razorpay_plans").insert({ plan_key: p.key, cycle, razorpay_plan_id: out.id, amount });
      results.push({ plan: p.key, cycle, status: "created", id: out.id });
    }
  }
  return new Response(JSON.stringify(results, null, 2), { headers: { "Content-Type": "application/json" } });
});
