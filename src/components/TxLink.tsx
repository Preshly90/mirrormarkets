import { solscanAccountUrl, solscanTxUrl } from "@/lib/solana/explorer";
import { shortAddress, shortSignature } from "@/lib/utils/format";

export function TxLink({
  signature,
  label,
}: {
  signature: string;
  label?: string;
}) {
  return (
    <a
      href={solscanTxUrl(signature)}
      target="_blank"
      rel="noopener noreferrer"
      className="font-mono text-sm text-green-400 underline decoration-green-400/40 underline-offset-2 hover:text-green-300"
    >
      {label ?? shortSignature(signature)} ↗
    </a>
  );
}

export function AccountLink({ address }: { address: string }) {
  return (
    <a
      href={solscanAccountUrl(address)}
      target="_blank"
      rel="noopener noreferrer"
      className="font-mono text-sm text-green-400 underline decoration-green-400/40 underline-offset-2 hover:text-green-300"
    >
      {shortAddress(address)} ↗
    </a>
  );
}
