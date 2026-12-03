-- Run once in Supabase → SQL Editor

create table if not exists razorpay_plans (
  plan_key text not null,
  cycle text not null check (cycle in ('monthly','yearly')),
  razorpay_plan_id text not null,
  amount int not null,
  primary key (plan_key, cycle)
);
alter table razorpay_plans enable row level security;   -- no policies: only Edge Functions (service role) can read/write

create table if not exists subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan_key text,
  cycle text,
  status text not null default 'none',   -- none | created | trialing | active | past_due | halted | cancelled | expired
  razorpay_subscription_id text unique,
  trial_ends_at timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  trials_used text[] not null default '{}',
  updated_at timestamptz not null default now()
);
alter table subscriptions enable row level security;
drop policy if exists "own_subscription_read" on subscriptions;
create policy "own_subscription_read" on subscriptions for select using (auth.uid() = user_id);
-- no insert/update/delete policy on purpose: users can never edit their own plan from the browser

create table if not exists webhook_events (
  id text primary key,
  received_at timestamptz not null default now()
);
alter table webhook_events enable row level security;
