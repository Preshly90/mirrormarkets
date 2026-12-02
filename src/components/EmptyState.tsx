import type { ReactNode } from "react";
import { cn } from "@/lib/utils/cn";

export function EmptyState({
  title,
  body,
  action,
  className,
}: {
  title: string;
  body?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-lg border border-slate-500/20 bg-[#0B1220] px-5 py-8 text-center",
        className,
      )}
    >
      <p className="font-semibold text-slate-200">{title}</p>
      {body ? <div className="mt-2 text-sm leading-relaxed text-slate-400">{body}</div> : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}
