-- 0006: oracle_markets + settlement_events (oracle settlement wrapper index/display only)
--
-- Supabase NEVER decides an outcome. The app re-reads the on-chain
-- OracleMarketConfig + pm-AMM market accounts for anything settlement-related;
-- these tables only cache what the chain already says. A mismatch is surfaced
-- as "verifying on-chain", never silently resolved in favour of the DB.
-- Writes: service-role only (sync-oracle route), mirroring the markets table.
-- See docs/ORACLE_SETTLEMENT_ARCHITECTURE.md §7.

create table public.oracle_markets (
  market_id bigint primary key references public.markets(market_id) on delete cascade,
  market_pda text not null unique,
  pyth_feed_id text not null,            -- 0x-prefixed 32-byte hex
  oracle_program_id text not null,      -- Pyth receiver program
  asset_symbol text not null,
  operator text not null check (operator in ('above','at_or_above','below','at_or_below')),
  target_price_6dp bigint not null,     -- USD with 6 decimals
  expiry_ts timestamptz not null,
  observation_policy text not null check (observation_policy in ('at_expiry','at_settlement')),
  observation_window_secs integer not null,
  max_staleness_secs integer not null,
  max_conf_bps integer not null,
  settle_timeout_secs integer not null,
  status text not null default 'pending' check (status in ('pending','settled','settlement_failed')),
  observed_price_raw bigint,
  observed_expo integer,
  observed_at timestamptz,
  outcome text check (outcome in ('yes','no')),
  fallback boolean not null default false,
  settle_signature text,
  settle_slot bigint,
  creator_wallet text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger oracle_markets_touch before update on public.oracle_markets
  for each row execute function public.touch_updated_at();
alter table public.oracle_markets enable row level security;
create policy "oracle_markets read" on public.oracle_markets for select using (true);

-- Append-only settlement audit trail, fed by the sync-oracle route from
-- on-chain config state only. One row per settle transaction.
create table public.settlement_events (
  id uuid primary key default gen_random_uuid(),
  market_id bigint not null references public.markets(market_id) on delete cascade,
  settle_signature text not null unique,
  settle_slot bigint,
  observed_price_raw bigint,
  observed_expo integer,
  observed_at timestamptz,
  outcome text check (outcome in ('yes','no')),
  fallback boolean not null default false,
  settler text,
  created_at timestamptz not null default now()
);
create index settlement_events_market_idx on public.settlement_events (market_id, created_at desc);
alter table public.settlement_events enable row level security;
create policy "settlement_events read" on public.settlement_events for select using (true);
