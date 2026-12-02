-- 0010: claims (verified claimWinnings claims; service-role writes only)
-- One row per verified claim, keyed by the on-chain signature. The stats
-- recompute consumes this table (see settleRebuiltPositionWithClaim in
-- src/lib/claims.ts), so a claim can never be resurrected by rebuilding
-- positions from the trade history alone (audit Finding 8).
create table public.claims (
  id uuid primary key default gen_random_uuid(),
  signature text not null unique,
  wallet_id uuid not null references public.profiles(id) on delete cascade,
  wallet_address text not null,
  market_id bigint not null references public.markets(market_id),
  payout_micro bigint not null default 0 check (payout_micro >= 0),
  slot bigint,
  created_at timestamptz not null default now()
);
create index claims_wallet_idx on public.claims (wallet_id, market_id);
create index claims_signature_idx on public.claims (signature);
alter table public.claims enable row level security;
create policy "claims read" on public.claims for select using (true);
