-- 0011: record_trade RPC — atomic trade + position + copy-event ledger write
--
-- POST /api/trades/record used to write the ledger as sequential Supabase
-- calls (trade insert -> position upsert -> copy events), with no
-- transaction: a failed position upsert was silently ignored and left a
-- trade row with no matching position (a partial ledger). This function
-- performs all three writes in ONE database transaction, so either the
-- whole ledger entry lands or nothing does.
--
-- What the function does, in order, inside a single transaction:
--   1. Idempotency: a trade with this signature already recorded returns
--      { created: false, trade: <existing row>, copy_event_ids: [] } and
--      writes nothing (the route's pre-check + the unique index on
--      trades.signature are the outer guards; this is the atomic one).
--   2. Inserts the trade row. All amounts in it are VERIFIED on-chain
--      amounts computed by the route from the transaction verifier —
--      p_expected_out_micro is the actual output-token delta, never a
--      client-supplied quote. p_fee_micro is NULL: there is no separate
--      on-chain mUSDC fee transfer (the 2% pm-AMM fee is netted inside the
--      realised output), so no fee is fabricated.
--   3. Updates the position, holding a row lock (SELECT ... FOR UPDATE) so
--      concurrent trades on the same wallet/market/side cannot lose an
--      update. Buys add the verified output tokens at cost; sells remove
--      the sold tokens and reduce cost basis pro-rata, realising
--      (verified mUSDC out - pro-rata cost). Cross-side swaps
--      (yesToNo/noToYes) intentionally touch NO position — they move tokens
--      between sides without changing the wallet's mUSDC cost basis.
--   4. Inserts the pre-computed copy-event proposals (leader buys only,
--      never for copy trades) with deterministic idempotency keys
--      "<leader_trade_id>:<follower_id>"; a conflicting key is skipped.
--
-- The copy-amount math itself stays in src/lib/copy/engine.ts
-- (calcCopyAmount) — the route pre-computes the proposals and passes them
-- in as p_copy_events; this function only inserts them atomically.
--
-- Apply with `supabase db push` or the SQL editor. Service-role only:
-- execute is revoked from public and granted to service_role. Do NOT call
-- this function from the browser or with the anon key.
create or replace function public.record_trade(
  p_signature text,
  p_wallet_id uuid,
  p_wallet_address text,
  p_market_id bigint,
  p_side text,
  p_direction text,
  p_amount_micro bigint,
  p_expected_out_micro bigint,
  p_fee_micro bigint,
  p_price_bps integer,
  p_slot bigint,
  p_is_copy boolean,
  p_leader_trade_id uuid,
  p_copy_events jsonb
)
returns jsonb
language plpgsql
as $$
declare
  v_trade public.trades%rowtype;
  v_pos public.positions%rowtype;
  v_pos_found boolean := false;
  v_is_buy boolean := p_direction in ('usdcToYes', 'usdcToNo');
  v_is_sell boolean := p_direction in ('yesToUsdc', 'noToUsdc');
  v_yes bigint;
  v_no bigint;
  v_cost bigint;
  v_total bigint;
  v_avg integer;
  v_balance_before bigint;
  v_sold bigint;
  v_cost_removed bigint;
  v_copy_ids uuid[] := '{}';
  v_ev jsonb;
  v_event_id uuid;
