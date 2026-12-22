import type { ReactNode } from "react";
import type { WatchStatus } from "../api/types.ts";
import { watchStatusColor } from "./mediaHelpers.ts";

export type BadgeTone =
  | "neutral"
  | "hdr"
  | "dv"
  | "cached"
  | "4k"
  | "1080p"
  | "ass"
  | "dual-audio"
  | "remux"
  | "filler"
  | "accent";

export function BadgePill({
  tone = "neutral",
  children,
  className = "",
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}) {
  const cls =
    tone === "neutral" ? "badge-pill" : `badge-pill badge-pill-${tone}`;
  return (
    <span className={className ? `${cls} ${className}` : cls}>{children}</span>
  );
}

export function StatusDot({
  status,
  title,
}: {
  status: WatchStatus;
  title?: string;
}) {
  return (
    <span
      className="status-dot"
      style={{ backgroundColor: watchStatusColor(status) }}
      title={title}
      aria-hidden="true"
    />
  );
}
