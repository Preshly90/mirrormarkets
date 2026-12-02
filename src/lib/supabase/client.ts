/**
 * Supabase browser client (anon key). Returns null when Supabase is not
 * configured — the app then runs in chain-only mode and social features show
 * a graceful "not configured" state instead of crashing.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseConfigured } from "@/lib/config";
import type { Database } from "./types";

let client: SupabaseClient<Database> | null = null;

export function getSupabase(): SupabaseClient<Database> | null {
  if (!supabaseConfigured()) return null;
  if (!client) {
    client = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL as string,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
    );
  }
  return client;
}
