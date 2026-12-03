// Deploy this one with "Verify JWT" turned OFF (Razorpay calls it, not a logged-in user).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

async function hmacHex(secret: string, body: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
const ok = () => new Response("ok", { status: 200 });
const iso = (s?: number | null) => (s ? new Date(s * 1000).toISOString() : null);

Deno.serve(async (req) => {
  const raw = await req.text();
  const sig = req.headers.get("x-razorpay-signature") || "";
  const expected = await hmacHex(Deno.env.get("RAZORPAY_WEBHOOK_SECRET")!, raw);
  if (!safeEqual(sig, expected)) return new Response("bad signature", { status: 400 });

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const eventId = req.headers.get("x-razorpay-event-id");
  if (eventId) {
    const { error } = await sb.from("webhook_events").insert({ id: eventId });
    if (error) return ok(); // already processed
  }

  const evt = JSON.parse(raw);
  const e = evt.payload?.subscription?.entity;
  const userId = e?.notes?.user_id;
  if (!e || !userId) return ok();

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  switch (evt.event) {
    case "subscription.authenticated": {
      const inTrial = e.start_at && e.start_at * 1000 > Date.now() + 60_000;
      patch.status = inTrial ? "trialing" : "created";
      if (inTrial) {
        patch.trial_ends_at = iso(e.start_at);
        const { data: cur } = await sb.from("subscriptions").select("trials_used").eq("user_id", userId).maybeSingle();
        const used = new Set<string>(cur?.trials_used || []);
        if (e.notes?.plan_key) used.add(e.notes.plan_key);
        patch.trials_used = [...used];
      }
      break;
    }
    case "subscription.activated":
    case "subscription.charged":
      patch.status = "active";
      patch.current_period_end = iso(e.current_end);
      break;
    case "subscription.pending": patch.status = "past_due"; break;   // charge failed, Razorpay will retry
    case "subscription.halted": patch.status = "halted"; break;      // retries exhausted -> read-only
    case "subscription.cancelled": patch.status = "cancelled"; break;
    case "subscription.completed": patch.status = "expired"; break;
    default: return ok();
  }

  // only touch the row if this event is for the user's CURRENT subscription
  await sb.from("subscriptions").update(patch).eq("user_id", userId).eq("razorpay_subscription_id", e.id);
  return ok();
});
