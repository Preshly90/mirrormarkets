"use client";

/**
 * Create an oracle-settled market — new flow alongside the existing
 * creator-resolved flow (demo markets are still created by
 * scripts/create-demo-markets.ts; this page does not remove or change that).
 *
 * The market is created through the mirrormarkets_settlement wrapper, which
 * becomes the pm-AMM market authority and settles by Pyth price — the creator
 * can never resolve it by hand. The config shown in the summary is immutable
 * once trading begins.
 *
 * While the settlement program is not deployed on devnet, the form still
 * previews and validates the config, but signing is disabled with a clear
 * explanation — nothing here claims oracle settlement is operational.
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AnchorProvider } from "@anchor-lang/core";
import { useWallet } from "@/components/WalletProvider";
import { getConnection } from "@/lib/solana/connection";
import { keypairWallet, loadOrCreateBurner } from "@/lib/predict/burner";
import {
  ORACLE_DEFAULTS,
  PYTH_FEEDS,
  PYTH_DEVNET_PUSH_FRESH_ASSETS,
  createOracleMarket,
  fromTarget6dp,
  getSettlementProgramId,
  isSettlementProgramDeployed,
  resolveOracleConfigInput,
  toTarget6dp,
  validateOracleConfig,
  type OracleAsset,
  type OracleMarketConfigInput,
  type OracleOperator,
  type ObservationPolicy,
} from "@/lib/predict/oracle";
import { solscanTxUrl } from "@/lib/solana/explorer";

const ASSETS: OracleAsset[] = ["SOL", "BTC", "ETH"];
const OPERATORS: { id: OracleOperator; label: string }[] = [
  { id: "above", label: "Above — YES if price ends strictly above target" },
  { id: "at_or_above", label: "At or above — YES if price ends at or above target" },
  { id: "below", label: "Below — YES if price ends strictly below target" },
  { id: "at_or_below", label: "At or below — YES if price ends at or below target" },
];
const DURATIONS = [
  { label: "1 hour", secs: 3600 },
  { label: "6 hours", secs: 21600 },
  { label: "24 hours", secs: 86400 },
  { label: "7 days", secs: 604800 },
];

export default function CreateOraclePage() {
  const { identity, publicKey, status } = useWallet();
  const [asset, setAsset] = useState<OracleAsset>("SOL");
  const [name, setName] = useState("");
  const [operator, setOperator] = useState<OracleOperator>("above");
  const [target, setTarget] = useState("100");
  const [durationSecs, setDurationSecs] = useState(3600);
  const [initialPriceBps, setInitialPriceBps] = useState(5000);
  const [observationPolicy, setObservationPolicy] =
    useState<ObservationPolicy>("at_expiry");
  const [windowSecs, setWindowSecs] = useState<number>(ORACLE_DEFAULTS.observationWindowSecs);
  const [stalenessSecs, setStalenessSecs] = useState<number>(ORACLE_DEFAULTS.maxStalenessSecs);
  const [maxConfBps, setMaxConfBps] = useState<number>(ORACLE_DEFAULTS.maxConfBps);
  const [timeoutDays, setTimeoutDays] = useState(7);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    marketId: number;
    marketPda: string;
    configPda: string;
    signature: string;
  } | null>(null);

  // Live deployment check: the program id is known, but the program is not
  // on devnet yet. Signing stays disabled until this reads true.
  const [deployed, setDeployed] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    void isSettlementProgramDeployed(getConnection())
      .then((ok) => {
        if (!cancelled) setDeployed(ok);
      })
      .catch(() => {
        if (!cancelled) setDeployed(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const configured = deployed === true;

  const input: OracleMarketConfigInput = useMemo(
    () => ({
      asset,
      operator,
      targetPriceUsd: Number(target),
      name: name.trim() || `Will ${asset} close ${operator === "above" || operator === "at_or_above" ? "above" : "below"} $${target}?`,
      durationSecs,
      initialPriceBps,
      observationPolicy,
      observationWindowSecs: windowSecs,
      maxStalenessSecs: stalenessSecs,
      maxConfBps,
      settleTimeoutSecs: timeoutDays * 86400,
    }),
    [asset, operator, target, name, durationSecs, initialPriceBps, observationPolicy, windowSecs, stalenessSecs, maxConfBps, timeoutDays],
  );
  const errors = useMemo(() => validateOracleConfig(input), [input]);
  const resolved = useMemo(() => resolveOracleConfigInput(input), [input]);
  const feed = PYTH_FEEDS[asset];
  const pushFresh = PYTH_DEVNET_PUSH_FRESH_ASSETS.includes(asset);

  async function onSubmit() {
    setError(null);
    setResult(null);
    if (!configured) {
      setError(
        `The settlement program (${getSettlementProgramId().toBase58()}) is not deployed on devnet yet, ` +
          "so this market cannot be created on-chain. The config below is valid and ready — it will be " +
          "submittable once the program worker deploys mirrormarkets_settlement and runs initialize_pause.",
      );
      return;
    }
    if (errors.length > 0) {
      setError(errors.join(" "));
      return;
    }
    if (!publicKey || status !== "ready") {
      setError("Connect (or fund) your burner wallet first — the WalletBar above shows its status.");
      return;
    }
    setSubmitting(true);
    try {
      const keypair = loadOrCreateBurner(identity.storageKey);
      const provider = new AnchorProvider(getConnection(), keypairWallet(keypair), {
        commitment: "confirmed",
      });
      const created = await createOracleMarket(provider, input);
      setResult(created);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  }

  const inputCls =
    "w-full rounded-lg border border-slate-500/30 bg-[#0B1220] px-3 py-2.5 text-sm text-slate-100";
  const labelCls = "mb-1 block text-sm font-medium text-slate-300";

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-50">
          Create an oracle-settled market
        </h1>
        <p className="mt-1 text-sm leading-relaxed text-slate-400">
          Settled by Pyth Network, not by the creator. The wrapper program becomes the
          market authority and resolves the market from the verified Pyth price once it
          expires.{" "}
          <Link href="/discover" className="font-semibold text-green-400 hover:text-green-300">
            Back to Discover
          </Link>
        </p>
        {deployed === null ? (
          <p className="mt-3 rounded-xl border border-slate-500/30 bg-[#0B1220] px-4 py-3 text-sm text-slate-400">
            Checking whether the settlement program is deployed on devnet…
          </p>
        ) : !configured ? (
          <p className="mt-3 rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
            Settlement program {getSettlementProgramId().toBase58()} is known but not deployed
            on devnet yet — this page previews and validates your config, but signing is
            disabled until the program deploys. Nothing on this page claims oracle
            settlement is operational.
          </p>
        ) : null}
      </div>

      <div className="space-y-4 rounded-2xl border border-slate-500/20 bg-[#0B1220] p-5">
        <div>
          <label className={labelCls} htmlFor="asset">Asset (Pyth feed)</label>
          <select
            id="asset"
            value={asset}
            onChange={(e) => setAsset(e.target.value as OracleAsset)}
            className={inputCls}
          >
            {ASSETS.map((a) => (
              <option key={a} value={a}>
                {a}/USD
              </option>
            ))}
          </select>
          {!pushFresh ? (
            <p className="mt-1 text-xs text-amber-300">
              Devnet note: {asset}/USD&apos;s push-oracle account is stale on devnet, so this
              market can only settle via the pull path (a fresh Hermes update posted in the
              settle transaction). SOL/USD is the only feed with a fresh push account.
            </p>
          ) : null}
        </div>

        <div>
          <label className={labelCls} htmlFor="name">Market question</label>
          <input
            id="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={`Will ${asset} close above $${target}?`}
            maxLength={64}
            className={inputCls}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelCls} htmlFor="operator">Outcome rule</label>
            <select
              id="operator"
              value={operator}
              onChange={(e) => setOperator(e.target.value as OracleOperator)}
              className={inputCls}
            >
              {OPERATORS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="target">Target price (USD)</label>
            <input
              id="target"
              type="number"
              min="0"
              step="0.01"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              className={inputCls}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelCls} htmlFor="duration">Market duration</label>
            <select
              id="duration"
              value={durationSecs}
              onChange={(e) => setDurationSecs(Number(e.target.value))}
              className={inputCls}
            >
              {DURATIONS.map((d) => (
                <option key={d.secs} value={d.secs}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="seed">YES seed price (bps, 100–9900)</label>
            <input
              id="seed"
              type="number"
              min="100"
              max="9900"
              value={initialPriceBps}
              onChange={(e) => setInitialPriceBps(Number(e.target.value))}
              className={inputCls}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelCls} htmlFor="policy">Observation policy</label>
            <select
              id="policy"
              value={observationPolicy}
              onChange={(e) => setObservationPolicy(e.target.value as ObservationPolicy)}
              className={inputCls}
            >
              <option value="at_expiry">At expiry — price published just after expiry</option>
              <option value="at_settlement">At settlement — fresh price at settle time</option>
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="window">
              {observationPolicy === "at_expiry"
                ? "Observation window after expiry (seconds)"
                : "Max staleness at settle time (seconds)"}
            </label>
            <input
              id="window"
              type="number"
              min="1"
              value={observationPolicy === "at_expiry" ? windowSecs : stalenessSecs}
              onChange={(e) =>
                observationPolicy === "at_expiry"
                  ? setWindowSecs(Number(e.target.value))
                  : setStalenessSecs(Number(e.target.value))
              }
              className={inputCls}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelCls} htmlFor="conf">Max confidence (% of price)</label>
            <input
              id="conf"
              type="number"
              min="0.01"
              step="0.01"
              value={maxConfBps / 100}
              onChange={(e) => setMaxConfBps(Math.round(Number(e.target.value) * 100))}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls} htmlFor="timeout">Settle timeout (days after expiry)</label>
            <input
              id="timeout"
              type="number"
              min="1"
              value={timeoutDays}
              onChange={(e) => setTimeoutDays(Number(e.target.value))}
              className={inputCls}
            />
          </div>
        </div>
      </div>

      {/* Config summary + immutability warning */}
      <div className="rounded-2xl border border-sky-400/20 bg-[#0A1128] p-5 text-sm leading-relaxed">
        <p className="font-semibold text-slate-200">Config summary — check before signing</p>
        <dl className="mt-3 grid gap-2 sm:grid-cols-2">
          <div><dt className="text-slate-500">Feed</dt><dd className="font-semibold text-slate-100">{asset}/USD · {feed.feedId.slice(0, 10)}…</dd></div>
          <div><dt className="text-slate-500">Rule</dt><dd className="font-semibold text-slate-100">YES if {asset} is {operator.replaceAll("_", " ")} ${fromTarget6dp(resolved.targetPrice6dp).toLocaleString()}</dd></div>
          <div><dt className="text-slate-500">Expiry</dt><dd className="font-semibold text-slate-100">{new Date(resolved.endTs * 1000).toLocaleString()}</dd></div>
          <div><dt className="text-slate-500">Observation</dt><dd className="font-semibold text-slate-100">{observationPolicy === "at_expiry" ? `within ${windowSecs}s after expiry` : `≤ ${stalenessSecs}s old at settle`}</dd></div>
          <div><dt className="text-slate-500">Max confidence</dt><dd className="font-semibold text-slate-100">{maxConfBps / 100}% of price</dd></div>
          <div><dt className="text-slate-500">Settle timeout</dt><dd className="font-semibold text-slate-100">{timeoutDays} days (then fallback)</dd></div>
        </dl>
        <p className="mt-3 font-semibold text-amber-300">
          These rules cannot change once trading begins — there is no update instruction.
          The creator cannot resolve this market by hand, and no one can change the outcome.
        </p>
        {errors.length > 0 ? (
          <ul className="mt-2 list-disc pl-5 text-red-300">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        ) : null}
      </div>

      {error ? (
        <p className="rounded-xl border border-red-400/30 bg-red-400/10 px-4 py-3 text-sm text-red-200">
          {error}
        </p>
      ) : null}

      {result ? (
        <div className="rounded-2xl border border-green-400/30 bg-green-400/10 p-5 text-sm leading-relaxed text-green-200">
          <p className="font-semibold">Oracle market created — #{result.marketId}</p>
          <p className="mt-1 font-mono text-xs break-all">Market: {result.marketPda}</p>
          <p className="mt-1 font-mono text-xs break-all">Config: {result.configPda}</p>
          <p className="mt-2">
            <a href={solscanTxUrl(result.signature)} target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-2">
              View creation transaction on Solscan ↗
            </a>{" "}
            ·{" "}
            <Link href={`/market/${result.marketId}`} className="font-semibold underline underline-offset-2">
              Open the market →
            </Link>
          </p>
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => void onSubmit()}
        disabled={submitting || !configured || errors.length > 0}
        className="w-full rounded-xl bg-green-500 px-4 py-3 text-sm font-semibold text-white hover:bg-green-600 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {submitting
          ? "Creating…"
          : !configured
            ? "Settlement program not deployed — creation disabled"
            : errors.length > 0
              ? "Fix the config errors above"
              : `Create oracle market as ${identity.label}`}
      </button>
      <p className="text-center text-xs text-slate-500">
        Creating funds the wrapper&apos;s authority PDA with 0.05 SOL (rent for the market,
        mints, vault and metadata) and pays rent + gas (devnet SOL). The
        target price is stored at 6 decimals ({toTarget6dp(Number(target) || 0).toString()} micro-units).
        Trading, copy trading and claims work exactly as on creator-resolved markets.
      </p>
    </div>
  );
}
