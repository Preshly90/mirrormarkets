import type { ReactNode } from "react";
import { cn } from "@/lib/utils/cn";

export function StatCard({
  label,
  value,
  sub,
  tone = "default",
  className,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: "default" | "good" | "bad" | "warn";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-xl border border-slate-500/20 bg-[#0B1220] px-4 py-3.5",
        className,
      )}
    >
      <p className="text-xs font-medium uppercase tracking-wide text-slate-400">{label}</p>
      <p
        className={cn(
          "tabular mt-1 text-xl font-semibold",
          tone === "good" && "text-green-400",
          tone === "bad" && "text-red-400",
          tone === "warn" && "text-amber-300",
          tone === "default" && "text-slate-100",
        )}
      >
        {value}
      </p>
      {sub ? <p className="mt-1 text-xs leading-relaxed text-slate-400">{sub}</p> : null}
    </div>
  );
}
