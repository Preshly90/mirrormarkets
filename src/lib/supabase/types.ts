/** Hand-written Supabase Database types (kept in sync with supabase/migrations). */

export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          wallet_address: string;
          username: string | null;
          display_name: string | null;
          bio: string | null;
          avatar_url: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          wallet_address: string;
          username?: string | null;
          display_name?: string | null;
          bio?: string | null;
          avatar_url?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["profiles"]["Insert"]>;
        Relationships: [];
      };
      follows: {
        Row: {
          id: string;
          follower_id: string;
          following_id: string;
          follower_wallet: string;
          following_wallet: string;
          created_at: string;
        };
        Insert: {
          follower_id: string;
          following_id: string;
          follower_wallet: string;
          following_wallet: string;
        };
        Update: never;
        Relationships: [];
      };
      markets: {
        Row: {
          market_id: number;
          market_pda: string;
          name: string;
          authority: string;
          category: string;
          end_ts: string;
          resolved: boolean;
          winning_side: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          market_id: number;
          market_pda: string;
          name: string;
          authority: string;
          category?: string;
          end_ts: string;
          resolved?: boolean;
          winning_side?: number;
        };
        Update: Partial<Database["public"]["Tables"]["markets"]["Insert"]>;
        Relationships: [];
      };
      trades: {
        Row: {
          id: string;
          signature: string;
          wallet_id: string;
          wallet_address: string;
          market_id: number;
          side: "yes" | "no";
          direction: string;
          amount_micro: number;
          expected_out_micro: number | null;
          fee_micro: number | null;
          price_bps: number | null;
          status: "confirmed" | "failed";
          slot: number | null;
          is_copy: boolean;
          leader_trade_id: string | null;
          created_at: string;
        };
        Insert: {
          signature: string;
          wallet_id: string;
          wallet_address: string;
          market_id: number;
          side: "yes" | "no";
          direction: string;
          amount_micro: number;
          expected_out_micro?: number | null;
          fee_micro?: number | null;
          price_bps?: number | null;
          status?: "confirmed" | "failed";
          slot?: number | null;
          is_copy?: boolean;
          leader_trade_id?: string | null;
        };
        Update: never;
        Relationships: [];
      };
      copy_settings: {
        Row: {
          id: string;
          follower_id: string;
          leader_id: string;
          follower_wallet: string;
          leader_wallet: string;
          copy_ratio_bps: number;
          max_per_trade_micro: number;
          max_exposure_micro: number;
          min_trade_micro: number;
          categories: string[];
          enabled: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          follower_id: string;
          leader_id: string;
          follower_wallet: string;
          leader_wallet: string;
          copy_ratio_bps?: number;
          max_per_trade_micro?: number;
          max_exposure_micro?: number;
          min_trade_micro?: number;
          categories?: string[];
          enabled?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["copy_settings"]["Insert"]>;
        Relationships: [];
      };
      copy_events: {
        Row: {
          id: string;
          leader_trade_id: string;
          follower_id: string;
          leader_id: string;
          market_id: number;
          proposed_amount_micro: number;
          executed_amount_micro: number | null;
          follower_signature: string | null;
          status: "pending" | "approved" | "executed" | "failed" | "expired" | "rejected";
          idempotency_key: string;
          failure_reason: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          leader_trade_id: string;
          follower_id: string;
          leader_id: string;
          market_id: number;
          proposed_amount_micro: number;
          executed_amount_micro?: number | null;
          follower_signature?: string | null;
          status?: "pending" | "approved" | "executed" | "failed" | "expired" | "rejected";
          idempotency_key: string;
          failure_reason?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["copy_events"]["Insert"]>;
        Relationships: [];
      };
      positions: {
        Row: {
          id: string;
          wallet_id: string;
          wallet_address: string;
          market_id: number;
          side: "yes" | "no";
          yes_balance_micro: number;
          no_balance_micro: number;
          cost_basis_micro: number;
          avg_entry_price_bps: number | null;
          realized_pnl_micro: number;
          claimed: boolean;
          updated_at: string;
        };
        Insert: {
          wallet_id: string;
          wallet_address: string;
          market_id: number;
          side: "yes" | "no";
          yes_balance_micro?: number;
          no_balance_micro?: number;
          cost_basis_micro?: number;
          avg_entry_price_bps?: number | null;
          realized_pnl_micro?: number;
          claimed?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["positions"]["Insert"]>;
        Relationships: [];
      };
      user_stats: {
        Row: {
          wallet_id: string;
          wallet_address: string;
          resolved_count: number;
          correct_count: number;
          accuracy_bps: number | null;
          realized_pnl_micro: number;
          total_staked_micro: number;
          roi_bps: number | null;
          avg_position_micro: number;
          max_drawdown_bps: number | null;
          trades_count: number;
          by_category: Record<string, { resolved: number; correct: number; pnlMicro: number }>;
          window_7d: Record<string, unknown>;
          window_30d: Record<string, unknown>;
          window_90d: Record<string, unknown>;
          sample_sufficient: boolean;
          updated_at: string;
        };
        Insert: {
          wallet_id: string;
          wallet_address: string;
          resolved_count?: number;
          correct_count?: number;
          accuracy_bps?: number | null;
          realized_pnl_micro?: number;
          total_staked_micro?: number;
          roi_bps?: number | null;
          avg_position_micro?: number;
          max_drawdown_bps?: number | null;
          trades_count?: number;
          by_category?: Record<string, { resolved: number; correct: number; pnlMicro: number }>;
          window_7d?: Record<string, unknown>;
          window_30d?: Record<string, unknown>;
          window_90d?: Record<string, unknown>;
          sample_sufficient?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["user_stats"]["Insert"]>;
        Relationships: [];
      };
      auth_nonces: {
        Row: {
          id: string;
          wallet_address: string;
          nonce: string;
          expires_at: string;
          used: boolean;
          created_at: string;
        };
        Insert: {
          wallet_address: string;
          nonce: string;
          expires_at: string;
          used?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["auth_nonces"]["Insert"]>;
        Relationships: [];
      };
      /** Oracle settlement wrapper index — display cache only, chain is truth. */
      oracle_markets: {
        Row: {
          market_id: number;
          market_pda: string;
          pyth_feed_id: string;
          oracle_program_id: string;
          asset_symbol: string;
          operator: "above" | "at_or_above" | "below" | "at_or_below";
          target_price_6dp: number;
          expiry_ts: string;
          observation_policy: "at_expiry" | "at_settlement";
          observation_window_secs: number;
          max_staleness_secs: number;
          max_conf_bps: number;
          settle_timeout_secs: number;
          status: "pending" | "settled" | "settlement_failed";
          observed_price_raw: number | null;
          observed_expo: number | null;
          observed_at: string | null;
          outcome: "yes" | "no" | null;
          fallback: boolean;
          settle_signature: string | null;
          settle_slot: number | null;
          creator_wallet: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          market_id: number;
          market_pda: string;
          pyth_feed_id: string;
          oracle_program_id: string;
          asset_symbol: string;
          operator: "above" | "at_or_above" | "below" | "at_or_below";
          target_price_6dp: number;
          expiry_ts: string;
          observation_policy: "at_expiry" | "at_settlement";
          observation_window_secs: number;
          max_staleness_secs: number;
          max_conf_bps: number;
          settle_timeout_secs: number;
          status?: "pending" | "settled" | "settlement_failed";
          observed_price_raw?: number | null;
          observed_expo?: number | null;
          observed_at?: string | null;
          outcome?: "yes" | "no" | null;
          fallback?: boolean;
          settle_signature?: string | null;
          settle_slot?: number | null;
          creator_wallet: string;
        };
        Update: Partial<Database["public"]["Tables"]["oracle_markets"]["Insert"]>;
        Relationships: [];
      };
      settlement_events: {
        Row: {
          id: string;
          market_id: number;
          settle_signature: string;
          settle_slot: number | null;
          observed_price_raw: number | null;
          observed_expo: number | null;
          observed_at: string | null;
          outcome: "yes" | "no" | null;
          fallback: boolean;
          settler: string | null;
          created_at: string;
        };
        Insert: {
          market_id: number;
          settle_signature: string;
          settle_slot?: number | null;
          observed_price_raw?: number | null;
          observed_expo?: number | null;
          observed_at?: string | null;
          outcome?: "yes" | "no" | null;
          fallback?: boolean;
          settler?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["settlement_events"]["Insert"]>;
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      /**
       * Atomic trade + position + copy-event ledger write (migration 0007).
       * Returns the inserted (or already-existing, on a duplicate
       * signature) trade row, whether it was created, and the ids of the
       * copy events inserted in the same transaction.
       */
      record_trade: {
        Args: {
          p_signature: string;
          p_wallet_id: string;
          p_wallet_address: string;
          p_market_id: number;
          p_side: string;
          p_direction: string;
          p_amount_micro: number;
          p_expected_out_micro: number;
          p_fee_micro: number | null;
          p_price_bps: number | null;
          p_slot: number | null;
          p_is_copy: boolean;
          p_leader_trade_id: string | null;
          p_copy_events: unknown;
        };
        Returns: {
          created: boolean;
          trade: Database["public"]["Tables"]["trades"]["Row"];
          copy_event_ids: string[];
        };
      };
    };
  };
}