begin
  if p_side not in ('yes', 'no') then
    raise exception 'record_trade: p_side must be yes or no';
  end if;
  if p_amount_micro is null or p_amount_micro <= 0 then
    raise exception 'record_trade: p_amount_micro must be a positive integer';
  end if;
  -- The ledger stores verified on-chain output only. A NULL here means the
  -- caller did not verify the transaction; fail closed, write nothing.
  if p_expected_out_micro is null then
    raise exception 'record_trade: p_expected_out_micro is required (verified on-chain output)';
  end if;

  -- 1. Idempotency: signature already recorded — return it, write nothing.
  select * into v_trade from public.trades where signature = p_signature;
  if found then
    return jsonb_build_object(
      'created', false,
      'trade', row_to_json(v_trade),
      'copy_event_ids', '[]'::jsonb
    );
  end if;

  -- 2. Insert the verified trade.
  insert into public.trades (
    signature, wallet_id, wallet_address, market_id, side, direction,
    amount_micro, expected_out_micro, fee_micro, price_bps,
    status, slot, is_copy, leader_trade_id
  ) values (
    p_signature, p_wallet_id, p_wallet_address, p_market_id, p_side, p_direction,
    p_amount_micro, p_expected_out_micro, p_fee_micro, p_price_bps,
    'confirmed', p_slot, p_is_copy, p_leader_trade_id
  )
  returning * into v_trade;

  -- 3. Position update (buys and sells only; cross-side swaps are excluded
  --    by design — see the header comment).
  if v_is_buy or v_is_sell then
    select * into v_pos
      from public.positions
     where wallet_id = p_wallet_id
       and market_id = p_market_id
       and side = p_side
       for update;
    v_pos_found := found;

    if v_is_buy then
      -- Buy: add the VERIFIED output tokens at cost (amountMicro mUSDC in).
      v_yes := coalesce(v_pos.yes_balance_micro, 0)
        + (case when p_side = 'yes' then p_expected_out_micro else 0 end);
      v_no := coalesce(v_pos.no_balance_micro, 0)
        + (case when p_side = 'no' then p_expected_out_micro else 0 end);
      v_cost := coalesce(v_pos.cost_basis_micro, 0) + p_amount_micro;
      v_total := v_yes + v_no;
      v_avg := case
        when v_total > 0 and p_price_bps is not null
        then round((v_cost::numeric / v_total) * 10000)::integer
        else v_pos.avg_entry_price_bps
      end;
      if v_pos_found then
        update public.positions set
          yes_balance_micro = v_yes,
          no_balance_micro = v_no,
          cost_basis_micro = v_cost,
          avg_entry_price_bps = v_avg
        where id = v_pos.id;
      else
        insert into public.positions (
          wallet_id, wallet_address, market_id, side,
          yes_balance_micro, no_balance_micro, cost_basis_micro, avg_entry_price_bps
        ) values (
          p_wallet_id, p_wallet_address, p_market_id, p_side,
          v_yes, v_no, v_cost, v_avg
        )
        on conflict (wallet_id, market_id, side) do nothing;
        if not found then
          -- A concurrent trade inserted the row first: re-lock and apply
          -- the update on top of ITS balances, never on stale ones.
          select * into v_pos
            from public.positions
           where wallet_id = p_wallet_id
             and market_id = p_market_id
             and side = p_side
             for update;
          v_yes := v_pos.yes_balance_micro
            + (case when p_side = 'yes' then p_expected_out_micro else 0 end);
          v_no := v_pos.no_balance_micro
            + (case when p_side = 'no' then p_expected_out_micro else 0 end);
          v_cost := v_pos.cost_basis_micro + p_amount_micro;
          v_total := v_yes + v_no;
          v_avg := case
            when v_total > 0 and p_price_bps is not null
            then round((v_cost::numeric / v_total) * 10000)::integer
            else v_pos.avg_entry_price_bps
          end;
          update public.positions set
            yes_balance_micro = v_yes,
            no_balance_micro = v_no,
            cost_basis_micro = v_cost,
            avg_entry_price_bps = v_avg
          where id = v_pos.id;
        end if;
      end if;
    elsif v_pos_found then
      -- Sell: remove the sold tokens, reduce cost basis pro-rata, realise
      -- (verified mUSDC out - pro-rata cost). No position row means the
      -- wallet held nothing on this side: record the trade, change nothing.
      v_balance_before := case when p_side = 'yes'
        then v_pos.yes_balance_micro else v_pos.no_balance_micro end;
      v_sold := least(p_amount_micro, v_balance_before);
      v_cost_removed := case
        when v_balance_before > 0
        then round((v_pos.cost_basis_micro::numeric * v_sold) / v_balance_before)::bigint
        else 0
      end;
      update public.positions set
        yes_balance_micro = case when p_side = 'yes'
          then v_balance_before - v_sold else yes_balance_micro end,
        no_balance_micro = case when p_side = 'no'
          then v_balance_before - v_sold else no_balance_micro end,
        cost_basis_micro = greatest(v_pos.cost_basis_micro - v_cost_removed, 0),
        realized_pnl_micro = v_pos.realized_pnl_micro
          + p_expected_out_micro - v_cost_removed
      where id = v_pos.id;
    end if;
  end if;

  -- 4. Copy events: leader buys only, never for copy trades themselves.
  --    The route pre-computed the proposals (calcCopyAmount + exposure +
  --    category + min-trade checks); this only inserts them, atomically.
  if v_is_buy and not p_is_copy and p_copy_events is not null then
    for v_ev in select * from jsonb_array_elements(p_copy_events) loop
      insert into public.copy_events (
        leader_trade_id, follower_id, leader_id, market_id,
        proposed_amount_micro, status, idempotency_key
      ) values (
        v_trade.id,
        (v_ev->>'follower_id')::uuid,
        p_wallet_id,
        p_market_id,
        (v_ev->>'proposed_amount_micro')::bigint,
        'pending',
        v_trade.id::text || ':' || (v_ev->>'follower_id')
      )
      on conflict (idempotency_key) do nothing
      returning id into v_event_id;
      if found then
        v_copy_ids := array_append(v_copy_ids, v_event_id);
      end if;
    end loop;
  end if;

  return jsonb_build_object(
    'created', true,
    'trade', row_to_json(v_trade),
    'copy_event_ids', to_jsonb(v_copy_ids)
  );
end;
$$;

revoke execute on function public.record_trade(
  text, uuid, text, bigint, text, text, bigint, bigint, bigint,
  integer, bigint, boolean, uuid, jsonb
) from public;
grant execute on function public.record_trade(
  text, uuid, text, bigint, text, text, bigint, bigint, bigint,
  integer, bigint, boolean, uuid, jsonb
) to service_role;
