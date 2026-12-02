-- 0007: positions (derived from verified trades + on-chain balances; service-role writes)
create table public.positions (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.profiles(id) on delete cascade,
  wallet_address text not null,
  market_id bigint not null references public.markets(market_id),
  side text not null check (side in ('yes','no')),
  yes_balance_micro bigint not null default 0,
  no_balance_micro bigint not null default 0,
  cost_basis_micro bigint not null default 0,
  avg_entry_price_bps integer,
  realized_pnl_micro bigint not null default 0,
  claimed boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint positions_unique unique (wallet_id, market_id, side)
);
create index positions_wallet_idx on public.positions (wallet_id);
alter table public.positions enable row level security;
create policy "positions read" on public.positions for select using (true);

-- 0008: user_stats (server-recomputed cache; service-role writes only)
create table public.user_stats (
  wallet_id uuid primary key references public.profiles(id) on delete cascade,
  wallet_address text not null unique,
  resolved_count integer not null default 0,
  correct_count integer not null default 0,
  accuracy_bps integer,
  realized_pnl_micro bigint not null default 0,
  total_staked_micro bigint not null default 0,
  roi_bps integer,
  avg_position_micro bigint not null default 0,
  max_drawdown_bps integer,
  trades_count integer not null default 0,
  by_category jsonb not null default '{}',
  window_7d jsonb not null default '{}',
  window_30d jsonb not null default '{}',
  window_90d jsonb not null default '{}',
  sample_sufficient boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.user_stats enable row level security;
create policy "user_stats read" on public.user_stats for select using (true);

-- 0009: auth_nonces (SIWS nonces; service-role only — no user policies = deny by default)
create table public.auth_nonces (
  id uuid primary key default gen_random_uuid(),
  wallet_address text not null,
  nonce text not null unique,
  expires_at timestamptz not null,
  used boolean not null default false,
  created_at timestamptz not null default now()
);
create index auth_nonces_wallet_idx on public.auth_nonces (wallet_address);
alter table public.auth_nonces enable row level security;

-- updated_at trigger (applied to all tables with updated_at)
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();
create trigger markets_touch before update on public.markets
  for each row execute function public.touch_updated_at();
create trigger copy_settings_touch before update on public.copy_settings
  for each row execute function public.touch_updated_at();
create trigger copy_events_touch before update on public.copy_events
  for each row execute function public.touch_updated_at();
create trigger positions_touch before update on public.positions
  for each row execute function public.touch_updated_at();
create trigger user_stats_touch before update on public.user_stats
  for each row execute function public.touch_updated_at();
