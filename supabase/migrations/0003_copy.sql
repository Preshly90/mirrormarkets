-- 0005: copy_settings
create table public.copy_settings (
  id uuid primary key default gen_random_uuid(),
  follower_id uuid not null references public.profiles(id) on delete cascade,
  leader_id uuid not null references public.profiles(id) on delete cascade,
  follower_wallet text not null,
  leader_wallet text not null,
  copy_ratio_bps integer not null default 5000 check (copy_ratio_bps between 0 and 10000),
  max_per_trade_micro bigint not null default 5000000,
  max_exposure_micro bigint not null default 25000000,
  min_trade_micro bigint not null default 100000,
  categories text[] not null default '{Crypto}',
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint copy_settings_unique unique (follower_id, leader_id),
  constraint copy_settings_no_self check (follower_id <> leader_id)
);
alter table public.copy_settings enable row level security;
create policy "copy_settings owner" on public.copy_settings for all
  using (auth.uid() = follower_id) with check (auth.uid() = follower_id);

-- 0006: copy_events
create table public.copy_events (
  id uuid primary key default gen_random_uuid(),
  leader_trade_id uuid not null references public.trades(id),
  follower_id uuid not null references public.profiles(id) on delete cascade,
  leader_id uuid not null references public.profiles(id) on delete cascade,
  market_id bigint not null references public.markets(market_id),
  proposed_amount_micro bigint not null,
  executed_amount_micro bigint,
  follower_signature text unique,
  status text not null default 'pending'
    check (status in ('pending','approved','executed','failed','expired','rejected')),
  idempotency_key text not null unique,
  failure_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint copy_events_unique unique (leader_trade_id, follower_id)
);
create index copy_events_follower_idx on public.copy_events (follower_id, created_at desc);
create index copy_events_pending_idx on public.copy_events (follower_id) where status = 'pending';
alter table public.copy_events enable row level security;
create policy "copy_events read" on public.copy_events for select
  using (auth.uid() = follower_id or auth.uid() = leader_id);
