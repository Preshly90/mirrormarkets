-- MirrorMarkets — Supabase migrations.
-- Run in order with the Supabase CLI (`supabase db push`) or the SQL editor.
-- Devnet only. No real funds anywhere in this schema.

-- 0000: extensions
create extension if not exists "pgcrypto";
create extension if not exists "citext";

-- 0001: profiles
create table public.profiles (
  id uuid primary key,
  wallet_address text not null unique,
  username citext unique,
  display_name text,
  bio text check (char_length(bio) <= 280),
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index profiles_username_idx on public.profiles (username);
alter table public.profiles enable row level security;
create policy "profiles read" on public.profiles for select using (true);
create policy "profiles self insert" on public.profiles for insert
  with check (auth.uid() = id);
create policy "profiles self update" on public.profiles for update
  using (auth.uid() = id) with check (auth.uid() = id);

-- 0002: follows
create table public.follows (
  id uuid primary key default gen_random_uuid(),
  follower_id uuid not null references public.profiles(id) on delete cascade,
  following_id uuid not null references public.profiles(id) on delete cascade,
  follower_wallet text not null,
  following_wallet text not null,
  created_at timestamptz not null default now(),
  constraint follows_no_self check (follower_id <> following_id),
  constraint follows_unique unique (follower_id, following_id)
);
create index follows_follower_idx on public.follows (follower_id);
create index follows_following_idx on public.follows (following_id);
alter table public.follows enable row level security;
create policy "follows read" on public.follows for select using (true);
create policy "follows self insert" on public.follows for insert
  with check (auth.uid() = follower_id);
create policy "follows self delete" on public.follows for delete
  using (auth.uid() = follower_id);
