"use client";

import { useEffect, useReducer, useState } from "react";
import { ALL_WALLETS } from "@/lib/wallet/demo-wallets";
import { LOW } from "@/lib/predict/burner";
import {
  claimUiReducer,
  formatClaimFailure,
} from "@/lib/wallet/external-claim";
import { useWallet } from "@/components/WalletProvider";
import { TxLink } from "@/components/TxLink";
import { formatHumanUsdc, shortAddress } from "@/lib/utils/format";
import { cn } from "@/lib/utils/cn";

/**
 * WalletBar — active-wallet switcher (demo A/B/C + personal burner), address
 * and balances, and the Try Demo action. Switching wallets only changes the
 * active signer; it never moves funds and never signs for another wallet.
 *
 * While an external wallet is connected (Phantom / Solflare / Backpack), the
 * switcher shows that wallet as the active signer and burner switching is
 * disabled — switching back to a burner happens via Disconnect on the
 * Connect button in the header.
 */
export function WalletBar() {
  const {
    identity,
    publicKey,
    balances,
    status,
    error,
    switchWallet,
    refresh,
    claimMusdc,
    isExternal,
    externalWalletName,
  } = useWallet();
  // Manual faucet claim for a connected wallet (external only). The state
  // machine lives in lib/wallet/external-claim; nothing here auto-claims.
  const [claim, dispatchClaim] = useReducer(claimUiReducer, { phase: "idle" });
  // A new wallet starts fresh — a previous wallet's claim result must not
  // linger on the bar.
  useEffect(() => {
    dispatchClaim({ type: "reset" });
  }, [publicKey]);

  const handleClaim = async () => {
    if (claim.phase === "claiming") return;
    dispatchClaim({ type: "start" });
    const result = await claimMusdc();
    if (result.funded) {
      dispatchClaim({ type: "success", signature: result.signature });
    } else {
      dispatchClaim({
        type: "failure",
        reason: result.reason,
        retryAfterSecs: result.retryAfterSecs,
      });
    }
  };
  // First paint: before any demo wallet is ready, the header shows a slim
  // one-line affordance instead of the full switcher with provisioning /
  // loading text, so the hero below it can breathe. The full switcher is
  // one tap away ("Wallet options") and appears on its own once the wallet
  // is ready. Visuals only — switching, balances, SIWS and the burner
  // fallback are untouched.
  const [expanded, setExpanded] = useState(false);
  const compact = !isExternal && status !== "ready" && !expanded;

  if (compact) {
    const note =
      status === "error"
        ? "Demo wallet setup hit a snag"
        : status === "funding"
          ? "Topping up test funds…"
          : "Setting up your Devnet wallet…";
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-500/20 bg-[#0B1220] px-4 py-2.5">
        <p className="flex min-w-0 items-center gap-2 text-sm text-slate-400">
          <span
            aria-hidden
            className={cn(
              "h-2 w-2 shrink-0 rounded-full",
              status === "error" ? "bg-amber-400" : "animate-pulse bg-green-400 motion-reduce:animate-none",
            )}
          />
          <span className="truncate">
            <span className="font-medium text-slate-200">Demo wallet</span>
            <span className="text-slate-500"> · </span>
            {note}
          </span>
        </p>
        <button
          type="button"
          onClick={() => setExpanded(true)}
          aria-expanded="false"
          className="shrink-0 rounded-lg border border-slate-500/30 px-2 py-1.5 text-xs text-slate-200 hover:border-green-400/50 hover:text-green-300"
        >
          Wallet options
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-slate-500/20 bg-[#0B1220] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="wallet-switch" className="text-xs font-medium uppercase tracking-wide text-slate-400">
          Wallet
        </label>
        {isExternal ? (
          <span className="rounded-lg border border-green-400/30 bg-green-400/10 px-2 py-2 text-sm font-medium text-green-300">
            Connected wallet{externalWalletName ? ` (${externalWalletName})` : ""}
          </span>
        ) : (
          <select
            id="wallet-switch"
            value={identity.id}
            onChange={(e) =>
              switchWallet(e.target.value as (typeof ALL_WALLETS)[number]["id"])
            }
            className="rounded-lg border border-slate-500/30 bg-[#151D32] px-2 py-2 text-sm text-slate-100"
          >
            {ALL_WALLETS.map((w) => (
              <option key={w.id} value={w.id}>
                {w.label} — {w.role}
              </option>
            ))}
          </select>
        )}
        {publicKey ? (
          <span className="font-mono text-sm text-slate-300" title={publicKey.toBase58()}>
            {shortAddress(publicKey.toBase58())}
          </span>
        ) : (
          <span className="text-sm text-slate-400">
            {status === "loading" ? "Provisioning wallet…" : "No wallet yet"}
          </span>
        )}
        <span
          className={cn(
            "rounded-full border px-2 py-0.5 text-xs",
            status === "ready" && "border-green-400/30 bg-green-400/10 text-green-300",
            status !== "ready" && "border-amber-400/30 bg-amber-400/10 text-amber-300",
          )}
        >
          {status === "ready" ? "Ready" : status === "funding" ? "Funding…" : status}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {balances ? (
          <>
            <span>
              <span className="text-slate-400">mUSDC </span>
              <span className="tabular font-semibold text-slate-100">
                {formatHumanUsdc(balances.usdc)}
              </span>
            </span>
            <span>
              <span className="text-slate-400">SOL </span>
              <span className="tabular font-semibold text-slate-100">
                {balances.sol.toFixed(4)}
              </span>
            </span>
          </>
        ) : (
          <span className="text-sm text-slate-400">Balances loading…</span>
        )}
        <span className="text-xs text-slate-500">Test tokens — no monetary value</span>
        <button
          type="button"
          onClick={() => void refresh()}
          className="rounded-lg border border-slate-500/30 px-2 py-1.5 text-xs text-slate-200 hover:border-green-400/50 hover:text-green-300"
        >
          Refresh
        </button>
        {isExternal ? (
          <button
            type="button"
            onClick={() => void handleClaim()}
            disabled={claim.phase === "claiming"}
            className="rounded-lg border border-green-400/40 bg-green-400/10 px-2 py-1.5 text-xs font-medium text-green-300 hover:border-green-400/70 hover:text-green-200 disabled:cursor-wait disabled:opacity-60"
          >
            {claim.phase === "claiming" ? "Claiming…" : "Claim mUSDC"}
          </button>
        ) : null}
        {!isExternal && status !== "ready" ? (
          <button
            type="button"
            onClick={() => setExpanded(false)}
            aria-expanded="true"
            className="rounded-lg border border-slate-500/30 px-2 py-1.5 text-xs text-slate-200 hover:border-green-400/50 hover:text-green-300"
          >
            Hide
          </button>
        ) : null}
      </div>

      {isExternal ? (
        <p className="text-xs leading-relaxed text-slate-400 sm:w-full">
          Signing with your connected Devnet wallet. Tap Claim mUSDC above to top
          up 1,000 mUSDC from the faucet — once per hour, SOL not included.
          Disconnect from the Connect button above to return to the demo wallets.
        </p>
      ) : null}
      {isExternal && claim.phase === "success" ? (
        <p className="flex flex-wrap items-center gap-x-2 text-xs leading-relaxed text-green-300 sm:w-full">
          <span>1,000 mUSDC received</span>
          <TxLink signature={claim.signature} />
        </p>
      ) : null}
      {isExternal && claim.phase === "failure" ? (
        <p className="text-xs leading-relaxed text-amber-300 sm:w-full">
          Claim didn&apos;t go through:{" "}
          {formatClaimFailure(claim.reason, claim.retryAfterSecs)}
          {claim.retryAfterSecs ? null : " — try again in a bit."}
        </p>
      ) : null}
      {isExternal && balances && balances.sol < LOW.sol ? (
        <p className="text-xs leading-relaxed text-slate-400 sm:w-full">
          The faucet tops up mUSDC, not SOL — a claim alone won&apos;t let you
          trade until this wallet holds devnet SOL for fees. Get free devnet
          SOL for the address above at faucet.solana.com or devnetfaucet.org.
        </p>
      ) : null}
      {error ? (
        <p className="text-xs leading-relaxed text-amber-300 sm:w-full">
          Wallet notice: {error} — trading may still work if the faucet funded this wallet
          earlier; check the balance above.
        </p>
      ) : null}
    </div>
  );
}
