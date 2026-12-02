-- 0003: markets (indexed from chain; service-role writes only)
create table public.markets (
  market_id bigint primary key,
  market_pda text not null unique,
  name text not null,
  authority text not null,
  category text not null default 'Crypto',
  end_ts timestamptz not null,
  resolved boolean not null default false,
  winning_side smallint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index markets_active_idx on public.markets (end_ts) where not resolved;
alter table public.markets enable row level security;
create policy "markets read" on public.markets for select using (true);

-- 0004: trades (only verified on-chain trades; service-role inserts only)
create table public.trades (
  id uuid primary key default gen_random_uuid(),
  signature text not null unique,
  wallet_id uuid not null references public.profiles(id) on delete cascade,
  wallet_address text not null,
  market_id bigint not null references public.markets(market_id),
  side text not null check (side in ('yes','no')),
  direction text not null,
  amount_micro bigint not null check (amount_micro > 0),
  expected_out_micro bigint,
  fee_micro bigint,
  price_bps integer,
  status text not null default 'confirmed' check (status in ('confirmed','failed')),
  slot bigint,
  is_copy boolean not null default false,
  leader_trade_id uuid references public.trades(id),
  created_at timestamptz not null default now()
);
create index trades_wallet_idx on public.trades (wallet_id, created_at desc);
create index trades_market_idx on public.trades (market_id, created_at desc);
alter table public.trades enable row level security;
create policy "trades read" on public.trades for select using (true);
